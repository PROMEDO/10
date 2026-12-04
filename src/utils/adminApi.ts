/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { StaffPermissions } from '../types';
import { getAuthHeaders } from './storage';

export interface ManagedStaffMember {
  id: string;
  name: string;
  email: string;
  phone?: string;
  roleTitle: string;
  active: boolean;
  permissions: StaffPermissions;
  createdAt?: string;
  updatedAt?: string;
  hasPassword?: boolean;
}

export interface StaffMutationPayload {
  name: string;
  email: string;
  phone?: string;
  roleTitle: string;
  password?: string;
  active: boolean;
  permissions: StaffPermissions;
}

export interface ManagedAccountRecord {
  id: string;
  source: 'account' | 'restaurant' | 'telegram_only';
  name: string;
  phone: string;
  identifier: string;
  email: string;
  role: 'admin' | 'partner' | 'demo' | 'telegram_only';
  roleLabel: string;
  status: 'active' | 'suspended' | 'telegram_verified';
  statusLabel: string;
  active: boolean;
  registrationDate: string;
  rid?: string;
  done?: number;
  slug?: string;
  subdomain?: string;
  social?: Record<string, string>;
  restaurantName?: string;
  projectName?: string;
  projectType?: string;
  projectTypeLabel?: string;
  planId?: string;
  planName?: string;
  isPaid?: boolean;
  verifiedPartner?: boolean;
  expiresAt?: string;
  restaurantActive?: boolean;
  telegramLinked: boolean;
  telegramUsername?: string;
  telegramChatId?: string;
  telegramLinkedAt?: string;
  lastSentAt?: string;
  hasPassword: boolean;
  isProtected: boolean;
  isCurrentUser?: boolean;
  authMethod?: string;
  itemsCount?: number;
  catsCount?: number;
  ordersCount?: number;
  hasOwnedMenu?: boolean;
  isSelfRegisteredMenuOwner?: boolean;
  permissionsSummary: string;
}

export interface AccountsStats {
  total: number;
  active: number;
  suspended: number;
  telegramVerified: number;
  admins: number;
  partners: number;
  paid?: number;
}

export interface AccountUpdatePayload {
  name?: string;
  phone?: string;
  email?: string;
  role?: 'admin' | 'partner';
  active?: boolean;
  newPassword?: string;
  projectName?: string;
  projectType?: string;
  planId?: string;
  planName?: string;
  isPaid?: boolean;
  durationDays?: number;
  expiresAt?: string;
  extendFromCurrent?: boolean;
  slug?: string;
  subdomain?: string;
  social?: Record<string, string>;
  verifiedPartner?: boolean;
}

export interface CreatePartnerPayload {
  projectName?: string;
  ownerName?: string;
  phone: string;
  email?: string;
  role?: 'partner' | 'admin';
  projectType?: string;
  planId?: string;
  planName?: string;
  durationDays?: number;
  isPaid?: boolean;
  password?: string;
  slug?: string;
  currency?: string;
  address?: string;
  whatsapp?: string;
  verifiedPartner?: boolean;
  active?: boolean;
}

export interface MyAccountProfile {
  kind: 'owner' | 'staff';
  id: string;
  name: string;
  email: string;
  phone: string;
  roleTitle: string;
  createdAt: string;
  active: boolean;
  isProtected: boolean;
  permissions: StaffPermissions;
}

export interface UpdateMyAccountPayload {
  staffId?: string;
  accountId?: string;
  name: string;
  email: string;
  phone: string;
  roleTitle: string;
  newPassword?: string;
}

async function parseApiJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & {
    success?: boolean;
    error?: string;
  };
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `فشل الطلب برمز (${res.status})`);
  }
  return data;
}

export async function fetchStaffApi(): Promise<{
  staff: ManagedStaffMember[];
  source: 'database' | 'memory';
  error?: string;
}> {
  const res = await fetch('/api/staff', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function createStaffApi(payload: StaffMutationPayload): Promise<{
  staff: ManagedStaffMember;
  persisted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch('/api/staff', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function updateStaffApi(
  id: string,
  payload: StaffMutationPayload
): Promise<{
  staff: ManagedStaffMember;
  persisted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch(`/api/staff/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function deleteStaffApi(id: string): Promise<{
  deletedId: string;
  physicalDelete: boolean;
  deleted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch(`/api/staff/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function fetchAccountsApi(): Promise<{
  accounts: ManagedAccountRecord[];
  stats: AccountsStats;
  source: 'database' | 'memory';
  error?: string;
}> {
  const res = await fetch('/api/accounts', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function createPartnerApi(payload: CreatePartnerPayload): Promise<{
  account: ManagedAccountRecord;
  restaurant?: {
    id: string;
    slug: string;
    subdomain?: string;
    n: string;
  } | null;
  persisted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch('/api/partners', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function updateAccountApi(
  id: string,
  payload: AccountUpdatePayload
): Promise<{
  account: ManagedAccountRecord;
  persisted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch(`/api/accounts/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function deleteAccountApi(
  id: string,
  _deleteTelegram = false
): Promise<{
  deletedId: string;
  physicalDelete: boolean;
  deleted: boolean;
  deletedTelegram: boolean;
}> {
  const res = await fetch(`/api/accounts/${encodeURIComponent(id)}?deleteTelegram=false`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function cleanupUnusedImagesApi(): Promise<{
  removedOrphanRecords: number;
  strippedUnreferencedImages: number;
  reclaimedBytes: number;
}> {
  const res = await fetch('/api/maintenance/cleanup-images', {
    method: 'POST',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function fetchMyAccountApi(params: {
  staffId?: string;
  email?: string;
  phone?: string;
}): Promise<{
  profile: MyAccountProfile;
  source: 'database' | 'memory';
}> {
  const qs = new URLSearchParams();
  if (params.staffId) qs.set('staffId', params.staffId);
  if (params.email) qs.set('email', params.email);
  if (params.phone) qs.set('phone', params.phone);
  const res = await fetch(`/api/my-account?${qs.toString()}`, {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function updateMyAccountApi(payload: UpdateMyAccountPayload): Promise<{
  profile: MyAccountProfile;
  sessionPatch: {
    name: string;
    email: string;
    phone: string;
    roleTitle: string;
  };
  persisted: boolean;
  source: 'database' | 'memory';
}> {
  const res = await fetch('/api/my-account', {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

// ============================================================================
// INTERNAL TELEGRAM BOT SETTINGS API (/api/admin/telegram/*)
// ============================================================================

export interface TelegramAdminConfig {
  enabled: boolean;
  botUsername: string;
  hasBotTokenOverride: boolean;
  hasEnvToken: boolean;
  hasEffectiveToken: boolean;
  tokenSource?: 'override' | 'env' | 'none';
  botTokenValid?: boolean;
  botTokenError?: string | null;
  maskedToken: string;
  proxyUrl?: string;
  welcomeSharePhoneText: string;
  verifiedSuccessText: string;
  orderHeaderText: string;
  orderFooterText: string;
  updatedAt: string | null;
  runtime: {
    configured: boolean;
    enabled: boolean;
    botUsername: string;
    boundUsersCount: number;
    linkedStoresCount?: number;
    pollingActive: boolean;
    botTokenValid?: boolean;
    botTokenError?: string | null;
    tokenSource?: 'override' | 'env' | 'none';
    provider: 'telegram';
    lastPollError: string | null;
    lastPollSuccessAt: string | null;
  };
}

export interface UpdateTelegramSettingsPayload {
  enabled?: boolean;
  botUsername?: string;
  botTokenOverride?: string;
  clearTokenOverride?: boolean;
  proxyUrl?: string;
  welcomeSharePhoneText?: string;
  verifiedSuccessText?: string;
  orderHeaderText?: string;
  orderFooterText?: string;
}

export async function fetchTelegramSettingsApi(): Promise<{
  success: boolean;
  config: TelegramAdminConfig;
}> {
  const res = await fetch('/api/admin/telegram/settings', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function updateTelegramSettingsApi(
  payload: UpdateTelegramSettingsPayload
): Promise<{
  success: boolean;
  config: TelegramAdminConfig;
}> {
  const res = await fetch('/api/admin/telegram/settings', {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function testTelegramBotApi(botToken?: string): Promise<{
  ok: boolean;
  bot?: { id: number; username?: string; first_name?: string };
  webhookUrl?: string;
  error?: string;
}> {
  const res = await fetch('/api/admin/telegram/test-connection', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(botToken ? { botToken } : {}),
  });
  return res.json();
}

export async function sendTelegramTestMessageApi(
  target: string,
  message?: string
): Promise<{
  ok: boolean;
  chatId?: string;
  message: string;
}> {
  const res = await fetch('/api/admin/telegram/send-test', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ target, message }),
  });
  return res.json();
}

// ============================================================================
// PARTNER DASHBOARD TELEGRAM ORDER NOTIFICATIONS API (/api/dashboard/telegram/*)
// ============================================================================

export interface DashboardTelegramStatus {
  ok: boolean;
  linked: boolean;
  enabled: boolean;
  orderChannel?: 'both' | 'telegram' | 'whatsapp' | 'app';
  whatsappConfigured?: boolean;
  telegramSendReady?: boolean;
  pollingActive?: boolean;
  pollingHealthy?: boolean;
  lastPollError?: string | null;
  lastSendError?: string | null;
  lastPollSuccessAt?: number | null;
  botEnabled: boolean;
  botConfigured: boolean;
  botTokenValid?: boolean;
  botTokenError?: string | null;
  botUsername: string;
  configuredBotUsername?: string;
  verifiedBotUsername?: string | null;
  telegramPhone: string;
  telegramUsername: string;
  proxyUrl?: string;
}

export async function fetchDashboardTelegramStatusApi(rid: string): Promise<DashboardTelegramStatus> {
  const res = await fetch(`/api/dashboard/telegram/status?rid=${encodeURIComponent(rid)}`, {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function linkDashboardTelegramApi(
  rid: string,
  phone: string
): Promise<{
  ok: boolean;
  linked: boolean;
  botUrl: string;
  botUsername: string;
  telegramPhone: string;
  telegramUsername?: string;
  message: string;
}> {
  const res = await fetch('/api/dashboard/telegram/link', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid, phone }),
  });
  return res.json();
}

export async function toggleDashboardTelegramApi(
  rid: string,
  enabled: boolean
): Promise<{ ok: boolean; enabled: boolean }> {
  const res = await fetch('/api/dashboard/telegram/toggle', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid, enabled }),
  });
  return parseApiJson(res);
}

export async function unlinkDashboardTelegramApi(rid: string): Promise<{ ok: boolean }> {
  const res = await fetch('/api/dashboard/telegram/unlink', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid }),
  });
  return parseApiJson(res);
}

export async function testDashboardTelegramApi(rid: string): Promise<{ ok: boolean; message: string }> {
  const res = await fetch('/api/dashboard/telegram/test', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid }),
  });
  return res.json();
}

export async function verifyDashboardTelegramApi(rid: string): Promise<{
  ok: boolean;
  diagnosticMessage: string;
  status?: DashboardTelegramStatus;
}> {
  const res = await fetch('/api/dashboard/telegram/verify', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid }),
  });
  return parseApiJson(res);
}

export interface VisitorStatsResponse {
  ok: boolean;
  last24h: number;
  total: number;
  siteLast24h?: number;
  menuLast24h?: number;
  updatedAt?: number;
}

export async function fetchAdminVisitorStatsApi(): Promise<VisitorStatsResponse> {
  const res = await fetch('/api/admin/visitor-stats', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

// ============================================================================
// AI MENU IMPORTER & DEMO REGISTRY API (/api/admin/menu-importer/*)
// ============================================================================

export interface MenuImageRegion {
  imageIndex: number;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface MenuImporterSize {
  name: string;
  price: number;
  calories?: string;
}

export interface MenuImporterExtra {
  name: string;
  price: number;
}

export interface MenuImporterItem {
  name: string;
  description?: string;
  price: number;
  beforePrice?: number;
  calories?: string;
  image?: string;
  imageSearchQuery?: string;
  imageRegion?: MenuImageRegion;
  sizes?: MenuImporterSize[];
  extras?: MenuImporterExtra[];
  choices?: string[];
}

export interface MenuImporterCategory {
  name: string;
  emoji?: string;
  subtitle?: string;
  items: MenuImporterItem[];
}

export interface ExtractedMenuDraft {
  restaurantName: string;
  tagline: string;
  aboutText: string;
  currency: string;
  projectType: string;
  brandColor: string;
  cuisineTags: string[];
  phoneDetected: string;
  prepTime: string;
  deliveryTime: string;
  taxNote: string;
  social?: {
    instagram?: string;
    facebook?: string;
    tiktok?: string;
    whatsapp?: string;
  };
  logoRegion?: MenuImageRegion;
  coverRegion?: MenuImageRegion;
  categories: MenuImporterCategory[];
}

export interface ExtractMenuImagePayload {
  dataBase64: string;
  mimeType: string;
  name?: string;
}

export async function extractMenuFromImagesApi(payload: {
  images: ExtractMenuImagePayload[];
  restaurantNameHint?: string;
  currencyHint?: string;
  projectTypeHint?: string;
  extraNotes?: string;
  generateMissingDescriptions?: boolean;
  detectImages?: boolean;
}): Promise<{
  success: boolean;
  extracted: ExtractedMenuDraft;
}> {
  const res = await fetch('/api/admin/menu-importer/extract', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function autoFillMenuImagesApi(
  items: Array<{ key: string; name: string; searchQuery?: string; categoryName?: string }>
): Promise<{
  success: boolean;
  images: Record<string, string>;
}> {
  const res = await fetch('/api/admin/menu-importer/auto-fill-images', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ items }),
  });
  return parseApiJson(res);
}

export interface PublishImportedMenuPayload {
  mode: 'demo_support' | 'create_new' | 'existing';
  targetRid?: string;
  replaceExisting?: boolean;
  updateRestaurantMeta?: boolean;
  autoFillMissingImages?: boolean;
  projectName?: string;
  ownerName?: string;
  phone?: string;
  password?: string;
  projectType?: string;
  planId?: string;
  planName?: string;
  durationDays?: number;
  isPaid?: boolean;
  slug?: string;
  currency?: string;
  tagline?: string;
  aboutText?: string;
  cuisineTags?: string[];
  prepTime?: string;
  deliveryTime?: string;
  taxNote?: string;
  logo?: string;
  coverImage?: string;
  social?: Record<string, string>;
  viewOnlyMode?: boolean;
  themeShape?: string;
  color?: string;
  categories: MenuImporterCategory[];
}

export interface PublishImportedMenuResult {
  success: boolean;
  mode: 'demo_support' | 'create_new' | 'existing';
  rid: string;
  slug: string;
  menuUrl: string;
  restaurantName: string;
  catsCount: number;
  itemsCount: number;
  persisted?: boolean;
}

export async function publishImportedMenuApi(
  payload: PublishImportedMenuPayload
): Promise<PublishImportedMenuResult> {
  const res = await fetch('/api/admin/menu-importer/publish', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export interface DemoMenuRecord {
  id: string;
  name: string;
  slug: string;
  menuUrl: string;
  logo: string;
  coverImage: string;
  phone: string;
  projectType: string;
  themeShape: string;
  color: string;
  currency: string;
  tagline: string;
  viewOnlyMode: boolean;
  active: boolean;
  createdAt: string;
  demoCreatedAt: number;
  expiresAt: string;
  isExpired: boolean;
  catsCount: number;
  itemsCount: number;
  viewsCount: number;
  ordersCount: number;
  demoCreatedBy: string;
}

export async function fetchDemoMenusApi(): Promise<{
  success: boolean;
  platformSupportPhone: string;
  demos: DemoMenuRecord[];
}> {
  const res = await fetch('/api/admin/menu-importer/demos', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function deleteDemoMenuApi(rid: string): Promise<{
  success: boolean;
  deletedId: string;
  deletedRecords: number;
}> {
  const res = await fetch(`/api/admin/menu-importer/demos/${encodeURIComponent(rid)}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function cleanupExpiredDemoMenusApi(): Promise<{
  success: boolean;
  deletedDemos: number;
  deletedRecords: number;
}> {
  const res = await fetch('/api/admin/menu-importer/demos/cleanup-expired', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({}),
  });
  return parseApiJson(res);
}

export interface TargetAccountMenuSummary {
  rid: string;
  name: string;
  slug: string;
  isPrimary?: boolean;
}

export interface TargetAccountOption {
  id: string;
  source: 'account' | 'restaurant' | 'telegram_only';
  name: string;
  phone: string;
  email?: string;
  rid: string;
  restaurantName: string;
  planId: string;
  planName: string;
  expiresAt: string;
  menusCount: number;
  menus: TargetAccountMenuSummary[];
  active: boolean;
}

export async function fetchImporterTargetAccountsApi(): Promise<{
  success: boolean;
  accounts: TargetAccountOption[];
}> {
  const res = await fetch('/api/admin/menu-importer/target-accounts', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function promoteDemoMenuApi(
  rid: string,
  payload: {
    adoptionType?: 'create_new' | 'attach_existing';
    phone?: string;
    ownerName?: string;
    password?: string;
    slug?: string;
    targetAccountId?: string;
    attachStrategy?: 'add_menu' | 'replace_existing_menu';
    planId?: string;
    durationDays?: number;
  }
): Promise<{
  success: boolean;
  rid: string;
  slug: string;
  menuUrl?: string;
  adoptionType?: string;
  attachStrategy?: string;
  accountName?: string;
}> {
  const res = await fetch(`/api/admin/menu-importer/demos/${encodeURIComponent(rid)}/promote`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export interface DemoMenuDetailsRestaurant {
  id: string;
  name: string;
  slug: string;
  menuUrl: string;
  phone: string;
  projectType: string;
  themeShape: string;
  color: string;
  currency: string;
  tagline: string;
  aboutText: string;
  cuisineTags: string[];
  prepTime: string;
  deliveryTime: string;
  taxNote: string;
  logo: string;
  coverImage: string;
  viewOnlyMode: boolean;
  expiresAt: string;
  createdAt: string;
  isDemoMenu: boolean;
}

export async function fetchDemoMenuDetailsApi(rid: string): Promise<{
  success: boolean;
  restaurant: DemoMenuDetailsRestaurant;
  categories: MenuImporterCategory[];
}> {
  const res = await fetch(`/api/admin/menu-importer/demos/${encodeURIComponent(rid)}`, {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function updateDemoMenuDetailsApi(
  rid: string,
  payload: {
    name: string;
    slug?: string;
    projectType?: string;
    themeShape?: string;
    color?: string;
    currency?: string;
    tagline?: string;
    aboutText?: string;
    prepTime?: string;
    deliveryTime?: string;
    taxNote?: string;
    logo?: string;
    coverImage?: string;
    viewOnlyMode?: boolean;
    categories: MenuImporterCategory[];
  }
): Promise<{
  success: boolean;
  rid: string;
  slug: string;
  menuUrl: string;
  catsCount: number;
  itemsCount: number;
}> {
  const res = await fetch(`/api/admin/menu-importer/demos/${encodeURIComponent(rid)}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function updateDemoMenuSlugApi(
  rid: string,
  slug: string
): Promise<{
  success: boolean;
  rid: string;
  slug: string;
  menuUrl: string;
}> {
  const res = await fetch(`/api/admin/menu-importer/demos/${encodeURIComponent(rid)}/slug`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ slug }),
  });
  return parseApiJson(res);
}

// ============================================================================
// PLATFORM OWNER DATABASE MONITORING & TABLE EDITOR API (/api/admin/database/*)
// ============================================================================

export type AdminDbTableName =
  | 'restaurants'
  | 'accounts'
  | 'menu_categories'
  | 'menu_items'
  | 'orders'
  | 'change_logs'
  | 'telegram_links'
  | 'app_kv';

export interface AdminDbTableStat {
  tableName: AdminDbTableName;
  labelAr: string;
  rowCount: number;
  dataBytes: number;
  indexBytes: number;
  totalBytes: number;
  indexCount: number;
}

export interface AdminDbOverviewResponse {
  success: boolean;
  configured: boolean;
  connected: boolean;
  driver: 'database' | 'memory';
  host: string;
  database: string;
  user: string;
  strategy: string;
  detectedClientIps: string[];
  hostingerFixHint?: string;
  pool: {
    connectionLimit: number;
    totalConnections: number;
    freeConnections: number;
    activeConnections: number;
    queuedRequests: number;
  };
  metrics: {
    totalQueries: number;
    failedQueries: number;
    slowQueries: number;
    queriesLastMinute: number;
    avgQueryMs: number;
    pressureLevel: 'low' | 'moderate' | 'high';
  };
  tables: AdminDbTableStat[];
  recentErrors: Array<{ at: number; context: string; message: string }>;
  lastMysqlError?: string;
}

export interface AdminDbTableRowItem {
  id: string;
  summary: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface AdminDbTableRowsResponse {
  success: boolean;
  table: AdminDbTableName;
  source: 'database' | 'memory';
  page: number;
  limit: number;
  total: number;
  rows: AdminDbTableRowItem[];
}

export async function fetchAdminDatabaseOverviewApi(): Promise<AdminDbOverviewResponse> {
  const res = await fetch('/api/admin/database/overview', {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function reconnectAdminDatabaseApi(): Promise<{
  success: boolean;
  checkResult: Record<string, unknown>;
  bootstrapResult?: {
    owner: { promotedCount: number; matchedIds: string[] };
    demoUpdated: boolean;
    hmoSeededCount: number;
  } | null;
  overview: AdminDbOverviewResponse;
}> {
  const res = await fetch('/api/admin/database/reconnect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({}),
  });
  return parseApiJson(res);
}

export async function fetchAdminDatabaseTableRowsApi(
  table: AdminDbTableName,
  params?: { page?: number; limit?: number; search?: string }
): Promise<AdminDbTableRowsResponse> {
  const qs = new URLSearchParams();
  if (params?.page) qs.set('page', String(params.page));
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.search) qs.set('search', params.search);
  const queryStr = qs.toString();
  const res = await fetch(`/api/admin/database/tables/${encodeURIComponent(table)}/rows${queryStr ? `?${queryStr}` : ''}`, {
    method: 'GET',
    headers: getAuthHeaders(),
    credentials: 'include',
    cache: 'no-store',
  });
  return parseApiJson(res);
}

export async function updateAdminDatabaseTableRowApi(
  table: AdminDbTableName,
  id: string,
  payload: Record<string, unknown>
): Promise<{ success: boolean; source: 'database' | 'memory'; row?: Record<string, unknown> }> {
  const res = await fetch(`/api/admin/database/tables/${encodeURIComponent(table)}/rows/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  return parseApiJson(res);
}

export async function deleteAdminDatabaseTableRowApi(
  table: AdminDbTableName,
  id: string
): Promise<{ success: boolean; deleted: boolean; source: 'database' | 'memory' }> {
  const res = await fetch(`/api/admin/database/tables/${encodeURIComponent(table)}/rows/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders({
      'Content-Type': 'application/json',
      'x-confirm-delete': 'true',
    }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ confirm: true }),
  });
  return parseApiJson(res);
}









