/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  ChangeLogEntry,
  CoreCollection,
  DatabaseAdapter,
  DbHealthStatus,
  OrderTransactionInput,
  OrderTransactionResult,
  StoreChangeEvent,
  StoreDeleteResult,
  StoreDiffPayload,
  StoreMutationResult,
  StoreReadPrefixResult,
} from './types.ts';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BLOB_INTERNAL_PREFIXES = ['custom_font_files/', 'media_files/'];
const RESERVED_PREFIXES = [
  'telegram_otp_sessions/',
  'telegram_pending_start/',
  'telegram_msg_lock/',
  'user_sessions/',
  'telegram_users_db/',
  'web_push_subs/',
  'settings/telegram_config',
  'settings/telegram_poll_state',
  'settings/visitor_analytics_internal',
  'settings/web_push_vapid_keys',
];

let memoryStore: Record<string, unknown> = Object.create(null);
let isInitialized = false;
let storeRevision = 1;
let storeMutationEpoch = 1;
let indexedEpoch = -1;
const prefixBuckets = new Map<string, Array<[string, Record<string, unknown>]>>();
let publicSnapshotCache: Record<string, unknown> | null = null;
let globalMenuSettingsVersion = 1;
let globalDashboardVersion = 1;
const ridMenuVersions = new Map<string, number>();
const ridDashboardVersions = new Map<string, number>();

type StoreChangeListener = (ev: StoreChangeEvent) => void;
const storeChangeListeners = new Set<StoreChangeListener>();

export function subscribeStoreChanges(listener: StoreChangeListener): () => void {
  storeChangeListeners.add(listener);
  return () => {
    storeChangeListeners.delete(listener);
  };
}

export function isBlobInternalKey(key: string): boolean {
  return BLOB_INTERNAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isReservedInternalKey(key: string): boolean {
  return isBlobInternalKey(key) || RESERVED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isSafeStoreKey(key: string): boolean {
  if (typeof key !== 'string' || key.length === 0 || key.length > 256) return false;
  if (key.includes('..') || /[\x00-\x1f\x7f]/.test(key)) return false;
  const segments = key.split('/');
  return segments.every((seg) => seg.length > 0 && !DANGEROUS_KEYS.has(seg));
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function resolveCoreCollectionForKey(key: string): {
  collection: CoreCollection;
  id: string;
  isStaff?: boolean;
} | null {
  if (key.startsWith('restaurants/')) {
    const id = key.slice('restaurants/'.length);
    if (id && !id.includes('/')) return { collection: 'restaurants', id };
  } else if (key.startsWith('accounts/')) {
    const id = key.slice('accounts/'.length);
    if (id && !id.includes('/')) return { collection: 'accounts', id };
  } else if (key.startsWith('staff/')) {
    const id = key.slice('staff/'.length);
    if (id && !id.includes('/')) return { collection: 'accounts', id, isStaff: true };
  } else if (key.startsWith('cats/')) {
    const id = key.slice('cats/'.length);
    if (id && !id.includes('/')) return { collection: 'menu_categories', id };
  } else if (key.startsWith('items/')) {
    const id = key.slice('items/'.length);
    if (id && !id.includes('/')) return { collection: 'menu_items', id };
  } else if (key.startsWith('orders/')) {
    const id = key.slice('orders/'.length);
    if (id && !id.includes('/')) return { collection: 'orders', id };
  } else if (key.startsWith('telegram_users_db/')) {
    const id = key.slice('telegram_users_db/'.length);
    if (id && !id.includes('/')) return { collection: 'telegram_links', id };
  } else if (key.startsWith('logs/')) {
    const id = key.slice('logs/'.length);
    if (id && !id.includes('/')) return { collection: 'change_logs', id };
  }
  return null;
}

export function isStaffAccountRow(rec: Record<string, unknown>): boolean {
  const id = String(rec.id || '').trim();
  const role = String(rec.r || rec.role || '').trim().toLowerCase();
  return role === 'staff' || id.startsWith('stf_');
}

export function normalizeRecordForCollection(
  target: { collection: CoreCollection; id: string; isStaff?: boolean },
  value: unknown
): Record<string, unknown> {
  const obj: Record<string, unknown> =
    value && typeof value === 'object' && !Array.isArray(value)
      ? { ...(value as Record<string, unknown>) }
      : { value };
  if (target.collection !== 'telegram_links' && !obj.id) {
    obj.id = target.id;
  }
  if (target.isStaff) {
    obj.r = 'staff';
    obj.role = 'staff';
    obj.admin = true;
  }
  return obj;
}

function markStoreMutated(): void {
  storeMutationEpoch += 1;
}

function ensureInitialized(): Record<string, unknown> {
  if (isInitialized) return memoryStore;
  const fresh: Record<string, unknown> = Object.create(null);
  memoryStore = fresh;
  isInitialized = true;
  markStoreMutated();
  return memoryStore;
}

function ensurePrefixBuckets(): Map<string, Array<[string, Record<string, unknown>]>> {
  ensureInitialized();
  if (indexedEpoch === storeMutationEpoch) {
    return prefixBuckets;
  }
  prefixBuckets.clear();
  for (const [k, v] of Object.entries(memoryStore)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const slashIdx = k.indexOf('/');
    if (slashIdx <= 0) continue;
    const id = k.slice(slashIdx + 1);
    if (!id || id.includes('/')) continue;
    const prefix = k.slice(0, slashIdx + 1);
    let bucket = prefixBuckets.get(prefix);
    if (!bucket) {
      bucket = [];
      prefixBuckets.set(prefix, bucket);
    }
    bucket.push([id, v as Record<string, unknown>]);
  }
  indexedEpoch = storeMutationEpoch;
  return prefixBuckets;
}

export function getStorePrefixEntries<T = Record<string, unknown>>(
  prefix: string
): Array<[string, T]> {
  ensureInitialized();
  if (prefix.endsWith('/')) {
    const buckets = ensurePrefixBuckets();
    return (buckets.get(prefix) || []) as Array<[string, T]>;
  }
  const exact = memoryStore[prefix];
  if (exact && typeof exact === 'object' && !Array.isArray(exact)) {
    return [['', exact as T]];
  }
  return [];
}

function extractRidFromKeyOrRecord(key: string): string {
  if (key.startsWith('restaurants/') && !key.slice('restaurants/'.length).includes('/')) {
    return key.slice('restaurants/'.length).trim();
  }
  const rec = memoryStore[key];
  if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
    return String((rec as Record<string, unknown>).rid || '').trim();
  }
  return '';
}

function emitStoreChanges(changedKeys: string[]): void {
  const publicKeys = changedKeys.filter((k) => k === '__full_sync__' || !isReservedInternalKey(k));
  if (publicKeys.length === 0 || storeChangeListeners.size === 0) return;
  const ridsSet = new Set<string>();
  for (const key of publicKeys) {
    if (key === '__full_sync__') continue;
    const rid = extractRidFromKeyOrRecord(key);
    if (rid) ridsSet.add(rid);
  }
  const ev: StoreChangeEvent = {
    version: storeRevision,
    changedKeys: publicKeys,
    rids: Array.from(ridsSet),
  };
  for (const listener of storeChangeListeners) {
    try {
      listener(ev);
    } catch {
      // ignore listener errors
    }
  }
}

export function getStoreVersion(): number {
  return storeRevision;
}

export function getRealtimeVersion(
  scope: 'dashboard' | 'menu',
  rids?: Iterable<string> | string | null
): number {
  const ridList: string[] =
    typeof rids === 'string'
      ? rids.trim()
        ? [rids.trim()]
        : []
      : rids
      ? Array.from(rids).filter(Boolean)
      : [];

  if (scope === 'menu') {
    let maxVer = globalMenuSettingsVersion;
    for (const r of ridList) {
      const rv = ridMenuVersions.get(r) || 0;
      if (rv > maxVer) maxVer = rv;
    }
    return maxVer;
  }

  if (ridList.length === 0) {
    return storeRevision;
  }

  let maxVer = globalDashboardVersion;
  for (const r of ridList) {
    const rv = ridDashboardVersions.get(r) || 0;
    if (rv > maxVer) maxVer = rv;
  }
  return maxVer;
}

function bumpStoreVersion(changedKeys?: string[], extraRids?: string[]): number {
  storeRevision += 1;
  markStoreMutated();
  publicSnapshotCache = null;

  if (!changedKeys || changedKeys.includes('__full_sync__')) {
    globalMenuSettingsVersion = storeRevision;
    globalDashboardVersion = storeRevision;
    return storeRevision;
  }

  for (const key of changedKeys) {
    if (isReservedInternalKey(key)) continue;
    if (key.startsWith('settings/') || key.startsWith('initialized_')) {
      globalMenuSettingsVersion = storeRevision;
      globalDashboardVersion = storeRevision;
    } else if (key.startsWith('accounts/') || key.startsWith('staff/') || key.startsWith('reports/')) {
      globalDashboardVersion = storeRevision;
      const rid = extractRidFromKeyOrRecord(key);
      if (rid) ridDashboardVersions.set(rid, storeRevision);
    } else if (key.startsWith('restaurants/') || key.startsWith('cats/') || key.startsWith('items/')) {
      const rid = extractRidFromKeyOrRecord(key);
      if (rid) {
        ridMenuVersions.set(rid, storeRevision);
        ridDashboardVersions.set(rid, storeRevision);
      } else {
        globalMenuSettingsVersion = storeRevision;
        globalDashboardVersion = storeRevision;
      }
    } else {
      const rid = extractRidFromKeyOrRecord(key);
      if (rid) {
        ridDashboardVersions.set(rid, storeRevision);
      } else {
        globalDashboardVersion = storeRevision;
      }
    }
  }

  if (extraRids) {
    for (const rid of extraRids) {
      if (!rid) continue;
      ridMenuVersions.set(rid, Math.max(ridMenuVersions.get(rid) || 0, storeRevision));
      ridDashboardVersions.set(rid, Math.max(ridDashboardVersions.get(rid) || 0, storeRevision));
    }
  }

  return storeRevision;
}

function buildPublicSnapshot(): Record<string, unknown> {
  if (publicSnapshotCache) return publicSnapshotCache;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(memoryStore)) {
    if (isReservedInternalKey(k)) continue;
    out[k] = v;
  }
  publicSnapshotCache = out;
  return out;
}

export function getMemoryStoreSnapshot(includeReserved = false): Record<string, unknown> {
  ensureInitialized();
  if (!includeReserved) {
    return buildPublicSnapshot();
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(memoryStore)) {
    out[k] = v;
  }
  return out;
}

export function buildAutoAuditDescription(
  collection: CoreCollection,
  op: 'create' | 'update' | 'delete',
  id: string,
  rec?: Record<string, unknown>
): { action: string; details: string; type: string } {
  const label = String(rec?.n || rec?.name || rec?.cn || rec?.phone || id).trim();
  if (collection === 'restaurants') {
    return {
      action: op === 'delete' ? 'حذف متجر/منيو' : op === 'create' ? 'إضافة متجر/منيو' : 'تحديث بيانات متجر/منيو',
      details: `${label} (${id})`,
      type: 'partner',
    };
  }
  if (collection === 'accounts') {
    const isStaff = rec && isStaffAccountRow(rec);
    return {
      action:
        op === 'delete'
          ? isStaff
            ? 'حذف موظف'
            : 'حذف حساب'
          : op === 'create'
          ? isStaff
            ? 'إضافة موظف'
            : 'إنشاء حساب'
          : isStaff
          ? 'تحديث صلاحيات/بيانات موظف'
          : 'تحديث حساب',
      details: `${label} (${id})`,
      type: 'auth',
    };
  }
  if (collection === 'menu_categories') {
    return {
      action: op === 'delete' ? 'حذف قسم منيو' : op === 'create' ? 'إضافة قسم منيو' : 'تعديل قسم منيو',
      details: `${label} (${id})`,
      type: 'menu',
    };
  }
  if (collection === 'menu_items') {
    return {
      action: op === 'delete' ? 'حذف صنف منيو' : op === 'create' ? 'إضافة صنف منيو' : 'تعديل صنف منيو',
      details: `${label} (${id})`,
      type: 'menu',
    };
  }
  if (collection === 'telegram_links') {
    return {
      action: op === 'delete' ? 'فك ربط تيليجرام' : op === 'create' ? 'ربط حساب تيليجرام' : 'تحديث ربط تيليجرام',
      details: `${label} (${id})`,
      type: 'system',
    };
  }
  return {
    action: op === 'delete' ? 'حذف طلب' : op === 'create' ? 'طلب جديد' : 'تحديث حالة طلب',
    details: `${label} — الحالة: ${String(rec?.st || rec?.status || 'pending')} (${id})`,
    type: 'order',
  };
}

function recordMemoryChangeLog(entry: ChangeLogEntry): { ok: boolean } {
  ensureInitialized();
  const id = entry.id || `chg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  memoryStore[`logs/${id}`] = {
    id,
    action: String(entry.action || 'تحديث').slice(0, 250),
    entityType: String(entry.entityType || 'system').slice(0, 60),
    ...(entry.entityId ? { entityId: String(entry.entityId).slice(0, 128) } : {}),
    actor: String(entry.actor || 'system').slice(0, 250),
    details: String(entry.details || '').slice(0, 2000),
    ...(entry.ip ? { ip: String(entry.ip).slice(0, 64) } : {}),
    type: String(entry.type || entry.entityType || 'system').slice(0, 32),
    at: Number(entry.at || Date.now()),
  };
  markStoreMutated();
  return { ok: true };
}

class InMemoryDatabaseAdapter implements DatabaseAdapter {
  readonly driver = 'memory' as const;

  async readAll(includeReserved = false): Promise<Record<string, unknown>> {
    ensureInitialized();
    if (!includeReserved) {
      return buildPublicSnapshot();
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(memoryStore)) {
      out[k] = v;
    }
    return out;
  }

  async readPrefix<T = Record<string, unknown>>(prefix: string): Promise<StoreReadPrefixResult<T>> {
    ensureInitialized();
    const entries = getStorePrefixEntries<T>(prefix);
    const items: Array<T & { id: string }> = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const [id, val] = entries[i];
      items[i] = { ...val, id };
    }
    return {
      items,
      source: this.driver,
    };
  }

  async getInternalItem<T = unknown>(key: string): Promise<T | null> {
    if (!isSafeStoreKey(key)) return null;
    ensureInitialized();
    return Object.prototype.hasOwnProperty.call(memoryStore, key) ? (memoryStore[key] as T) : null;
  }

  async setInternalItem(key: string, value: unknown): Promise<void> {
    await this.applyChanges({ put: { [key]: value } }, true);
  }

  async deleteInternalItem(key: string): Promise<void> {
    await this.applyChanges({ del: [key] }, true);
  }

  async upsertRecord<T = Record<string, unknown>>(
    key: string,
    value: T
  ): Promise<StoreMutationResult> {
    if (!isSafeStoreKey(key) || isReservedInternalKey(key)) {
      return { ok: false, persisted: false, source: this.driver, error: 'Invalid record key' };
    }
    ensureInitialized();
    const prevValue = memoryStore[key];
    const coreTarget = resolveCoreCollectionForKey(key);
    if (coreTarget) {
      const normalized = normalizeRecordForCollection(coreTarget, value);
      memoryStore[key] = normalized;
      if (coreTarget.collection !== 'change_logs') {
        const op = prevValue ? 'update' : 'create';
        const audit = buildAutoAuditDescription(coreTarget.collection, op, coreTarget.id, normalized);
        recordMemoryChangeLog({
          action: audit.action,
          entityType: coreTarget.collection,
          entityId: coreTarget.id,
          details: audit.details,
          type: audit.type,
        });
      }
    } else {
      memoryStore[key] = value;
    }
    bumpStoreVersion([key]);
    emitStoreChanges([key]);
    return { ok: true, persisted: false, source: this.driver };
  }

  async deleteRecord(key: string): Promise<StoreDeleteResult> {
    if (!isSafeStoreKey(key) || isReservedInternalKey(key)) {
      return { ok: false, deleted: false, source: this.driver, error: 'Invalid record key' };
    }
    ensureInitialized();
    const prevValue = memoryStore[key];
    const coreTarget = resolveCoreCollectionForKey(key);
    const deletedRid = extractRidFromKeyOrRecord(key);
    const existed = Object.prototype.hasOwnProperty.call(memoryStore, key);
    if (existed) {
      delete memoryStore[key];
      if (coreTarget && coreTarget.collection !== 'change_logs') {
        const audit = buildAutoAuditDescription(
          coreTarget.collection,
          'delete',
          coreTarget.id,
          prevValue && typeof prevValue === 'object' ? (prevValue as Record<string, unknown>) : undefined
        );
        recordMemoryChangeLog({
          action: audit.action,
          entityType: coreTarget.collection,
          entityId: coreTarget.id,
          details: audit.details,
          type: audit.type,
        });
      }
      bumpStoreVersion([key], deletedRid ? [deletedRid] : undefined);
    }
    emitStoreChanges([key]);
    return { ok: true, deleted: existed, source: this.driver };
  }

  async applyChanges(
    diff: StoreDiffPayload,
    allowReserved = false
  ): Promise<{ persisted: boolean }> {
    ensureInitialized();
    let changed = false;
    const changedKeys: string[] = [];
    const publicChangedKeys: string[] = [];
    const deletedRids: string[] = [];

    if (diff.put && isPlainObject(diff.put)) {
      for (const [k, v] of Object.entries(diff.put)) {
        if (!isSafeStoreKey(k)) continue;
        if (!allowReserved && isReservedInternalKey(k)) continue;
        const prev = memoryStore[k];
        const coreTarget = resolveCoreCollectionForKey(k);
        if (coreTarget) {
          const normalized = normalizeRecordForCollection(coreTarget, v);
          memoryStore[k] = normalized;
          if (coreTarget.collection !== 'change_logs') {
            const audit = buildAutoAuditDescription(
              coreTarget.collection,
              prev ? 'update' : 'create',
              coreTarget.id,
              normalized
            );
            recordMemoryChangeLog({
              action: audit.action,
              entityType: coreTarget.collection,
              entityId: coreTarget.id,
              details: audit.details,
              type: audit.type,
            });
          }
        } else {
          memoryStore[k] = v;
        }
        changed = true;
        changedKeys.push(k);
        if (!isReservedInternalKey(k)) publicChangedKeys.push(k);
      }
    }

    if (Array.isArray(diff.del)) {
      for (const k of diff.del) {
        if (typeof k !== 'string' || !isSafeStoreKey(k)) continue;
        if (!allowReserved && isReservedInternalKey(k)) continue;
        const ridBeforeDelete = !isReservedInternalKey(k) ? extractRidFromKeyOrRecord(k) : '';
        if (ridBeforeDelete) deletedRids.push(ridBeforeDelete);
        const prev = memoryStore[k];
        const coreTarget = resolveCoreCollectionForKey(k);
        if (Object.prototype.hasOwnProperty.call(memoryStore, k)) {
          delete memoryStore[k];
          if (coreTarget && coreTarget.collection !== 'change_logs') {
            const audit = buildAutoAuditDescription(
              coreTarget.collection,
              'delete',
              coreTarget.id,
              prev && typeof prev === 'object' ? (prev as Record<string, unknown>) : undefined
            );
            recordMemoryChangeLog({
              action: audit.action,
              entityType: coreTarget.collection,
              entityId: coreTarget.id,
              details: audit.details,
              type: audit.type,
            });
          }
          changed = true;
        }
        changedKeys.push(k);
        if (!isReservedInternalKey(k)) publicChangedKeys.push(k);
      }
    }

    if (changed) {
      markStoreMutated();
      if (publicChangedKeys.length > 0) {
        bumpStoreVersion(publicChangedKeys, deletedRids);
        emitStoreChanges(publicChangedKeys);
      }
    }

    return { persisted: false };
  }

  async createOrderTransaction(input: OrderTransactionInput): Promise<OrderTransactionResult> {
    ensureInitialized();
    const rid = String(input.order.rid || input.restaurant.id || '').trim();
    if (!rid) {
      throw new Error('Order restaurant id (rid) is required');
    }
    let maxSeq = 0;
    for (const [, existingOrder] of getStorePrefixEntries<Record<string, unknown>>('orders/')) {
      if (String(existingOrder.rid || '').trim() !== rid) continue;
      const seqVal = Number(existingOrder.orderSeq ?? existingOrder.seq ?? 0) || 0;
      if (seqVal > maxSeq) maxSeq = seqVal;
    }
    const storedRest = memoryStore[`restaurants/${rid}`] as Record<string, unknown> | undefined;
    const restCount = Math.max(
      Number(input.restaurant.o || 0) || 0,
      Number(storedRest?.o || 0) || 0
    );
    const nextSeq = Math.max(maxSeq, restCount) + 1;
    const orderNumber = `#${nextSeq}`;
    const orderId = String(input.order.id || `ord_${Date.now().toString(36)}`).trim();
    const finalizedOrder: Record<string, unknown> = {
      ...input.order,
      id: orderId,
      rid,
      seq: nextSeq,
      orderSeq: nextSeq,
      orderNumber,
      st: input.order.st ?? input.order.status ?? 'new',
      status:
        input.order.status ??
        (input.order.st === 'new' ? 'pending' : input.order.st || 'pending'),
    };
    const finalizedRest: Record<string, unknown> = {
      ...(storedRest || input.restaurant),
      ...input.restaurant,
      id: rid,
      o: Math.max(restCount, nextSeq),
    };
    memoryStore[`orders/${orderId}`] = finalizedOrder;
    memoryStore[`restaurants/${rid}`] = finalizedRest;
    const cu =
      finalizedOrder.cu && typeof finalizedOrder.cu === 'object'
        ? (finalizedOrder.cu as Record<string, unknown>)
        : {};
    const customerLabel = String(
      finalizedOrder.cn ?? finalizedOrder.name ?? cu.n ?? 'زبون'
    ).trim();
    const totalVal = Number(finalizedOrder.tot ?? finalizedOrder.total ?? 0) || 0;
    recordMemoryChangeLog({
      action: `طلب جديد ${orderNumber}`,
      entityType: 'orders',
      entityId: orderId,
      actor: input.actor || customerLabel,
      details: `طلب ${orderNumber} للمتجر ${String(finalizedRest.n || rid)} — المبلغ: ${totalVal}`,
      ip: input.ip,
      type: 'order',
    });
    const changedKeys = [`orders/${orderId}`, `restaurants/${rid}`];
    markStoreMutated();
    bumpStoreVersion(changedKeys);
    emitStoreChanges(changedKeys);
    return {
      order: finalizedOrder,
      restaurant: finalizedRest,
      orderSeq: nextSeq,
      orderNumber,
      persisted: false,
    };
  }

  async recordChangeLog(entry: ChangeLogEntry): Promise<{ ok: boolean; error?: string }> {
    return recordMemoryChangeLog(entry);
  }

  async checkHealth(): Promise<DbHealthStatus> {
    return {
      configured: false,
      connected: true,
      driver: this.driver,
      tables: [],
    };
  }
}

let activeAdapter: DatabaseAdapter = new InMemoryDatabaseAdapter();

export function getDatabaseAdapter(): DatabaseAdapter {
  return activeAdapter;
}

export function setDatabaseAdapter(adapter: DatabaseAdapter): void {
  activeAdapter = adapter;
}

export function formatStoreError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err || 'Database error');
}

export function hydrateMemoryStore(entries: Record<string, unknown>): void {
  const fresh: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(entries)) {
    if (!isSafeStoreKey(k)) continue;
    fresh[k] = v;
  }
  memoryStore = fresh;
  isInitialized = true;
  markStoreMutated();
  bumpStoreVersion(['__full_sync__']);
  emitStoreChanges(['__full_sync__']);
}

export function getCacheEntry(key: string): unknown {
  ensureInitialized();
  return Object.prototype.hasOwnProperty.call(memoryStore, key) ? memoryStore[key] : undefined;
}

export function putCacheEntrySilent(key: string, value: unknown): void {
  if (!isSafeStoreKey(key)) return;
  ensureInitialized();
  memoryStore[key] = value;
  markStoreMutated();
}

export function deleteCacheEntrySilent(key: string): boolean {
  if (!isSafeStoreKey(key)) return false;
  ensureInitialized();
  if (!Object.prototype.hasOwnProperty.call(memoryStore, key)) return false;
  delete memoryStore[key];
  markStoreMutated();
  return true;
}

export function syncPrefixToCache(prefix: string, entries: Array<[string, unknown]>): void {
  ensureInitialized();
  const nextKeys = new Set<string>();
  for (const [fullKey, val] of entries) {
    if (!isSafeStoreKey(fullKey)) continue;
    memoryStore[fullKey] = val;
    nextKeys.add(fullKey);
  }
  if (prefix.endsWith('/')) {
    for (const existingKey of Object.keys(memoryStore)) {
      if (existingKey.startsWith(prefix) && !existingKey.slice(prefix.length).includes('/') && !nextKeys.has(existingKey)) {
        delete memoryStore[existingKey];
      }
    }
  }
  markStoreMutated();
}

export function bumpAndEmitCacheChanges(changedKeys: string[], extraRids?: string[]): void {
  if (changedKeys.length === 0) return;
  markStoreMutated();
  const publicChanged = changedKeys.filter((k) => k === '__full_sync__' || !isReservedInternalKey(k));
  if (publicChanged.length > 0) {
    bumpStoreVersion(publicChanged, extraRids);
    emitStoreChanges(publicChanged);
  }
}

export async function readAll(includeReserved = false): Promise<Record<string, unknown>> {
  return activeAdapter.readAll(includeReserved);
}

export async function readPrefixFromStore<T = Record<string, unknown>>(
  prefix: string,
  options?: { force?: boolean }
): Promise<StoreReadPrefixResult<T>> {
  return activeAdapter.readPrefix<T>(prefix, options);
}

export async function createOrderTransaction(
  input: OrderTransactionInput
): Promise<OrderTransactionResult> {
  return activeAdapter.createOrderTransaction(input);
}

export async function upsertRecordInStore<T = Record<string, unknown>>(
  key: string,
  value: T
): Promise<StoreMutationResult> {
  return activeAdapter.upsertRecord(key, value);
}

export async function deleteRecordPhysicallyFromStore(key: string): Promise<StoreDeleteResult> {
  return activeAdapter.deleteRecord(key);
}

export async function getInternalStoreItem<T = unknown>(
  key: string,
  options?: { force?: boolean; ttlMs?: number }
): Promise<T | null> {
  return activeAdapter.getInternalItem<T>(key, options);
}

export async function setInternalStoreItem(key: string, value: unknown): Promise<void> {
  return activeAdapter.setInternalItem(key, value);
}

export async function deleteInternalStoreItem(key: string): Promise<void> {
  return activeAdapter.deleteInternalItem(key);
}

export async function upsertInternalKvSilent(key: string, value: unknown): Promise<void> {
  if (!isSafeStoreKey(key)) return;
  ensureInitialized();
  memoryStore[key] = value;
  markStoreMutated();
  if (activeAdapter.setInternalItemSilent) {
    await activeAdapter.setInternalItemSilent(key, value);
  }
}

export function commitCoreEntriesToCache(entries: Record<string, unknown>): void {
  ensureInitialized();
  const changedKeys: string[] = [];
  for (const [k, v] of Object.entries(entries)) {
    if (!isSafeStoreKey(k)) continue;
    memoryStore[k] = v;
    changedKeys.push(k);
  }
  if (changedKeys.length > 0) {
    markStoreMutated();
    bumpStoreVersion(changedKeys);
    emitStoreChanges(changedKeys);
  }
}

export async function applyChanges(
  diff: StoreDiffPayload,
  allowReserved = false
): Promise<{ persisted: boolean }> {
  return activeAdapter.applyChanges(diff, allowReserved);
}

export async function recordChangeLog(entry: ChangeLogEntry): Promise<{ ok: boolean; error?: string }> {
  return activeAdapter.recordChangeLog(entry);
}

export async function checkDbHealth(): Promise<DbHealthStatus> {
  return activeAdapter.checkHealth();
}
