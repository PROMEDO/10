/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import {
  buildAutoAuditDescription,
  bumpAndEmitCacheChanges,
  deleteCacheEntrySilent,
  formatStoreError,
  getCacheEntry,
  getMemoryStoreSnapshot,
  getStorePrefixEntries,
  hydrateMemoryStore,
  isPlainObject,
  isReservedInternalKey,
  isSafeStoreKey,
  isStaffAccountRow,
  normalizeRecordForCollection,
  putCacheEntrySilent,
  resolveCoreCollectionForKey,
  setDatabaseAdapter,
  syncPrefixToCache,
} from './store.ts';
import {
  CORE_COLLECTIONS,
  type ChangeLogEntry,
  type CoreCollection,
  type DatabaseAdapter,
  type DbHealthStatus,
  type OrderTransactionInput,
  type OrderTransactionResult,
  type StoreDeleteResult,
  type StoreDiffPayload,
  type StoreMutationResult,
  type StoreReadPrefixResult,
} from './types.ts';

interface MysqlResolvedConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  connectionLimit: number;
  ssl?: { rejectUnauthorized: boolean };
}

interface ColumnMeta {
  name: string;
  dataType: string;
  columnType: string;
  maxLength: number | null;
  nullable: boolean;
  isPrimary: boolean;
  isAutoIncrement: boolean;
  hasDefault: boolean;
  isJsonChecked: boolean;
}

interface TableSchemaMeta {
  tableName: string;
  columns: Map<string, ColumnMeta>;
  columnOrder: string[];
  pkCol: string | null;
  jsonCol: string | null;
}

type SqlExecutor = Pool | PoolConnection;

export const ALLOWED_ADMIN_DB_TABLES = [
  'restaurants',
  'accounts',
  'menu_categories',
  'menu_items',
  'orders',
  'change_logs',
  'telegram_links',
  'app_kv',
] as const;

export type AdminDbTableName = (typeof ALLOWED_ADMIN_DB_TABLES)[number];

export interface MysqlErrorEvent {
  at: number;
  context: string;
  message: string;
}

const MAX_RECENT_ERRORS = 35;
const recentMysqlErrors: MysqlErrorEvent[] = [];
const recentQueryTimestamps: number[] = [];
let totalMysqlQueries = 0;
let failedMysqlQueries = 0;
let slowMysqlQueries = 0;
let totalMysqlQueryMs = 0;

export function recordMysqlErrorEvent(context: string, err: unknown): void {
  const message = formatDetailedMysqlError(err);
  recentMysqlErrors.unshift({
    at: Date.now(),
    context: context.slice(0, 80),
    message: message.slice(0, 600),
  });
  if (recentMysqlErrors.length > MAX_RECENT_ERRORS) {
    recentMysqlErrors.length = MAX_RECENT_ERRORS;
  }
}

export function getRecentMysqlErrors(): MysqlErrorEvent[] {
  return [...recentMysqlErrors];
}

function recordQueryMetric(durationMs: number, failed: boolean): void {
  const now = Date.now();
  totalMysqlQueries += 1;
  if (failed) failedMysqlQueries += 1;
  if (durationMs >= 250) slowMysqlQueries += 1;
  totalMysqlQueryMs += Math.max(0, durationMs);
  recentQueryTimestamps.push(now);
  const cutoff = now - 60_000;
  while (recentQueryTimestamps.length > 0 && recentQueryTimestamps[0] < cutoff) {
    recentQueryTimestamps.shift();
  }
}

function instrumentMysqlPool(pool: Pool): Pool {
  const origQuery = pool.query.bind(pool) as (...args: any[]) => Promise<any>;
  (pool as any).query = async (...args: any[]) => {
    const start = Date.now();
    try {
      const res = await origQuery(...args);
      recordQueryMetric(Date.now() - start, false);
      return res;
    } catch (err) {
      recordQueryMetric(Date.now() - start, true);
      recordMysqlErrorEvent('pool.query', err);
      throw err;
    }
  };
  return pool;
}

const SAFE_IDENT_RE = /^[a-zA-Z0-9_]+$/;
const JSON_PAYLOAD_COL_CANDIDATES = ['data', 'payload', 'json_data', 'doc', 'meta', 'settings_json', 'value', 'v'];
const TRANSIENT_MYSQL_CODES = new Set([
  'PROTOCOL_CONNECTION_LOST',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  'ER_LOCK_DEADLOCK',
  'ER_LOCK_WAIT_TIMEOUT',
]);

const COLLECTION_PREFIX: Record<CoreCollection, string> = {
  restaurants: 'restaurants/',
  accounts: 'accounts/',
  menu_categories: 'cats/',
  menu_items: 'items/',
  orders: 'orders/',
  telegram_links: 'telegram_users_db/',
  change_logs: 'logs/',
};

function qIdent(ident: string): string {
  if (!SAFE_IDENT_RE.test(ident)) {
    throw new Error(`Unsafe SQL identifier: ${ident}`);
  }
  return `\`${ident}\``;
}

function parseBoolEnv(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toLowerCase();
  if (!norm) return undefined;
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'require' || norm === 'required') return true;
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'disable' || norm === 'disabled') return false;
  return undefined;
}

function stripWrappingQuotes(val: string): string {
  const s = val.trim();
  if (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function formatDetailedMysqlError(err: unknown): string {
  if (!err) return 'Unknown MySQL error';
  if (typeof err === 'object') {
    const e = err as {
      code?: unknown;
      errno?: unknown;
      sqlState?: unknown;
      sqlMessage?: unknown;
      message?: unknown;
    };
    const parts: string[] = [];
    if (e.code) parts.push(`code=${String(e.code)}`);
    if (e.errno !== undefined) parts.push(`errno=${String(e.errno)}`);
    if (e.sqlState) parts.push(`sqlState=${String(e.sqlState)}`);
    const detail = String(e.sqlMessage || e.message || '').trim();
    if (parts.length > 0 && detail) return `[${parts.join(' ')}] ${detail}`;
    if (detail) return detail;
  }
  return formatStoreError(err);
}

export interface MysqlEnvDiagnostics {
  configured: boolean;
  config: MysqlResolvedConfig | null;
  missingVars: string[];
  source: 'db_vars' | 'url' | 'mixed' | 'none';
  preview: {
    host: string;
    port: number;
    database: string;
    user: string;
    passwordLength: number;
  };
}

function readCleanEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  return stripWrappingQuotes(String(raw));
}

export function inspectMysqlEnvConfig(): MysqlEnvDiagnostics {
  // Prefer Hostinger / standard DB_* variables directly without string-parsing bugs
  const primaryHost = readCleanEnv('DB_HOST');
  const primaryPort = readCleanEnv('DB_PORT');
  const primaryDatabase = readCleanEnv('DB_NAME');
  const primaryUser = readCleanEnv('DB_USER');
  const primaryPassword = readCleanEnv('DB_PASSWORD');

  let host = primaryHost || readCleanEnv('MYSQL_HOST') || '';
  let portStr = primaryPort || readCleanEnv('MYSQL_PORT') || '';
  let database = primaryDatabase || readCleanEnv('MYSQL_DATABASE') || '';
  let user = primaryUser || readCleanEnv('MYSQL_USER') || '';
  let password =
    primaryPassword !== undefined
      ? primaryPassword
      : readCleanEnv('MYSQL_PASSWORD') ?? '';
  let sslFromUrl: boolean | undefined;

  const hasAllPrimaryDbVars = Boolean(primaryHost && primaryDatabase && primaryUser);
  const hasExplicitVars = Boolean(host || database || user || portStr || password);
  const urlRaw = hasAllPrimaryDbVars
    ? ''
    : readCleanEnv('DATABASE_URL') || readCleanEnv('MYSQL_URL') || '';
  let usedUrl = false;

  if (urlRaw) {
    try {
      const parsed = new URL(urlRaw);
      if (parsed.protocol.startsWith('mysql')) {
        usedUrl = true;
        if (!host) host = parsed.hostname;
        if (!portStr && parsed.port) portStr = parsed.port;
        if (!database && parsed.pathname && parsed.pathname.length > 1) {
          database = decodeURIComponent(parsed.pathname.slice(1));
        }
        if (!user && parsed.username) user = decodeURIComponent(parsed.username);
        if (!password && parsed.password) password = decodeURIComponent(parsed.password);
        const sslParam = parsed.searchParams.get('ssl-mode') || parsed.searchParams.get('ssl');
        if (sslParam) {
          sslFromUrl = parseBoolEnv(sslParam);
        }
      }
    } catch {
      console.warn('[MySQL] DATABASE_URL / MYSQL_URL is malformed; falling back to DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD.');
    }
  }

  const missingVars: string[] = [];
  if (!host) missingVars.push('DB_HOST');
  if (!database) missingVars.push('DB_NAME');
  if (!user) missingVars.push('DB_USER');

  const source: MysqlEnvDiagnostics['source'] =
    usedUrl && hasExplicitVars ? 'mixed' : usedUrl ? 'url' : hasExplicitVars ? 'db_vars' : 'none';

  const parsedPort = Number(portStr || 3306);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? Math.floor(parsedPort) : 3306;

  const preview = {
    host,
    port,
    database,
    user,
    passwordLength: password.length,
  };

  if (missingVars.length > 0) {
    return {
      configured: hasExplicitVars || Boolean(urlRaw),
      config: null,
      missingVars,
      source,
      preview,
    };
  }

  const rawPoolSize = Number(readCleanEnv('DB_POOL_SIZE') || '10');
  const connectionLimit = Number.isFinite(rawPoolSize) ? Math.max(2, Math.min(50, Math.floor(rawPoolSize))) : 10;

  const sslEnabled = parseBoolEnv(readCleanEnv('DB_SSL')) ?? sslFromUrl ?? false;
  const rejectUnauthorized = parseBoolEnv(readCleanEnv('DB_SSL_REJECT_UNAUTHORIZED')) ?? false;

  return {
    configured: true,
    missingVars: [],
    source,
    preview,
    config: {
      host,
      port,
      database,
      user,
      password,
      connectionLimit,
      ...(sslEnabled ? { ssl: { rejectUnauthorized } } : {}),
    },
  };
}

export function resolveMysqlConfigFromEnv(): MysqlResolvedConfig | null {
  return inspectMysqlEnvConfig().config;
}

function isTransientMysqlError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  return TRANSIENT_MYSQL_CODES.has(code);
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 2): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i + 1 >= attempts || !isTransientMysqlError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 120 * (i + 1)));
    }
  }
  throw lastErr;
}

function formatMysqlDatetime(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  let d: Date;
  if (val instanceof Date) {
    d = val;
  } else if (typeof val === 'number' && Number.isFinite(val)) {
    d = new Date(val > 1e12 ? val : val > 1e9 ? val * 1000 : val);
  } else {
    const num = Number(val);
    if (Number.isFinite(num) && String(val).trim() !== '') {
      d = new Date(num > 1e12 ? num : num > 1e9 ? num * 1000 : num);
    } else {
      d = new Date(String(val));
    }
  }
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function formatMysqlDate(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = formatMysqlDatetime(val);
  return dt ? dt.slice(0, 10) : null;
}

function parseJsonSafe(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function isLikelyArrayJsonColumn(colName: string): boolean {
  const lc = colName.toLowerCase();
  return (
    lc.includes('items') ||
    lc.includes('cart') ||
    lc.includes('products') ||
    lc.includes('zones') ||
    lc.includes('options') ||
    lc.includes('variants') ||
    lc.includes('rids') ||
    lc === 'permissions' ||
    lc.startsWith('permissions_')
  );
}

function coerceValueForColumn(val: unknown, col: ColumnMeta): unknown {
  const dt = col.dataType.toLowerCase();
  const isJsonCol = dt === 'json' || col.isJsonChecked;
  const emptyJsonFallback = isLikelyArrayJsonColumn(col.name) ? '[]' : '{}';

  if (val === undefined || val === null) {
    if (col.nullable) return null;
    if (dt.includes('int') || dt === 'decimal' || dt === 'float' || dt === 'double' || dt === 'numeric' || dt === 'boolean' || dt === 'bit') {
      return 0;
    }
    if (dt === 'datetime' || dt === 'timestamp') return formatMysqlDatetime(Date.now());
    if (dt === 'date') return formatMysqlDate(Date.now());
    if (isJsonCol) return emptyJsonFallback;
    return '';
  }

  if (isJsonCol) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return emptyJsonFallback;
      try {
        JSON.parse(trimmed);
        return trimmed;
      } catch {
        return JSON.stringify(val);
      }
    }
    const serialized = JSON.stringify(val);
    return serialized === undefined ? emptyJsonFallback : serialized;
  }

  if (dt === 'tinyint' && col.columnType.toLowerCase().startsWith('tinyint(1)')) {
    if (typeof val === 'boolean') return val ? 1 : 0;
    const n = Number(val);
    return Number.isFinite(n) ? (n ? 1 : 0) : 0;
  }

  if (dt === 'boolean' || dt === 'bit') {
    if (typeof val === 'boolean') return val ? 1 : 0;
    const n = Number(val);
    return Number.isFinite(n) ? (n ? 1 : 0) : 0;
  }

  if (dt === 'bigint' || dt === 'int' || dt === 'integer' || dt === 'mediumint' || dt === 'smallint' || dt === 'tinyint') {
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return col.nullable ? null : 0;
      const num = Number(trimmed);
      if (Number.isFinite(num)) return Math.round(num);
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
        const parsedMs = Date.parse(trimmed);
        if (!Number.isNaN(parsedMs)) return parsedMs;
      }
    }
    return col.nullable ? null : 0;
  }

  if (dt === 'decimal' || dt === 'float' || dt === 'double' || dt === 'numeric' || dt === 'real') {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    const num = Number(val);
    if (Number.isFinite(num)) return num;
    return col.nullable ? null : 0;
  }

  if (dt === 'datetime' || dt === 'timestamp') {
    const formatted = formatMysqlDatetime(val);
    if (formatted) return formatted;
    return col.nullable ? null : formatMysqlDatetime(Date.now());
  }

  if (dt === 'date') {
    const formatted = formatMysqlDate(val);
    if (formatted) return formatted;
    return col.nullable ? null : formatMysqlDate(Date.now());
  }

  let strVal: string;
  if (typeof val === 'string') {
    strVal = val;
  } else if (typeof val === 'number' || typeof val === 'boolean') {
    strVal = String(val);
  } else {
    strVal = JSON.stringify(val);
  }

  if (col.maxLength && col.maxLength > 0 && strVal.length > col.maxLength) {
    return strVal.slice(0, col.maxLength);
  }
  return strVal;
}

function firstDefined(rec: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) return rec[k];
  }
  return undefined;
}

function buildRelationalFieldLookup(
  collection: CoreCollection,
  id: string,
  rec: Record<string, unknown>
): Record<string, () => unknown> {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const strId = String(rec.id || id).trim() || id;

  switch (collection) {
    case 'restaurants': {
      const rid = String(rec.rid || strId).trim();
      const logo = typeof rec.logo === 'string' && rec.logo.length <= 500 ? rec.logo : undefined;
      return {
        id: () => strId,
        rid: () => rid,
        n: () => rec.n ?? rec.name,
        name: () => rec.n ?? rec.name,
        title: () => rec.n ?? rec.name,
        restaurant_name: () => rec.n ?? rec.name,
        store_name: () => rec.n ?? rec.name,
        ow: () => rec.ow ?? rec.owner ?? rec.ownerName,
        owner: () => rec.ow ?? rec.owner ?? rec.ownerName,
        owner_name: () => rec.ow ?? rec.owner ?? rec.ownerName,
        ph: () => rec.ph ?? rec.phone,
        phone: () => rec.ph ?? rec.phone,
        mobile: () => rec.ph ?? rec.phone,
        phone_number: () => rec.ph ?? rec.phone,
        p: () => rec.p ?? rec.planId,
        plan: () => rec.p ?? rec.planId,
        plan_id: () => rec.planId ?? rec.p,
        planid: () => rec.planId ?? rec.p,
        e: () => rec.e ?? rec.expiresAt,
        expires_at: () => rec.e ?? rec.expiresAt,
        expiry: () => rec.e ?? rec.expiresAt,
        a: () => (rec.a !== undefined ? rec.a : 1),
        active: () => (rec.a !== undefined ? (Number(rec.a) ? 1 : 0) : 1),
        is_active: () => (rec.a !== undefined ? (Number(rec.a) ? 1 : 0) : 1),
        done: () => (rec.done !== undefined ? rec.done : 0),
        ispaid: () => (rec.isPaid ? 1 : 0),
        is_paid: () => (rec.isPaid ? 1 : 0),
        verifiedpartner: () => (rec.verifiedPartner ? 1 : 0),
        verified_partner: () => (rec.verifiedPartner ? 1 : 0),
        o: () => Number(rec.o || 0) || 0,
        orders_count: () => Number(rec.o || 0) || 0,
        v: () => Number(rec.v || 0) || 0,
        views_count: () => Number(rec.v || 0) || 0,
        slug: () => (typeof rec.slug === 'string' && rec.slug.trim() ? rec.slug.trim() : undefined),
        subdomain: () => (typeof rec.subdomain === 'string' && rec.subdomain.trim() ? rec.subdomain.trim() : undefined),
        projecttype: () => rec.projectType,
        project_type: () => rec.projectType,
        parentrid: () => rec.parentRid,
        parent_rid: () => rec.parentRid,
        isbranch: () => (rec.isBranch ? 1 : 0),
        is_branch: () => (rec.isBranch ? 1 : 0),
        logo: () => logo,
        telegramchatid: () => rec.telegramChatId,
        telegram_chat_id: () => rec.telegramChatId,
        telegramphone: () => rec.telegramPhone,
        telegram_phone: () => rec.telegramPhone,
        telegramusername: () => rec.telegramUsername,
        telegram_username: () => rec.telegramUsername,
        telegramlinked: () => (rec.telegramLinked ? 1 : 0),
        telegram_linked: () => (rec.telegramLinked ? 1 : 0),
        created_at: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        createdat: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        updated_at: () => rec.updatedAt ?? nowIso,
        updatedat: () => rec.updatedAt ?? nowIso,
      };
    }
    case 'accounts': {
      const roleVal = String(rec.r || rec.role || (isStaffAccountRow(rec) ? 'staff' : 'partner')).trim();
      const emailVal = firstDefined(rec, ['em', 'email', 'e']);
      const phoneVal = firstDefined(rec, ['ph', 'phone', 'projectPhone']);
      const nameVal = firstDefined(rec, ['n', 'name', 'u', 'username']);
      const passVal = firstDefined(rec, ['pw', 'passwordHash', 'password']);
      const activeFlag = rec.active === false || rec.isActive === false || rec.a === 0 ? 0 : 1;
      return {
        id: () => strId,
        rid: () => rec.rid,
        restaurant_id: () => rec.rid,
        store_id: () => rec.rid,
        u: () => rec.u ?? rec.username ?? emailVal ?? phoneVal,
        username: () => rec.username ?? rec.u ?? phoneVal ?? emailVal,
        user_name: () => rec.username ?? rec.u ?? phoneVal ?? emailVal,
        n: () => nameVal,
        name: () => nameVal,
        full_name: () => nameVal,
        fullname: () => nameVal,
        owner_name: () => nameVal,
        em: () => emailVal,
        email: () => emailVal,
        e: () => emailVal ?? phoneVal,
        ph: () => phoneVal,
        phone: () => phoneVal,
        mobile: () => phoneVal,
        phone_number: () => phoneVal,
        projectphone: () => rec.projectPhone ?? phoneVal,
        project_phone: () => rec.projectPhone ?? phoneVal,
        projectname: () => rec.projectName ?? nameVal,
        project_name: () => rec.projectName ?? nameVal,
        projecttype: () => rec.projectType ?? 'restaurant',
        project_type: () => rec.projectType ?? 'restaurant',
        pw: () => passVal,
        pass: () => passVal,
        password: () => passVal,
        password_hash: () => passVal,
        passwordhash: () => passVal,
        hashed_password: () => passVal,
        r: () => roleVal,
        role: () => roleVal,
        user_role: () => roleVal,
        roletitle: () => rec.roleTitle,
        role_title: () => rec.roleTitle,
        a: () => activeFlag,
        active: () => activeFlag,
        is_active: () => activeFlag,
        status: () => (activeFlag ? 'active' : 'inactive'),
        admin: () => (rec.admin ? 1 : 0),
        is_admin: () => (rec.admin ? 1 : 0),
        telegramverified: () => (rec.telegramVerified ? 1 : 0),
        telegram_verified: () => (rec.telegramVerified ? 1 : 0),
        is_verified: () => (rec.telegramVerified ? 1 : 0),
        authmethod: () => rec.authMethod,
        auth_method: () => rec.authMethod,
        permissions: () => rec.permissions,
        extrarids: () => rec.extraRids,
        extra_rids: () => rec.extraRids,
        at: () => firstDefined(rec, ['at', 'createdAt', 'created']) ?? nowIso,
        created: () => firstDefined(rec, ['created', 'createdAt', 'at']) ?? nowIso,
        created_at: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        createdat: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        updated: () => rec.updatedAt ?? nowIso,
        updated_at: () => rec.updatedAt ?? nowIso,
        updatedat: () => rec.updatedAt ?? nowIso,
      };
    }
    case 'menu_categories': {
      const catActive = rec.a !== undefined ? (Number(rec.a) ? 1 : 0) : rec.published === false ? 0 : 1;
      return {
        id: () => strId,
        rid: () => rec.rid,
        restaurant_id: () => rec.rid,
        n: () => rec.n ?? rec.name ?? rec.title,
        name: () => rec.n ?? rec.name ?? rec.title,
        title: () => rec.n ?? rec.name ?? rec.title,
        o: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        sort_order: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        order_index: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        a: () => catActive,
        active: () => catActive,
        is_active: () => catActive,
        img: () => (typeof rec.img === 'string' && rec.img.length <= 500 ? rec.img : undefined),
        image: () => (typeof rec.img === 'string' && rec.img.length <= 500 ? rec.img : undefined),
        created_at: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        updated_at: () => rec.updatedAt ?? nowIso,
      };
    }
    case 'menu_items': {
      const catVal = firstDefined(rec, ['cat', 'cid', 'categoryId', 'category_id']);
      const priceVal = Number(rec.pr ?? rec.price ?? 0) || 0;
      const itemActive =
        rec.a !== undefined
          ? Number(rec.a)
            ? 1
            : 0
          : rec.available === false || rec.published === false
          ? 0
          : 1;
      return {
        id: () => strId,
        rid: () => rec.rid,
        restaurant_id: () => rec.rid,
        cat: () => catVal,
        cid: () => catVal,
        cat_id: () => catVal,
        category_id: () => catVal,
        categoryid: () => catVal,
        n: () => rec.n ?? rec.name ?? rec.title,
        name: () => rec.n ?? rec.name ?? rec.title,
        title: () => rec.n ?? rec.name ?? rec.title,
        d: () => rec.d ?? rec.desc ?? rec.description,
        desc: () => rec.d ?? rec.desc ?? rec.description,
        description: () => rec.d ?? rec.desc ?? rec.description,
        pr: () => priceVal,
        price: () => priceVal,
        oldpr: () => rec.oldPr ?? rec.oldPrice ?? rec.old_price,
        old_price: () => rec.oldPr ?? rec.oldPrice ?? rec.old_price,
        img: () => (typeof rec.img === 'string' && rec.img.length <= 500 ? rec.img : undefined),
        image: () => (typeof rec.img === 'string' && rec.img.length <= 500 ? rec.img : undefined),
        a: () => itemActive,
        active: () => itemActive,
        is_active: () => itemActive,
        available: () => itemActive,
        o: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        sort_order: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        order_index: () => Number(rec.o ?? rec.sortOrder ?? rec.order ?? 0) || 0,
        created_at: () => firstDefined(rec, ['createdAt', 'created', 'at']) ?? nowIso,
        updated_at: () => rec.updatedAt ?? nowIso,
      };
    }
    case 'orders': {
      const cu = isPlainObject(rec.cu) ? rec.cu : {};
      const itemsList = Array.isArray(rec.items) ? rec.items : [];
      const seqVal = Number(rec.orderSeq ?? rec.seq ?? 0) || 0;
      const orderNum = String(rec.orderNumber || (seqVal > 0 ? `#${seqVal}` : '')).trim() || undefined;
      const cname = firstDefined(rec, ['cn', 'name', 'customerName']) ?? cu.n;
      const cphone = firstDefined(rec, ['cp', 'phone', 'customerPhone']) ?? cu.p;
      const totalVal = Number(rec.tot ?? rec.total ?? rec.totalAmount ?? 0) || 0;
      const statusVal = String(rec.st ?? rec.status ?? 'new');
      const notesVal = firstDefined(rec, ['notes', 'nt']) ?? cu.nt;
      return {
        id: () => strId,
        rid: () => rec.rid,
        restaurant_id: () => rec.rid,
        seq: () => seqVal,
        orderseq: () => seqVal,
        order_seq: () => seqVal,
        ordernumber: () => orderNum,
        order_number: () => orderNum,
        cn: () => cname,
        customer_name: () => cname,
        customername: () => cname,
        name: () => cname,
        cp: () => cphone,
        customer_phone: () => cphone,
        customerphone: () => cphone,
        phone: () => cphone,
        type: () => rec.type ?? cu.t ?? 'delivery',
        order_type: () => rec.type ?? cu.t ?? 'delivery',
        tot: () => totalVal,
        total: () => totalVal,
        total_amount: () => totalVal,
        totalamount: () => totalVal,
        st: () => statusVal,
        status: () => rec.status ?? statusVal,
        notes: () => notesVal,
        nt: () => notesVal,
        items: () => itemsList,
        items_json: () => itemsList,
        itemsjson: () => itemsList,
        order_items: () => itemsList,
        orderitems: () => itemsList,
        order_items_json: () => itemsList,
        orderitemsjson: () => itemsList,
        cart: () => itemsList,
        cart_json: () => itemsList,
        products: () => itemsList,
        products_json: () => itemsList,
        cu: () => cu,
        cu_json: () => cu,
        cujson: () => cu,
        customer: () => cu,
        customer_json: () => cu,
        customerjson: () => cu,
        customer_data: () => cu,
        customerdata: () => cu,
        address_json: () => (cu.a !== undefined ? { address: cu.a } : {}),
        meta_json: () => rec,
        order_json: () => rec,
        at: () => rec.at ?? nowMs,
        ts: () => rec.ts ?? nowIso,
        created_at: () => firstDefined(rec, ['ts', 'createdAt', 'at']) ?? nowIso,
        updated_at: () => rec.updatedAt ?? nowIso,
      };
    }
    case 'telegram_links': {
      const normPhone = String(rec.normalizedPhone || rec.normalized_phone || id).trim();
      const phoneVal = String(rec.phone || normPhone).trim();
      const chatVal = rec.chatId ?? rec.chat_id ?? '';
      return {
        id: () => String(rec.id || id),
        link_key: () => String(id),
        normalizedphone: () => normPhone,
        normalized_phone: () => normPhone,
        phone: () => phoneVal,
        ph: () => phoneVal,
        chatid: () => String(chatVal),
        chat_id: () => String(chatVal),
        username: () => rec.username,
        telegram_username: () => rec.username,
        firstname: () => rec.firstName,
        first_name: () => rec.firstName,
        verifiedcontact: () => (rec.verifiedContact ? 1 : 0),
        verified_contact: () => (rec.verifiedContact ? 1 : 0),
        linkedat: () => rec.linkedAt ?? nowMs,
        linked_at: () => rec.linkedAt ?? nowMs,
        lastsentat: () => rec.lastSentAt,
        last_sent_at: () => rec.lastSentAt,
        rid: () => rec.rid,
        restaurant_id: () => rec.rid,
        created_at: () => rec.linkedAt ?? nowIso,
        updated_at: () => nowIso,
      };
    }
    case 'change_logs': {
      return {
        id: () => strId,
        log_id: () => strId,
        action: () => String(rec.action || 'تحديث'),
        entitytype: () => String(rec.entityType || 'system'),
        entity_type: () => String(rec.entityType || 'system'),
        entityid: () => rec.entityId,
        entity_id: () => rec.entityId,
        actor: () => String(rec.actor || 'system'),
        details: () => String(rec.details || ''),
        ip: () => rec.ip,
        type: () => String(rec.type || rec.entityType || 'system'),
        log_type: () => String(rec.type || rec.entityType || 'system'),
        beforedata: () => rec.beforeData,
        before_data: () => rec.beforeData,
        afterdata: () => rec.afterData,
        after_data: () => rec.afterData,
        at: () => rec.at ?? nowMs,
        created_at: () => rec.at ?? nowIso,
      };
    }
  }
}

function hydrateRecordFromDbRow(
  collection: CoreCollection,
  schema: TableSchemaMeta,
  row: RowDataPacket
): { id: string; record: Record<string, unknown> } | null {
  const jsonPayload = schema.jsonCol ? parseJsonSafe(row[schema.jsonCol]) : undefined;
  const record: Record<string, unknown> = isPlainObject(jsonPayload) ? { ...jsonPayload } : {};

  // Populate fallback relational fields when missing from JSON payload
  for (const colName of schema.columnOrder) {
    if (colName === schema.jsonCol) continue;
    const rawVal = row[colName];
    if (rawVal === undefined || rawVal === null) continue;
    const lc = colName.toLowerCase();

    if (lc === 'id' && record.id === undefined) record.id = String(rawVal);
    if ((lc === 'rid' || lc === 'restaurant_id' || lc === 'store_id') && record.rid === undefined) record.rid = String(rawVal);
    if ((lc === 'n' || lc === 'name' || lc === 'title' || lc === 'full_name' || lc === 'fullname') && record.n === undefined) record.n = String(rawVal);
    if ((lc === 'ow' || lc === 'owner' || lc === 'owner_name') && record.ow === undefined) record.ow = String(rawVal);
    if ((lc === 'ph' || lc === 'phone') && record.ph === undefined && collection !== 'telegram_links' && collection !== 'orders') {
      record.ph = String(rawVal);
    }
    if ((lc === 'em' || lc === 'email') && record.em === undefined) record.em = String(rawVal);
    if ((lc === 'u' || lc === 'username') && record.u === undefined && collection !== 'telegram_links') record.u = String(rawVal);
    if ((lc === 'pw' || lc === 'password' || lc === 'password_hash' || lc === 'passwordhash') && record.pw === undefined) {
      record.pw = String(rawVal);
    }
    if ((lc === 'r' || lc === 'role') && record.r === undefined) {
      record.r = String(rawVal);
      if (record.role === undefined) record.role = String(rawVal);
    }
    if (collection === 'accounts') {
      if (lc === 'admin' || lc === 'is_admin') {
        const isAdm = Number(rawVal) === 1 || rawVal === true;
        if (isAdm || record.admin === undefined) {
          record.admin = isAdm;
        }
      }
      if ((lc === 'r' || lc === 'role') && String(rawVal).trim().toLowerCase() === 'admin') {
        record.r = 'admin';
        record.admin = true;
      }
      if ((lc === 'a' || lc === 'active' || lc === 'is_active') && record.active === undefined) {
        record.active = Number(rawVal) ? true : false;
      }
    }
    if ((lc === 'p' || lc === 'plan' || lc === 'plan_id' || lc === 'planid') && record.p === undefined) {
      record.p = String(rawVal);
      if (record.planId === undefined) record.planId = String(rawVal);
    }
    if ((lc === 'e' || lc === 'expires_at' || lc === 'expiry') && record.e === undefined && collection === 'restaurants') {
      record.e = String(rawVal);
    }
    if ((lc === 'a' || lc === 'active' || lc === 'is_active' || lc === 'available') && record.a === undefined) {
      record.a = Number(rawVal) ? 1 : 0;
    }
    if (lc === 'done' && record.done === undefined) record.done = Number(rawVal) ? 1 : 0;
    if ((lc === 'o' || lc === 'orders_count' || lc === 'sort_order' || lc === 'order_index') && record.o === undefined) {
      record.o = Number(rawVal) || 0;
    }
    if ((lc === 'v' || lc === 'views_count') && record.v === undefined) record.v = Number(rawVal) || 0;
    if (lc === 'slug' && record.slug === undefined) record.slug = String(rawVal);
    if (lc === 'subdomain' && record.subdomain === undefined) record.subdomain = String(rawVal);
    if ((lc === 'cat' || lc === 'cid' || lc === 'cat_id' || lc === 'category_id' || lc === 'categoryid') && record.cat === undefined) {
      record.cat = String(rawVal);
    }
    if ((lc === 'd' || lc === 'desc' || lc === 'description') && record.d === undefined) record.d = String(rawVal);
    if ((lc === 'pr' || lc === 'price') && record.pr === undefined) record.pr = Number(rawVal) || 0;
    if ((lc === 'oldpr' || lc === 'old_price') && record.oldPr === undefined) record.oldPr = Number(rawVal) || 0;
    if ((lc === 'img' || lc === 'image') && record.img === undefined) record.img = String(rawVal);
    if ((lc === 'seq' || lc === 'orderseq' || lc === 'order_seq') && record.orderSeq === undefined) {
      record.seq = Number(rawVal) || 0;
      record.orderSeq = Number(rawVal) || 0;
    }
    if ((lc === 'ordernumber' || lc === 'order_number') && record.orderNumber === undefined) {
      record.orderNumber = String(rawVal);
    }
    if ((lc === 'cn' || lc === 'customer_name' || lc === 'customername') && record.cn === undefined) {
      record.cn = String(rawVal);
    }
    if ((lc === 'cp' || lc === 'customer_phone' || lc === 'customerphone') && record.cp === undefined) {
      record.cp = String(rawVal);
    }
    if ((lc === 'tot' || lc === 'total' || lc === 'total_amount' || lc === 'totalamount') && record.tot === undefined) {
      record.tot = Number(rawVal) || 0;
      if (record.total === undefined) record.total = Number(rawVal) || 0;
    }
    if ((lc === 'st' || lc === 'status') && record.st === undefined) {
      record.st = String(rawVal);
      if (record.status === undefined) record.status = String(rawVal);
    }
    if ((lc === 'items' || lc === 'items_json' || lc === 'itemsjson' || lc === 'order_items' || lc === 'order_items_json') && record.items === undefined) {
      const parsed = parseJsonSafe(rawVal);
      if (parsed !== undefined) {
        record.items = parsed;
      }
    }
    if ((lc === 'cu' || lc === 'cu_json' || lc === 'cujson' || lc === 'customer_json' || lc === 'customerjson') && record.cu === undefined) {
      const parsed = parseJsonSafe(rawVal);
      if (parsed !== undefined) {
        record.cu = parsed;
      }
    }
    if ((lc === 'permissions' || lc === 'extrarids' || lc === 'extra_rids') && record[colName] === undefined) {
      const parsed = parseJsonSafe(rawVal);
      if (parsed !== undefined) {
        if (lc === 'extrarids' || lc === 'extra_rids') record.extraRids = parsed;
        else record[colName] = parsed;
      }
    }
    if (collection === 'telegram_links') {
      if ((lc === 'normalizedphone' || lc === 'normalized_phone') && record.normalizedPhone === undefined) {
        record.normalizedPhone = String(rawVal);
      }
      if ((lc === 'phone' || lc === 'ph') && record.phone === undefined) {
        record.phone = String(rawVal);
      }
      if ((lc === 'chatid' || lc === 'chat_id') && record.chatId === undefined) {
        const str = String(rawVal).trim();
        record.chatId = /^\d+$/.test(str) ? Number(str) : str;
      }
      if ((lc === 'username' || lc === 'telegram_username') && record.username === undefined) {
        record.username = String(rawVal);
      }
      if ((lc === 'firstname' || lc === 'first_name') && record.firstName === undefined) {
        record.firstName = String(rawVal);
      }
      if ((lc === 'linkedat' || lc === 'linked_at') && record.linkedAt === undefined) {
        const num = Number(rawVal);
        record.linkedAt = Number.isFinite(num) ? num : Date.parse(String(rawVal)) || Date.now();
      }
    }
    if (collection === 'change_logs') {
      if (lc === 'action' && record.action === undefined) record.action = String(rawVal);
      if ((lc === 'entitytype' || lc === 'entity_type') && record.entityType === undefined) record.entityType = String(rawVal);
      if ((lc === 'entityid' || lc === 'entity_id') && record.entityId === undefined) record.entityId = String(rawVal);
      if (lc === 'actor' && record.actor === undefined) record.actor = String(rawVal);
      if (lc === 'details' && record.details === undefined) record.details = String(rawVal);
      if (lc === 'ip' && record.ip === undefined) record.ip = String(rawVal);
      if ((lc === 'type' || lc === 'log_type') && record.type === undefined) record.type = String(rawVal);
      if (lc === 'at' && record.at === undefined) {
        const num = Number(rawVal);
        record.at = Number.isFinite(num) ? num : Date.parse(String(rawVal)) || Date.now();
      }
    }
  }

  let resolvedId = '';
  if (collection === 'telegram_links') {
    const internalLinkKey = typeof record._linkKey === 'string' ? record._linkKey.trim() : '';
    if (internalLinkKey) {
      delete record._linkKey;
    }
    resolvedId =
      internalLinkKey ||
      String(
        record.normalizedPhone ||
          row.link_key ||
          row.id ||
          row.normalized_phone ||
          record.phone ||
          row.phone ||
          record.chatId ||
          row.chat_id ||
          ''
      ).trim();
    if (!resolvedId) return null;
  } else {
    resolvedId = String(
      record.id ||
        (schema.pkCol ? row[schema.pkCol] : undefined) ||
        row.id ||
        row.log_id ||
        ''
    ).trim();
    if (!resolvedId) return null;
    record.id = resolvedId;
  }

  return { id: resolvedId, record };
}

const REFERENCE_CORE_TABLE_DDL: Record<CoreCollection, string> = {
  restaurants: `CREATE TABLE IF NOT EXISTS \`restaurants\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`rid\` VARCHAR(128) NULL,
    \`n\` VARCHAR(255) NULL,
    \`ow\` VARCHAR(255) NULL,
    \`ph\` VARCHAR(64) NULL,
    \`p\` VARCHAR(128) NULL,
    \`e\` VARCHAR(64) NULL,
    \`a\` TINYINT(1) NOT NULL DEFAULT 1,
    \`done\` TINYINT(1) NOT NULL DEFAULT 0,
    \`o\` INT NOT NULL DEFAULT 0,
    \`v\` INT NOT NULL DEFAULT 0,
    \`slug\` VARCHAR(128) NULL,
    \`subdomain\` VARCHAR(128) NULL,
    \`parent_rid\` VARCHAR(128) NULL,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_restaurants_slug\` (\`slug\`),
    KEY \`idx_restaurants_subdomain\` (\`subdomain\`),
    KEY \`idx_restaurants_active\` (\`a\`),
    KEY \`idx_restaurants_parent\` (\`parent_rid\`),
    KEY \`idx_restaurants_ph\` (\`ph\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  accounts: `CREATE TABLE IF NOT EXISTS \`accounts\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`rid\` VARCHAR(128) NULL,
    \`u\` VARCHAR(255) NULL,
    \`n\` VARCHAR(255) NULL,
    \`em\` VARCHAR(255) NULL,
    \`ph\` VARCHAR(64) NULL,
    \`pw\` VARCHAR(512) NULL,
    \`r\` VARCHAR(64) NULL,
    \`active\` TINYINT(1) NOT NULL DEFAULT 1,
    \`admin\` TINYINT(1) NOT NULL DEFAULT 0,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_accounts_rid\` (\`rid\`),
    KEY \`idx_accounts_email\` (\`em\`),
    KEY \`idx_accounts_phone\` (\`ph\`),
    KEY \`idx_accounts_role\` (\`r\`),
    KEY \`idx_accounts_active\` (\`active\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  menu_categories: `CREATE TABLE IF NOT EXISTS \`menu_categories\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`rid\` VARCHAR(128) NULL,
    \`n\` VARCHAR(255) NULL,
    \`o\` INT NOT NULL DEFAULT 0,
    \`a\` TINYINT(1) NOT NULL DEFAULT 1,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_menu_categories_rid\` (\`rid\`),
    KEY \`idx_menu_categories_active\` (\`a\`),
    KEY \`idx_menu_categories_order\` (\`rid\`, \`o\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  menu_items: `CREATE TABLE IF NOT EXISTS \`menu_items\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`rid\` VARCHAR(128) NULL,
    \`cat\` VARCHAR(128) NULL,
    \`n\` VARCHAR(255) NULL,
    \`pr\` DECIMAL(14,2) NOT NULL DEFAULT 0,
    \`a\` TINYINT(1) NOT NULL DEFAULT 1,
    \`o\` INT NOT NULL DEFAULT 0,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_menu_items_rid\` (\`rid\`),
    KEY \`idx_menu_items_cat\` (\`cat\`),
    KEY \`idx_menu_items_active\` (\`a\`),
    KEY \`idx_menu_items_order\` (\`rid\`, \`o\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  orders: `CREATE TABLE IF NOT EXISTS \`orders\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`rid\` VARCHAR(128) NULL,
    \`seq\` INT NOT NULL DEFAULT 0,
    \`order_number\` VARCHAR(64) NULL,
    \`cn\` VARCHAR(255) NULL,
    \`cp\` VARCHAR(64) NULL,
    \`tot\` DECIMAL(14,2) NOT NULL DEFAULT 0,
    \`st\` VARCHAR(64) NULL,
    \`at\` BIGINT NULL,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_orders_rid\` (\`rid\`),
    KEY \`idx_orders_at\` (\`at\`),
    KEY \`idx_orders_st\` (\`st\`),
    KEY \`idx_orders_cp\` (\`cp\`),
    KEY \`idx_orders_rid_at\` (\`rid\`, \`at\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  telegram_links: `CREATE TABLE IF NOT EXISTS \`telegram_links\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`normalized_phone\` VARCHAR(64) NULL,
    \`phone\` VARCHAR(64) NULL,
    \`chat_id\` VARCHAR(64) NULL,
    \`username\` VARCHAR(128) NULL,
    \`first_name\` VARCHAR(255) NULL,
    \`linked_at\` BIGINT NULL,
    \`data\` LONGTEXT NULL,
    \`updated_at\` VARCHAR(64) NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_tg_links_phone\` (\`normalized_phone\`),
    KEY \`idx_tg_links_chat\` (\`chat_id\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  change_logs: `CREATE TABLE IF NOT EXISTS \`change_logs\` (
    \`id\` VARCHAR(128) NOT NULL,
    \`action\` VARCHAR(255) NULL,
    \`entity_type\` VARCHAR(64) NULL,
    \`entity_id\` VARCHAR(128) NULL,
    \`actor\` VARCHAR(255) NULL,
    \`details\` TEXT NULL,
    \`ip\` VARCHAR(64) NULL,
    \`type\` VARCHAR(64) NULL,
    \`at\` BIGINT NULL,
    \`data\` LONGTEXT NULL,
    PRIMARY KEY (\`id\`),
    KEY \`idx_change_logs_at\` (\`at\`),
    KEY \`idx_change_logs_entity\` (\`entity_type\`, \`entity_id\`),
    KEY \`idx_change_logs_type\` (\`type\`)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
};

const APP_KV_DDL = `CREATE TABLE IF NOT EXISTS \`app_kv\` (
  \`k\` VARCHAR(255) NOT NULL,
  \`v\` LONGTEXT NULL,
  \`updated_at\` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (\`k\`),
  KEY \`idx_app_kv_updated\` (\`updated_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const EXPECTED_TABLE_INDEXES: Record<string, Array<{ name: string; columnsAnyOf: string[][] }>> = {
  restaurants: [
    { name: 'idx_restaurants_slug', columnsAnyOf: [['slug']] },
    { name: 'idx_restaurants_subdomain', columnsAnyOf: [['subdomain']] },
    { name: 'idx_restaurants_active', columnsAnyOf: [['a', 'is_active', 'active']] },
    { name: 'idx_restaurants_parent', columnsAnyOf: [['parent_rid', 'parentRid']] },
    { name: 'idx_restaurants_ph', columnsAnyOf: [['ph', 'phone']] },
  ],
  accounts: [
    { name: 'idx_accounts_rid', columnsAnyOf: [['rid', 'restaurant_id', 'store_id']] },
    { name: 'idx_accounts_email', columnsAnyOf: [['em', 'email']] },
    { name: 'idx_accounts_phone', columnsAnyOf: [['ph', 'phone']] },
    { name: 'idx_accounts_role', columnsAnyOf: [['r', 'role']] },
    { name: 'idx_accounts_active', columnsAnyOf: [['active', 'is_active', 'a']] },
  ],
  menu_categories: [
    { name: 'idx_menu_categories_rid', columnsAnyOf: [['rid', 'restaurant_id']] },
    { name: 'idx_menu_categories_active', columnsAnyOf: [['a', 'is_active', 'active']] },
    { name: 'idx_menu_categories_order', columnsAnyOf: [['rid', 'restaurant_id'], ['o', 'sort_order', 'order_index']] },
  ],
  menu_items: [
    { name: 'idx_menu_items_rid', columnsAnyOf: [['rid', 'restaurant_id']] },
    { name: 'idx_menu_items_cat', columnsAnyOf: [['cat', 'category_id', 'cid', 'cat_id']] },
    { name: 'idx_menu_items_active', columnsAnyOf: [['a', 'is_active', 'active', 'available']] },
    { name: 'idx_menu_items_order', columnsAnyOf: [['rid', 'restaurant_id'], ['o', 'sort_order', 'order_index']] },
  ],
  orders: [
    { name: 'idx_orders_rid', columnsAnyOf: [['rid', 'restaurant_id']] },
    { name: 'idx_orders_at', columnsAnyOf: [['at', 'created_at', 'ts']] },
    { name: 'idx_orders_st', columnsAnyOf: [['st', 'status']] },
    { name: 'idx_orders_cp', columnsAnyOf: [['cp', 'customer_phone', 'phone']] },
    { name: 'idx_orders_rid_at', columnsAnyOf: [['rid', 'restaurant_id'], ['at', 'created_at']] },
  ],
  change_logs: [
    { name: 'idx_change_logs_at', columnsAnyOf: [['at', 'created_at']] },
    { name: 'idx_change_logs_entity', columnsAnyOf: [['entity_type', 'entityType'], ['entity_id', 'entityId']] },
    { name: 'idx_change_logs_type', columnsAnyOf: [['type', 'log_type']] },
  ],
  telegram_links: [
    { name: 'idx_tg_links_phone', columnsAnyOf: [['normalized_phone', 'phone', 'ph']] },
    { name: 'idx_tg_links_chat', columnsAnyOf: [['chat_id', 'chatId']] },
  ],
  app_kv: [{ name: 'idx_app_kv_updated', columnsAnyOf: [['updated_at']] }],
};

let sharedPool: Pool | null = null;
let sharedConfig: MysqlResolvedConfig | null = null;
let sharedAdapter: MySqlDatabaseAdapter | null = null;

type PostConnectHook = () => Promise<void>;
const postConnectHooks: PostConnectHook[] = [];

export function registerPostMysqlConnectHook(hook: PostConnectHook): void {
  if (!postConnectHooks.includes(hook)) {
    postConnectHooks.push(hook);
  }
}

export class MySqlDatabaseAdapter implements DatabaseAdapter {
  readonly driver = 'database' as const;
  private readonly pool: Pool;
  private readonly config: MysqlResolvedConfig;
  private readonly schemas = new Map<string, TableSchemaMeta>();
  private hasAppKv = false;
  private lastError: string | undefined;
  private lastHealthCache: { at: number; status: DbHealthStatus } | null = null;
  private readonly internalFetchTimestamps = new Map<string, number>();

  constructor(pool: Pool, config: MysqlResolvedConfig) {
    this.pool = pool;
    this.config = config;
  }

  async initialize(): Promise<{ hydratedCount: number; tables: string[] }> {
    await this.ensureSchema();
    const entries = await this.loadAllFromDatabase();
    hydrateMemoryStore(entries);
    return {
      hydratedCount: Object.keys(entries).length,
      tables: this.listKnownTables(),
    };
  }

  private listKnownTables(): string[] {
    return Array.from(this.schemas.values())
      .map((s) => s.tableName)
      .sort();
  }

  private async introspectSchemas(): Promise<void> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH,
              IS_NULLABLE, COLUMN_KEY, EXTRA, COLUMN_DEFAULT
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = ?
        ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [this.config.database]
    );

    const jsonCheckedByTable = new Map<string, Set<string>>();
    try {
      const [checkRows] = await this.pool.query<RowDataPacket[]>(
        `SELECT CONSTRAINT_NAME, CHECK_CLAUSE, TABLE_NAME
           FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = ?`,
        [this.config.database]
      );
      for (const chk of checkRows) {
        const tbl = String(chk.TABLE_NAME || '').trim().toLowerCase();
        const clause = String(chk.CHECK_CLAUSE || '');
        const cname = String(chk.CONSTRAINT_NAME || '').trim().toLowerCase();
        if (!tbl || !/json_valid\s*\(/i.test(clause)) continue;
        let set = jsonCheckedByTable.get(tbl);
        if (!set) {
          set = new Set<string>();
          jsonCheckedByTable.set(tbl, set);
        }
        const match = clause.match(/json_valid\s*\(\s*`?([a-zA-Z0-9_]+)`?\s*\)/i);
        if (match && match[1]) {
          set.add(match[1].toLowerCase());
        } else if (SAFE_IDENT_RE.test(cname)) {
          set.add(cname);
        }
      }
    } catch {
      // INFORMATION_SCHEMA.CHECK_CONSTRAINTS may not exist on older MySQL 5.7
    }

    const next = new Map<string, TableSchemaMeta>();
    for (const row of rows) {
      const tableName = String(row.TABLE_NAME || '').trim();
      const colName = String(row.COLUMN_NAME || '').trim();
      if (!SAFE_IDENT_RE.test(tableName) || !SAFE_IDENT_RE.test(colName)) continue;
      const tableKey = tableName.toLowerCase();

      let meta = next.get(tableKey);
      if (!meta) {
        meta = {
          tableName,
          columns: new Map<string, ColumnMeta>(),
          columnOrder: [],
          pkCol: null,
          jsonCol: null,
        };
        next.set(tableKey, meta);
      }

      const dataType = String(row.DATA_TYPE || '').toLowerCase();
      const lcCol = colName.toLowerCase();
      const isPrimary = String(row.COLUMN_KEY || '').toUpperCase() === 'PRI';
      const isAutoIncrement = String(row.EXTRA || '').toLowerCase().includes('auto_increment');
      const isJsonChecked =
        dataType === 'json' ||
        lcCol.endsWith('_json') ||
        lcCol.endsWith('json') ||
        Boolean(jsonCheckedByTable.get(tableKey)?.has(lcCol)) ||
        lcCol === 'items' ||
        lcCol === 'cu' ||
        lcCol === 'permissions' ||
        lcCol === 'extrarids' ||
        lcCol === 'extra_rids' ||
        JSON_PAYLOAD_COL_CANDIDATES.includes(lcCol);

      const colMeta: ColumnMeta = {
        name: colName,
        dataType,
        columnType: String(row.COLUMN_TYPE || '').toLowerCase(),
        maxLength:
          row.CHARACTER_MAXIMUM_LENGTH !== null && row.CHARACTER_MAXIMUM_LENGTH !== undefined
            ? Number(row.CHARACTER_MAXIMUM_LENGTH)
            : null,
        nullable: String(row.IS_NULLABLE || '').toUpperCase() === 'YES',
        isPrimary,
        isAutoIncrement,
        hasDefault: row.COLUMN_DEFAULT !== null && row.COLUMN_DEFAULT !== undefined,
        isJsonChecked,
      };

      meta.columns.set(colName, colMeta);
      meta.columnOrder.push(colName);
      if (isPrimary && !meta.pkCol) {
        meta.pkCol = colName;
      }
    }

    for (const meta of next.values()) {
      for (const candidate of JSON_PAYLOAD_COL_CANDIDATES) {
        const found = meta.columnOrder.find((c) => c.toLowerCase() === candidate);
        if (found) {
          meta.jsonCol = found;
          break;
        }
      }
      if (!meta.pkCol && meta.columns.has('id')) {
        meta.pkCol = 'id';
      }
    }

    this.schemas.clear();
    for (const [k, v] of next.entries()) {
      this.schemas.set(k, v);
    }
    this.hasAppKv = this.schemas.has('app_kv');
  }

  private async ensureSchema(): Promise<void> {
    await this.introspectSchemas();

    if (!this.schemas.has('app_kv')) {
      try {
        await this.pool.query(APP_KV_DDL);
      } catch (err) {
        console.warn('[MySQL] Could not create app_kv table automatically:', formatDetailedMysqlError(err));
      }
    }

    for (const collection of CORE_COLLECTIONS) {
      if (!this.schemas.has(collection.toLowerCase())) {
        try {
          await this.pool.query(REFERENCE_CORE_TABLE_DDL[collection]);
        } catch (err) {
          console.warn(`[MySQL] Could not create table "${collection}" automatically:`, formatDetailedMysqlError(err));
        }
      }
    }

    await this.introspectSchemas();

    // Ensure every existing core table has a flexible JSON payload column so nested fields persist losslessly
    let addedJsonColumn = false;
    for (const collection of CORE_COLLECTIONS) {
      const schema = this.getCoreSchema(collection);
      if (!schema) {
        console.error(`[MySQL] Core table "${collection}" does not exist in database "${this.config.database}".`);
        continue;
      }
      if (!schema.jsonCol) {
        try {
          await this.pool.query(`ALTER TABLE ${qIdent(schema.tableName)} ADD COLUMN \`data\` LONGTEXT NULL`);
          addedJsonColumn = true;
          console.log(`[MySQL] Added \`data\` LONGTEXT column to "${schema.tableName}".`);
        } catch (err) {
          console.warn(
            `[MySQL] Could not add \`data\` column to "${schema.tableName}" (continuing with relational columns: ${schema.columnOrder.join(', ')}):`,
            formatDetailedMysqlError(err)
          );
        }
      }
    }

    if (addedJsonColumn) {
      await this.introspectSchemas();
    }

    await this.ensureRecommendedIndexes();
  }

  private async ensureRecommendedIndexes(): Promise<void> {
    try {
      const [idxRows] = await this.pool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
           FROM INFORMATION_SCHEMA.STATISTICS
          WHERE TABLE_SCHEMA = ?
          ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [this.config.database]
      );
      const existingNamesByTable = new Map<string, Set<string>>();
      const existingColListsByTable = new Map<string, Map<string, string[]>>();
      for (const row of idxRows) {
        const t = String(row.TABLE_NAME || '').toLowerCase();
        const i = String(row.INDEX_NAME || '').toLowerCase();
        const c = String(row.COLUMN_NAME || '').toLowerCase();
        if (!t || !i) continue;
        let nameSet = existingNamesByTable.get(t);
        if (!nameSet) {
          nameSet = new Set<string>();
          existingNamesByTable.set(t, nameSet);
        }
        nameSet.add(i);

        if (c) {
          let idxMap = existingColListsByTable.get(t);
          if (!idxMap) {
            idxMap = new Map<string, string[]>();
            existingColListsByTable.set(t, idxMap);
          }
          const arr = idxMap.get(i) || [];
          arr.push(c);
          idxMap.set(i, arr);
        }
      }

      for (const [tableKey, indexes] of Object.entries(EXPECTED_TABLE_INDEXES)) {
        const schema = this.schemas.get(tableKey);
        if (!schema) continue;
        const existingNames = existingNamesByTable.get(tableKey) || new Set<string>();
        const existingSigSet = new Set<string>();
        const colMap = existingColListsByTable.get(tableKey);
        if (colMap) {
          for (const cols of colMap.values()) {
            existingSigSet.add(cols.join(','));
          }
        }

        for (const idx of indexes) {
          if (existingNames.has(idx.name.toLowerCase())) continue;
          const resolvedCols: string[] = [];
          for (const alternatives of idx.columnsAnyOf) {
            const match = alternatives.find((alt) => {
              const meta = schema.columns.get(alt);
              if (!meta) return false;
              const dt = meta.dataType.toLowerCase();
              return !dt.includes('text') && !dt.includes('blob') && dt !== 'json';
            });
            if (!match) {
              resolvedCols.length = 0;
              break;
            }
            resolvedCols.push(match);
          }
          if (resolvedCols.length === 0) continue;

          const sig = resolvedCols.map((c) => c.toLowerCase()).join(',');
          if (existingSigSet.has(sig)) continue;

          const colsSql = resolvedCols.map((c) => qIdent(c)).join(', ');
          try {
            await this.pool.query(
              `CREATE INDEX ${qIdent(idx.name)} ON ${qIdent(schema.tableName)} (${colsSql})`
            );
            existingSigSet.add(sig);
            existingNames.add(idx.name.toLowerCase());
          } catch {
            // Non-fatal if index already exists under another name or permissions restrict DDL
          }
        }
      }
    } catch (err) {
      console.warn('[MySQL] Index verification skipped:', formatDetailedMysqlError(err));
    }
  }

  private getCoreSchema(collection: CoreCollection): TableSchemaMeta | null {
    return this.schemas.get(collection.toLowerCase()) || null;
  }

  private async upsertCoreRow(
    executor: SqlExecutor,
    collection: CoreCollection,
    id: string,
    rawRec: Record<string, unknown>
  ): Promise<boolean> {
    const schema = this.getCoreSchema(collection);
    if (!schema) {
      throw new Error(`MySQL table "${collection}" not found in database "${this.config.database}"`);
    }

    const storedPayload: Record<string, unknown> = { ...rawRec };
    if (collection === 'telegram_links') {
      storedPayload._linkKey = id;
    } else if (!storedPayload.id) {
      storedPayload.id = id;
    }

    const fieldLookup = buildRelationalFieldLookup(collection, id, rawRec);
    const cols: string[] = [];
    const vals: unknown[] = [];
    const updateAssigns: string[] = [];

    for (const colName of schema.columnOrder) {
      const colMeta = schema.columns.get(colName);
      if (!colMeta) continue;

      if (colName === schema.jsonCol) {
        cols.push(colName);
        vals.push(coerceValueForColumn(storedPayload, colMeta));
        updateAssigns.push(`${qIdent(colName)} = VALUES(${qIdent(colName)})`);
        continue;
      }

      const lc = colName.toLowerCase();
      if (colMeta.isAutoIncrement && lc === 'id') {
        const numericId = Number(id);
        if (!Number.isInteger(numericId) || numericId <= 0) {
          // Let MySQL assign AUTO_INCREMENT integer PK while preserving string id inside JSON payload
          continue;
        }
      }

      const getter = fieldLookup[lc];
      let resolved: unknown = getter ? getter() : undefined;

      if (resolved === undefined && Object.prototype.hasOwnProperty.call(rawRec, colName)) {
        resolved = rawRec[colName];
      }

      if (resolved === undefined) {
        if (!colMeta.nullable && !colMeta.hasDefault && !colMeta.isAutoIncrement) {
          resolved = null;
        } else {
          continue;
        }
      }

      cols.push(colName);
      vals.push(coerceValueForColumn(resolved, colMeta));
      if (!colMeta.isPrimary) {
        updateAssigns.push(`${qIdent(colName)} = VALUES(${qIdent(colName)})`);
      }
    }

    if (cols.length === 0) {
      throw new Error(`No writable columns mapped for MySQL table "${schema.tableName}" (id=${id})`);
    }

    const colSql = cols.map((c) => qIdent(c)).join(', ');
    const placeholders = cols.map(() => '?').join(', ');
    const sql =
      updateAssigns.length > 0
        ? `INSERT INTO ${qIdent(schema.tableName)} (${colSql}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateAssigns.join(', ')}`
        : `INSERT IGNORE INTO ${qIdent(schema.tableName)} (${colSql}) VALUES (${placeholders})`;

    try {
      await executor.query(sql, vals);
      return true;
    } catch (err) {
      console.error(
        `[MySQL] Upsert failed on table "${schema.tableName}" (id=${id}, cols=[${cols.join(',')}]):`,
        formatDetailedMysqlError(err)
      );
      throw err;
    }
  }

  private async deleteCoreRow(
    executor: SqlExecutor,
    collection: CoreCollection,
    id: string
  ): Promise<boolean> {
    const schema = this.getCoreSchema(collection);
    if (!schema) return false;

    const matchCols: string[] = [];
    if (collection === 'telegram_links') {
      for (const candidate of ['id', 'link_key', 'normalized_phone', 'normalizedPhone', 'phone', 'chat_id', 'chatId']) {
        const found = schema.columnOrder.find((c) => c === candidate);
        if (found && !matchCols.includes(found)) matchCols.push(found);
      }
      if (schema.pkCol && !matchCols.includes(schema.pkCol)) {
        matchCols.unshift(schema.pkCol);
      }
    } else if (schema.pkCol) {
      matchCols.push(schema.pkCol);
      if (schema.pkCol !== 'id' && schema.columns.has('id')) {
        matchCols.push('id');
      }
    } else if (schema.columns.has('id')) {
      matchCols.push('id');
    } else if (schema.columns.has('log_id')) {
      matchCols.push('log_id');
    }

    if (matchCols.length === 0) return false;

    const usableCols = matchCols.filter((c) => {
      const col = schema.columns.get(c);
      if (!col) return false;
      const dt = col.dataType.toLowerCase();
      if (dt.includes('int') && !/^-?\d+$/.test(id)) {
        return false;
      }
      return true;
    });

    if (usableCols.length === 0) return false;

    const whereSql = usableCols.map((c) => `${qIdent(c)} = ?`).join(' OR ');
    const params = usableCols.map(() => id);
    const [result] = await executor.query(`DELETE FROM ${qIdent(schema.tableName)} WHERE ${whereSql}`, params);
    const affected = Number((result as { affectedRows?: number })?.affectedRows || 0);
    return affected > 0;
  }

  private async upsertAppKvRow(executor: SqlExecutor, key: string, value: unknown): Promise<boolean> {
    if (!this.hasAppKv) return false;
    const serialized = JSON.stringify(value === undefined ? null : value);
    await executor.query(
      'INSERT INTO `app_kv` (`k`, `v`, `updated_at`) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
      [key, serialized, Date.now()]
    );
    return true;
  }

  private async deleteAppKvRow(executor: SqlExecutor, key: string): Promise<boolean> {
    if (!this.hasAppKv) return false;
    const [result] = await executor.query('DELETE FROM `app_kv` WHERE `k` = ?', [key]);
    const affected = Number((result as { affectedRows?: number })?.affectedRows || 0);
    return affected > 0;
  }

  private async loadCollectionRows(collection: CoreCollection): Promise<Array<[string, Record<string, unknown>]>> {
    const schema = this.getCoreSchema(collection);
    if (!schema) return [];
    const [rows] = await withRetry(() =>
      this.pool.query<RowDataPacket[]>(`SELECT * FROM ${qIdent(schema.tableName)}`)
    );
    const out: Array<[string, Record<string, unknown>]> = [];
    for (const row of rows) {
      const hydrated = hydrateRecordFromDbRow(collection, schema, row);
      if (!hydrated) continue;
      const key =
        collection === 'accounts' && isStaffAccountRow(hydrated.record)
          ? `staff/${hydrated.id}`
          : `${COLLECTION_PREFIX[collection]}${hydrated.id}`;
      out.push([key, hydrated.record]);
    }
    return out;
  }

  private async loadAllFromDatabase(): Promise<Record<string, unknown>> {
    const entries: Record<string, unknown> = Object.create(null);

    if (this.hasAppKv) {
      const [kvRows] = await withRetry(() =>
        this.pool.query<RowDataPacket[]>(
          "SELECT `k`, `v` FROM `app_kv` WHERE `k` NOT LIKE 'media\\_files/%' AND `k` NOT LIKE 'custom\\_font\\_files/%'"
        )
      );
      for (const row of kvRows) {
        const key = String(row.k || '').trim();
        if (!isSafeStoreKey(key)) continue;
        const parsed = parseJsonSafe(row.v);
        entries[key] = parsed !== undefined ? parsed : row.v;
      }
    }

    for (const collection of CORE_COLLECTIONS) {
      const loaded = await this.loadCollectionRows(collection);
      for (const [k, rec] of loaded) {
        entries[k] = rec;
      }
    }

    this.lastError = undefined;
    return entries;
  }

  private async persistKeyValue(executor: SqlExecutor, key: string, value: unknown): Promise<boolean> {
    const coreTarget = resolveCoreCollectionForKey(key);
    if (coreTarget) {
      const normalized = normalizeRecordForCollection(coreTarget, value);
      return this.upsertCoreRow(executor, coreTarget.collection, coreTarget.id, normalized);
    }
    return this.upsertAppKvRow(executor, key, value);
  }

  private async persistDeleteKey(executor: SqlExecutor, key: string): Promise<boolean> {
    const coreTarget = resolveCoreCollectionForKey(key);
    if (coreTarget) {
      return this.deleteCoreRow(executor, coreTarget.collection, coreTarget.id);
    }
    return this.deleteAppKvRow(executor, key);
  }

  async readAll(includeReserved = false): Promise<Record<string, unknown>> {
    return getMemoryStoreSnapshot(includeReserved);
  }

  async readPrefix<T = Record<string, unknown>>(
    prefix: string,
    options?: { force?: boolean }
  ): Promise<StoreReadPrefixResult<T>> {
    if (options?.force) {
      try {
        if (prefix === 'restaurants/' || prefix === 'cats/' || prefix === 'items/' || prefix === 'orders/' || prefix === 'logs/' || prefix === 'telegram_users_db/') {
          const collectionMap: Record<string, CoreCollection> = {
            'restaurants/': 'restaurants',
            'cats/': 'menu_categories',
            'items/': 'menu_items',
            'orders/': 'orders',
            'logs/': 'change_logs',
            'telegram_users_db/': 'telegram_links',
          };
          const collection = collectionMap[prefix];
          if (collection && this.getCoreSchema(collection)) {
            const loaded = await this.loadCollectionRows(collection);
            syncPrefixToCache(prefix, loaded);
            this.lastError = undefined;
          }
        } else if (prefix === 'accounts/' || prefix === 'staff/') {
          if (this.getCoreSchema('accounts')) {
            const loaded = await this.loadCollectionRows('accounts');
            syncPrefixToCache(
              'accounts/',
              loaded.filter(([k]) => k.startsWith('accounts/'))
            );
            syncPrefixToCache(
              'staff/',
              loaded.filter(([k]) => k.startsWith('staff/'))
            );
            this.lastError = undefined;
          }
        } else if (this.hasAppKv) {
          const [kvRows] = await withRetry(() =>
            this.pool.query<RowDataPacket[]>('SELECT `k`, `v` FROM `app_kv` WHERE `k` LIKE ?', [`${prefix}%`])
          );
          const loaded: Array<[string, unknown]> = [];
          for (const row of kvRows) {
            const k = String(row.k || '').trim();
            if (!isSafeStoreKey(k)) continue;
            const parsed = parseJsonSafe(row.v);
            loaded.push([k, parsed !== undefined ? parsed : row.v]);
          }
          syncPrefixToCache(prefix, loaded);
          this.lastError = undefined;
        }
      } catch (err) {
        const msg = formatStoreError(err);
        this.lastError = msg;
        console.warn(`[MySQL] readPrefix(${prefix}) failed:`, msg);
        const entries = getStorePrefixEntries<T>(prefix);
        return {
          items: entries.map(([id, val]) => ({ ...val, id })),
          source: this.driver,
          error: msg,
        };
      }
    }

    const entries = getStorePrefixEntries<T>(prefix);
    const items: Array<T & { id: string }> = new Array(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const [id, val] = entries[i];
      items[i] = { ...val, id };
    }
    return { items, source: this.driver };
  }

  async getInternalItem<T = unknown>(
    key: string,
    options?: { force?: boolean; ttlMs?: number }
  ): Promise<T | null> {
    if (!isSafeStoreKey(key)) return null;
    const cached = getCacheEntry(key);
    const lastFetched = this.internalFetchTimestamps.get(key) || 0;
    const withinTtl = options?.ttlMs ? Date.now() - lastFetched < options.ttlMs : false;
    if ((!options?.force || withinTtl) && cached !== undefined) {
      return cached as T;
    }

    try {
      const coreTarget = resolveCoreCollectionForKey(key);
      if (coreTarget) {
        const schema = this.getCoreSchema(coreTarget.collection);
        if (schema) {
          let row: RowDataPacket | undefined;
          if (coreTarget.collection === 'telegram_links') {
            const matchCols = ['id', 'link_key', 'normalized_phone', 'normalizedPhone', 'phone', 'chat_id', 'chatId'].filter((c) =>
              schema.columns.has(c)
            );
            if (matchCols.length > 0) {
              const whereSql = matchCols.map((c) => `${qIdent(c)} = ?`).join(' OR ');
              const [rows] = await withRetry(() =>
                this.pool.query<RowDataPacket[]>(
                  `SELECT * FROM ${qIdent(schema.tableName)} WHERE ${whereSql} LIMIT 1`,
                  matchCols.map(() => coreTarget.id)
                )
              );
              row = rows[0];
            }
          } else {
            const lookupCol = schema.pkCol || (schema.columns.has('id') ? 'id' : null);
            if (lookupCol) {
              const [rows] = await withRetry(() =>
                this.pool.query<RowDataPacket[]>(
                  `SELECT * FROM ${qIdent(schema.tableName)} WHERE ${qIdent(lookupCol)} = ? LIMIT 1`,
                  [coreTarget.id]
                )
              );
              row = rows[0];
            }
          }
          if (row) {
            const hydrated = hydrateRecordFromDbRow(coreTarget.collection, schema, row);
            if (hydrated) {
              putCacheEntrySilent(key, hydrated.record);
              this.lastError = undefined;
              return hydrated.record as T;
            }
          }
        }
      } else if (this.hasAppKv) {
        const [rows] = await withRetry(() =>
          this.pool.query<RowDataPacket[]>('SELECT `v` FROM `app_kv` WHERE `k` = ? LIMIT 1', [key])
        );
        if (rows[0]) {
          const parsed = parseJsonSafe(rows[0].v);
          const val = parsed !== undefined ? parsed : rows[0].v;
          putCacheEntrySilent(key, val);
          this.internalFetchTimestamps.set(key, Date.now());
          this.lastError = undefined;
          return val as T;
        }
      }
    } catch (err) {
      this.lastError = formatStoreError(err);
      console.warn(`[MySQL] getInternalItem(${key}) failed:`, this.lastError);
    }

    const fallback = getCacheEntry(key);
    return fallback !== undefined ? (fallback as T) : null;
  }

  async setInternalItem(key: string, value: unknown): Promise<void> {
    const res = await this.applyChanges({ put: { [key]: value } }, true);
    if (!res.persisted) {
      throw new Error(this.lastError || `Failed to persist internal key "${key}" to MySQL`);
    }
  }

  async setInternalItemSilent(key: string, value: unknown): Promise<void> {
    if (!isSafeStoreKey(key)) return;
    try {
      await withRetry(() => this.persistKeyValue(this.pool, key, value));
      putCacheEntrySilent(key, value);
      this.lastError = undefined;
    } catch (err) {
      this.lastError = formatDetailedMysqlError(err);
      console.warn(`[MySQL] setInternalItemSilent(${key}) failed:`, this.lastError);
    }
  }

  async deleteInternalItem(key: string): Promise<void> {
    const res = await this.applyChanges({ del: [key] }, true);
    if (!res.persisted) {
      throw new Error(this.lastError || `Failed to delete internal key "${key}" from MySQL`);
    }
  }

  async upsertRecord<T = Record<string, unknown>>(
    key: string,
    value: T
  ): Promise<StoreMutationResult> {
    if (!isSafeStoreKey(key) || isReservedInternalKey(key)) {
      return { ok: false, persisted: false, source: this.driver, error: 'Invalid record key' };
    }
    const prevValue = getCacheEntry(key);
    const coreTarget = resolveCoreCollectionForKey(key);
    const finalValue = coreTarget ? normalizeRecordForCollection(coreTarget, value) : value;

    try {
      const persisted = await withRetry(() => this.persistKeyValue(this.pool, key, finalValue));
      if (!persisted) {
        const msg = `MySQL persistence returned false for upsertRecord(${key})`;
        this.lastError = msg;
        console.error(`[MySQL] ${msg}`);
        return { ok: false, persisted: false, source: this.driver, error: msg };
      }
      putCacheEntrySilent(key, finalValue);
      bumpAndEmitCacheChanges([key]);
      this.lastError = undefined;

      if (coreTarget && coreTarget.collection !== 'change_logs') {
        const audit = buildAutoAuditDescription(
          coreTarget.collection,
          prevValue ? 'update' : 'create',
          coreTarget.id,
          finalValue as Record<string, unknown>
        );
        await this.recordChangeLog({
          action: audit.action,
          entityType: coreTarget.collection,
          entityId: coreTarget.id,
          details: audit.details,
          type: audit.type,
        }).catch(() => {});
      }

      return {
        ok: true,
        persisted: true,
        source: this.driver,
      };
    } catch (err) {
      const errorMsg = formatDetailedMysqlError(err);
      this.lastError = errorMsg;
      console.error(`[MySQL] upsertRecord(${key}) failed:`, errorMsg);
      return {
        ok: false,
        persisted: false,
        source: this.driver,
        error: errorMsg,
      };
    }
  }

  async deleteRecord(key: string): Promise<StoreDeleteResult> {
    if (!isSafeStoreKey(key) || isReservedInternalKey(key)) {
      return { ok: false, deleted: false, source: this.driver, error: 'Invalid record key' };
    }

    const prevValue = getCacheEntry(key);
    const ridBeforeDelete =
      prevValue && typeof prevValue === 'object' && !Array.isArray(prevValue)
        ? String((prevValue as Record<string, unknown>).rid || '').trim()
        : key.startsWith('restaurants/')
        ? key.slice('restaurants/'.length).trim()
        : '';

    const coreTarget = resolveCoreCollectionForKey(key);

    try {
      const deletedInDb = await withRetry(() => this.persistDeleteKey(this.pool, key));
      const existedInCache = deleteCacheEntrySilent(key);
      if (existedInCache || deletedInDb) {
        bumpAndEmitCacheChanges([key], ridBeforeDelete ? [ridBeforeDelete] : undefined);
      }
      this.lastError = undefined;

      if ((existedInCache || deletedInDb) && coreTarget && coreTarget.collection !== 'change_logs') {
        const audit = buildAutoAuditDescription(
          coreTarget.collection,
          'delete',
          coreTarget.id,
          prevValue && typeof prevValue === 'object' ? (prevValue as Record<string, unknown>) : undefined
        );
        await this.recordChangeLog({
          action: audit.action,
          entityType: coreTarget.collection,
          entityId: coreTarget.id,
          details: audit.details,
          type: audit.type,
        }).catch(() => {});
      }

      return {
        ok: true,
        deleted: existedInCache || deletedInDb,
        source: this.driver,
      };
    } catch (err) {
      const errorMsg = formatDetailedMysqlError(err);
      this.lastError = errorMsg;
      console.error(`[MySQL] deleteRecord(${key}) failed:`, errorMsg);
      return {
        ok: false,
        deleted: false,
        source: this.driver,
        error: errorMsg,
      };
    }
  }

  async applyChanges(
    diff: StoreDiffPayload,
    allowReserved = false
  ): Promise<{ persisted: boolean }> {
    const opsToPersist: Array<
      | { kind: 'put'; key: string; value: unknown; prev: unknown; coreTarget: ReturnType<typeof resolveCoreCollectionForKey> }
      | { kind: 'del'; key: string; prev: unknown; coreTarget: ReturnType<typeof resolveCoreCollectionForKey> }
    > = [];
    const changedKeys: string[] = [];
    const deletedRids: string[] = [];

    if (diff.put && isPlainObject(diff.put)) {
      for (const [k, v] of Object.entries(diff.put)) {
        if (!isSafeStoreKey(k)) continue;
        if (!allowReserved && isReservedInternalKey(k)) continue;
        const prev = getCacheEntry(k);
        const coreTarget = resolveCoreCollectionForKey(k);
        const finalVal = coreTarget ? normalizeRecordForCollection(coreTarget, v) : v;
        opsToPersist.push({ kind: 'put', key: k, value: finalVal, prev, coreTarget });
        changedKeys.push(k);
      }
    }

    if (Array.isArray(diff.del)) {
      for (const k of diff.del) {
        if (typeof k !== 'string' || !isSafeStoreKey(k)) continue;
        if (!allowReserved && isReservedInternalKey(k)) continue;
        const prev = getCacheEntry(k);
        if (!isReservedInternalKey(k)) {
          const rid =
            prev && typeof prev === 'object' && !Array.isArray(prev)
              ? String((prev as Record<string, unknown>).rid || '').trim()
              : k.startsWith('restaurants/')
              ? k.slice('restaurants/'.length).trim()
              : '';
          if (rid) deletedRids.push(rid);
        }
        const coreTarget = resolveCoreCollectionForKey(k);
        if (prev !== undefined || coreTarget || this.hasAppKv) {
          opsToPersist.push({ kind: 'del', key: k, prev, coreTarget });
          changedKeys.push(k);
        }
      }
    }

    if (opsToPersist.length === 0) {
      return { persisted: true };
    }

    const opRank = (op: (typeof opsToPersist)[number]): number => {
      if (op.kind === 'put') {
        if (op.key.startsWith('accounts/') || op.key.startsWith('staff/')) return 1;
        if (op.key.startsWith('restaurants/')) return 2;
        if (op.key.startsWith('cats/')) return 3;
        if (op.key.startsWith('items/')) return 4;
        if (op.key.startsWith('orders/')) return 5;
        return 6;
      }
      if (op.key.startsWith('orders/')) return 10;
      if (op.key.startsWith('items/')) return 11;
      if (op.key.startsWith('cats/')) return 12;
      if (op.key.startsWith('restaurants/')) return 13;
      return 14;
    };
    opsToPersist.sort((a, b) => opRank(a) - opRank(b));

    let persisted = false;
    let conn: PoolConnection | null = null;
    const postCommitAudits: ChangeLogEntry[] = [];

    try {
      conn = await this.pool.getConnection();
      await conn.beginTransaction();
      for (const op of opsToPersist) {
        if (op.kind === 'put') {
          const ok = await this.persistKeyValue(conn, op.key, op.value);
          if (!ok) {
            throw new Error(`Persistence returned false for put(${op.key})`);
          }
          if (op.coreTarget && op.coreTarget.collection !== 'change_logs') {
            const audit = buildAutoAuditDescription(
              op.coreTarget.collection,
              op.prev ? 'update' : 'create',
              op.coreTarget.id,
              op.value as Record<string, unknown>
            );
            postCommitAudits.push({
              action: audit.action,
              entityType: op.coreTarget.collection,
              entityId: op.coreTarget.id,
              details: audit.details,
              type: audit.type,
            });
          }
        } else {
          const existed = await this.persistDeleteKey(conn, op.key);
          if ((existed || op.prev !== undefined) && op.coreTarget && op.coreTarget.collection !== 'change_logs') {
            const audit = buildAutoAuditDescription(
              op.coreTarget.collection,
              'delete',
              op.coreTarget.id,
              op.prev && typeof op.prev === 'object' ? (op.prev as Record<string, unknown>) : undefined
            );
            postCommitAudits.push({
              action: audit.action,
              entityType: op.coreTarget.collection,
              entityId: op.coreTarget.id,
              details: audit.details,
              type: audit.type,
            });
          }
        }
      }
      await conn.commit();
      persisted = true;
      this.lastError = undefined;
    } catch (err) {
      if (conn) {
        await conn.rollback().catch(() => {});
      }
      this.lastError = formatDetailedMysqlError(err);
      console.error(
        `[MySQL] applyChanges transaction failed (keys=[${changedKeys.join(', ')}]):`,
        this.lastError
      );
      return { persisted: false };
    } finally {
      if (conn) conn.release();
    }

    // Only sync memory cache AFTER MySQL commit succeeds
    for (const op of opsToPersist) {
      if (op.kind === 'put') {
        putCacheEntrySilent(op.key, op.value);
      } else {
        deleteCacheEntrySilent(op.key);
      }
    }
    bumpAndEmitCacheChanges(changedKeys, deletedRids);

    if (postCommitAudits.length > 0) {
      for (const audit of postCommitAudits) {
        await this.insertChangeLogWithExecutor(this.pool, audit).catch((err) => {
          console.warn('[MySQL] Non-fatal change_logs audit insert failed:', formatDetailedMysqlError(err));
        });
      }
    }

    return { persisted };
  }

  async createOrderTransaction(input: OrderTransactionInput): Promise<OrderTransactionResult> {
    const rid = String(input.order.rid || input.restaurant.id || '').trim();
    if (!rid) {
      throw new Error('Order restaurant id (rid) is required');
    }

    const orderId = String(input.order.id || `ord_${Date.now().toString(36)}`).trim();
    const cachedRest = getCacheEntry(`restaurants/${rid}`) as Record<string, unknown> | undefined;

    let maxSeq = 0;
    for (const [, existingOrder] of getStorePrefixEntries<Record<string, unknown>>('orders/')) {
      if (String(existingOrder.rid || '').trim() !== rid) continue;
      const seqVal = Number(existingOrder.orderSeq ?? existingOrder.seq ?? 0) || 0;
      if (seqVal > maxSeq) maxSeq = seqVal;
    }

    let restCount = Math.max(Number(input.restaurant.o || 0) || 0, Number(cachedRest?.o || 0) || 0);
    let conn: PoolConnection | null = null;
    let dbRestSnapshot: Record<string, unknown> | null = null;
    let nextSeq = 0;
    let orderNumber = '';
    let finalizedOrder: Record<string, unknown>;
    let finalizedRest: Record<string, unknown>;

    try {
      conn = await this.pool.getConnection();
      await conn.beginTransaction();

      const restSchema = this.getCoreSchema('restaurants');
      if (restSchema) {
        const pk = restSchema.pkCol || (restSchema.columns.has('id') ? 'id' : null);
        if (pk) {
          const [restRows] = await conn.query<RowDataPacket[]>(
            `SELECT * FROM ${qIdent(restSchema.tableName)} WHERE ${qIdent(pk)} = ? FOR UPDATE`,
            [rid]
          );
          if (restRows[0]) {
            const hydratedRest = hydrateRecordFromDbRow('restaurants', restSchema, restRows[0]);
            if (hydratedRest) {
              dbRestSnapshot = hydratedRest.record;
              restCount = Math.max(restCount, Number(hydratedRest.record.o || 0) || 0);
            }
          }
        }
      }

      const ordSchema = this.getCoreSchema('orders');
      if (ordSchema) {
        const ridCol = ordSchema.columns.has('rid')
          ? 'rid'
          : ordSchema.columns.has('restaurant_id')
          ? 'restaurant_id'
          : null;
        const seqCol = ['order_seq', 'orderSeq', 'seq'].find((c) => ordSchema.columns.has(c)) || null;
        if (ridCol && seqCol) {
          const [maxRows] = await conn.query<RowDataPacket[]>(
            `SELECT COALESCE(MAX(${qIdent(seqCol)}), 0) AS maxSeq FROM ${qIdent(ordSchema.tableName)} WHERE ${qIdent(ridCol)} = ?`,
            [rid]
          );
          const dbMax = Number(maxRows[0]?.maxSeq || 0) || 0;
          if (dbMax > maxSeq) maxSeq = dbMax;
        }
      }

      nextSeq = Math.max(maxSeq, restCount) + 1;
      orderNumber = `#${nextSeq}`;
      finalizedOrder = {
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
      finalizedRest = {
        ...(dbRestSnapshot || cachedRest || input.restaurant),
        ...input.restaurant,
        id: rid,
        o: Math.max(restCount, nextSeq),
      };

      const orderSaved = await this.upsertCoreRow(conn, 'orders', orderId, finalizedOrder);
      const restSaved = await this.upsertCoreRow(conn, 'restaurants', rid, finalizedRest);
      if (!orderSaved || !restSaved) {
        throw new Error(`Order transaction failed to persist (orderSaved=${orderSaved}, restSaved=${restSaved})`);
      }

      await conn.commit();
      this.lastError = undefined;
    } catch (err) {
      if (conn) {
        await conn.rollback().catch(() => {});
      }
      const detailed = formatDetailedMysqlError(err);
      this.lastError = detailed;
      console.error(`[MySQL] createOrderTransaction failed (rid=${rid}, orderId=${orderId}):`, detailed);
      throw new Error(`تعذر حفظ الطلب في قاعدة بيانات MySQL: ${detailed}`);
    } finally {
      if (conn) conn.release();
    }

    // Sync cache and record audit log only AFTER MySQL commit
    putCacheEntrySilent(`orders/${orderId}`, finalizedOrder);
    putCacheEntrySilent(`restaurants/${rid}`, finalizedRest);
    bumpAndEmitCacheChanges([`orders/${orderId}`, `restaurants/${rid}`]);

    const cu = isPlainObject(finalizedOrder.cu) ? finalizedOrder.cu : {};
    const customerLabel = String(finalizedOrder.cn ?? finalizedOrder.name ?? cu.n ?? 'زبون').trim();
    const totalVal = Number(finalizedOrder.tot ?? finalizedOrder.total ?? 0) || 0;
    await this.insertChangeLogWithExecutor(this.pool, {
      action: `طلب جديد ${orderNumber}`,
      entityType: 'orders',
      entityId: orderId,
      actor: input.actor || customerLabel,
      details: `طلب ${orderNumber} للمتجر ${String(finalizedRest.n || rid)} — المبلغ: ${totalVal}`,
      ip: input.ip,
      type: 'order',
    }).catch((logErr) => {
      console.warn('[MySQL] Non-fatal change_logs order audit failed:', formatDetailedMysqlError(logErr));
    });

    return {
      order: finalizedOrder,
      restaurant: finalizedRest,
      orderSeq: nextSeq,
      orderNumber,
      persisted: true,
    };
  }

  private async insertChangeLogWithExecutor(executor: SqlExecutor, entry: ChangeLogEntry): Promise<string> {
    const id = entry.id || `chg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const payload: Record<string, unknown> = {
      id,
      action: String(entry.action || 'تحديث').slice(0, 250),
      entityType: String(entry.entityType || 'system').slice(0, 60),
      ...(entry.entityId ? { entityId: String(entry.entityId).slice(0, 128) } : {}),
      actor: String(entry.actor || 'system').slice(0, 250),
      details: String(entry.details || '').slice(0, 2000),
      ...(entry.beforeData !== undefined ? { beforeData: entry.beforeData } : {}),
      ...(entry.afterData !== undefined ? { afterData: entry.afterData } : {}),
      ...(entry.ip ? { ip: String(entry.ip).slice(0, 64) } : {}),
      type: String(entry.type || entry.entityType || 'system').slice(0, 32),
      at: Number(entry.at || Date.now()),
    };

    await this.upsertCoreRow(executor, 'change_logs', id, payload);
    putCacheEntrySilent(`logs/${id}`, payload);
    return id;
  }

  async recordChangeLog(entry: ChangeLogEntry): Promise<{ ok: boolean; error?: string }> {
    try {
      await withRetry(() => this.insertChangeLogWithExecutor(this.pool, entry));
      this.lastError = undefined;
      return { ok: true };
    } catch (err) {
      const msg = formatStoreError(err);
      this.lastError = msg;
      console.warn('[MySQL] recordChangeLog failed:', msg);
      return { ok: false, error: msg };
    }
  }

  async checkHealth(force = false): Promise<DbHealthStatus> {
    const now = Date.now();
    if (!force && this.lastHealthCache && now - this.lastHealthCache.at < 15_000) {
      return this.lastHealthCache.status;
    }
    try {
      await this.pool.query('SELECT 1');
      this.lastError = undefined;
      const status: DbHealthStatus = {
        configured: true,
        connected: true,
        driver: this.driver,
        tables: this.listKnownTables(),
      };
      this.lastHealthCache = { at: now, status };
      return status;
    } catch (err) {
      const msg = formatStoreError(err);
      this.lastError = msg;
      const status: DbHealthStatus = {
        configured: true,
        connected: false,
        driver: 'memory',
        tables: this.listKnownTables(),
        error: msg,
      };
      this.lastHealthCache = { at: now, status };
      return status;
    }
  }

  getTableSchema(tableName: string): TableSchemaMeta | null {
    return this.schemas.get(tableName.toLowerCase()) || null;
  }
}

export function isMysqlConfigured(): boolean {
  const diag = inspectMysqlEnvConfig();
  return diag.configured;
}

let lastMysqlInitError: string | undefined;

export function getLastMysqlError(): string | undefined {
  return lastMysqlInitError;
}

interface MysqlHostCandidate {
  strategy: 'configured_host' | 'loopback_127' | 'loopback_localhost' | 'configured_host_ipv4';
  host: string;
  port: number;
}

interface MysqlCandidateAttempt {
  strategy: MysqlHostCandidate['strategy'];
  host: string;
  connected: boolean;
  code?: string;
  errno?: number | null;
  message?: string;
}

function extractAccessDeniedClientHost(message: string): string | null {
  const m = message.match(/'[^']*'\s*@\s*'([^']+)'/i);
  return m?.[1] ? m[1].trim() : null;
}

async function resolveMysqlHostCandidates(cfg: MysqlResolvedConfig): Promise<MysqlHostCandidate[]> {
  const candidates: MysqlHostCandidate[] = [
    { strategy: 'configured_host', host: cfg.host, port: cfg.port },
  ];
  const seenHosts = new Set<string>([cfg.host.trim().toLowerCase()]);
  const isLocalHost = seenHosts.has('127.0.0.1') || seenHosts.has('localhost') || seenHosts.has('::1');

  if (!isLocalHost) {
    if (net.isIP(cfg.host) === 0) {
      try {
        const ipv4 = await dns.lookup(cfg.host, { family: 4 });
        if (ipv4?.address && !seenHosts.has(ipv4.address.toLowerCase())) {
          seenHosts.add(ipv4.address.toLowerCase());
          candidates.push({
            strategy: 'configured_host_ipv4',
            host: ipv4.address,
            port: cfg.port,
          });
        }
      } catch {
        // Ignore IPv4 DNS lookup failures
      }
    }

    if (!seenHosts.has('127.0.0.1')) {
      seenHosts.add('127.0.0.1');
      candidates.push({ strategy: 'loopback_127', host: '127.0.0.1', port: cfg.port });
    }
    if (!seenHosts.has('localhost')) {
      seenHosts.add('localhost');
      candidates.push({ strategy: 'loopback_localhost', host: 'localhost', port: cfg.port });
    }
  }

  return candidates;
}

function buildPoolForConfig(cfg: MysqlResolvedConfig, connectTimeoutMs = 10_000, connectionLimit?: number): Pool {
  const pool = mysql.createPool({
    host: cfg.host,
    port: Number(cfg.port || 3306),
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    connectionLimit: connectionLimit ?? cfg.connectionLimit,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    connectTimeout: connectTimeoutMs,
    charset: 'utf8mb4',
    dateStrings: true,
    supportBigNumbers: true,
    ...(cfg.ssl ? { ssl: cfg.ssl } : {}),
  });
  (pool as unknown as NodeJS.EventEmitter).on('error', (err: unknown) => {
    recordMysqlErrorEvent('pool', err);
    console.warn('[MySQL Pool Warning]', formatDetailedMysqlError(err));
  });
  pool.on('connection', (conn) => {
    conn.on('error', (err) => {
      recordMysqlErrorEvent('connection', err);
      console.warn('[MySQL Connection Warning]', formatDetailedMysqlError(err));
    });
  });
  return instrumentMysqlPool(pool);
}

function extractMysqlErrDetails(err: unknown): { code: string; errno: number | null; message: string } {
  const e = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    errno?: unknown;
    sqlMessage?: unknown;
    message?: unknown;
  };
  return {
    code: e.code ? String(e.code) : 'MYSQL_ERROR',
    errno: typeof e.errno === 'number' ? e.errno : null,
    message: String(e.sqlMessage || e.message || formatDetailedMysqlError(err)).trim(),
  };
}

let activeMysqlStrategy: MysqlHostCandidate['strategy'] = 'configured_host';

const MYSQL_RETRY_COOLDOWN_MS = 60_000;
let lastMysqlAttemptAt = 0;
let loggedFallbackWriteNotice = false;

export async function initMysqlPersistence(): Promise<{
  connected: boolean;
  configured: boolean;
  driver: 'database' | 'memory';
  tables: string[];
  hydratedCount: number;
  missingVars?: string[];
  error?: string;
}> {
  const diag = inspectMysqlEnvConfig();
  if (!diag.config) {
    lastMysqlInitError = diag.configured
      ? `Incomplete MySQL configuration — missing: ${diag.missingVars.join(', ')}`
      : undefined;
    if (diag.configured) {
      console.warn(`[MySQL] ${lastMysqlInitError} (source=${diag.source}).`);
    }
    return {
      connected: false,
      configured: diag.configured,
      driver: 'memory',
      tables: [],
      hydratedCount: 0,
      missingVars: diag.missingVars,
      ...(lastMysqlInitError ? { error: lastMysqlInitError } : {}),
    };
  }

  lastMysqlAttemptAt = Date.now();
  const baseCfg = diag.config;

  if (sharedPool) {
    await sharedPool.end().catch(() => {});
    sharedPool = null;
    sharedConfig = null;
  }

  const candidates = await resolveMysqlHostCandidates(baseCfg);
  let primaryErrorMsg = '';
  let lastErrorMsg = '';
  let remoteProtocolResponded = false;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (
      remoteProtocolResponded &&
      (candidate.strategy === 'loopback_127' || candidate.strategy === 'loopback_localhost')
    ) {
      continue;
    }

    const candidateCfg: MysqlResolvedConfig = {
      ...baseCfg,
      host: candidate.host,
      port: candidate.port,
    };
    const timeoutMs = i === 0 ? 8_000 : 4_000;
    const pool = buildPoolForConfig(candidateCfg, timeoutMs);

    try {
      await pool.query('SELECT 1');

      sharedPool = pool;
      sharedConfig = candidateCfg;
      activeMysqlStrategy = candidate.strategy;

      if (i > 0) {
        console.warn(
          `[MySQL] Connected via fallback strategy "${candidate.strategy}" (${candidate.host}:${candidate.port}) after primary DB_HOST="${baseCfg.host}" failed: ${primaryErrorMsg}`
        );
      }

      const adapter = new MySqlDatabaseAdapter(pool, candidateCfg);
      const { hydratedCount, tables } = await adapter.initialize();
      sharedAdapter = adapter;
      setDatabaseAdapter(adapter);
      lastMysqlInitError = undefined;
      loggedFallbackWriteNotice = false;
      for (const hook of postConnectHooks) {
        await hook().catch((err) => {
          console.warn('[MySQL] Post-connect hook warning:', formatDetailedMysqlError(err));
        });
      }

      return {
        connected: true,
        configured: true,
        driver: 'database',
        tables,
        hydratedCount,
      };
    } catch (err) {
      await pool.end().catch(() => {});
      recordMysqlErrorEvent(`connect:${candidate.strategy}`, err);
      const details = extractMysqlErrDetails(err);
      if (
        (candidate.strategy === 'configured_host' || candidate.strategy === 'configured_host_ipv4') &&
        details.errno !== null &&
        details.errno > 0
      ) {
        remoteProtocolResponded = true;
      }
      const msg = formatDetailedMysqlError(err);
      if (i === 0) primaryErrorMsg = msg;
      lastErrorMsg = msg;
      console.warn(
        `[MySQL] Attempt "${candidate.strategy}" failed for ${candidateCfg.user}@${candidateCfg.host}:${candidateCfg.port}/${candidateCfg.database}:`,
        msg
      );
    }
  }

  lastMysqlInitError = primaryErrorMsg || lastErrorMsg || 'MySQL connection failed';
  return {
    connected: false,
    configured: true,
    driver: 'memory',
    tables: [],
    hydratedCount: 0,
    error: lastMysqlInitError,
  };
}

export async function ensureMysqlPersistenceReady(): Promise<{
  ready: boolean;
  configured: boolean;
  error?: string;
}> {
  const diag = inspectMysqlEnvConfig();
  if (!diag.configured) {
    return { ready: false, configured: false };
  }
  if (!diag.config) {
    const err = `Missing MySQL env vars: ${diag.missingVars.join(', ')}`;
    console.warn(`[MySQL] ${err}`);
    return { ready: false, configured: true, error: err };
  }
  if (sharedPool) {
    return { ready: true, configured: true };
  }
  if (lastMysqlAttemptAt > 0 && Date.now() - lastMysqlAttemptAt < MYSQL_RETRY_COOLDOWN_MS) {
    return {
      ready: false,
      configured: true,
      error: lastMysqlInitError || 'MySQL connection unavailable',
    };
  }
  const retry = await initMysqlPersistence();
  return {
    ready: retry.connected,
    configured: retry.configured,
    error: retry.error,
  };
}

export async function checkMysqlWriteReady(): Promise<
  | { ok: true; configured: boolean }
  | { ok: false; status: number; error: string }
> {
  const readyState = await ensureMysqlPersistenceReady();
  if (!readyState.configured) {
    return { ok: true, configured: false };
  }
  if (!readyState.ready) {
    if (!loggedFallbackWriteNotice) {
      loggedFallbackWriteNotice = true;
      console.warn(
        `[MySQL] Remote MySQL unavailable (${readyState.error || getLastMysqlError() || 'connection failed'}) — using in-memory fallback for writes.`
      );
    }
    return { ok: true, configured: false };
  }
  return { ok: true, configured: true };
}

export function getMysqlConfigSummary(): { database: string; host: string; port: number; user: string } | null {
  if (!sharedConfig) return null;
  return {
    database: sharedConfig.database,
    host: sharedConfig.host,
    port: sharedConfig.port,
    user: sharedConfig.user,
  };
}

export type MysqlDbCheckResult =
  | {
      connected: true;
      host: string;
      configuredHost: string;
      strategy: MysqlHostCandidate['strategy'];
      database: string;
      user: string;
      passwordLength: number;
    }
  | {
      connected: false;
      code: string;
      errno: number | null;
      message: string;
      host: string;
      database: string;
      user: string;
      passwordLength: number;
      detectedClientIps: string[];
      attempts: MysqlCandidateAttempt[];
      hostingerFixHint?: string;
    };

export async function runMysqlDbCheck(): Promise<MysqlDbCheckResult> {
  const diag = inspectMysqlEnvConfig();
  const { host, database, user, passwordLength } = diag.preview;

  if (!diag.config) {
    return {
      connected: false,
      code: 'MYSQL_NOT_CONFIGURED',
      errno: null,
      message:
        diag.missingVars.length > 0
          ? `Missing required environment variables: ${diag.missingVars.join(', ')}`
          : 'MySQL environment variables are not configured.',
      host,
      database,
      user,
      passwordLength,
      detectedClientIps: [],
      attempts: [],
    };
  }

  const baseCfg = diag.config;

  if (sharedPool && sharedConfig) {
    try {
      await sharedPool.query('SELECT 1');
      return {
        connected: true,
        host: sharedConfig.host,
        configuredHost: baseCfg.host,
        strategy: activeMysqlStrategy,
        database: sharedConfig.database,
        user: sharedConfig.user,
        passwordLength: sharedConfig.password.length,
      };
    } catch {
      // Fall through to full candidate diagnostics if sharedPool failed
    }
  }

  const candidates = await resolveMysqlHostCandidates(baseCfg);
  const attempts: MysqlCandidateAttempt[] = [];
  const clientIps = new Set<string>();
  let primaryFailure: { code: string; errno: number | null; message: string } | null = null;

  for (const candidate of candidates) {
    const candidateCfg: MysqlResolvedConfig = {
      ...baseCfg,
      host: candidate.host,
      port: candidate.port,
    };
    const tempPool = mysql.createPool({
      host: candidateCfg.host,
      port: Number(candidateCfg.port || 3306),
      user: candidateCfg.user,
      password: candidateCfg.password,
      database: candidateCfg.database,
      waitForConnections: true,
      connectionLimit: 1,
      queueLimit: 0,
      connectTimeout: candidate.strategy === 'configured_host' ? 6_000 : 3_500,
      charset: 'utf8mb4',
      ...(candidateCfg.ssl ? { ssl: candidateCfg.ssl } : {}),
    });
    (tempPool as unknown as NodeJS.EventEmitter).on('error', () => {});

    try {
      await tempPool.query('SELECT 1');
      await tempPool.end().catch(() => {});

      // Recover live MySQL adapter immediately if startup init had failed earlier
      if (!sharedPool) {
        await initMysqlPersistence().catch(() => {});
      }

      return {
        connected: true,
        host: candidateCfg.host,
        configuredHost: baseCfg.host,
        strategy: candidate.strategy,
        database: candidateCfg.database,
        user: candidateCfg.user,
        passwordLength: candidateCfg.password.length,
      };
    } catch (err) {
      await tempPool.end().catch(() => {});
      const info = extractMysqlErrDetails(err);
      if (!primaryFailure) primaryFailure = info;
      const ip = extractAccessDeniedClientHost(info.message);
      if (ip) clientIps.add(ip);
      attempts.push({
        strategy: candidate.strategy,
        host: candidate.host,
        connected: false,
        code: info.code,
        errno: info.errno,
        message: info.message,
      });
    }
  }

  const detectedClientIps = Array.from(clientIps);
  const errSummary = primaryFailure || {
    code: 'MYSQL_ERROR',
    errno: null,
    message: 'All MySQL connection attempts failed.',
  };

  let hostingerFixHint: string | undefined;
  if (errSummary.errno === 1045 || errSummary.code === 'ER_ACCESS_DENIED_ERROR') {
    const ipList = detectedClientIps.length > 0 ? detectedClientIps.join(', ') : 'connecting server IP';
    hostingerFixHint =
      `MySQL server rejected authentication from (${ipList}) for user "${baseCfg.user}" with passwordLength=${baseCfg.password.length}. ` +
      `In Hostinger hPanel -> Databases -> Remote MySQL, allow "%" (Any Host) or (${ipList}) for "${baseCfg.database}", ` +
      `and verify/reset the password of "${baseCfg.user}" in Hostinger hPanel -> Databases -> Management to match DB_PASSWORD exactly.`;
  }

  return {
    connected: false,
    code: errSummary.code,
    errno: errSummary.errno,
    message: errSummary.message,
    host: baseCfg.host,
    database: baseCfg.database,
    user: baseCfg.user,
    passwordLength: baseCfg.password.length,
    detectedClientIps,
    attempts,
    ...(hostingerFixHint ? { hostingerFixHint } : {}),
  };
}

export async function closeMysqlPool(): Promise<void> {
  if (!sharedPool) return;
  const pool = sharedPool;
  sharedPool = null;
  sharedConfig = null;
  sharedAdapter = null;
  try {
    await pool.end();
  } catch (err) {
    console.warn('[MySQL] Error closing pool:', formatDetailedMysqlError(err));
  }
}

const TABLE_LABELS_AR: Record<AdminDbTableName, string> = {
  restaurants: 'المتاجر والمطاعم',
  accounts: 'الحسابات والموظفون',
  menu_categories: 'أقسام المنيو',
  menu_items: 'أصناف المنيو',
  orders: 'الطلبات',
  change_logs: 'سجل التغييرات والتدقيق',
  telegram_links: 'ربط تيليجرام',
  app_kv: 'الإعدادات والبيانات التكميلية',
};

const TABLE_PREFIX_MAP: Record<Exclude<AdminDbTableName, 'app_kv'>, string> = {
  restaurants: 'restaurants/',
  accounts: 'accounts/',
  menu_categories: 'cats/',
  menu_items: 'items/',
  orders: 'orders/',
  change_logs: 'logs/',
  telegram_links: 'telegram_users_db/',
};

export function isAllowedAdminDbTable(raw: string): raw is AdminDbTableName {
  return (ALLOWED_ADMIN_DB_TABLES as readonly string[]).includes(raw);
}

function getPoolInternalStats(): {
  connectionLimit: number;
  totalConnections: number;
  freeConnections: number;
  activeConnections: number;
  queuedRequests: number;
} {
  const limit = sharedConfig?.connectionLimit || 10;
  if (!sharedPool) {
    return {
      connectionLimit: limit,
      totalConnections: 0,
      freeConnections: 0,
      activeConnections: 0,
      queuedRequests: 0,
    };
  }
  const inner = (sharedPool as unknown as {
    pool?: {
      _allConnections?: unknown[];
      _freeConnections?: unknown[];
      _connectionQueue?: unknown[];
      config?: { connectionLimit?: number };
    };
  }).pool;
  const total = Array.isArray(inner?._allConnections) ? inner._allConnections.length : 0;
  const free = Array.isArray(inner?._freeConnections) ? inner._freeConnections.length : 0;
  const queued = Array.isArray(inner?._connectionQueue) ? inner._connectionQueue.length : 0;
  return {
    connectionLimit: Number(inner?.config?.connectionLimit || limit),
    totalConnections: total,
    freeConnections: free,
    activeConnections: Math.max(0, total - free),
    queuedRequests: queued,
  };
}

export async function getAdminDatabaseOverview() {
  const diag = inspectMysqlEnvConfig();
  const snapshot = getMemoryStoreSnapshot(true);
  const poolStats = getPoolInternalStats();
  const now = Date.now();
  const queriesLastMinute = recentQueryTimestamps.filter((ts) => ts >= now - 60_000).length;
  const avgQueryMs =
    totalMysqlQueries > 0 ? Math.round((totalMysqlQueryMs / totalMysqlQueries) * 10) / 10 : 0;
  const pressureLevel: 'low' | 'moderate' | 'high' =
    poolStats.queuedRequests > 2 || queriesLastMinute > 120 || avgQueryMs > 250
      ? 'high'
      : queriesLastMinute > 40 || avgQueryMs > 100
      ? 'moderate'
      : 'low';

  const metrics = {
    totalQueries: totalMysqlQueries,
    failedQueries: failedMysqlQueries,
    slowQueries: slowMysqlQueries,
    queriesLastMinute,
    avgQueryMs,
    pressureLevel,
  };

  let connected = false;
  let hostingerFixHint: string | undefined;
  let detectedClientIps: string[] = [];

  const tableStats: Array<{
    tableName: AdminDbTableName;
    labelAr: string;
    rowCount: number;
    dataBytes: number;
    indexBytes: number;
    totalBytes: number;
    indexCount: number;
    columns?: string[];
    indexes?: string[];
  }> = [];

  if (sharedPool && sharedConfig) {
    try {
      const [infoRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME, TABLE_ROWS, DATA_LENGTH, INDEX_LENGTH
           FROM INFORMATION_SCHEMA.TABLES
          WHERE TABLE_SCHEMA = ?`,
        [sharedConfig.database]
      );
      const [idxRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME, INDEX_NAME
           FROM INFORMATION_SCHEMA.STATISTICS
          WHERE TABLE_SCHEMA = ?`,
        [sharedConfig.database]
      );
      const infoMap = new Map<string, RowDataPacket>();
      for (const r of infoRows) {
        infoMap.set(String(r.TABLE_NAME || '').toLowerCase(), r);
      }
      const idxMap = new Map<string, Set<string>>();
      for (const r of idxRows) {
        const t = String(r.TABLE_NAME || '').toLowerCase();
        const i = String(r.INDEX_NAME || '');
        if (!t || !i) continue;
        let set = idxMap.get(t);
        if (!set) {
          set = new Set<string>();
          idxMap.set(t, set);
        }
        set.add(i);
      }

      for (const tableName of ALLOWED_ADMIN_DB_TABLES) {
        const meta = infoMap.get(tableName);
        let exactCount = Number(meta?.TABLE_ROWS || 0);
        if (meta) {
          try {
            const [cntRows] = await sharedPool.query<RowDataPacket[]>(
              `SELECT COUNT(*) AS cnt FROM ${qIdent(tableName)}`
            );
            exactCount = Number(cntRows[0]?.cnt ?? exactCount);
          } catch {
            // fallback to TABLE_ROWS
          }
        }
        const dataBytes = Number(meta?.DATA_LENGTH || 0);
        const indexBytes = Number(meta?.INDEX_LENGTH || 0);
        const tableIndexes = Array.from(idxMap.get(tableName) || []);
        const schemaMeta = sharedAdapter?.getTableSchema(tableName);
        tableStats.push({
          tableName,
          labelAr: TABLE_LABELS_AR[tableName],
          rowCount: exactCount,
          dataBytes,
          indexBytes,
          totalBytes: dataBytes + indexBytes,
          indexCount: tableIndexes.length,
          columns: schemaMeta ? [...schemaMeta.columnOrder] : [],
          indexes: tableIndexes,
        });
      }
      connected = true;
    } catch (err) {
      recordMysqlErrorEvent('overview', err);
      lastMysqlInitError = formatDetailedMysqlError(err);
    }
  }

  if (!connected) {
    if (diag.configured && lastMysqlInitError) {
      const ip = extractAccessDeniedClientHost(lastMysqlInitError);
      if (ip) detectedClientIps = [ip];
      if (lastMysqlInitError.includes('1045') || lastMysqlInitError.includes('ER_ACCESS_DENIED_ERROR')) {
        hostingerFixHint =
          `MySQL rejected authentication (${detectedClientIps.join(', ') || diag.preview.host}). ` +
          `Allow "%" in Hostinger hPanel -> Remote MySQL or verify DB_PASSWORD.`;
      }
    }

    const corePrefixes = new Set(Object.values(TABLE_PREFIX_MAP));
    for (const tableName of ALLOWED_ADMIN_DB_TABLES) {
      let rowCount = 0;
      let dataBytes = 0;
      if (tableName === 'app_kv') {
        for (const [k, v] of Object.entries(snapshot)) {
          if (k.startsWith('staff/')) continue;
          let isCore = false;
          for (const p of corePrefixes) {
            if (k.startsWith(p)) {
              isCore = true;
              break;
            }
          }
          if (!isCore) {
            rowCount += 1;
            dataBytes += Buffer.byteLength(JSON.stringify(v ?? null), 'utf8');
          }
        }
      } else if (tableName === 'accounts') {
        for (const [k, v] of Object.entries(snapshot)) {
          if (k.startsWith('accounts/') || k.startsWith('staff/')) {
            rowCount += 1;
            dataBytes += Buffer.byteLength(JSON.stringify(v ?? null), 'utf8');
          }
        }
      } else {
        const prefix = TABLE_PREFIX_MAP[tableName];
        for (const [k, v] of Object.entries(snapshot)) {
          if (k.startsWith(prefix)) {
            rowCount += 1;
            dataBytes += Buffer.byteLength(JSON.stringify(v ?? null), 'utf8');
          }
        }
      }
      tableStats.push({
        tableName,
        labelAr: TABLE_LABELS_AR[tableName],
        rowCount,
        dataBytes,
        indexBytes: 0,
        totalBytes: dataBytes,
        indexCount: (EXPECTED_TABLE_INDEXES[tableName] || []).length,
      });
    }
  }

  const activeHost = connected && sharedConfig ? sharedConfig.host : diag.preview.host || 'غير محدد';
  const activeDb = connected && sharedConfig ? sharedConfig.database : diag.preview.database;
  const activeUser = connected && sharedConfig ? sharedConfig.user : diag.preview.user;
  const activeStrategy = connected ? activeMysqlStrategy : 'fallback_memory';

  return {
    configured: diag.configured,
    connected,
    driver: connected ? ('database' as const) : ('memory' as const),
    host: activeHost,
    database: activeDb,
    user: activeUser,
    strategy: activeStrategy,
    detectedClientIps,
    ...(hostingerFixHint ? { hostingerFixHint } : {}),
    ...(!connected && lastMysqlInitError ? { lastMysqlError: lastMysqlInitError } : {}),
    pool: poolStats,
    metrics,
    tables: tableStats,
    recentErrors: getRecentMysqlErrors(),
  };
}

function sanitizeDbRowForAdminView(table: AdminDbTableName, row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  if (table === 'accounts') {
    const hasPw = Boolean(copy.pw || copy.passwordHash);
    if ('pw' in copy) copy.pw = copy.pw ? '***محمي***' : '';
    if ('passwordHash' in copy) copy.passwordHash = copy.passwordHash ? '***محمي***' : '';
    copy._hasPassword = hasPw;
  }
  return copy;
}

export async function listAdminDatabaseTableRows(
  table: AdminDbTableName,
  options: { page?: number; limit?: number; search?: string }
): Promise<{
  table: AdminDbTableName;
  source: 'database' | 'memory';
  page: number;
  limit: number;
  total: number;
  rows: Array<{ id: string; summary: Record<string, unknown>; raw: Record<string, unknown> }>;
}> {
  const page = Math.max(1, Math.floor(Number(options.page) || 1));
  const limit = Math.min(100, Math.max(5, Math.floor(Number(options.limit) || 25)));
  const search = String(options.search || '').trim();
  const searchLower = search.toLowerCase();

  if (sharedPool && sharedAdapter) {
    const schema = sharedAdapter.getTableSchema(table);
    if (table === 'app_kv') {
      const likeArg = search ? `%${search}%` : '';
      const whereSql = search
        ? "WHERE `k` NOT LIKE 'media\\_files/%' AND `k` NOT LIKE 'custom\\_font\\_files/%' AND (`k` LIKE ? OR `v` LIKE ?)"
        : "WHERE `k` NOT LIKE 'media\\_files/%' AND `k` NOT LIKE 'custom\\_font\\_files/%'";
      const whereParams = search ? [likeArg, likeArg] : [];
      const [cntRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM \`app_kv\` ${whereSql}`,
        whereParams
      );
      const total = Number(cntRows[0]?.total || 0);
      const offset = (page - 1) * limit;
      const [kvRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT \`k\`, \`v\`, \`updated_at\` FROM \`app_kv\` ${whereSql} ORDER BY \`updated_at\` DESC LIMIT ? OFFSET ?`,
        [...whereParams, limit, offset]
      );
      const rows = kvRows.map((r) => {
        const key = String(r.k || '');
        const parsed = parseJsonSafe(r.v);
        const valObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { value: parsed !== undefined ? parsed : r.v };
        return {
          id: key,
          summary: {
            k: key,
            updated_at: r.updated_at || 0,
            preview: JSON.stringify(parsed !== undefined ? parsed : r.v).slice(0, 140),
          },
          raw: { k: key, updated_at: r.updated_at || 0, value: valObj },
        };
      });
      return { table, source: 'database', page, limit, total, rows };
    }

    if (schema) {
      const candidateCols = [
        'id',
        'n',
        'name',
        'full_name',
        'ow',
        'ph',
        'phone',
        'em',
        'email',
        'slug',
        'rid',
        'restaurant_id',
        'cat',
        'category_id',
        'cn',
        'customer_name',
        'cp',
        'customer_phone',
        'st',
        'status',
        'action',
        'actor',
        'details',
        'entity_type',
        'log_type',
        'chat_id',
        'normalized_phone',
        'settings_json',
        'meta_json',
        'data',
      ];
      if (schema.jsonCol && !candidateCols.includes(schema.jsonCol)) {
        candidateCols.push(schema.jsonCol);
      }
      const searchCols = candidateCols.filter((c) => schema.columns.has(c));
      const whereSql =
        search && searchCols.length > 0
          ? `WHERE ${searchCols.map((c) => `CAST(${qIdent(c)} AS CHAR) LIKE ?`).join(' OR ')}`
          : '';
      const whereParams = search && searchCols.length > 0 ? searchCols.map(() => `%${search}%`) : [];
      const [cntRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM ${qIdent(schema.tableName)} ${whereSql}`,
        whereParams
      );
      const total = Number(cntRows[0]?.total || 0);
      const offset = (page - 1) * limit;
      const orderCol = schema.columns.has('at')
        ? 'at'
        : schema.columns.has('updated_at')
        ? 'updated_at'
        : schema.columns.has('created_at')
        ? 'created_at'
        : schema.pkCol || 'id';
      const [dbRows] = await sharedPool.query<RowDataPacket[]>(
        `SELECT * FROM ${qIdent(schema.tableName)} ${whereSql} ORDER BY ${qIdent(orderCol)} DESC LIMIT ? OFFSET ?`,
        [...whereParams, limit, offset]
      );

      const rows = dbRows.map((dbRow) => {
        const hydrated = hydrateRecordFromDbRow(table as CoreCollection, schema, dbRow);
        const id = hydrated?.id || String(dbRow[schema.pkCol || 'id'] || '');
        const rec = sanitizeDbRowForAdminView(table, hydrated?.record || (dbRow as Record<string, unknown>));
        return {
          id,
          summary: buildRowSummary(table, id, rec),
          raw: rec,
        };
      });
      return { table, source: 'database', page, limit, total, rows };
    }
  }

  // Fallback in-memory browser
  const snapshot = getMemoryStoreSnapshot(true);
  const corePrefixes = new Set(Object.values(TABLE_PREFIX_MAP));
  const allRows: Array<{ id: string; summary: Record<string, unknown>; raw: Record<string, unknown> }> = [];

  for (const [k, v] of Object.entries(snapshot)) {
    if (k.startsWith('media_files/') || k.startsWith('custom_font_files/')) continue;
    let matchesTable = false;
    let rowId = k;
    if (table === 'app_kv') {
      if (!k.startsWith('staff/')) {
        let isCore = false;
        for (const p of corePrefixes) {
          if (k.startsWith(p)) {
            isCore = true;
            break;
          }
        }
        matchesTable = !isCore;
      }
    } else if (table === 'accounts') {
      if (k.startsWith('accounts/')) {
        matchesTable = true;
        rowId = k.slice('accounts/'.length);
      } else if (k.startsWith('staff/')) {
        matchesTable = true;
        rowId = k.slice('staff/'.length);
      }
    } else {
      const prefix = TABLE_PREFIX_MAP[table];
      if (k.startsWith(prefix)) {
        matchesTable = true;
        rowId = k.slice(prefix.length);
      }
    }
    if (!matchesTable) continue;

    const rawObj =
      v && typeof v === 'object' && !Array.isArray(v)
        ? sanitizeDbRowForAdminView(table, v as Record<string, unknown>)
        : { value: v };
    if (searchLower) {
      const hay = `${rowId} ${JSON.stringify(rawObj)}`.toLowerCase();
      if (!hay.includes(searchLower)) continue;
    }
    allRows.push({
      id: rowId,
      summary: buildRowSummary(table, rowId, rawObj),
      raw: rawObj,
    });
  }

  allRows.sort((a, b) => Number(b.raw.at || 0) - Number(a.raw.at || 0));
  const total = allRows.length;
  const offset = (page - 1) * limit;
  return {
    table,
    source: 'memory',
    page,
    limit,
    total,
    rows: allRows.slice(offset, offset + limit),
  };
}

function buildRowSummary(table: AdminDbTableName, id: string, rec: Record<string, unknown>): Record<string, unknown> {
  if (table === 'restaurants') {
    return { id, n: rec.n || '', ow: rec.ow || '', ph: rec.ph || '', slug: rec.slug || '', p: rec.p || '', a: rec.a ?? 1, o: rec.o ?? 0 };
  }
  if (table === 'accounts') {
    return { id, n: rec.n || rec.name || '', phone: rec.phone || rec.ph || '', r: rec.r || rec.role || '', rid: rec.rid || '', active: rec.active !== false };
  }
  if (table === 'menu_categories') {
    return { id, rid: rec.rid || '', n: rec.n || '', o: rec.o ?? 0, published: rec.published !== false };
  }
  if (table === 'menu_items') {
    return { id, rid: rec.rid || '', cat: rec.cat || '', n: rec.n || '', pr: rec.pr ?? 0, available: rec.available !== false };
  }
  if (table === 'orders') {
    return { id, rid: rec.rid || '', orderNumber: rec.orderNumber || rec.seq || '', cn: rec.cn || rec.name || '', cp: rec.cp || rec.phone || '', tot: rec.tot ?? rec.total ?? 0, st: rec.st || rec.status || 'new', at: rec.at || 0 };
  }
  if (table === 'change_logs') {
    return { id, action: rec.action || '', entityType: rec.entityType || '', actor: rec.actor || '', details: String(rec.details || '').slice(0, 120), at: rec.at || 0 };
  }
  if (table === 'telegram_links') {
    return { id, phone: rec.phone || rec.normalizedPhone || '', chatId: rec.chatId || '', username: rec.username || '' };
  }
  return { k: id, preview: JSON.stringify(rec).slice(0, 120) };
}

export async function updateAdminDatabaseTableRow(
  table: AdminDbTableName,
  id: string,
  nextPayload: Record<string, unknown>,
  actor: string,
  ip?: string
): Promise<{ ok: boolean; source: 'database' | 'memory'; row?: Record<string, unknown>; error?: string }> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, source: 'memory', error: 'معرّف السجل مطلوب' };

  if (table === 'app_kv') {
    if (!isSafeStoreKey(cleanId)) {
      return { ok: false, source: 'memory', error: 'مفتاح السجل غير صالح' };
    }
    const valueToSave =
      Object.prototype.hasOwnProperty.call(nextPayload, 'value') && Object.keys(nextPayload).length <= 3
        ? nextPayload.value
        : nextPayload;
    const adapter = await import('./store.ts').then((m) => m.getDatabaseAdapter());
    await adapter.setInternalItem(cleanId, valueToSave);
    bumpAndEmitCacheChanges([cleanId]);
    await adapter.recordChangeLog({
      action: 'تعديل سجل في قاعدة البيانات',
      entityType: 'app_kv',
      entityId: cleanId,
      actor,
      details: `تعديل المفتاح ${cleanId}`,
      ip,
      type: 'system',
    }).catch(() => {});
    return { ok: true, source: adapter.driver, row: { k: cleanId, value: valueToSave } };
  }

  const store = await import('./store.ts');
  const prefix =
    table === 'accounts' && (cleanId.startsWith('stf_') || String(nextPayload.r || nextPayload.role || '').toLowerCase() === 'staff')
      ? 'staff/'
      : TABLE_PREFIX_MAP[table];
  const fullKey = `${prefix}${cleanId}`;
  const existing = (getCacheEntry(fullKey) ||
    (table === 'accounts' ? getCacheEntry(`staff/${cleanId}`) || getCacheEntry(`accounts/${cleanId}`) : undefined)) as
    | Record<string, unknown>
    | undefined;

  const merged: Record<string, unknown> = {
    ...(existing && typeof existing === 'object' ? existing : {}),
    ...nextPayload,
  };
  delete merged._hasPassword;
  if (table !== 'telegram_links') {
    merged.id = cleanId;
  }

  // Never overwrite real hashed passwords with the masked placeholder
  if (table === 'accounts') {
    if (merged.pw === '***محمي***') {
      if (existing?.pw) merged.pw = existing.pw;
      else delete merged.pw;
    }
    if (merged.passwordHash === '***محمي***') {
      if (existing?.passwordHash) merged.passwordHash = existing.passwordHash;
      else delete merged.passwordHash;
    }
  }

  if (isReservedInternalKey(fullKey)) {
    const adapter = store.getDatabaseAdapter();
    await adapter.setInternalItem(fullKey, merged);
    bumpAndEmitCacheChanges([fullKey]);
    return { ok: true, source: adapter.driver, row: sanitizeDbRowForAdminView(table, merged) };
  }

  const res = await store.upsertRecordInStore(fullKey, merged);
  if (!res.ok) {
    return { ok: false, source: res.source, error: res.error || 'تعذر تحديث السجل' };
  }
  return { ok: true, source: res.source, row: sanitizeDbRowForAdminView(table, merged) };
}

export async function deleteAdminDatabaseTableRow(
  table: AdminDbTableName,
  id: string,
  actor: string,
  ip?: string
): Promise<{ ok: boolean; deleted: boolean; source: 'database' | 'memory'; error?: string }> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, deleted: false, source: 'memory', error: 'معرّف السجل مطلوب' };

  const store = await import('./store.ts');
  const adapter = store.getDatabaseAdapter();

  if (table === 'app_kv') {
    if (!isSafeStoreKey(cleanId)) {
      return { ok: false, deleted: false, source: 'memory', error: 'مفتاح السجل غير صالح' };
    }
    await adapter.deleteInternalItem(cleanId);
    deleteCacheEntrySilent(cleanId);
    bumpAndEmitCacheChanges([cleanId]);
    await adapter.recordChangeLog({
      action: 'حذف سجل من قاعدة البيانات',
      entityType: 'app_kv',
      entityId: cleanId,
      actor,
      details: `حذف المفتاح ${cleanId}`,
      ip,
      type: 'system',
    }).catch(() => {});
    return { ok: true, deleted: true, source: adapter.driver };
  }

  let fullKey = `${TABLE_PREFIX_MAP[table]}${cleanId}`;
  if (table === 'accounts') {
    if (getCacheEntry(`staff/${cleanId}`) !== undefined) {
      fullKey = `staff/${cleanId}`;
    }
  }

  if (isReservedInternalKey(fullKey)) {
    await adapter.deleteInternalItem(fullKey);
    deleteCacheEntrySilent(fullKey);
    await adapter.recordChangeLog({
      action: 'حذف سجل من قاعدة البيانات',
      entityType: table,
      entityId: cleanId,
      actor,
      details: `حذف ${cleanId} من جدول ${table}`,
      ip,
      type: 'system',
    }).catch(() => {});
    return { ok: true, deleted: true, source: adapter.driver };
  }

  const res = await store.deleteRecordPhysicallyFromStore(fullKey);
  if (!res.ok) {
    return { ok: false, deleted: false, source: res.source, error: res.error || 'تعذر حذف السجل' };
  }
  return { ok: true, deleted: res.deleted, source: res.source };
}

