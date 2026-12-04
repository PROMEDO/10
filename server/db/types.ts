/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const CORE_COLLECTIONS = [
  'restaurants',
  'accounts',
  'menu_categories',
  'menu_items',
  'orders',
  'telegram_links',
  'change_logs',
] as const;

export type CoreCollection = (typeof CORE_COLLECTIONS)[number];

export type DataSourceKind = 'database' | 'memory';

export interface StoreChangeEvent {
  version: number;
  changedKeys: string[];
  rids: string[];
}

export interface ChangeLogEntry {
  id?: string;
  action: string;
  entityType: string;
  entityId?: string;
  actor?: string;
  details?: string;
  beforeData?: unknown;
  afterData?: unknown;
  ip?: string;
  type?: string;
  at?: number;
}

export interface OrderTransactionInput {
  order: Record<string, unknown>;
  restaurant: Record<string, unknown>;
  actor?: string;
  ip?: string;
}

export interface OrderTransactionResult {
  order: Record<string, unknown>;
  restaurant: Record<string, unknown>;
  orderSeq: number;
  orderNumber: string;
  persisted: boolean;
}

export interface StoreReadPrefixResult<T = Record<string, unknown>> {
  items: Array<T & { id: string }>;
  source: DataSourceKind;
  error?: string;
}

export interface StoreMutationResult {
  ok: boolean;
  persisted: boolean;
  source: DataSourceKind;
  error?: string;
}

export interface StoreDeleteResult {
  ok: boolean;
  deleted: boolean;
  source: DataSourceKind;
  error?: string;
}

export interface StoreDiffPayload {
  put?: Record<string, unknown>;
  del?: string[];
}

export interface DbHealthStatus {
  configured: boolean;
  connected: boolean;
  driver: DataSourceKind;
  tables: string[];
  error?: string;
}

/**
 * Clean data-access contract for integrating a fresh database provider.
 * Implement this interface and register it via `setDatabaseAdapter()` in
 * `server/db/store.ts` to replace the default in-memory runtime stub.
 */
export interface DatabaseAdapter {
  readonly driver: DataSourceKind;
  readAll(includeReserved?: boolean): Promise<Record<string, unknown>>;
  readPrefix<T = Record<string, unknown>>(
    prefix: string,
    options?: { force?: boolean }
  ): Promise<StoreReadPrefixResult<T>>;
  getInternalItem<T = unknown>(key: string, options?: { force?: boolean; ttlMs?: number }): Promise<T | null>;
  setInternalItem(key: string, value: unknown): Promise<void>;
  setInternalItemSilent?(key: string, value: unknown): Promise<void>;
  deleteInternalItem(key: string): Promise<void>;
  upsertRecord<T = Record<string, unknown>>(key: string, value: T): Promise<StoreMutationResult>;
  deleteRecord(key: string): Promise<StoreDeleteResult>;
  applyChanges(diff: StoreDiffPayload, allowReserved?: boolean): Promise<{ persisted: boolean }>;
  createOrderTransaction(input: OrderTransactionInput): Promise<OrderTransactionResult>;
  recordChangeLog(entry: ChangeLogEntry): Promise<{ ok: boolean; error?: string }>;
  checkHealth(): Promise<DbHealthStatus>;
}
