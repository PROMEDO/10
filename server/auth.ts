/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  deleteInternalStoreItem,
  getInternalStoreItem,
  readPrefixFromStore,
  setInternalStoreItem,
} from './db/store.ts';
import { normalizePhoneKeys } from './telegram-otp.ts';

export const AUTH_COOKIE_NAME = 'mp_sid';
export const CSRF_COOKIE_NAME = 'mp_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const BASE_DOMAIN = 'menuplus.io';

export type HierarchicalStaffPermissions = {
  canViewHome: boolean;
  canManageRestaurants: boolean;
  canCreatePartner: boolean;
  canEditPartnerPlan: boolean;
  canSuspendPartner: boolean;
  canEditPartnerProfile: boolean;
  canEditPartnerLinks: boolean;
  canImpersonatePartner: boolean;
  canDeletePartner: boolean;
  canUseNotes: boolean;
  canViewReports: boolean;
  canManagePlans: boolean;
  canManageStaff: boolean;
  canManageSettings: boolean;
  canEditHomePage: boolean;
  canEditTabLabels: boolean;
  canReorderTabs: boolean;
  canManageThemeMode: boolean;
  canManageSubdomains: boolean;
  canRunMaintenance: boolean;
  canManageFinance: boolean;
};

export interface ServerAuthSession {
  sid: string;
  role: 'owner' | 'staff' | 'partner';
  admin: boolean;
  accountId?: string;
  staffId?: string;
  rid?: string;
  personalRid?: string;
  name?: string;
  email?: string;
  phone?: string;
  roleTitle?: string;
  permissions?: Partial<HierarchicalStaffPermissions>;
  impersonating?: boolean;
  menuLoggedOut?: boolean;
  createdAt: number;
  expiresAt: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authSession?: ServerAuthSession | null;
      authPermissions?: HierarchicalStaffPermissions;
    }
  }
}

let cachedAuthSecret = '';
export async function initAuthSecret(): Promise<string> {
  const fromEnv = String(process.env.SESSION_SECRET || '').trim();
  if (fromEnv) {
    cachedAuthSecret = fromEnv;
    return cachedAuthSecret;
  }
  try {
    const stored = await getInternalStoreItem<{ secret?: string }>('internal_secrets/session_hmac');
    if (stored?.secret && stored.secret.length >= 32) {
      cachedAuthSecret = stored.secret;
      return cachedAuthSecret;
    }
    const generated = cachedAuthSecret || crypto.randomBytes(32).toString('hex');
    cachedAuthSecret = generated;
    await setInternalStoreItem('internal_secrets/session_hmac', {
      secret: generated,
      createdAt: Date.now(),
    });
    if (process.env.NODE_ENV === 'production') {
      console.warn('[Auth] SESSION_SECRET env var is not set; using persisted internal HMAC secret.');
    }
    return cachedAuthSecret;
  } catch {
    return getAuthSecret();
  }
}

export function getAuthSecret(): string {
  if (cachedAuthSecret) return cachedAuthSecret;
  const fromEnv = String(process.env.SESSION_SECRET || '').trim();
  if (fromEnv) {
    cachedAuthSecret = fromEnv;
    return cachedAuthSecret;
  }
  cachedAuthSecret = crypto.randomBytes(32).toString('hex');
  return cachedAuthSecret;
}

function getLegacyPasswordSalt(): string {
  return String(process.env.LEGACY_PASSWORD_SALT || '').trim();
}

export function hashLegacySha256(identifier: string, pw: string): string {
  const legacySalt = getLegacyPasswordSalt();
  if (!legacySalt) return '';
  const raw = `${identifier.trim().toLowerCase()}::${pw.trim().toLowerCase()}::${legacySalt}`;
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password.trim(), salt, 64).toString('hex');
  return `$scrypt$${salt}$${derived}`;
}

export function safeTimingEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function verifyStoredCredentialWithStatus(
  storedHash: string | undefined | null,
  candidateIdentifiers: Array<string | undefined | null>,
  plainPassword: string,
  allowPlainFallback = false
): { ok: boolean; needsRehash: boolean } {
  const stored = String(storedHash || '').trim();
  const pw = String(plainPassword || '').trim();
  if (!stored || !pw) return { ok: false, needsRehash: false };

  if (stored.startsWith('$scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 4) return { ok: false, needsRehash: false };
    const [, , salt, expectedHex] = parts;
    if (!salt || !expectedHex) return { ok: false, needsRehash: false };
    try {
      const derivedExact = crypto.scryptSync(pw, salt, 64).toString('hex');
      if (safeTimingEqual(derivedExact, expectedHex)) {
        return { ok: true, needsRehash: false };
      }
      const derivedLower = crypto.scryptSync(pw.toLowerCase(), salt, 64).toString('hex');
      if (safeTimingEqual(derivedLower, expectedHex)) {
        return { ok: true, needsRehash: true };
      }
      return { ok: false, needsRehash: false };
    } catch {
      return { ok: false, needsRehash: false };
    }
  }

  if (getLegacyPasswordSalt()) {
    for (const cand of candidateIdentifiers) {
      const idStr = String(cand || '').trim();
      if (!idStr) continue;
      const hLower = hashLegacySha256(idStr, pw.toLowerCase());
      if (hLower && safeTimingEqual(hLower, stored)) return { ok: true, needsRehash: true };
      const hExact = hashLegacySha256(idStr, pw);
      if (hExact && safeTimingEqual(hExact, stored)) return { ok: true, needsRehash: true };
    }
  }

  if (allowPlainFallback && safeTimingEqual(stored, pw)) {
    return { ok: true, needsRehash: true };
  }

  return { ok: false, needsRehash: false };
}

export function verifyStoredCredential(
  storedHash: string | undefined | null,
  candidateIdentifiers: Array<string | undefined | null>,
  plainPassword: string,
  allowPlainFallback = false
): boolean {
  return verifyStoredCredentialWithStatus(storedHash, candidateIdentifiers, plainPassword, allowPlainFallback).ok;
}

export function signSid(sid: string): string {
  const sig = crypto
    .createHmac('sha256', getAuthSecret())
    .update(sid)
    .digest('base64url');
  return `${sid}.${sig}`;
}

export function verifySignedSid(cookieVal: string): string | null {
  const val = String(cookieVal || '').trim();
  if (!val) return null;
  const dotIdx = val.indexOf('.');
  if (dotIdx <= 0) {
    return null;
  }
  const sid = val.slice(0, dotIdx);
  const sig = val.slice(dotIdx + 1);
  if (!/^[a-zA-Z0-9_-]{12,96}$/.test(sid) || !sig) return null;
  const expected = crypto
    .createHmac('sha256', getAuthSecret())
    .update(sid)
    .digest('base64url');
  return safeTimingEqual(sig, expected) ? sid : null;
}

export function parseRequestCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

const APP_URL_HOSTNAME = (() => {
  try {
    const raw = String(process.env.APP_URL || '').trim();
    if (!raw || raw === 'MY_APP_URL') return '';
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return '';
  }
})();

const APP_URL_IS_HTTPS = String(process.env.APP_URL || '').trim().toLowerCase().startsWith('https://');

export function extractEffectiveHostname(req: Request): string {
  const fwdHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .split(':')[0]
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (fwdHost) return fwdHost;
  const host = String(req.headers.host || '')
    .split(':')[0]
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (host && host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
    return host;
  }
  return APP_URL_HOSTNAME || host;
}

export function isAiStudioPreviewRequest(req: Request): boolean {
  const reqHost = String(req.headers.host || '').split(':')[0].replace(/^\[|\]$/g, '').toLowerCase();
  const fwdHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .split(':')[0]
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (reqHost === BASE_DOMAIN || reqHost.endsWith(`.${BASE_DOMAIN}`)) {
    return false;
  }
  if (fwdHost === BASE_DOMAIN || fwdHost.endsWith(`.${BASE_DOMAIN}`)) {
    return false;
  }
  return (
    reqHost.endsWith('.run.app') ||
    fwdHost.endsWith('.run.app') ||
    APP_URL_HOSTNAME.endsWith('.run.app')
  );
}

function buildCookieDomainAttr(req: Request): string {
  const reqHost = extractEffectiveHostname(req);
  if (reqHost === BASE_DOMAIN || reqHost.endsWith(`.${BASE_DOMAIN}`)) {
    return `Domain=.${BASE_DOMAIN}`;
  }
  return '';
}

function isRequestHttps(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (req.secure || fwdProto === 'https') return true;
  if (isAiStudioPreviewRequest(req) && APP_URL_IS_HTTPS) return true;
  return false;
}

export function setAuthCookie(res: Response, req: Request, sid: string | null): void {
  const isHttps = isRequestHttps(req);
  const isAiStudioIframe = isAiStudioPreviewRequest(req);
  const signed = sid ? signSid(sid) : '';
  const domainAttr = buildCookieDomainAttr(req);
  const parts = [
    `${AUTH_COOKIE_NAME}=${signed ? encodeURIComponent(signed) : ''}`,
    'Path=/',
    'HttpOnly',
    isHttps && isAiStudioIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (domainAttr) parts.push(domainAttr);
  if (isHttps) parts.push('Secure');
  if (isHttps && isAiStudioIframe) parts.push('Partitioned');
  if (sid) {
    parts.push(`Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  } else {
    parts.push('Max-Age=0');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function ensureCsrfCookie(req: Request, res: Response): string {
  const locals = (res.locals || (res.locals = {})) as Record<string, unknown>;
  if (typeof locals.__mpCsrfToken === 'string' && locals.__mpCsrfToken) {
    return locals.__mpCsrfToken;
  }
  const cookies = parseRequestCookies(req.headers.cookie);
  const existing = String(cookies[CSRF_COOKIE_NAME] || '').trim();
  if (/^[a-zA-Z0-9_-]{24,96}$/.test(existing)) {
    locals.__mpCsrfToken = existing;
    return existing;
  }
  const token = crypto.randomBytes(24).toString('base64url');
  locals.__mpCsrfToken = token;
  const isHttps = isRequestHttps(req);
  const isAiStudioIframe = isAiStudioPreviewRequest(req);
  const domainAttr = buildCookieDomainAttr(req);
  const parts = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    isHttps && isAiStudioIframe ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (domainAttr) parts.push(domainAttr);
  if (isHttps) parts.push('Secure');
  if (isHttps && isAiStudioIframe) parts.push('Partitioned');
  res.append('Set-Cookie', parts.join('; '));
  return token;
}

export function verifyCsrfHeaderAgainstCookie(req: Request): boolean {
  const cookies = parseRequestCookies(req.headers.cookie);
  const cookieToken = String(cookies[CSRF_COOKIE_NAME] || '').trim();
  const headerToken = String(req.headers[CSRF_HEADER_NAME] || '').trim();
  if (!cookieToken || !headerToken) return false;
  if (!/^[a-zA-Z0-9_-]{24,96}$/.test(cookieToken)) return false;
  return safeTimingEqual(cookieToken, headerToken);
}

export function extractRequestSid(req: Request): string | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const sidFromBearer = verifySignedSid(token);
    if (sidFromBearer) return sidFromBearer;
  }
  const headerToken = String(req.headers['x-session-token'] || '').trim();
  if (headerToken) {
    const sidFromHeader = verifySignedSid(headerToken);
    if (sidFromHeader) return sidFromHeader;
  }
  const cookies = parseRequestCookies(req.headers.cookie);
  const rawCookie = cookies[AUTH_COOKIE_NAME] || '';
  return verifySignedSid(rawCookie);
}

export const FULL_OWNER_PERMISSIONS: HierarchicalStaffPermissions = {
  canViewHome: true,
  canManageRestaurants: true,
  canCreatePartner: true,
  canEditPartnerPlan: true,
  canSuspendPartner: true,
  canEditPartnerProfile: true,
  canEditPartnerLinks: true,
  canImpersonatePartner: true,
  canDeletePartner: true,
  canUseNotes: true,
  canViewReports: true,
  canManagePlans: true,
  canManageStaff: true,
  canManageSettings: true,
  canEditHomePage: true,
  canEditTabLabels: true,
  canReorderTabs: true,
  canManageThemeMode: true,
  canManageSubdomains: true,
  canRunMaintenance: true,
  canManageFinance: true,
};

export function normalizeHierarchicalPermissions(raw: unknown): HierarchicalStaffPermissions {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const canManageRestaurants = Boolean(src.canManageRestaurants || src.canManageUsers);
  const canManageSettings =
    src.canManageSettings !== undefined
      ? Boolean(src.canManageSettings)
      : Boolean(src.canManagePlans);

  return {
    canViewHome: src.canViewHome !== undefined ? Boolean(src.canViewHome) : true,
    canManageRestaurants,
    canCreatePartner: src.canCreatePartner !== undefined ? Boolean(src.canCreatePartner) : canManageRestaurants,
    canEditPartnerPlan: Boolean(src.canEditPartnerPlan || src.canExtendSubscription),
    canSuspendPartner: src.canSuspendPartner !== undefined ? Boolean(src.canSuspendPartner) : canManageRestaurants,
    canEditPartnerProfile: src.canEditPartnerProfile !== undefined ? Boolean(src.canEditPartnerProfile) : canManageRestaurants,
    canEditPartnerLinks: src.canEditPartnerLinks !== undefined ? Boolean(src.canEditPartnerLinks) : canManageRestaurants,
    canImpersonatePartner: Boolean(src.canImpersonatePartner),
    canDeletePartner: Boolean(src.canDeletePartner),
    canUseNotes: src.canUseNotes === undefined ? true : Boolean(src.canUseNotes),
    canViewReports: src.canViewReports === undefined ? true : Boolean(src.canViewReports),
    canManagePlans: Boolean(src.canManagePlans),
    canManageStaff: Boolean(src.canManageStaff),
    canManageSettings,
    canEditHomePage: src.canEditHomePage !== undefined ? Boolean(src.canEditHomePage) : canManageSettings,
    canEditTabLabels: src.canEditTabLabels !== undefined ? Boolean(src.canEditTabLabels) : canManageSettings,
    canReorderTabs: src.canReorderTabs !== undefined ? Boolean(src.canReorderTabs) : canManageSettings,
    canManageThemeMode: src.canManageThemeMode !== undefined ? Boolean(src.canManageThemeMode) : canManageSettings,
    canManageSubdomains: src.canManageSubdomains !== undefined ? Boolean(src.canManageSubdomains) : canManageSettings,
    canRunMaintenance: src.canRunMaintenance !== undefined ? Boolean(src.canRunMaintenance) : canManageSettings,
    canManageFinance: Boolean(src.canManageFinance),
  };
}

export async function createServerAuthSession(
  req: Request,
  res: Response,
  payload: Omit<ServerAuthSession, 'sid' | 'createdAt' | 'expiresAt'>
): Promise<ServerAuthSession> {
  const sid = `mp_s_${crypto.randomBytes(18).toString('hex')}`;
  const now = Date.now();
  const full: ServerAuthSession = {
    ...payload,
    sid,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  await setInternalStoreItem(`user_sessions/${sid}`, {
    session: full,
    updatedAt: now,
    expiresAt: full.expiresAt,
  });
  setAuthCookie(res, req, sid);
  req.authSession = full;
  return full;
}

export async function updateServerAuthSession(
  sid: string,
  nextSession: ServerAuthSession
): Promise<void> {
  const now = Date.now();
  await setInternalStoreItem(`user_sessions/${sid}`, {
    session: nextSession,
    updatedAt: now,
    expiresAt: nextSession.expiresAt || now + SESSION_TTL_MS,
  });
}

export async function destroyServerAuthSession(req: Request, res: Response): Promise<void> {
  const sidFromAuth = extractRequestSid(req);
  const cookies = parseRequestCookies(req.headers.cookie);
  const sidFromCookie = verifySignedSid(cookies[AUTH_COOKIE_NAME] || '');
  const sidsToDestroy = Array.from(new Set([sidFromAuth, sidFromCookie].filter((x): x is string => Boolean(x))));
  for (const sid of sidsToDestroy) {
    await deleteInternalStoreItem(`user_sessions/${sid}`).catch(() => {});
  }
  setAuthCookie(res, req, null);
  req.authSession = null;
}

export async function clearAuthSessionsByTarget(
  targetRid?: string,
  targetAccountId?: string
): Promise<void> {
  try {
    const res = await readPrefixFromStore<{ session?: ServerAuthSession }>('user_sessions/');
    for (const item of res.items) {
      const ses = item.session;
      if (!ses) continue;
      if (
        (targetRid && ses.rid === targetRid) ||
        (targetAccountId && ses.accountId === targetAccountId)
      ) {
        await deleteInternalStoreItem(`user_sessions/${item.id}`).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup error
  }
}

export function sanitizeAuthSessionForClient(ses: ServerAuthSession | null) {
  if (!ses) return null;
  return {
    admin: Boolean(ses.admin),
    role: ses.role,
    accountId: ses.accountId,
    staffId: ses.staffId,
    rid: ses.rid,
    personalRid: ses.personalRid,
    name: ses.name,
    email: ses.email,
    phone: ses.phone,
    roleTitle: ses.roleTitle,
    permissions: ses.permissions,
    impersonating: ses.impersonating,
    menuLoggedOut: ses.menuLoggedOut ? true : undefined,
  };
}

function shouldSkipAuthLookup(req: Request): boolean {
  const p = req.path;
  if (
    p.startsWith('/assets/') ||
    p.startsWith('/uploads/') ||
    p.startsWith('/api/media/file/') ||
    p.startsWith('/api/fonts/file/') ||
    p.startsWith('/api/public/') ||
    p.startsWith('/api/pwa/') ||
    p === '/api/health' ||
    p === '/api/analytics/visit' ||
    p === '/favicon.ico' ||
    p === '/robots.txt' ||
    p === '/sitemap.xml' ||
    p === '/manifest.webmanifest' ||
    p === '/sw.js' ||
    p.startsWith('/pwa-')
  ) {
    return true;
  }
  if ((p === '/api/realtime/version' || p === '/api/realtime/events') && req.query.scope === 'menu') {
    return true;
  }
  return false;
}

export async function attachAuthSession(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (shouldSkipAuthLookup(req)) {
      req.authSession = null;
      return next();
    }

    const sid = extractRequestSid(req);

    if (!sid) {
      req.authSession = null;
      return next();
    }

    const record = await getInternalStoreItem<{
      session?: ServerAuthSession;
      expiresAt?: number;
    }>(`user_sessions/${sid}`);

    if (!record || !record.session || (record.expiresAt && Date.now() > record.expiresAt)) {
      if (record) {
        void deleteInternalStoreItem(`user_sessions/${sid}`);
      }
      req.authSession = null;
      return next();
    }

    const ses = record.session;

    // Live suspension/permission enforcement for staff & partner accounts
    if (ses.role === 'staff' && ses.staffId) {
      const staffRec = await getInternalStoreItem<{
        active?: boolean;
        permissions?: Record<string, unknown>;
        name?: string;
        roleTitle?: string;
        phone?: string;
        email?: string;
      }>(`staff/${ses.staffId}`, { ttlMs: 300_000 });
      if (!staffRec || staffRec.active === false) {
        void deleteInternalStoreItem(`user_sessions/${sid}`);
        req.authSession = null;
        return next();
      }
      const perms = normalizeHierarchicalPermissions(staffRec.permissions);
      ses.permissions = perms;
      ses.name = staffRec.name || ses.name;
      ses.roleTitle = staffRec.roleTitle || ses.roleTitle;
      req.authPermissions = perms;
    } else if (ses.role === 'owner' || (ses.admin && !ses.staffId)) {
      let accRecord: {
        active?: boolean;
        rid?: string;
        phone?: string;
        ph?: string;
        roleTitle?: string;
      } | null = null;
      if (ses.accountId) {
        accRecord = await getInternalStoreItem<{
          active?: boolean;
          rid?: string;
          phone?: string;
          ph?: string;
          roleTitle?: string;
        }>(`accounts/${ses.accountId}`, { ttlMs: 300_000 });
        if (
          !accRecord &&
          ses.accountId !== 'acc_admin_owner' &&
          matchesPhoneCandidates(ses.phone || ses.email, '07711448594')
        ) {
          accRecord = await getInternalStoreItem<{
            active?: boolean;
            rid?: string;
            phone?: string;
            ph?: string;
            roleTitle?: string;
          }>('accounts/acc_admin_owner', { ttlMs: 300_000 });
          if (accRecord) {
            ses.accountId = 'acc_admin_owner';
            void setInternalStoreItem(`user_sessions/${sid}`, {
              session: ses,
              expiresAt: record.expiresAt || ses.expiresAt,
            });
          }
        }
        if (!accRecord || accRecord.active === false) {
          void deleteInternalStoreItem(`user_sessions/${sid}`);
          req.authSession = null;
          return next();
        }
      }
      if (
        matchesPhoneCandidates(ses.phone || accRecord?.phone || accRecord?.ph, '07711448594') &&
        !ses.impersonating
      ) {
        ses.rid = undefined;
        ses.personalRid = undefined;
      }
      ses.permissions = FULL_OWNER_PERMISSIONS;
      req.authPermissions = FULL_OWNER_PERMISSIONS;
    } else if (ses.role === 'partner') {
      const [acc, rest] = await Promise.all([
        ses.accountId
          ? getInternalStoreItem<{
              active?: boolean;
              rid?: string;
              admin?: boolean;
              r?: string;
              role?: string;
              roleTitle?: string;
              phone?: string;
              ph?: string;
            }>(`accounts/${ses.accountId}`, { ttlMs: 300_000 })
          : Promise.resolve(null),
        ses.rid && ses.rid !== 'demo'
          ? getInternalStoreItem<{ a?: number }>(`restaurants/${ses.rid}`, { ttlMs: 300_000 })
          : Promise.resolve(null),
      ]);
      if (ses.accountId && (!acc || acc.active === false)) {
        void deleteInternalStoreItem(`user_sessions/${sid}`);
        req.authSession = null;
        return next();
      }
      const isPrimaryOwner = matchesPhoneCandidates(ses.phone || acc?.phone || acc?.ph, '07711448594');
      const isCapBurgerAdmin =
        ses.accountId === 'acc_menu_demo' ||
        matchesPhoneCandidates(ses.phone || acc?.phone || acc?.ph, '07724799679');
      const isPromotedOwner = Boolean(
        acc?.admin === true ||
          String(acc?.r || '').trim().toLowerCase() === 'admin' ||
          String(acc?.role || '').trim().toLowerCase() === 'owner' ||
          isPrimaryOwner ||
          isCapBurgerAdmin
      );
      if (isPromotedOwner) {
        ses.role = 'owner';
        ses.admin = true;
        ses.roleTitle = String(
          acc?.roleTitle || (isCapBurgerAdmin ? 'مدير المنصة - كاب برجر' : 'مالك المنصة والمدير العام')
        );
        if (isPrimaryOwner && !ses.impersonating) {
          ses.rid = undefined;
          ses.personalRid = undefined;
        } else if (isCapBurgerAdmin && !ses.personalRid) {
          ses.personalRid = 'demo';
          if (!ses.rid) ses.rid = 'demo';
        }
        ses.permissions = FULL_OWNER_PERMISSIONS;
        req.authPermissions = FULL_OWNER_PERMISSIONS;
        void setInternalStoreItem(`user_sessions/${sid}`, {
          session: ses,
          expiresAt: record.expiresAt || ses.expiresAt,
        });
      } else if (ses.rid && ses.rid !== 'demo' && rest && rest.a === 0) {
        void deleteInternalStoreItem(`user_sessions/${sid}`);
        req.authSession = null;
        return next();
      }
    }

    req.authSession = { ...ses, sid };
    return next();
  } catch {
    req.authSession = null;
    return next();
  }
}

export function requireAdminOrStaff(permKey?: keyof HierarchicalStaffPermissions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ses = req.authSession;
    if (!ses || !ses.admin) {
      return res.status(401).json({
        success: false,
        error: 'يتطلب تسجيل الدخول بصلاحية إدارة المنصة',
      });
    }
    const perms = ses.role === 'owner' || !ses.staffId
      ? FULL_OWNER_PERMISSIONS
      : req.authPermissions || normalizeHierarchicalPermissions(ses.permissions);

    if (permKey && !perms[permKey]) {
      return res.status(403).json({
        success: false,
        error: 'ليست لديك الصلاحية اللازمة لتنفيذ هذا الإجراء',
      });
    }
    return next();
  };
}

export function matchesPhoneCandidates(a: string | undefined | null, b: string | undefined | null): boolean {
  const s1 = String(a || '').trim();
  const s2 = String(b || '').trim();
  if (!s1 || !s2) return false;
  if (s1.toLowerCase() === s2.toLowerCase()) return true;
  if (s1.includes('@') || s2.includes('@')) return false;
  const k1 = new Set(normalizePhoneKeys(s1));
  const k2 = normalizePhoneKeys(s2);
  return k2.some((k) => k1.has(k));
}
