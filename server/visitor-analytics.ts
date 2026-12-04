/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import { getInternalStoreItem, upsertInternalKvSilent } from './db/store.ts';

const VISITOR_STORE_KEY = 'settings/visitor_analytics_internal';
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 90 * DAY_MS;
const MAX_STORED_RECORDS = 15_000;
const FLUSH_DELAY_MS = 60_000;
const REMOTE_REFRESH_TTL_MS = 120_000;

const CRAWLER_UA_RE =
  /(googlebot|bingbot|yandexbot|baiduspider|duckduckbot|slurp|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp|semrushbot|ahrefsbot|petalbot|applebot|linkedinbot|pinterestbot)/i;

export type VisitScope = 'site' | 'menu';

interface StoredVisitorRecord {
  f: number; // firstSeen timestamp (ms)
  l: number; // lastSeen timestamp (ms)
  s?: 1;     // visited main site
  m?: 1;     // visited customer menu
}

interface VisitorAnalyticsDoc {
  version: 1;
  nextId: number;
  totalEver: number;
  visitors: Record<string, StoredVisitorRecord>;
  ipIndex: Record<string, string>;
  devIndex: Record<string, string>;
}

export interface VisitorStatsSummary {
  last24h: number;
  total: number;
  siteLast24h: number;
  menuLast24h: number;
  updatedAt: number;
}

function createEmptyDoc(): VisitorAnalyticsDoc {
  return {
    version: 1,
    nextId: 1,
    totalEver: 0,
    visitors: {},
    ipIndex: {},
    devIndex: {},
  };
}

let cachedDoc: VisitorAnalyticsDoc | null = null;
let loadPromise: Promise<VisitorAnalyticsDoc> | null = null;
let lastRemoteSyncAt = 0;
let dirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let activeFlush: Promise<void> | null = null;

function normalizeTimestampMs(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return NaN;
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

function sanitizeDoc(raw: unknown): VisitorAnalyticsDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyDoc();
  }
  const obj = raw as Partial<VisitorAnalyticsDoc>;
  const visitors: Record<string, StoredVisitorRecord> = {};
  if (obj.visitors && typeof obj.visitors === 'object' && !Array.isArray(obj.visitors)) {
    for (const [id, rec] of Object.entries(obj.visitors)) {
      if (!rec || typeof rec !== 'object') continue;
      const f = normalizeTimestampMs((rec as StoredVisitorRecord).f);
      const l = normalizeTimestampMs((rec as StoredVisitorRecord).l);
      if (!Number.isFinite(f) || !Number.isFinite(l)) continue;
      const cleaned: StoredVisitorRecord = { f: Math.min(f, l), l: Math.max(f, l) };
      if ((rec as StoredVisitorRecord).s === 1) cleaned.s = 1;
      if ((rec as StoredVisitorRecord).m === 1) cleaned.m = 1;
      visitors[id] = cleaned;
    }
  }

  const ipIndex: Record<string, string> = {};
  if (obj.ipIndex && typeof obj.ipIndex === 'object' && !Array.isArray(obj.ipIndex)) {
    for (const [h, vid] of Object.entries(obj.ipIndex)) {
      if (typeof vid === 'string' && visitors[vid]) {
        ipIndex[h] = vid;
      }
    }
  }

  const devIndex: Record<string, string> = {};
  if (obj.devIndex && typeof obj.devIndex === 'object' && !Array.isArray(obj.devIndex)) {
    for (const [h, vid] of Object.entries(obj.devIndex)) {
      if (typeof vid === 'string' && visitors[vid]) {
        devIndex[h] = vid;
      }
    }
  }

  const visitorCount = Object.keys(visitors).length;
  const rawTotal = Number(obj.totalEver);
  const totalEver = Number.isFinite(rawTotal) && rawTotal >= visitorCount ? rawTotal : visitorCount;
  const rawNextId = Number(obj.nextId);
  const nextId = Number.isFinite(rawNextId) && rawNextId >= 1 ? Math.floor(rawNextId) : visitorCount + 1;

  return {
    version: 1,
    nextId,
    totalEver,
    visitors,
    ipIndex,
    devIndex,
  };
}

function getDocFreshnessScore(doc: VisitorAnalyticsDoc): {
  totalEver: number;
  count: number;
  maxLastSeen: number;
} {
  let maxLastSeen = 0;
  let count = 0;
  for (const rec of Object.values(doc.visitors)) {
    count += 1;
    if (rec.l > maxLastSeen) maxLastSeen = rec.l;
  }
  return {
    totalEver: doc.totalEver,
    count,
    maxLastSeen,
  };
}

function mergePreferFresherDoc(a: VisitorAnalyticsDoc, b: VisitorAnalyticsDoc): VisitorAnalyticsDoc {
  const sa = getDocFreshnessScore(a);
  const sb = getDocFreshnessScore(b);
  if (sa.count === 0 && sa.totalEver === 0) return b;
  if (sb.count === 0 && sb.totalEver === 0) return a;

  const primary =
    sb.maxLastSeen > sa.maxLastSeen || (sb.maxLastSeen === sa.maxLastSeen && sb.totalEver > sa.totalEver)
      ? b
      : a;
  const secondary = primary === b ? a : b;

  // Carry over newer lastSeen timestamps for matching visitor IDs when both come from same counter lineage
  const visitors: Record<string, StoredVisitorRecord> = { ...primary.visitors };
  for (const [id, secRec] of Object.entries(secondary.visitors)) {
    const priRec = visitors[id];
    if (priRec) {
      if (secRec.l > priRec.l || secRec.f < priRec.f || secRec.s || secRec.m) {
        visitors[id] = {
          f: Math.min(priRec.f, secRec.f),
          l: Math.max(priRec.l, secRec.l),
          ...(priRec.s === 1 || secRec.s === 1 ? { s: 1 } : {}),
          ...(priRec.m === 1 || secRec.m === 1 ? { m: 1 } : {}),
        };
      }
    } else if (primary.nextId <= secondary.nextId) {
      visitors[id] = { ...secRec };
    }
  }

  return {
    version: 1,
    nextId: Math.max(primary.nextId, secondary.nextId),
    totalEver: Math.max(primary.totalEver, secondary.totalEver, Object.keys(visitors).length),
    visitors,
    ipIndex: { ...secondary.ipIndex, ...primary.ipIndex },
    devIndex: { ...secondary.devIndex, ...primary.devIndex },
  };
}

async function persistVisitorSnapshot(snapshot: VisitorAnalyticsDoc): Promise<void> {
  await upsertInternalKvSilent(VISITOR_STORE_KEY, snapshot);
  lastRemoteSyncAt = Date.now();
}

async function ensureLoaded(): Promise<VisitorAnalyticsDoc> {
  if (cachedDoc) return cachedDoc;
  if (!loadPromise) {
    loadPromise = getInternalStoreItem<unknown>(VISITOR_STORE_KEY, { force: true })
      .then((remoteRaw) => {
        const remoteDoc = remoteRaw ? sanitizeDoc(remoteRaw) : null;
        lastRemoteSyncAt = Date.now();
        cachedDoc = remoteDoc || createEmptyDoc();
        return cachedDoc;
      })
      .catch(() => {
        cachedDoc = createEmptyDoc();
        return cachedDoc;
      })
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

export async function flushVisitorAnalytics(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!cachedDoc || !dirty) return;
  if (activeFlush) {
    await activeFlush;
    return;
  }
  dirty = false;
  const snapshot = cachedDoc;
  activeFlush = persistVisitorSnapshot(snapshot)
    .catch((err) => {
      dirty = true;
      console.warn('[VisitorAnalytics] Failed to persist stats:', err?.message || err);
    })
    .finally(() => {
      activeFlush = null;
    });
  await activeFlush;
}

function scheduleFlush(): void {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushVisitorAnalytics();
  }, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

function normalizeClientIp(rawIp?: string): string {
  const first = String(rawIp || '').split(',')[0].trim().toLowerCase();
  if (!first) return '';
  const stripped = first.startsWith('::ffff:') ? first.slice(7) : first;
  if (stripped === '::1' || stripped === '127.0.0.1' || stripped === '0.0.0.0') {
    return 'loopback';
  }
  if (stripped.length > 64) return '';
  return stripped;
}

function sanitizeDeviceToken(rawToken?: string): string {
  const token = String(rawToken || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(token)) return '';
  return token;
}

function hashIdentifier(kind: 'ip' | 'dev', value: string): string {
  return crypto
    .createHash('sha256')
    .update(`mp_visitor_v1:${kind}:${value}`)
    .digest('hex')
    .slice(0, 20);
}

function pruneOldRecordsIfNeeded(doc: VisitorAnalyticsDoc, now: number): void {
  const entries = Object.entries(doc.visitors);
  if (entries.length <= MAX_STORED_RECORDS) return;

  const cutoff = now - RETENTION_MS;
  const removedIds = new Set<string>();
  for (const [id, rec] of entries) {
    if (rec.l < cutoff) {
      delete doc.visitors[id];
      removedIds.add(id);
    }
  }

  // If still above cap after 90-day prune, trim oldest inactive visitors beyond 24h window
  if (Object.keys(doc.visitors).length > MAX_STORED_RECORDS) {
    const dayCutoff = now - DAY_MS;
    const sorted = Object.entries(doc.visitors)
      .filter(([, rec]) => rec.l < dayCutoff)
      .sort((a, b) => a[1].l - b[1].l);
    const excess = Object.keys(doc.visitors).length - MAX_STORED_RECORDS;
    for (let i = 0; i < excess && i < sorted.length; i++) {
      const id = sorted[i][0];
      delete doc.visitors[id];
      removedIds.add(id);
    }
  }

  if (removedIds.size > 0) {
    for (const [h, vid] of Object.entries(doc.ipIndex)) {
      if (removedIds.has(vid)) delete doc.ipIndex[h];
    }
    for (const [h, vid] of Object.entries(doc.devIndex)) {
      if (removedIds.has(vid)) delete doc.devIndex[h];
    }
  }
}

export async function recordSiteOrMenuVisit(input: {
  ip?: string;
  visitorId?: string;
  userAgent?: string;
  scope: VisitScope;
}): Promise<{ counted: boolean; isNewPerson: boolean }> {
  const ua = String(input.userAgent || '');
  if (ua && CRAWLER_UA_RE.test(ua)) {
    return { counted: false, isNewPerson: false };
  }

  const normalizedIp = normalizeClientIp(input.ip);
  const cleanToken = sanitizeDeviceToken(input.visitorId);
  if (!normalizedIp && !cleanToken) {
    return { counted: false, isNewPerson: false };
  }

  const doc = await ensureLoaded();
  const now = Date.now();
  const useIpHash = Boolean(normalizedIp && (normalizedIp !== 'loopback' || !cleanToken));
  const ipHash = useIpHash ? hashIdentifier('ip', normalizedIp) : '';
  const devHash = cleanToken ? hashIdentifier('dev', cleanToken) : '';

  const byDev = devHash ? doc.devIndex[devHash] : undefined;
  const byIp = ipHash ? doc.ipIndex[ipHash] : undefined;
  let personId =
    (byDev && doc.visitors[byDev] ? byDev : undefined) ||
    (byIp && doc.visitors[byIp] ? byIp : undefined);

  let isNewPerson = false;
  if (!personId) {
    personId = `v${doc.nextId++}`;
    doc.totalEver += 1;
    doc.visitors[personId] = {
      f: now,
      l: now,
      ...(input.scope === 'site' ? { s: 1 } : { m: 1 }),
    };
    isNewPerson = true;
  } else {
    const existing = doc.visitors[personId];
    existing.l = now;
    if (input.scope === 'site') existing.s = 1;
    if (input.scope === 'menu') existing.m = 1;
  }

  if (ipHash) doc.ipIndex[ipHash] = personId;
  if (devHash) doc.devIndex[devHash] = personId;

  pruneOldRecordsIfNeeded(doc, now);
  scheduleFlush();

  return { counted: true, isNewPerson };
}

export async function getVisitorAnalyticsStats(): Promise<VisitorStatsSummary> {
  let doc = await ensureLoaded();
  const now = Date.now();

  if (!dirty && now - lastRemoteSyncAt >= REMOTE_REFRESH_TTL_MS) {
    try {
      const remoteRaw = await getInternalStoreItem<unknown>(VISITOR_STORE_KEY, { force: true });
      lastRemoteSyncAt = Date.now();
      if (remoteRaw) {
        const remoteDoc = sanitizeDoc(remoteRaw);
        doc = mergePreferFresherDoc(doc, remoteDoc);
        cachedDoc = doc;
      }
    } catch {
      // keep cached doc if remote refresh fails
    }
  }

  // Rolling 24-hour window (now - 24h), independent of calendar midnight
  const cutoff = now - DAY_MS;

  let last24h = 0;
  let siteLast24h = 0;
  let menuLast24h = 0;

  for (const rec of Object.values(doc.visitors)) {
    if (rec.l >= cutoff) {
      last24h += 1;
      if (rec.s === 1) siteLast24h += 1;
      if (rec.m === 1) menuLast24h += 1;
    }
  }

  return {
    last24h,
    total: doc.totalEver,
    siteLast24h,
    menuLast24h,
    updatedAt: now,
  };
}
