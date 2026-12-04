/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import {
  applyChanges,
  deleteInternalStoreItem,
  deleteRecordPhysicallyFromStore,
  formatStoreError,
  getDatabaseAdapter,
  readAll,
  readPrefixFromStore,
  recordChangeLog,
  upsertRecordInStore,
} from './db/store.ts';
import {
  checkMysqlWriteReady,
  deleteAdminDatabaseTableRow,
  ensureMysqlPersistenceReady,
  getAdminDatabaseOverview,
  getLastMysqlError,
  isAllowedAdminDbTable,
  listAdminDatabaseTableRows,
  runMysqlDbCheck,
  updateAdminDatabaseTableRow,
} from './db/mysql.ts';
import {
  CAP_BURGER_ACCOUNT_ID,
  ensureCapBurgerAdminAccount,
  ensurePlatformDataPersistedToMysql,
  ensurePrimaryPlatformOwnerAccount,
  isCapBurgerAdminPhone,
  isPrimaryPlatformOwnerPhone,
} from './owner-bootstrap.ts';
import {
  extractMenuFromImagesWithGemini,
  MenuImporterError,
  type InputMenuImage,
} from './menu-ai-importer.ts';
import {
  deleteTelegramUserByPhone,
  getAdminTelegramConfig,
  listTelegramUsers,
  normalizePhoneKeys,
  sendTelegramTestMessage,
  testTelegramBotConnection,
  updateAdminTelegramConfig,
  type TelegramUserRecord,
} from './telegram-otp.ts';
import {
  clearAuthSessionsByTarget,
  FULL_OWNER_PERMISSIONS,
  hashPasswordScrypt,
  matchesPhoneCandidates,
  normalizeHierarchicalPermissions,
  requireAdminOrStaff,
} from './auth.ts';
import {
  collectTakenMenuSlugs,
  generateUniqueMenuCode,
  getSubdomainRulesFromStore,
  isValidSixCharCode,
  sanitizeSubdomainValue,
  SYSTEM_RESERVED_SUBDOMAINS,
} from './subdomain.ts';

const PROTECTED_OWNER_ACCOUNT_ID = 'acc_admin_owner';

function accountMatchesPhoneHelper(
  acc: StoredAccountRecord | null | undefined,
  fn: (val: unknown) => boolean
): boolean {
  if (!acc) return false;
  return [acc.phone, acc.ph, acc.projectPhone, acc.em, acc.e, acc.u, acc.username].some((c) => fn(c));
}

function isProtectedOwnerRecord(acc: StoredAccountRecord | null | undefined): boolean {
  if (!acc) return false;
  if (acc.id === PROTECTED_OWNER_ACCOUNT_ID || acc.id === CAP_BURGER_ACCOUNT_ID) return true;
  if (accountMatchesPhoneHelper(acc, isPrimaryPlatformOwnerPhone)) return true;
  if (accountMatchesPhoneHelper(acc, isCapBurgerAdminPhone)) return true;
  return false;
}

export interface StaffPermissionsPayload {
  canViewHome?: boolean;
  canManageRestaurants?: boolean;
  canCreatePartner?: boolean;
  canEditPartnerPlan?: boolean;
  canSuspendPartner?: boolean;
  canEditPartnerProfile?: boolean;
  canEditPartnerLinks?: boolean;
  canImpersonatePartner?: boolean;
  canDeletePartner?: boolean;
  canUseNotes?: boolean;
  canManagePlans?: boolean;
  canManageStaff?: boolean;
  canManageSettings?: boolean;
  canEditTabLabels?: boolean;
  canReorderTabs?: boolean;
  canManageThemeMode?: boolean;
  canManageSubdomains?: boolean;
  canRunMaintenance?: boolean;
  canManageFinance?: boolean;
  [key: string]: unknown;
}

export interface StoredStaffRecord {
  id: string;
  name: string;
  email: string;
  phone?: string;
  roleTitle: string;
  active: boolean;
  permissions: StaffPermissionsPayload;
  passwordHash?: string;
  pw?: string;
  createdAt?: string;
  updatedAt?: string;
  lastLogin?: string;
  [key: string]: unknown;
}

export interface StoredAccountRecord {
  id?: string;
  u?: string;
  username?: string;
  em?: string;
  e?: string;
  n?: string;
  phone?: string;
  ph?: string;
  projectPhone?: string;
  projectName?: string;
  projectType?: string;
  roleTitle?: string;
  pw?: string;
  rid?: string;
  extraRids?: string[];
  at?: string;
  r?: string;
  created?: string | number;
  createdAt?: number | string;
  updatedAt?: string;
  admin?: boolean;
  active?: boolean;
  authMethod?: string;
  telegramVerified?: boolean;
  [key: string]: unknown;
}

interface StoredRestaurantRecord {
  id?: string;
  n?: string;
  ph?: string;
  ow?: string;
  p?: string;
  planId?: string;
  e?: string;
  a?: number;
  done?: number;
  isPaid?: boolean;
  verifiedPartner?: boolean;
  projectType?: string;
  slug?: string;
  subdomain?: string;
  social?: {
    instagram?: string;
    facebook?: string;
    tiktok?: string;
    x?: string;
    whatsapp?: string;
  };
  parentRid?: string;
  isBranch?: boolean;
  isDemoMenu?: boolean;
  demoSource?: string;
  demoCreatedBy?: string;
  demoCreatedAt?: number;
  logo?: string;
  coverImages?: string[];
  createdAt?: string | number;
  created?: string | number;
  [key: string]: unknown;
}

interface StoredPlanSettingsRecord {
  list?: Array<{
    id?: string;
    n?: string;
    pr?: number;
  }>;
}

function hashCredential(_identifier: string, password: string): string {
  return hashPasswordScrypt(password);
}

function isValidRecordId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_.-]+$/.test(id);
}

function sanitizePermissions(input: unknown): StaffPermissionsPayload {
  return normalizeHierarchicalPermissions(input);
}

function sanitizeSocialInput(input: unknown): StoredRestaurantRecord['social'] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const s = input as Record<string, unknown>;
  const cleanUrl = (v: unknown) => {
    const str = String(v || '').trim().slice(0, 300);
    if (!str) return '';
    if (/^(javascript|data|vbscript):/i.test(str)) return '';
    return str;
  };
  return {
    instagram: cleanUrl(s.instagram),
    facebook: cleanUrl(s.facebook),
    tiktok: cleanUrl(s.tiktok),
    x: cleanUrl(s.x),
    whatsapp: cleanUrl(s.whatsapp),
  };
}

function sanitizeStaffForClient(rec: StoredStaffRecord & { id: string }) {
  const { passwordHash, pw, ...rest } = rec;
  return {
    ...rest,
    id: rec.id,
    name: String(rec.name || '').trim(),
    email: String(rec.email || '').trim().toLowerCase(),
    phone: String(rec.phone || '').trim(),
    roleTitle: String(rec.roleTitle || 'مشرف الدعم والعمليات').trim(),
    active: rec.active !== false,
    permissions: sanitizePermissions(rec.permissions),
    createdAt: rec.createdAt || new Date().toISOString().slice(0, 10),
    hasPassword: Boolean(passwordHash || pw),
  };
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysFromDate(days: number, baseIso?: string): string {
  const safeDays = Math.max(1, Math.min(3650, Math.round(days)));
  const now = new Date();
  const base = baseIso && /^\d{4}-\d{2}-\d{2}$/.test(baseIso) && baseIso > todayIsoDate()
    ? new Date(`${baseIso}T00:00:00Z`)
    : now;
  base.setUTCDate(base.getUTCDate() + safeDays);
  return base.toISOString().slice(0, 10);
}

function generateStaffId(): string {
  return `stf_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function generateUid(prefix = ''): string {
  return `${prefix}${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function normalizePhoneMatchSet(phone: string): Set<string> {
  const keys = normalizePhoneKeys(phone);
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits) keys.push(digits);
  return new Set(keys.filter(Boolean));
}

function formatRegistrationDate(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'number' && Number.isFinite(val)) {
    return new Date(val).toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  if (/^\d{10,13}$/.test(str)) {
    const ms = str.length === 10 ? Number(str) * 1000 : Number(str);
    return new Date(ms).toISOString().slice(0, 10);
  }
  return str.slice(0, 10);
}

function resolveProjectTypeLabel(
  rawType: string | undefined,
  role: 'admin' | 'partner' | 'demo' | 'telegram_only',
  hasRestaurant: boolean
): string {
  if (role === 'admin' && !hasRestaurant) return 'إدارة المنصة';
  if (role === 'demo') return 'تجريبي';
  if (role === 'telegram_only') return 'مسجل تيليجرام';
  const t = String(rawType || '').trim().toLowerCase();
  switch (t) {
    case 'restaurant':
      return 'مطعم';
    case 'store':
      return 'متجر إلكتروني';
    case 'cafe':
      return 'كافيه ومشروبات';
    case 'sweets':
    case 'bakery':
      return 'حلويات ومخبوزات';
    case 'market':
      return 'سوبرماركت';
    case 'other':
      return 'مشروع آخر';
    default:
      return hasRestaurant ? 'مطعم' : 'غير محدد';
  }
}

interface AccountViewBuildOptions {
  currentAccountId?: string;
  countsByRid?: Map<string, { items: number; cats: number; orders: number }>;
}

export interface AccountMenuSummary {
  rid: string;
  name: string;
  slug?: string;
  subdomain?: string;
  isBranch?: boolean;
  active?: boolean;
}

function collectAccountMenus(
  primaryRid: string | undefined,
  ownerPhoneCandidates: string[],
  restaurants: Array<StoredRestaurantRecord & { id: string }>,
  restById: Map<string, StoredRestaurantRecord & { id: string }>,
  extraRids: string[] = []
): AccountMenuSummary[] {
  const seen = new Set<string>();
  const out: AccountMenuSummary[] = [];
  const pushMenu = (r: (StoredRestaurantRecord & { id: string }) | undefined) => {
    if (!r || r.deleted === true || seen.has(r.id)) return;
    seen.add(r.id);
    const sub = sanitizeSubdomainValue(String(r.subdomain || '')) || undefined;
    const rawSlug = sanitizeSubdomainValue(String(r.slug || ''));
    const slug = r.id === 'demo' && (!rawSlug || rawSlug === 'cap-burger') ? 'cap' : (rawSlug || (r.id === 'demo' ? 'cap' : undefined));
    out.push({
      rid: r.id,
      name: String(r.n || r.id).trim(),
      slug,
      subdomain: sub,
      isBranch: Boolean(r.isBranch || r.parentRid),
      active: r.a !== 0,
    });
  };

  if (primaryRid) {
    pushMenu(restById.get(primaryRid));
    for (const r of restaurants) {
      if (r.parentRid === primaryRid && r.deleted !== true) {
        pushMenu(r);
      }
    }
  }

  for (const extraRid of extraRids) {
    const cleanExtra = String(extraRid || '').trim();
    if (!cleanExtra) continue;
    pushMenu(restById.get(cleanExtra));
    for (const r of restaurants) {
      if (r.parentRid === cleanExtra && r.deleted !== true) {
        pushMenu(r);
      }
    }
  }

  const phoneSet = new Set<string>();
  for (const cand of ownerPhoneCandidates) {
    if (!cand || cand === '-') continue;
    for (const k of normalizePhoneMatchSet(cand)) {
      phoneSet.add(k);
    }
  }
  if (phoneSet.size > 0) {
    for (const r of restaurants) {
      if (r.id === 'demo' || r.deleted === true || seen.has(r.id)) continue;
      const rPhones = [r.ph, r.ow]
        .filter((x): x is string => Boolean(x))
        .flatMap((x) => Array.from(normalizePhoneMatchSet(x)));
      if (rPhones.some((k) => phoneSet.has(k))) {
        pushMenu(r);
      }
    }
  }

  return out;
}

function buildAdminAccountsView(
  accounts: Array<StoredAccountRecord & { id: string }>,
  restaurants: Array<StoredRestaurantRecord & { id: string }>,
  telegramUsers: TelegramUserRecord[],
  options?: AccountViewBuildOptions
) {
  const restById = new Map<string, StoredRestaurantRecord & { id: string }>();
  for (const r of restaurants) {
    restById.set(r.id, r);
  }

  const tgByKey = new Map<string, TelegramUserRecord>();
  for (const tg of telegramUsers) {
    for (const key of normalizePhoneMatchSet(tg.phone)) {
      if (!tgByKey.has(key)) {
        tgByKey.set(key, tg);
      }
    }
    if (tg.normalizedPhone && !tgByKey.has(tg.normalizedPhone)) {
      tgByKey.set(tg.normalizedPhone, tg);
    }
  }

  const matchedTelegramPrimaryKeys = new Set<string>();
  const matchedRestaurantIds = new Set<string>();

  const accountEntries = accounts.map((acc) => {
    const rawPhone = String(acc.phone || acc.ph || acc.projectPhone || '').trim();
    const rawIdentifier = String(acc.em || acc.username || acc.e || acc.u || '').trim();
    const lookupPhone = rawPhone || (/^\+?\d[\d\s-]{6,}$/.test(rawIdentifier) ? rawIdentifier : '');

    let linkedTg: TelegramUserRecord | undefined;
    for (const cand of [lookupPhone, rawIdentifier].filter(Boolean)) {
      for (const k of normalizePhoneMatchSet(cand)) {
        const hit = tgByKey.get(k);
        if (hit) {
          linkedTg = hit;
          break;
        }
      }
      if (linkedTg) break;
    }
    if (linkedTg) {
      matchedTelegramPrimaryKeys.add(linkedTg.normalizedPhone || linkedTg.phone);
    }

    const isPrimaryOwnerAcc =
      acc.id === PROTECTED_OWNER_ACCOUNT_ID || accountMatchesPhoneHelper(acc, isPrimaryPlatformOwnerPhone);
    const isCapBurgerAcc =
      acc.id === CAP_BURGER_ACCOUNT_ID || accountMatchesPhoneHelper(acc, isCapBurgerAdminPhone);

    const rid = isPrimaryOwnerAcc
      ? undefined
      : isCapBurgerAcc
      ? 'demo'
      : acc.rid
      ? String(acc.rid)
      : undefined;
    const accExtraRids = isPrimaryOwnerAcc
      ? []
      : Array.isArray(acc.extraRids)
      ? acc.extraRids.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const linkedRest = rid ? restById.get(rid) : undefined;
    if (linkedRest && linkedRest.id !== 'demo') {
      matchedRestaurantIds.add(linkedRest.id);
    }
    for (const extraRid of accExtraRids) {
      if (extraRid !== 'demo' && restById.has(extraRid)) {
        matchedRestaurantIds.add(extraRid);
      }
    }

    const isAdmin = Boolean(
      acc.admin === true ||
      acc.r === 'admin' ||
      String(acc.id).startsWith('acc_admin_') ||
      isPrimaryOwnerAcc ||
      isCapBurgerAcc
    );
    const isProtected = isProtectedOwnerRecord(acc);
    const isCurrentUser = Boolean(options?.currentAccountId && acc.id === options.currentAccountId);
    const counts = rid ? options?.countsByRid?.get(rid) : undefined;
    const itemsCount = counts?.items ?? 0;
    const catsCount = counts?.cats ?? 0;
    const ordersCount = counts?.orders ?? 0;
    const hasOwnedMenu = Boolean(!isAdmin && rid && rid !== 'demo' && linkedRest);
    const isSelfRegisteredMenuOwner = Boolean(
      hasOwnedMenu &&
        (acc.authMethod === 'telegram_bot' ||
          acc.telegramVerified === true ||
          Boolean(linkedTg) ||
          linkedRest?.done === 1 ||
          itemsCount > 0)
    );

    const accountActive = acc.active !== false;
    const restActive = linkedRest ? linkedRest.a !== 0 : true;
    const isActive = isProtected ? true : accountActive && (isAdmin || restActive);

    const role: 'admin' | 'partner' | 'demo' = isAdmin ? 'admin' : 'partner';
    const roleLabel = isPrimaryOwnerAcc
      ? 'مالك المنصة'
      : isCapBurgerAcc
      ? 'مدير المنصة'
      : isProtected
      ? 'مالك المنصة'
      : isAdmin
      ? 'مدير عام'
      : 'شريك متجر';

    const registrationDate =
      formatRegistrationDate(acc.at || acc.created || acc.createdAt) ||
      (linkedTg?.linkedAt ? formatRegistrationDate(linkedTg.linkedAt) : '');

    const rawProjectType = isPrimaryOwnerAcc
      ? ''
      : String(linkedRest?.projectType || acc.projectType || '').trim();
    const resolvedProjectName = isPrimaryOwnerAcc
      ? 'إدارة المنصة'
      : String(
          linkedRest?.n || acc.projectName || (isAdmin && !linkedRest ? 'إدارة المنصة' : '')
        ).trim();

    const menus = isPrimaryOwnerAcc
      ? []
      : collectAccountMenus(
          rid,
          isAdmin ? [] : [lookupPhone, rawIdentifier],
          restaurants,
          restById,
          accExtraRids
        );
    const explicitSubdomain = isPrimaryOwnerAcc
      ? undefined
      : sanitizeSubdomainValue(String(linkedRest?.subdomain || '')) ||
        menus.find((m) => m.subdomain)?.subdomain ||
        undefined;
    const explicitSlug = isPrimaryOwnerAcc
      ? undefined
      : (() => {
          const s = sanitizeSubdomainValue(String(linkedRest?.slug || ''));
          if (rid === 'demo' && (!s || s === 'cap-burger')) return 'cap';
          return s || (rid === 'demo' ? 'cap' : undefined);
        })();

    return {
      id: acc.id,
      source: 'account' as const,
      name: isPrimaryOwnerAcc
        ? /^1{5,}$/.test(String(acc.n || '').trim())
          ? 'مدير المنصة'
          : String(acc.n || 'مدير المنصة').trim()
        : String(acc.n || acc.projectName || linkedRest?.n || acc.username || acc.em || 'مستخدم').trim(),
      phone: lookupPhone || rawIdentifier || '-',
      identifier: rawIdentifier || lookupPhone || acc.id,
      email: String(acc.em || acc.e || '').trim(),
      role,
      roleLabel,
      status: isActive ? ('active' as const) : ('suspended' as const),
      statusLabel: isActive ? 'فعّال' : 'موقوف',
      active: isActive,
      registrationDate,
      rid,
      done: linkedRest ? (linkedRest.done === 1 ? 1 : 0) : 1,
      restaurantName: linkedRest?.n ? String(linkedRest.n) : undefined,
      projectName: resolvedProjectName || undefined,
      projectType: rawProjectType || (linkedRest ? 'restaurant' : undefined),
      projectTypeLabel: resolveProjectTypeLabel(rawProjectType, role, Boolean(linkedRest)),
      planId: linkedRest?.planId ? String(linkedRest.planId) : undefined,
      planName: linkedRest?.p ? String(linkedRest.p) : undefined,
      isPaid: Boolean(linkedRest?.isPaid),
      verifiedPartner: Boolean(linkedRest?.verifiedPartner),
      expiresAt: linkedRest?.e ? String(linkedRest.e) : undefined,
      restaurantActive: linkedRest ? linkedRest.a !== 0 : undefined,
      slug: explicitSlug,
      subdomain: explicitSubdomain,
      menus,
      social: linkedRest?.social || undefined,
      telegramLinked: Boolean(linkedTg || acc.telegramVerified),
      telegramUsername: linkedTg?.username || undefined,
      telegramChatId: linkedTg?.chatId ? String(linkedTg.chatId) : undefined,
      telegramLinkedAt: linkedTg?.linkedAt ? formatRegistrationDate(linkedTg.linkedAt) : undefined,
      lastSentAt: linkedTg?.lastSentAt ? formatRegistrationDate(linkedTg.lastSentAt) : undefined,
      hasPassword: Boolean(acc.pw),
      isProtected,
      isCurrentUser,
      authMethod: String(acc.authMethod || (linkedTg ? 'telegram' : isAdmin ? 'admin' : 'manual')),
      itemsCount,
      catsCount,
      ordersCount,
      hasOwnedMenu,
      isSelfRegisteredMenuOwner,
      permissionsSummary: isPrimaryOwnerAcc
        ? 'سيادة كاملة (مالك المنصة — بدون منيو)'
        : isCapBurgerAcc
        ? 'مدير المنصة · كاب برجر (محمي)'
        : isProtected
        ? 'سيادة كاملة (المالك)'
        : isAdmin
        ? 'صلاحيات إدارية كاملة'
        : linkedRest
        ? `إدارة متجر: ${linkedRest.n || acc.rid}`
        : 'حساب شريك',
    };
  });

  // Include standalone restaurants/* that do not have an accounts/* row (exclude demo, AI demos, and sub-branches)
  const standaloneRestaurantEntries = restaurants
    .filter((r) => r.id !== 'demo' && !r.isDemoMenu && !r.isBranch && !r.parentRid && !matchedRestaurantIds.has(r.id))
    .map((r) => {
      const rPhone = String(r.ph || '').trim();
      let linkedTg: TelegramUserRecord | undefined;
      if (rPhone) {
        for (const k of normalizePhoneMatchSet(rPhone)) {
          const hit = tgByKey.get(k);
          if (hit) {
            linkedTg = hit;
            break;
          }
        }
      }
      if (linkedTg) {
        matchedTelegramPrimaryKeys.add(linkedTg.normalizedPhone || linkedTg.phone);
      }

      const isActive = r.a !== 0;
      const rawProjectType = String(r.projectType || 'restaurant').trim();
      const counts = options?.countsByRid?.get(r.id);
      const itemsCount = counts?.items ?? 0;
      const catsCount = counts?.cats ?? 0;
      const ordersCount = counts?.orders ?? 0;

      const menus = collectAccountMenus(r.id, [rPhone], restaurants, restById);
      const explicitSub =
        sanitizeSubdomainValue(String(r.subdomain || '')) ||
        menus.find((m) => m.subdomain)?.subdomain ||
        undefined;

      return {
        id: `rest_${r.id}`,
        source: 'restaurant' as const,
        name: String(r.ow || r.n || 'شريك').trim(),
        phone: rPhone || '-',
        identifier: rPhone || r.id,
        email: '',
        role: 'partner' as const,
        roleLabel: 'شريك متجر',
        status: isActive ? ('active' as const) : ('suspended' as const),
        statusLabel: isActive ? 'فعّال' : 'موقوف',
        active: isActive,
        registrationDate: formatRegistrationDate(r.createdAt || r.created) || '',
        rid: r.id,
        done: r.done === 1 ? 1 : 0,
        restaurantName: String(r.n || '').trim() || undefined,
        projectName: String(r.n || '').trim() || 'مشروع بدون اسم',
        projectType: rawProjectType,
        projectTypeLabel: resolveProjectTypeLabel(rawProjectType, 'partner', true),
        planId: r.planId ? String(r.planId) : undefined,
        planName: r.p ? String(r.p) : 'الباقة الاقتصادية',
        isPaid: Boolean(r.isPaid),
        verifiedPartner: Boolean(r.verifiedPartner),
        expiresAt: r.e ? String(r.e) : undefined,
        restaurantActive: isActive,
        slug: sanitizeSubdomainValue(String(r.slug || '')) || undefined,
        subdomain: explicitSub,
        menus,
        social: r.social || undefined,
        telegramLinked: Boolean(linkedTg),
        telegramUsername: linkedTg?.username || undefined,
        telegramChatId: linkedTg?.chatId ? String(linkedTg.chatId) : undefined,
        telegramLinkedAt: linkedTg?.linkedAt ? formatRegistrationDate(linkedTg.linkedAt) : undefined,
        lastSentAt: linkedTg?.lastSentAt ? formatRegistrationDate(linkedTg.lastSentAt) : undefined,
        hasPassword: false,
        isProtected: false,
        isCurrentUser: false,
        authMethod: linkedTg ? 'telegram' : 'manual',
        itemsCount,
        catsCount,
        ordersCount,
        hasOwnedMenu: true,
        isSelfRegisteredMenuOwner: Boolean(linkedTg || r.done === 1 || itemsCount > 0),
        permissionsSummary: `إدارة متجر: ${r.n || r.id}`,
      };
    });

  // Also include Telegram-only registered users who don't yet have a matching accounts/* or restaurants/* record
  const telegramOnlyEntries = telegramUsers
    .filter((tg) => !matchedTelegramPrimaryKeys.has(tg.normalizedPhone || tg.phone))
    .map((tg) => {
      const pk = tg.normalizedPhone || tg.phone.replace(/\D/g, '') || tg.phone;
      return {
        id: `tg_${pk}`,
        source: 'telegram_only' as const,
        name: String(tg.firstName || (tg.username ? `@${tg.username}` : 'مسجل عبر تيليجرام')).trim(),
        phone: tg.phone,
        identifier: tg.phone,
        email: '',
        role: 'telegram_only' as const,
        roleLabel: 'مسجل تيليجرام',
        status: 'telegram_verified' as const,
        statusLabel: 'موثق بتيليجرام',
        active: true,
        registrationDate: formatRegistrationDate(tg.linkedAt),
        rid: undefined,
        done: 0,
        restaurantName: undefined,
        projectName: undefined,
        projectType: 'telegram_only',
        projectTypeLabel: 'مسجل تيليجرام',
        planId: undefined,
        planName: undefined,
        isPaid: false,
        verifiedPartner: false,
        expiresAt: undefined,
        restaurantActive: undefined,
        telegramLinked: true,
        telegramUsername: tg.username || undefined,
        telegramChatId: String(tg.chatId),
        telegramLinkedAt: formatRegistrationDate(tg.linkedAt),
        lastSentAt: tg.lastSentAt ? formatRegistrationDate(tg.lastSentAt) : undefined,
        hasPassword: false,
        isProtected: false,
        isCurrentUser: false,
        authMethod: 'telegram_bot',
        itemsCount: 0,
        catsCount: 0,
        ordersCount: 0,
        hasOwnedMenu: false,
        isSelfRegisteredMenuOwner: false,
        permissionsSummary: 'ربط بوت التحقق (بانتظار إكمال التسجيل)',
      };
    });

  const dedupedAccountEntries: typeof accountEntries = [];
  let seenPrimaryOwnerEntry = false;
  const sortedAccountEntries = [...accountEntries].sort((a, b) => {
    const aCanon = a.id === PROTECTED_OWNER_ACCOUNT_ID ? 0 : 1;
    const bCanon = b.id === PROTECTED_OWNER_ACCOUNT_ID ? 0 : 1;
    if (aCanon !== bCanon) return aCanon - bCanon;
    return 0;
  });
  for (const entry of sortedAccountEntries) {
    const isPrim =
      entry.id === PROTECTED_OWNER_ACCOUNT_ID || isPrimaryPlatformOwnerPhone(entry.phone);
    if (isPrim) {
      if (seenPrimaryOwnerEntry) continue;
      seenPrimaryOwnerEntry = true;
    }
    dedupedAccountEntries.push(entry);
  }

  const combined = [...dedupedAccountEntries, ...standaloneRestaurantEntries, ...telegramOnlyEntries].sort((a, b) => {
    if (a.isProtected && !b.isProtected) return -1;
    if (!a.isProtected && b.isProtected) return 1;
    return (b.registrationDate || '').localeCompare(a.registrationDate || '');
  });

  const todayStr = todayIsoDate();
  const stats = {
    total: combined.length,
    active: combined.filter((c) => c.active).length,
    suspended: combined.filter((c) => !c.active || (c.expiresAt && c.expiresAt < todayStr)).length,
    telegramVerified: combined.filter((c) => c.telegramLinked).length,
    admins: combined.filter((c) => c.role === 'admin').length,
    partners: combined.filter((c) => c.role === 'partner' || Boolean(c.rid && c.rid !== 'demo')).length,
    paid: combined.filter((c) => c.isPaid && c.rid !== 'demo').length,
  };

  return { accounts: combined, stats };
}

function getAdminDbErrorStatus(_err: unknown): number {
  return 500;
}

export function createAdminRouter(): Router {
  const router = Router();

  // ============================================================================
  // 1. PERSISTENT STAFF MANAGEMENT ROUTES (/api/staff)
  // ============================================================================
  router.get('/api/staff', requireAdminOrStaff('canManageStaff'), async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { items, source, error } = await readPrefixFromStore<StoredStaffRecord>('staff/');
      const staff = items
        .map(sanitizeStaffForClient)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || a.name.localeCompare(b.name));

      return res.json({
        success: true,
        staff,
        total: staff.length,
        source,
        ...(error ? { error } : {}),
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في جلب قائمة الموظفين';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.post('/api/staff', requireAdminOrStaff('canManageStaff'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const name = String(body.name || '').trim();
      const phone = String(body.phone || body.email || '').trim();
      const email = phone.toLowerCase();
      const roleTitle = String(body.roleTitle || 'مشرف الدعم والعمليات').trim();
      const password = String(body.password || '').trim();
      const active = body.active !== false;
      const permissions = sanitizePermissions(body.permissions);

      if (!name) {
        return res.status(400).json({ success: false, error: 'اسم الموظف مطلوب' });
      }
      if (!phone) {
        return res.status(400).json({ success: false, error: 'رقم الهاتف مطلوب' });
      }
      if (password.length < 8) {
        return res.status(400).json({ success: false, error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)' });
      }

      const existingRes = await readPrefixFromStore<StoredStaffRecord>('staff/');
      const phoneKeys = normalizePhoneMatchSet(phone);
      const duplicatePhone = existingRes.items.find((s) => {
        const candidates = [String(s.phone || ''), String(s.email || '')].filter(Boolean);
        for (const cand of candidates) {
          for (const k of normalizePhoneMatchSet(cand)) {
            if (phoneKeys.has(k)) return true;
          }
        }
        return false;
      });
      if (duplicatePhone) {
        return res.status(409).json({
          success: false,
          error: 'يوجد موظف آخر مسجل بنفس رقم الهاتف',
        });
      }

      const requestedId = String(body.id || '').trim();
      const id = requestedId && isValidRecordId(requestedId) ? requestedId : generateStaffId();
      const nowIso = new Date().toISOString();

      const newRecord: StoredStaffRecord = {
        id,
        name,
        email,
        phone,
        roleTitle,
        active,
        permissions,
        passwordHash: hashCredential(phone, password),
        createdAt: todayIsoDate(),
        updatedAt: nowIso,
      };

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      const saveResult = await upsertRecordInStore(`staff/${id}`, newRecord);
      if (!saveResult.ok || (dbGuard.configured && !saveResult.persisted)) {
        return res.status(502).json({
          success: false,
          error: saveResult.error || getLastMysqlError() || 'تعذر حفظ بيانات الموظف في قاعدة البيانات',
        });
      }

      return res.status(201).json({
        success: true,
        staff: sanitizeStaffForClient({ ...newRecord, id }),
        persisted: saveResult.persisted,
        source: saveResult.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في إنشاء حساب الموظف';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.put('/api/staff/:id', requireAdminOrStaff('canManageStaff'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidRecordId(id)) {
        return res.status(400).json({ success: false, error: 'معرّف الموظف غير صالح' });
      }

      const existingRes = await readPrefixFromStore<StoredStaffRecord>('staff/');
      const existing = existingRes.items.find((s) => s.id === id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود في قاعدة البيانات' });
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const name = body.name !== undefined ? String(body.name || '').trim() : existing.name;
      const phone =
        body.phone !== undefined
          ? String(body.phone || '').trim()
          : body.email !== undefined
          ? String(body.email || '').trim()
          : String(existing.phone || existing.email || '').trim();
      const roleTitle =
        body.roleTitle !== undefined
          ? String(body.roleTitle || '').trim()
          : String(existing.roleTitle || 'مشرف الدعم والعمليات');
      const active = body.active !== undefined ? Boolean(body.active) : existing.active !== false;
      const permissions =
        body.permissions !== undefined
          ? sanitizePermissions(body.permissions)
          : sanitizePermissions(existing.permissions);
      const newPassword = body.password !== undefined ? String(body.password || '').trim() : '';

      if (!name) {
        return res.status(400).json({ success: false, error: 'اسم الموظف مطلوب' });
      }
      if (!phone) {
        return res.status(400).json({ success: false, error: 'رقم الهاتف مطلوب' });
      }
      if (newPassword && newPassword.length < 8) {
        return res.status(400).json({ success: false, error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)' });
      }

      const phoneKeys = normalizePhoneMatchSet(phone);
      const duplicatePhone = existingRes.items.find((s) => {
        if (s.id === id) return false;
        const candidates = [String(s.phone || ''), String(s.email || '')].filter(Boolean);
        for (const cand of candidates) {
          for (const k of normalizePhoneMatchSet(cand)) {
            if (phoneKeys.has(k)) return true;
          }
        }
        return false;
      });
      if (duplicatePhone) {
        return res.status(409).json({
          success: false,
          error: 'يوجد موظف آخر مسجل بنفس رقم الهاتف',
        });
      }

      const passwordHash = newPassword
        ? hashCredential(phone, newPassword)
        : existing.passwordHash || existing.pw;
      const nextEmail = newPassword ? phone.toLowerCase() : String(existing.email || phone).trim().toLowerCase();

      const updatedRecord: StoredStaffRecord = {
        ...existing,
        id,
        name,
        email: nextEmail,
        phone,
        roleTitle: roleTitle || existing.roleTitle,
        active,
        permissions,
        ...(passwordHash ? { passwordHash } : {}),
        updatedAt: new Date().toISOString(),
      };

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      const saveResult = await upsertRecordInStore(`staff/${id}`, updatedRecord);
      if (!saveResult.ok || (dbGuard.configured && !saveResult.persisted)) {
        return res.status(502).json({
          success: false,
          error: saveResult.error || getLastMysqlError() || 'تعذر تحديث بيانات الموظف في قاعدة البيانات',
        });
      }

      return res.json({
        success: true,
        staff: sanitizeStaffForClient({ ...updatedRecord, id }),
        persisted: saveResult.persisted,
        source: saveResult.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في تعديل بيانات الموظف';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.delete('/api/staff/:id', requireAdminOrStaff('canManageStaff'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidRecordId(id)) {
        return res.status(400).json({ success: false, error: 'معرّف الموظف غير صالح' });
      }

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      const deleteResult = await deleteRecordPhysicallyFromStore(`staff/${id}`);
      if (!deleteResult.ok) {
        return res.status(502).json({
          success: false,
          error: deleteResult.error || getLastMysqlError() || 'تعذر حذف سجل الموظف من قاعدة البيانات',
        });
      }

      if (!deleteResult.deleted) {
        return res.status(404).json({
          success: false,
          error: 'الموظف غير موجود أو تم حذفه نهائياً مسبقاً',
        });
      }

      return res.json({
        success: true,
        deletedId: id,
        physicalDelete: true,
        deleted: deleteResult.deleted,
        source: deleteResult.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في حذف سجل الموظف';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  // ============================================================================
  // 2. UNIFIED PARTNERS & ACCOUNTS ROUTES (/api/accounts & /api/partners)
  // ============================================================================
  router.get('/api/accounts', requireAdminOrStaff('canManageRestaurants'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await ensureMysqlPersistenceReady().catch(() => null);
      const forceRefresh = req.query.refresh !== '0';
      await Promise.all([
        ensurePrimaryPlatformOwnerAccount({ forceRead: forceRefresh }),
        ensureCapBurgerAdminAccount({ forceRead: forceRefresh }),
      ]).catch(() => null);
      const [accountsRes, restaurantsRes, catsRes, itemsRes, ordersRes, telegramUsers] = await Promise.all([
        readPrefixFromStore<StoredAccountRecord>('accounts/', { force: forceRefresh }),
        readPrefixFromStore<StoredRestaurantRecord>('restaurants/', { force: forceRefresh }),
        readPrefixFromStore<{ rid?: string }>('cats/', { force: forceRefresh }),
        readPrefixFromStore<{ rid?: string }>('items/', { force: forceRefresh }),
        readPrefixFromStore<{ rid?: string }>('orders/', { force: forceRefresh }),
        listTelegramUsers(forceRefresh),
      ]);

      const countsByRid = new Map<string, { items: number; cats: number; orders: number }>();
      const bump = (ridVal: unknown, field: 'items' | 'cats' | 'orders') => {
        const key = String(ridVal || '').trim();
        if (!key) return;
        const cur = countsByRid.get(key) || { items: 0, cats: 0, orders: 0 };
        cur[field] += 1;
        countsByRid.set(key, cur);
      };
      for (const c of catsRes.items) bump(c.rid, 'cats');
      for (const it of itemsRes.items) bump(it.rid, 'items');
      for (const o of ordersRes.items) bump(o.rid, 'orders');

      const { accounts, stats } = buildAdminAccountsView(
        accountsRes.items,
        restaurantsRes.items,
        telegramUsers,
        {
          currentAccountId: req.authSession?.accountId,
          countsByRid,
        }
      );

      return res.json({
        success: true,
        accounts,
        stats,
        source: accountsRes.source,
        ...(accountsRes.error ? { error: accountsRes.error } : {}),
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في جلب البيانات';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.post('/api/partners', requireAdminOrStaff('canCreatePartner'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const requestedRole: 'partner' | 'admin' = body.role === 'admin' ? 'admin' : 'partner';
      if (requestedRole === 'admin' && req.authSession?.staffId) {
        return res.status(403).json({
          success: false,
          error: 'فقط مالك المنصة يمكنه إنشاء حساب مدير نظام جديد',
        });
      }

      const phone = String(body.phone || '').trim().slice(0, 40);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
      const projectName = String(body.projectName || body.name || '').trim().slice(0, 120);
      const ownerName = String(body.ownerName || projectName || '').trim().slice(0, 120);
      const projectType = String(body.projectType || 'restaurant').trim() || 'restaurant';
      const planId = String(body.planId || '').trim();
      const requestedPlanName = String(body.planName || '').trim();
      const durationDays = Math.max(1, Math.min(3650, Number(body.durationDays) || 30));
      const isPaidOverride = body.isPaid;
      const password = String(body.password || '').trim();
      const rawSlug = String(body.slug || '').trim();
      const currency = String(body.currency || '').trim().slice(0, 20);
      const address = String(body.address || '').trim().slice(0, 240);
      const whatsapp = String(body.whatsapp || '').trim().slice(0, 40);
      const verifiedPartner = Boolean(body.verifiedPartner);
      const isActive = body.active !== false;

      const phoneDigits = phone.replace(/\D/g, '');
      if (!phone || phoneDigits.length < 7) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف صحيح للحساب' });
      }
      if (isPrimaryPlatformOwnerPhone(phone) || isCapBurgerAdminPhone(phone)) {
        return res.status(409).json({
          success: false,
          error: 'هذا الرقم محجوز لحساب إداري محمي في المنصة ولا يمكن استخدامه.',
        });
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, error: 'صيغة البريد الإلكتروني غير صحيحة' });
      }
      if (requestedRole === 'partner' && !projectName) {
        return res.status(400).json({ success: false, error: 'اسم المشروع أو المطعم مطلوب' });
      }
      if (requestedRole === 'admin' && password.length < 8) {
        return res.status(400).json({
          success: false,
          error: 'حساب الإدارة يتطلب كلمة مرور من 8 خانات على الأقل',
        });
      }
      if (password && password.length < 8) {
        return res.status(400).json({
          success: false,
          error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)',
        });
      }

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      const [accountsRes, plansRes, restaurantsRes, subRules, telegramUsers] = await Promise.all([
        readPrefixFromStore<StoredAccountRecord>('accounts/', { force: true }),
        readPrefixFromStore<StoredPlanSettingsRecord>('settings/plans'),
        readPrefixFromStore<StoredRestaurantRecord>('restaurants/', { force: true }),
        getSubdomainRulesFromStore(),
        listTelegramUsers(false),
      ]);

      // Prevent duplicate phone / email accounts across accounts/* and restaurants/*
      for (const acc of accountsRes.items) {
        const candidates = [acc.phone, acc.ph, acc.projectPhone, acc.em, acc.username, acc.e, acc.u]
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
        if (
          candidates.some((c) => matchesPhoneCandidates(c, phone)) ||
          (email && candidates.some((c) => c.toLowerCase() === email))
        ) {
          return res.status(409).json({
            success: false,
            error: 'يوجد حساب مسجل مسبقاً بنفس رقم الهاتف أو البريد الإلكتروني.',
          });
        }
      }
      for (const restRec of restaurantsRes.items) {
        const rPhone = String(restRec.ph || '').trim();
        if (rPhone && matchesPhoneCandidates(rPhone, phone)) {
          return res.status(409).json({
            success: false,
            error: 'رقم الهاتف مرتبط مسبقاً بمشروع مسجل في المنصة.',
          });
        }
      }

      const nowIso = todayIsoDate();
      const pwHash = password ? hashPasswordScrypt(password) : undefined;
      const phoneKeySet = normalizePhoneMatchSet(phone);
      const hasTelegramMatch = telegramUsers.some((tg) =>
        Array.from(normalizePhoneMatchSet(tg.normalizedPhone || tg.phone)).some((k) => phoneKeySet.has(k))
      );

      // Admin account creation path (no store/restaurant needed)
      if (requestedRole === 'admin') {
        const accId = generateUid('acc_');
        const resolvedName = ownerName || projectName || 'مدير النظام';
        const accPayload: StoredAccountRecord & { id: string } = {
          id: accId,
          n: resolvedName,
          u: phone,
          username: phone,
          phone,
          ph: phone,
          em: email || phone,
          e: email || phone,
          roleTitle: 'مدير النظام',
          r: 'admin',
          role: 'admin',
          admin: true,
          active: isActive,
          isActive,
          ...(hasTelegramMatch ? { telegramVerified: true } : {}),
          at: nowIso,
          created: nowIso,
          updatedAt: new Date().toISOString(),
          ...(pwHash ? { pw: pwHash, passwordHash: pwHash } : {}),
        };
        const saveAcc = await upsertRecordInStore(`accounts/${accId}`, accPayload);
        if (!saveAcc.ok || (dbGuard.configured && !saveAcc.persisted)) {
          return res.status(getAdminDbErrorStatus(saveAcc.error)).json({
            success: false,
            error: saveAcc.error || getLastMysqlError() || 'تعذر حفظ حساب الإدارة في قاعدة البيانات',
          });
        }

        await recordChangeLog({
          action: 'إنشاء حساب إداري جديد',
          entityType: 'accounts',
          entityId: accId,
          actor: String(req.authSession?.phone || req.authSession?.email || 'المدير'),
          details: `إنشاء حساب مدير نظام: ${resolvedName} (${phone})`,
          ip: req.ip || req.socket.remoteAddress || undefined,
          type: 'auth',
        }).catch(() => {});

        const { accounts } = buildAdminAccountsView([accPayload], [], telegramUsers);
        return res.status(201).json({
          success: true,
          account: accounts[0],
          restaurant: null,
          persisted: saveAcc.persisted,
          source: saveAcc.source,
        });
      }

      // Partner account + restaurant creation path
      const plansList = plansRes.items[0]?.list || [];
      const matchedPlan = plansList.find(
        (pl) => (planId && pl.id === planId) || (requestedPlanName && pl.n === requestedPlanName)
      ) || plansList[0];

      const resolvedPlanId = planId || matchedPlan?.id || 'starter';
      const resolvedPlanName = requestedPlanName || matchedPlan?.n || 'الباقة الاقتصادية';
      const resolvedIsPaid =
        typeof isPaidOverride === 'boolean'
          ? isPaidOverride
          : matchedPlan
          ? Number(matchedPlan.pr || 0) > 0
          : true;

      const takenSlugs = collectTakenMenuSlugs(restaurantsRes.items);
      let finalSlug = '';
      if (rawSlug) {
        const cleanSlug = sanitizeSubdomainValue(rawSlug);
        if (!cleanSlug || cleanSlug.length < 3) {
          return res.status(400).json({
            success: false,
            error: 'معرّف الرابط المخصص يجب أن يتكون من 3 أحرف أو أرقام إنجليزية على الأقل',
          });
        }
        if (SYSTEM_RESERVED_SUBDOMAINS.has(cleanSlug) || subRules.blockedKeywords.includes(cleanSlug)) {
          return res.status(400).json({
            success: false,
            error: `الاسم "${cleanSlug}" محجوز للنظام، اختر رابطاً مختلفاً.`,
          });
        }
        if (takenSlugs.has(cleanSlug)) {
          return res.status(409).json({
            success: false,
            error: `الرابط "${cleanSlug}" مستخدم لحساب آخر، اختر رابطاً مختلفاً.`,
          });
        }
        finalSlug = cleanSlug;
      } else {
        finalSlug = generateUniqueMenuCode(takenSlugs);
      }

      const isStoreType = projectType === 'store' || projectType === 'market';
      const rid = generateUid('r_');
      const expiry = addDaysFromDate(durationDays);
      const newRest: StoredRestaurantRecord & { id: string } = {
        id: rid,
        n: projectName,
        ow: ownerName || projectName,
        ph: phone,
        projectType,
        p: resolvedPlanName,
        planId: resolvedPlanId,
        e: expiry,
        a: isActive ? 1 : 0,
        o: 0,
        v: 0,
        done: 1,
        lay: 'list',
        themeMode: 'light',
        themePreset: isStoreType ? 'estore' : 'clean-light',
        color: isStoreType ? '#f15a29' : '#059669',
        currency: currency || 'د.ع',
        ...(address ? { addr: address } : {}),
        ...(whatsapp ? { wh: whatsapp, social: { whatsapp } } : {}),
        h: { m: '24' },
        isPaid: resolvedIsPaid,
        verifiedPartner,
        slug: finalSlug,
        subdomain: resolvedIsPaid && subRules.enabled ? finalSlug : '',
        createdAt: nowIso,
      };

      const accId = generateUid('acc_');
      const accPayload: StoredAccountRecord & { id: string } = {
        id: accId,
        n: ownerName || projectName,
        u: phone,
        username: phone,
        phone,
        ph: phone,
        em: email || phone,
        e: email || phone,
        projectName,
        projectType,
        rid,
        r: 'partner',
        role: 'partner',
        admin: false,
        active: isActive,
        isActive,
        verifiedPartner,
        ...(hasTelegramMatch ? { telegramVerified: true } : {}),
        at: nowIso,
        created: nowIso,
        updatedAt: new Date().toISOString(),
        ...(pwHash ? { pw: pwHash, passwordHash: pwHash } : {}),
      };

      const saveRest = await upsertRecordInStore(`restaurants/${rid}`, newRest);
      if (!saveRest.ok || (dbGuard.configured && !saveRest.persisted)) {
        return res.status(502).json({
          success: false,
          error: saveRest.error || getLastMysqlError() || 'تعذر حفظ المشروع في قاعدة البيانات',
        });
      }

      const saveAcc = await upsertRecordInStore(`accounts/${accId}`, accPayload);
      if (!saveAcc.ok || (dbGuard.configured && !saveAcc.persisted)) {
        await deleteRecordPhysicallyFromStore(`restaurants/${rid}`).catch(() => {});
        return res.status(getAdminDbErrorStatus(saveAcc.error)).json({
          success: false,
          error: saveAcc.error || getLastMysqlError() || 'تعذر حفظ حساب الشريك في قاعدة البيانات',
        });
      }

      await recordChangeLog({
        action: 'إضافة حساب ومشروع شريك',
        entityType: 'accounts',
        entityId: accId,
        actor: String(req.authSession?.phone || req.authSession?.email || 'المدير'),
        details: `${projectName} · ${resolvedPlanName} (${durationDays} يوم) · /${finalSlug}`,
        ip: req.ip || req.socket.remoteAddress || undefined,
        type: 'restaurant',
      }).catch(() => {});

      const { accounts } = buildAdminAccountsView([accPayload], [newRest], telegramUsers);

      return res.status(201).json({
        success: true,
        account: accounts[0],
        restaurant: {
          id: rid,
          slug: finalSlug,
          subdomain: newRest.subdomain,
          n: projectName,
        },
        persisted: saveRest.persisted && saveAcc.persisted,
        source: saveAcc.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في إضافة الحساب';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.put('/api/accounts/:id', requireAdminOrStaff('canManageRestaurants'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidRecordId(id)) {
        return res.status(400).json({ success: false, error: 'معرّف السجل غير صالح' });
      }

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      const [accountsRes, restaurantsRes, plansRes, subRules] = await Promise.all([
        readPrefixFromStore<StoredAccountRecord>('accounts/', { force: true }),
        readPrefixFromStore<StoredRestaurantRecord>('restaurants/', { force: true }),
        readPrefixFromStore<StoredPlanSettingsRecord>('settings/plans'),
        getSubdomainRulesFromStore(),
      ]);

      const body = (req.body || {}) as Record<string, unknown>;
      const perms = req.authPermissions || FULL_OWNER_PERMISSIONS;
      const plansList = plansRes.items[0]?.list || [];

      const hasPlanUpdate =
        body.planId !== undefined ||
        body.planName !== undefined ||
        body.durationDays !== undefined ||
        body.expiresAt !== undefined ||
        body.isPaid !== undefined;
      const hasLinkOrSocialUpdate =
        body.slug !== undefined ||
        body.subdomain !== undefined ||
        body.social !== undefined;
      const hasVerifiedUpdate = body.verifiedPartner !== undefined;

      if (hasPlanUpdate && !perms.canEditPartnerPlan) {
        return res.status(403).json({ success: false, error: 'ليست لديك صلاحية تعديل باقة أو مدة الشريك' });
      }
      if (body.active !== undefined && !perms.canSuspendPartner) {
        return res.status(403).json({ success: false, error: 'ليست لديك صلاحية إيقاف أو تفعيل الحسابات' });
      }
      if (hasLinkOrSocialUpdate && !perms.canEditPartnerLinks) {
        return res.status(403).json({ success: false, error: 'ليست لديك صلاحية تعديل روابط المنيو أو السوشيال' });
      }
      if (hasVerifiedUpdate && !perms.canEditPartnerProfile && !perms.canManageRestaurants) {
        return res.status(403).json({ success: false, error: 'ليست لديك صلاحية توثيق الشركاء' });
      }

      const validateUniqueSlug = (rawSlug: unknown, ownRid?: string): string | null => {
        const clean = sanitizeSubdomainValue(String(rawSlug || ''));
        if (!clean) return '';
        if (clean.length < 3) {
          throw new Error('معرّف الرابط يجب أن يتكون من 3 أحرف أو أرقام على الأقل');
        }
        if (SYSTEM_RESERVED_SUBDOMAINS.has(clean) || subRules.blockedKeywords.includes(clean)) {
          throw new Error(`الاسم "${clean}" محجوز للنظام، اختر اسماً مختلفاً.`);
        }
        const conflict = restaurantsRes.items.find((r) => {
          if (ownRid && r.id === ownRid) return false;
          const s1 = sanitizeSubdomainValue(String(r.slug || ''));
          const s2 = sanitizeSubdomainValue(String(r.subdomain || ''));
          return s1 === clean || s2 === clean;
        });
        if (conflict) {
          throw new Error(`الرابط "${clean}" محجوز لحساب آخر، اختر اسماً مختلفاً.`);
        }
        return clean;
      };

      const resolvePlanPayload = (currentRest?: StoredRestaurantRecord) => {
        const reqPlanId = body.planId !== undefined ? String(body.planId || '').trim() : undefined;
        const reqPlanName = body.planName !== undefined ? String(body.planName || '').trim() : undefined;
        const matched = plansList.find(
          (pl) => (reqPlanId && pl.id === reqPlanId) || (reqPlanName && pl.n === reqPlanName)
        );
        const nextPlanId = reqPlanId || matched?.id || currentRest?.planId || 'starter';
        const nextPlanName = reqPlanName || matched?.n || currentRest?.p || 'الباقة الاقتصادية';
        const nextIsPaid =
          typeof body.isPaid === 'boolean'
            ? body.isPaid
            : matched
            ? Number(matched.pr || 0) > 0
            : currentRest?.isPaid ?? true;

        let nextExpiresAt = currentRest?.e || addDaysFromDate(30);
        if (body.expiresAt !== undefined && String(body.expiresAt).trim()) {
          nextExpiresAt = String(body.expiresAt).trim().slice(0, 10);
        } else if (body.durationDays !== undefined) {
          const days = Number(body.durationDays);
          if (Number.isFinite(days) && days > 0) {
            const extendFromCurrent = body.extendFromCurrent === true;
            nextExpiresAt = addDaysFromDate(days, extendFromCurrent ? currentRest?.e : undefined);
          }
        }
        return { nextPlanId, nextPlanName, nextIsPaid, nextExpiresAt };
      };

      // Case A: Standalone restaurant entry (`rest_<rid>`)
      if (id.startsWith('rest_')) {
        const rid = id.slice(5);
        const existingRest = restaurantsRes.items.find((r) => r.id === rid);
        if (!existingRest) {
          return res.status(404).json({ success: false, error: 'المشروع غير موجود في قاعدة البيانات' });
        }

        const nextActive = body.active !== undefined ? Boolean(body.active) : existingRest.a !== 0;
        const nextProjectName =
          body.projectName !== undefined
            ? String(body.projectName || '').trim() || existingRest.n
            : existingRest.n;
        const nextProjectType =
          body.projectType !== undefined
            ? String(body.projectType || '').trim() || existingRest.projectType || 'restaurant'
            : existingRest.projectType || 'restaurant';
        const nextPhone =
          body.phone !== undefined ? String(body.phone || '').trim() : String(existingRest.ph || '').trim();
        const nextOwner =
          body.name !== undefined ? String(body.name || '').trim() : String(existingRest.ow || '').trim();

        const planFields = hasPlanUpdate ? resolvePlanPayload(existingRest) : null;
        const takenOtherSlugs = collectTakenMenuSlugs(restaurantsRes.items.filter((r) => r.id !== rid));

        let nextSlug = sanitizeSubdomainValue(String(existingRest.slug || ''));
        let nextSubdomain = sanitizeSubdomainValue(String(existingRest.subdomain || ''));

        if (body.slug !== undefined) {
          const checked = validateUniqueSlug(body.slug, rid);
          if (checked) {
            nextSlug = checked;
          } else {
            nextSlug = generateUniqueMenuCode(takenOtherSlugs);
          }
        } else if (planFields && !planFields.nextIsPaid) {
          nextSlug = isValidSixCharCode(nextSlug) && !takenOtherSlugs.has(nextSlug)
            ? nextSlug
            : generateUniqueMenuCode(takenOtherSlugs);
        } else if (!nextSlug) {
          nextSlug = generateUniqueMenuCode(takenOtherSlugs);
        }

        if (body.subdomain !== undefined) {
          const rawSubStr = String(body.subdomain || '').trim();
          nextSubdomain = rawSubStr ? (validateUniqueSlug(rawSubStr, rid) || '') : '';
        }
        const nextSocial = body.social !== undefined ? sanitizeSocialInput(body.social) : existingRest.social;

        const updatedRest: StoredRestaurantRecord & { id: string } = {
          ...existingRest,
          id: rid,
          ...(nextProjectName ? { n: nextProjectName } : {}),
          ...(nextOwner ? { ow: nextOwner } : {}),
          ph: nextPhone,
          projectType: nextProjectType,
          ...(String(nextProjectType).toLowerCase().trim() === 'store' &&
          String(existingRest.tagline || '').trim() === 'أشهى الأطباق المحضرة يومياً طازجة بجودة عالية'
            ? { tagline: '' }
            : {}),
          slug: nextSlug,
          subdomain: nextSubdomain,
          ...(nextSocial !== undefined ? { social: nextSocial } : {}),
          ...(body.verifiedPartner !== undefined ? { verifiedPartner: Boolean(body.verifiedPartner) } : {}),
          a: planFields ? (body.active !== undefined ? (nextActive ? 1 : 0) : 1) : (nextActive ? 1 : 0),
          ...(planFields
            ? {
                planId: planFields.nextPlanId,
                p: planFields.nextPlanName,
                isPaid: planFields.nextIsPaid,
                e: planFields.nextExpiresAt,
              }
            : {}),
        };

        const saveRestRes = await upsertRecordInStore(`restaurants/${rid}`, updatedRest);
        if (!saveRestRes.ok) {
          return res.status(502).json({
            success: false,
            error: saveRestRes.error || 'تعذر تحديث بيانات المشروع في قاعدة البيانات',
          });
        }

        // Propagate active status, verification and plan fields to any child branches
        const childBranches = restaurantsRes.items.filter((r) => r.parentRid === rid);
        for (const child of childBranches) {
          const saveChild = await upsertRecordInStore(`restaurants/${child.id}`, {
            ...child,
            id: child.id,
            a: updatedRest.a,
            verifiedPartner: updatedRest.verifiedPartner,
            planId: updatedRest.planId,
            p: updatedRest.p,
            isPaid: updatedRest.isPaid,
            e: updatedRest.e,
          });
          if (!saveChild.ok) {
            return res.status(getAdminDbErrorStatus(saveChild.error)).json({
              success: false,
              error: saveChild.error || 'تعذر مزامنة بيانات الفرع في قاعدة البيانات',
            });
          }
        }

        const telegramUsers = await listTelegramUsers(false);
        const { accounts } = buildAdminAccountsView([], [updatedRest], telegramUsers);
        return res.json({
          success: true,
          account: accounts[0],
          persisted: saveRestRes.persisted,
          source: saveRestRes.source,
        });
      }

      // Case B: Telegram-only registration (`tg_<phone>`) — upgrade to partner account + restaurant when editing/giving plan!
      if (id.startsWith('tg_')) {
        const tgUsers = await listTelegramUsers(true);
        const phoneSlug = id.slice(3);
        const matchedTg = tgUsers.find(
          (tg) => (tg.normalizedPhone || tg.phone.replace(/\D/g, '') || tg.phone) === phoneSlug
        );
        if (!matchedTg) {
          return res.status(404).json({ success: false, error: 'سجل تيليجرام غير موجود' });
        }

        const nextName = String(body.name || matchedTg.firstName || matchedTg.phone).trim();
        const nextPhone = String(body.phone || matchedTg.phone).trim();
        const nextProjectName = String(body.projectName || nextName).trim();
        const nextProjectType = String(body.projectType || 'restaurant').trim();
        const newPassword = body.newPassword !== undefined ? String(body.newPassword || '').trim() : '';

        if (newPassword && newPassword.length < 8) {
          return res.status(400).json({ success: false, error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)' });
        }

        const rid = generateUid('r_');
        const planFields = resolvePlanPayload();
        const takenSlugs = collectTakenMenuSlugs(restaurantsRes.items);
        const autoSlug = generateUniqueMenuCode(takenSlugs);
        const newRest: StoredRestaurantRecord & { id: string } = {
          id: rid,
          n: nextProjectName,
          ow: nextName,
          ph: nextPhone,
          projectType: nextProjectType,
          p: planFields.nextPlanName,
          planId: planFields.nextPlanId,
          e: planFields.nextExpiresAt,
          isPaid: planFields.nextIsPaid,
          slug: autoSlug,
          subdomain: '',
          a: body.active === false ? 0 : 1,
          o: 0,
          v: 0,
          done: 1,
          lay: 'list',
          themeMode: 'light',
          themePreset: 'clean-light',
          color: '#059669',
          h: { m: '24' },
          createdAt: todayIsoDate(),
        };

        const accId = generateUid('acc_');
        const newAcc: StoredAccountRecord & { id: string } = {
          id: accId,
          n: nextName,
          phone: nextPhone,
          ph: nextPhone,
          projectName: nextProjectName,
          projectType: nextProjectType,
          rid,
          r: 'partner',
          admin: false,
          active: body.active !== false,
          telegramVerified: true,
          at: todayIsoDate(),
          created: todayIsoDate(),
          ...(newPassword ? { pw: hashCredential(nextPhone, newPassword), username: nextPhone } : {}),
        };

        const [saveAccRes, saveRestRes] = await Promise.all([
          upsertRecordInStore(`accounts/${accId}`, newAcc),
          upsertRecordInStore(`restaurants/${rid}`, newRest),
        ]);

        if (!saveAccRes.ok || !saveRestRes.ok) {
          return res.status(502).json({
            success: false,
            error: saveAccRes.error || saveRestRes.error || 'تعذر ترقية سجل تيليجرام إلى حساب شريك',
          });
        }

        const { accounts } = buildAdminAccountsView([newAcc], [newRest], tgUsers);
        return res.json({
          success: true,
          account: accounts[0],
          persisted: saveAccRes.persisted,
          source: saveAccRes.source,
        });
      }

      // Case C: Existing Account (`accounts/<id>`)
      const existing = accountsRes.items.find((a) => a.id === id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'الحساب غير موجود في قاعدة البيانات' });
      }

      const isProtectedOwner = isProtectedOwnerRecord(existing);

      const nextName =
        body.name !== undefined ? String(body.name || '').trim() : String(existing.n || '').trim();
      const nextPhone =
        body.phone !== undefined
          ? String(body.phone || '').trim()
          : String(existing.phone || existing.ph || '').trim();
      const nextEmail =
        body.email !== undefined
          ? String(body.email || '').trim().toLowerCase()
          : String(existing.em || existing.e || '').trim();
      const nextProjectName =
        body.projectName !== undefined
          ? String(body.projectName || '').trim()
          : String(existing.projectName || '').trim();
      const nextProjectType =
        body.projectType !== undefined
          ? String(body.projectType || '').trim()
          : String(existing.projectType || '').trim();

      let nextActive = existing.active !== false;
      if (body.active !== undefined) {
        if (isProtectedOwner && body.active === false) {
          return res.status(403).json({
            success: false,
            error: 'لا يمكن إيقاف حساب مالك المنصة الرئيسي',
          });
        }
        nextActive = Boolean(body.active);
      }

      let nextAdmin = Boolean(existing.admin === true || existing.r === 'admin');
      let nextRole = existing.r || (nextAdmin ? 'admin' : 'partner');
      if (body.role === 'admin' || body.role === 'partner') {
        if (isProtectedOwner && body.role !== 'admin') {
          return res.status(403).json({
            success: false,
            error: 'لا يمكن تغيير صلاحية مالك المنصة الرئيسي',
          });
        }
        nextAdmin = body.role === 'admin';
        nextRole = body.role;
      }

      const newPassword = body.newPassword !== undefined ? String(body.newPassword || '').trim() : '';
      if (newPassword && newPassword.length < 8) {
        return res.status(400).json({
          success: false,
          error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)',
        });
      }

      const hashIdentifier =
        String(existing.username || existing.em || nextEmail || nextPhone || id).trim();
      const nextPwHash = newPassword ? hashCredential(hashIdentifier, newPassword) : existing.pw;

      // Ensure or update linked restaurant if project/plan fields were updated
      let targetRid = existing.rid ? String(existing.rid) : undefined;
      let updatedRestaurantsList = restaurantsRes.items;
      const shouldUpdateRestaurant =
        hasPlanUpdate ||
        hasLinkOrSocialUpdate ||
        hasVerifiedUpdate ||
        body.projectName !== undefined ||
        body.projectType !== undefined ||
        body.active !== undefined ||
        body.phone !== undefined;

      if (shouldUpdateRestaurant && !isProtectedOwner && existing.id !== 'acc_menu_demo') {
        let linkedRest = targetRid ? restaurantsRes.items.find((r) => r.id === targetRid) : undefined;
        if (!linkedRest && (hasPlanUpdate || hasLinkOrSocialUpdate || nextProjectName)) {
          targetRid = targetRid && targetRid !== 'demo' ? targetRid : generateUid('r_');
          const takenSlugs = collectTakenMenuSlugs(restaurantsRes.items);
          const rawLinkInput = body.slug !== undefined && String(body.slug).trim() ? body.slug : body.subdomain;
          const checkedSlug =
            body.slug !== undefined || body.subdomain !== undefined
              ? validateUniqueSlug(rawLinkInput, targetRid)
              : '';
          const nextSocial = body.social !== undefined ? sanitizeSocialInput(body.social) : undefined;
          const planFields = resolvePlanPayload();
          const finalSlug = checkedSlug || generateUniqueMenuCode(takenSlugs);
          linkedRest = {
            id: targetRid,
            n: nextProjectName || nextName || 'مشروع جديد',
            ow: nextName,
            ph: nextPhone,
            projectType: nextProjectType || 'restaurant',
            p: planFields.nextPlanName,
            planId: planFields.nextPlanId,
            e: planFields.nextExpiresAt,
            isPaid: planFields.nextIsPaid,
            ...(body.verifiedPartner !== undefined ? { verifiedPartner: Boolean(body.verifiedPartner) } : {}),
            a: nextActive ? 1 : 0,
            o: 0,
            v: 0,
            done: 1,
            lay: 'list',
            themeMode: 'light',
            themePreset: 'clean-light',
            color: '#059669',
            h: { m: '24' },
            slug: finalSlug,
            subdomain: subRules.enabled && planFields.nextIsPaid ? finalSlug : '',
            ...(nextSocial ? { social: nextSocial } : {}),
            createdAt: todayIsoDate(),
          };
          const saveNewRestRes = await upsertRecordInStore(`restaurants/${targetRid}`, linkedRest);
          if (!saveNewRestRes.ok) {
            return res.status(getAdminDbErrorStatus(saveNewRestRes.error)).json({
              success: false,
              error: saveNewRestRes.error || 'تعذر حفظ بيانات المشروع في قاعدة البيانات',
            });
          }
          updatedRestaurantsList = [...restaurantsRes.items, linkedRest];
        } else if (linkedRest && linkedRest.id !== 'demo') {
          const planFields = hasPlanUpdate ? resolvePlanPayload(linkedRest) : null;
          const takenOtherSlugs = collectTakenMenuSlugs(restaurantsRes.items.filter((r) => r.id !== linkedRest!.id));
          let nextSlug = sanitizeSubdomainValue(String(linkedRest.slug || ''));
          let nextSubdomain = sanitizeSubdomainValue(String(linkedRest.subdomain || ''));

          if (body.slug !== undefined) {
            const checked = validateUniqueSlug(body.slug, linkedRest.id);
            if (checked) {
              nextSlug = checked;
            } else {
              nextSlug = generateUniqueMenuCode(takenOtherSlugs);
            }
          } else if (planFields && !planFields.nextIsPaid) {
            nextSlug = isValidSixCharCode(nextSlug) && !takenOtherSlugs.has(nextSlug)
              ? nextSlug
              : generateUniqueMenuCode(takenOtherSlugs);
          } else if (!nextSlug) {
            nextSlug = generateUniqueMenuCode(takenOtherSlugs);
          }

          if (body.subdomain !== undefined) {
            const rawSubStr = String(body.subdomain || '').trim();
            nextSubdomain = rawSubStr ? (validateUniqueSlug(rawSubStr, linkedRest.id) || '') : '';
          }

          const nextSocial = body.social !== undefined ? sanitizeSocialInput(body.social) : linkedRest.social;
          const nextRest: StoredRestaurantRecord & { id: string } = {
            ...linkedRest,
            id: linkedRest.id,
            ...(nextProjectName ? { n: nextProjectName } : {}),
            ...(nextName ? { ow: nextName } : {}),
            ...(body.phone !== undefined ? { ph: nextPhone } : {}),
            ...(nextProjectType ? { projectType: nextProjectType } : {}),
            slug: nextSlug,
            subdomain: nextSubdomain,
            ...(nextSocial !== undefined ? { social: nextSocial } : {}),
            ...(body.verifiedPartner !== undefined ? { verifiedPartner: Boolean(body.verifiedPartner) } : {}),
            ...(body.active !== undefined
              ? { a: nextActive ? 1 : 0 }
              : hasPlanUpdate
              ? { a: 1 }
              : {}),
            ...(planFields
              ? {
                  planId: planFields.nextPlanId,
                  p: planFields.nextPlanName,
                  isPaid: planFields.nextIsPaid,
                  e: planFields.nextExpiresAt,
                }
              : {}),
          };
          const saveLinkedRestRes = await upsertRecordInStore(`restaurants/${linkedRest.id}`, nextRest);
          if (!saveLinkedRestRes.ok) {
            return res.status(getAdminDbErrorStatus(saveLinkedRestRes.error)).json({
              success: false,
              error: saveLinkedRestRes.error || 'تعذر تحديث بيانات المشروع في قاعدة البيانات',
            });
          }
          const childBranches = restaurantsRes.items.filter((r) => r.parentRid === linkedRest!.id);
          const nextUpdatedList: Array<StoredRestaurantRecord & { id: string }> = [nextRest];
          for (const child of childBranches) {
            const updatedChild: StoredRestaurantRecord & { id: string } = {
              ...child,
              id: child.id,
              a: nextRest.a,
              verifiedPartner: nextRest.verifiedPartner,
              planId: nextRest.planId,
              p: nextRest.p,
              isPaid: nextRest.isPaid,
              e: nextRest.e,
            };
            const saveChildRes = await upsertRecordInStore(`restaurants/${child.id}`, updatedChild);
            if (!saveChildRes.ok) {
              return res.status(getAdminDbErrorStatus(saveChildRes.error)).json({
                success: false,
                error: saveChildRes.error || 'تعذر تحديث بيانات الفرع التابع في قاعدة البيانات',
              });
            }
            nextUpdatedList.push(updatedChild);
          }
          const byId = new Map(nextUpdatedList.map((u) => [u.id, u]));
          updatedRestaurantsList = restaurantsRes.items.map((r) => byId.get(r.id) || r);
        }
      }

      if (hasPlanUpdate && body.active === undefined && !isProtectedOwner) {
        nextActive = true;
      }

      const isPrimaryOwnerAcc =
        id === PROTECTED_OWNER_ACCOUNT_ID || accountMatchesPhoneHelper(existing, isPrimaryPlatformOwnerPhone);
      const isCapBurgerAcc =
        id === CAP_BURGER_ACCOUNT_ID || accountMatchesPhoneHelper(existing, isCapBurgerAdminPhone);

      const updatedAccount: StoredAccountRecord & { id: string } = {
        ...existing,
        id,
        ...(nextName ? { n: nextName } : {}),
        ...(nextPhone ? { phone: nextPhone, ph: nextPhone } : {}),
        ...(nextEmail ? { em: nextEmail } : {}),
        ...(isPrimaryOwnerAcc
          ? { projectName: 'إدارة المنصة' }
          : nextProjectName
          ? { projectName: nextProjectName }
          : {}),
        ...(!isPrimaryOwnerAcc && nextProjectType ? { projectType: nextProjectType } : {}),
        ...(isPrimaryOwnerAcc
          ? {}
          : isCapBurgerAcc
          ? { rid: 'demo', isProtected: true }
          : targetRid
          ? { rid: targetRid }
          : {}),
        admin: isProtectedOwner ? true : nextAdmin,
        r: isProtectedOwner ? 'admin' : nextRole,
        role: isProtectedOwner ? 'owner' : nextRole,
        active: isProtectedOwner ? true : nextActive,
        isActive: isProtectedOwner ? true : nextActive,
        ...(isProtectedOwner ? { isProtected: true } : {}),
        ...(nextPwHash ? { pw: nextPwHash, passwordHash: nextPwHash } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (isPrimaryOwnerAcc) {
        delete updatedAccount.rid;
        delete updatedAccount.extraRids;
        delete updatedAccount.projectType;
      }

      const saveAccountRes = await upsertRecordInStore(`accounts/${id}`, updatedAccount);
      if (!saveAccountRes.ok || (dbGuard.configured && !saveAccountRes.persisted)) {
        return res.status(502).json({
          success: false,
          error: saveAccountRes.error || getLastMysqlError() || 'تعذر حفظ تحديثات الحساب في قاعدة البيانات',
        });
      }

      const telegramUsers = await listTelegramUsers(false);
      const { accounts } = buildAdminAccountsView(
        [updatedAccount],
        updatedRestaurantsList,
        telegramUsers
      );

      return res.json({
        success: true,
        account: accounts[0],
        persisted: saveAccountRes.persisted,
        source: saveAccountRes.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في تحديث بيانات الحساب';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  router.delete('/api/accounts/:id', requireAdminOrStaff('canDeletePartner'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const id = String(req.params.id || '').trim();
      if (!isValidRecordId(id)) {
        return res.status(400).json({ success: false, error: 'معرّف الحساب غير صالح' });
      }

      if (id === PROTECTED_OWNER_ACCOUNT_ID || id === CAP_BURGER_ACCOUNT_ID) {
        return res.status(403).json({
          success: false,
          error: 'هذا الحساب الإداري محمي ولا يمكن حذفه',
        });
      }

      {
        const checkRes = await readPrefixFromStore<StoredAccountRecord>('accounts/');
        const targetAcc = checkRes.items.find((a) => a.id === id);
        if (isProtectedOwnerRecord(targetAcc)) {
          return res.status(403).json({
            success: false,
            error: 'هذا الحساب الإداري محمي ولا يمكن حذفه',
          });
        }
      }

      if (req.authSession?.accountId && id === req.authSession.accountId) {
        return res.status(403).json({
          success: false,
          error: 'لا يمكنك حذف حسابك النشط الذي تستخدمه حالياً في إدارة المنصة',
        });
      }

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }

      // Platform account deletion MUST ONLY delete the platform account/store and preserve the Telegram user record
      // so the phone remains registered in Telegram DB as "telegram_only" (تليكرام بدون حساب بالمنصة).
      const deleteTelegramToo = false;

      const collectPhoneKeys = (vals: Array<unknown>) =>
        Array.from(
          new Set(
            vals
              .filter((v): v is string => typeof v === 'string' && v.trim().length >= 5)
              .map((v) => v.trim())
          )
        );

      // Helper to physically delete a restaurant, child branches, categories, items, orders, and user sessions
      const deleteRestaurantCascade = async (ridToRemove: string) => {
        if (!ridToRemove || ridToRemove === 'demo') return [] as string[];
        const [restsRes, catsRes, itemsRes, ordersRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<{ rid?: string }>('cats/'),
          readPrefixFromStore<{ rid?: string }>('items/'),
          readPrefixFromStore<{ rid?: string }>('orders/'),
        ]);
        const targetRids = new Set<string>([ridToRemove]);
        const discoveredPhones: string[] = [];
        for (const r of restsRes.items) {
          if (r.id === ridToRemove || r.parentRid === ridToRemove) {
            targetRids.add(r.id);
            if (r.ph) discoveredPhones.push(String(r.ph));
            if (r.ow) discoveredPhones.push(String(r.ow));
          }
        }
        const keysToDelete: string[] = [];
        for (const rId of targetRids) {
          if (rId && rId !== 'demo') keysToDelete.push(`restaurants/${rId}`);
        }
        for (const c of catsRes.items) {
          if (c.rid && targetRids.has(c.rid)) keysToDelete.push(`cats/${c.id}`);
        }
        for (const it of itemsRes.items) {
          if (it.rid && targetRids.has(it.rid)) keysToDelete.push(`items/${it.id}`);
        }
        for (const o of ordersRes.items) {
          if (o.rid && targetRids.has(o.rid)) keysToDelete.push(`orders/${o.id}`);
        }
        const delResults = await Promise.all([
          ...keysToDelete.map((k) => deleteRecordPhysicallyFromStore(k)),
          ...Array.from(targetRids).map((rId) => clearAuthSessionsByTarget(rId)),
        ]);
        for (const r of delResults.slice(0, keysToDelete.length)) {
          if (r && typeof r === 'object' && 'ok' in r && !r.ok) {
            throw new Error((r as { error?: string }).error || 'تعذر حذف سجلات المشروع من قاعدة البيانات');
          }
        }
        return discoveredPhones;
      };

      if (id.startsWith('tg_')) {
        const targetPhone = id.slice(3);
        const phoneSet = normalizePhoneMatchSet(targetPhone);
        const [accountsRes, restsRes] = await Promise.all([
          readPrefixFromStore<StoredAccountRecord>('accounts/'),
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
        ]);
        for (const acc of accountsRes.items) {
          if (isProtectedOwnerRecord(acc) || acc.id === req.authSession?.accountId || acc.admin) continue;
          const accPhones = [acc.phone, acc.ph, acc.projectPhone, acc.em, acc.username]
            .filter((x): x is string => Boolean(x))
            .flatMap((x) => Array.from(normalizePhoneMatchSet(x)));
          if (accPhones.some((k) => phoneSet.has(k))) {
            const accDel = await deleteRecordPhysicallyFromStore(`accounts/${acc.id}`);
            if (!accDel.ok) {
              return res.status(getAdminDbErrorStatus(accDel.error)).json({
                success: false,
                error: accDel.error || 'تعذر حذف الحساب المرتبط من قاعدة البيانات',
              });
            }
            await clearAuthSessionsByTarget(acc.rid && acc.rid !== 'demo' ? acc.rid : undefined, acc.id);
            if (acc.rid && acc.rid !== 'demo') await deleteRestaurantCascade(acc.rid);
          }
        }
        for (const r of restsRes.items) {
          if (r.id === 'demo') continue;
          const rPhones = [r.ph, r.ow].filter((x): x is string => Boolean(x)).flatMap((x) => Array.from(normalizePhoneMatchSet(x)));
          if (rPhones.some((k) => phoneSet.has(k))) {
            await deleteRestaurantCascade(r.id);
          }
        }
        const tgDel = await deleteTelegramUserByPhone(targetPhone);
        if (!tgDel.ok) {
          return res.status(getAdminDbErrorStatus(tgDel.error)).json({
            success: false,
            error: tgDel.error || 'تعذر حذف ربط تيليجرام من قاعدة البيانات',
          });
        }
        return res.json({
          success: true,
          deletedId: id,
          physicalDelete: true,
          deleted: tgDel.deleted,
          deletedTelegram: true,
        });
      }

      if (id.startsWith('rest_')) {
        const rid = id.slice(5);
        const [restsRes, accountsRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<StoredAccountRecord>('accounts/'),
        ]);
        const existingRest = restsRes.items.find((r) => r.id === rid);
        if (!existingRest) {
          return res.status(404).json({
            success: false,
            error: 'المشروع غير موجود أو تم حذفه نهائياً مسبقاً',
          });
        }
        const phonesToClear = collectPhoneKeys([existingRest.ph, existingRest.ow]);
        for (const acc of accountsRes.items) {
          if (!isProtectedOwnerRecord(acc) && acc.rid === rid) {
            phonesToClear.push(...collectPhoneKeys([acc.phone, acc.ph, acc.projectPhone, acc.em, acc.username]));
            const accDel = await deleteRecordPhysicallyFromStore(`accounts/${acc.id}`);
            if (!accDel.ok) {
              return res.status(getAdminDbErrorStatus(accDel.error)).json({
                success: false,
                error: accDel.error || 'تعذر حذف الحساب المرتبط من قاعدة البيانات',
              });
            }
            await clearAuthSessionsByTarget(rid, acc.id);
          }
        }
        const branchPhones = await deleteRestaurantCascade(rid);
        phonesToClear.push(...branchPhones);
        let deletedTelegram = false;
        if (deleteTelegramToo && phonesToClear.length > 0) {
          for (const ph of Array.from(new Set(phonesToClear))) {
            const tgRes = await deleteTelegramUserByPhone(ph);
            if (tgRes.ok) deletedTelegram = true;
          }
        }
        return res.json({
          success: true,
          deletedId: id,
          physicalDelete: true,
          deleted: true,
          deletedTelegram,
        });
      }

      const accountsRes = await readPrefixFromStore<StoredAccountRecord>('accounts/');
      const existing = accountsRes.items.find((a) => a.id === id);

      const deleteResult = await deleteRecordPhysicallyFromStore(`accounts/${id}`);
      if (!deleteResult.ok) {
        return res.status(getAdminDbErrorStatus(deleteResult.error)).json({
          success: false,
          error: deleteResult.error || 'تعذر حذف الحساب من قاعدة البيانات',
        });
      }

      if (!deleteResult.deleted) {
        return res.status(404).json({
          success: false,
          error: 'الحساب غير موجود أو تم حذفه نهائياً مسبقاً',
        });
      }

      await clearAuthSessionsByTarget(
        existing?.rid && existing.rid !== 'demo' ? String(existing.rid) : undefined,
        id
      );

      const phonesToClear = collectPhoneKeys([
        existing?.phone,
        existing?.ph,
        existing?.projectPhone,
        existing?.em,
        existing?.username,
      ]);

      if (existing?.rid && existing.rid !== 'demo') {
        const restPhones = await deleteRestaurantCascade(String(existing.rid));
        phonesToClear.push(...restPhones);
      }

      let deletedTelegram = false;
      if (deleteTelegramToo && phonesToClear.length > 0) {
        for (const ph of Array.from(new Set(phonesToClear))) {
          const tgRes = await deleteTelegramUserByPhone(ph);
          if (tgRes.ok) deletedTelegram = true;
        }
      }

      return res.json({
        success: true,
        deletedId: id,
        physicalDelete: true,
        deleted: deleteResult.deleted,
        deletedTelegram,
        source: deleteResult.source,
      });
    } catch (err: unknown) {
      const msg = formatStoreError(err) || 'فشل في حذف الحساب';
      return res.status(getAdminDbErrorStatus(err)).json({ success: false, error: msg });
    }
  });

  // ============================================================================
  // 2.6. STORAGE MAINTENANCE: CLEANUP ORPHANED & UNREFERENCED STORED IMAGES
  // ============================================================================
  function collectStaticAppAssetReferences(rootDir: string): string {
    const chunks: string[] = [];
    const readIfExists = (targetPath: string) => {
      try {
        if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
          chunks.push(fs.readFileSync(targetPath, 'utf8'));
        }
      } catch {
        // ignore unreadable static file
      }
    };
    const walkCodeDir = (dirPath: string) => {
      if (!fs.existsSync(dirPath)) return;
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist') continue;
          walkCodeDir(full);
        } else if (/\.(ts|tsx|js|jsx|css|html|json|webmanifest)$/i.test(entry.name)) {
          readIfExists(full);
        }
      }
    };
    readIfExists(path.join(rootDir, 'index.html'));
    readIfExists(path.join(rootDir, 'server.ts'));
    readIfExists(path.join(rootDir, 'public', 'sw.js'));
    readIfExists(path.join(rootDir, 'public', 'manifest.webmanifest'));
    walkCodeDir(path.join(rootDir, 'src'));
    walkCodeDir(path.join(rootDir, 'server'));
    return chunks.join('\n');
  }

  function walkDirFiles(baseDir: string, currentDir: string, out: Array<{ absPath: string; relPosix: string; size: number }>) {
    if (!fs.existsSync(currentDir)) return;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const resolved = path.resolve(currentDir, entry.name);
      if (!resolved.startsWith(baseDir + path.sep)) continue;
      if (entry.isDirectory()) {
        walkDirFiles(baseDir, resolved, out);
      } else if (entry.isFile()) {
        const stat = fs.statSync(resolved);
        const relPosix = path.relative(baseDir, resolved).split(path.sep).join('/');
        out.push({ absPath: resolved, relPosix, size: stat.size });
      }
    }
  }

  function removeEmptySubdirs(rootDir: string, currentDir: string) {
    if (!fs.existsSync(currentDir)) return;
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const resolved = path.resolve(currentDir, entry.name);
      if (!resolved.startsWith(rootDir + path.sep)) continue;
      removeEmptySubdirs(rootDir, resolved);
      if (fs.readdirSync(resolved).length === 0) {
        fs.rmdirSync(resolved);
      }
    }
  }

  router.post('/api/maintenance/cleanup-images', requireAdminOrStaff('canRunMaintenance'), async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const allData = await readAll(false);
      const validRids = new Set<string>(['demo']);
      for (const key of Object.keys(allData)) {
        if (key.startsWith('restaurants/') && !key.slice('restaurants/'.length).includes('/')) {
          validRids.add(key.slice('restaurants/'.length));
        }
      }

      const keysToDelete: string[] = [];
      let reclaimedBytes = 0;

      for (const [key, val] of Object.entries(allData)) {
        if (!val || typeof val !== 'object') continue;
        const rec = val as Record<string, unknown>;
        if (
          (key.startsWith('cats/') || key.startsWith('items/') || key.startsWith('orders/')) &&
          rec.rid &&
          !validRids.has(String(rec.rid))
        ) {
          keysToDelete.push(key);
          reclaimedBytes += Buffer.byteLength(JSON.stringify(rec), 'utf8');
        } else if (key.startsWith('images/') || key.startsWith('uploads/')) {
          keysToDelete.push(key);
          reclaimedBytes += Buffer.byteLength(JSON.stringify(rec), 'utf8');
        }
      }

      // Also drop oversized/stale logs older than 90 days (> 200 logs)
      const logs = Object.entries(allData)
        .filter(([k]) => k.startsWith('logs/'))
        .map(([k, v]) => ({ k, at: Number((v as { at?: number })?.at || 0), size: Buffer.byteLength(JSON.stringify(v), 'utf8') }))
        .sort((a, b) => b.at - a.at);
      if (logs.length > 200) {
        for (const extra of logs.slice(200)) {
          keysToDelete.push(extra.k);
          reclaimedBytes += extra.size;
        }
      }

      const deleteKeySet = new Set(keysToDelete);
      const liveReferenceChunks: string[] = [];
      for (const [k, v] of Object.entries(allData)) {
        if (deleteKeySet.has(k) || k.startsWith('media_files/')) continue;
        if (v !== null && v !== undefined) {
          liveReferenceChunks.push(JSON.stringify(v));
        }
      }
      const rootDir = process.cwd();
      liveReferenceChunks.push(collectStaticAppAssetReferences(rootDir));
      const referenceCorpus = liveReferenceChunks.join('\n');

      let deletedImageFiles = 0;
      const mediaIdsToDelete = new Set<string>();

      // 1. Clean unreferenced files inside public/assets/aistudio
      const aistudioDir = path.resolve(rootDir, 'public', 'assets', 'aistudio');
      const aistudioFiles: Array<{ absPath: string; relPosix: string; size: number }> = [];
      walkDirFiles(aistudioDir, aistudioDir, aistudioFiles);
      for (const file of aistudioFiles) {
        if (!file.absPath.startsWith(aistudioDir + path.sep)) continue;
        if (!/\.(png|jpe?g|webp|gif|svg|avif)$/i.test(file.relPosix)) continue;
        if (!referenceCorpus.includes(file.relPosix)) {
          fs.unlinkSync(file.absPath);
          deletedImageFiles += 1;
          reclaimedBytes += file.size;
        }
      }

      // 2. Clean unreferenced files inside public/uploads
      const uploadsDir = path.resolve(rootDir, 'public', 'uploads');
      const uploadFiles: Array<{ absPath: string; relPosix: string; size: number }> = [];
      walkDirFiles(uploadsDir, uploadsDir, uploadFiles);
      for (const file of uploadFiles) {
        if (!file.absPath.startsWith(uploadsDir + path.sep)) continue;
        const publicUrl = `/uploads/${file.relPosix}`;
        if (!referenceCorpus.includes(publicUrl) && !referenceCorpus.includes(file.relPosix)) {
          fs.unlinkSync(file.absPath);
          deletedImageFiles += 1;
          reclaimedBytes += file.size;
        }
      }
      removeEmptySubdirs(uploadsDir, uploadsDir);

      // 3. Clean unreferenced media_files/* store entries
      for (const key of Object.keys(allData)) {
        if (!key.startsWith('media_files/')) continue;
        const fileId = key.slice('media_files/'.length);
        if (!referenceCorpus.includes(`/api/media/file/${fileId}`)) {
          mediaIdsToDelete.add(fileId);
        }
      }

      await Promise.all([
        ...keysToDelete.map((k) => deleteRecordPhysicallyFromStore(k)),
        ...[...mediaIdsToDelete].map((id) => deleteInternalStoreItem(`media_files/${id}`).catch(() => {})),
      ]);

      const totalRemoved = keysToDelete.length + deletedImageFiles + mediaIdsToDelete.size;
      const savedKb = (reclaimedBytes / 1024).toFixed(1);

      return res.json({
        success: true,
        removedRecords: keysToDelete.length,
        removedOrphanRecords: keysToDelete.length + mediaIdsToDelete.size,
        strippedUnreferencedImages: deletedImageFiles,
        reclaimedBytes,
        message: totalRemoved > 0
          ? `تم تنظيف ${deletedImageFiles} صورة غير مستخدمة و${keysToDelete.length + mediaIdsToDelete.size} سجل يتيم وتوفير ${savedKb} كيلوبايت`
          : 'لا توجد صور مخزنة أو ملفات غير مهمة للحذف حالياً.',
      });
    } catch (err: unknown) {
      console.error('[POST /api/maintenance/cleanup-images] Error:', formatStoreError(err));
      return res.status(500).json({
        success: false,
        error: 'فشل في تنظيف الصور والملفات حالياً.',
      });
    }
  });

  // ============================================================================
  // 3. PERSONAL PROFILE ROUTES (/api/my-account) — FOR OWNER AND ANY STAFF MEMBER
  // ============================================================================
  router.get('/api/my-account', requireAdminOrStaff(), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authSes = req.authSession!;
      const staffId = authSes.role === 'staff' ? String(authSes.staffId || '') : String(req.query.staffId || '').trim();
      const email = String(req.query.email || authSes.email || '').trim().toLowerCase();
      const phone = String(req.query.phone || authSes.phone || '').trim();

      if (staffId) {
        const staffRes = await readPrefixFromStore<StoredStaffRecord>('staff/');
        const member = staffRes.items.find((s) => s.id === staffId);
        if (!member) {
          return res.status(404).json({ success: false, error: 'لم يتم العثور على بيانات حساب الموظف' });
        }
        const staffPhone = String(member.phone || member.email || '').trim();
        return res.json({
          success: true,
          profile: {
            kind: 'staff' as const,
            id: member.id,
            name: String(member.name || '').trim(),
            email: staffPhone,
            phone: staffPhone,
            roleTitle: String(member.roleTitle || 'موظف إدارة').trim(),
            createdAt: member.createdAt || todayIsoDate(),
            active: member.active !== false,
            isProtected: false,
            permissions: sanitizePermissions(member.permissions),
          },
          source: staffRes.source,
        });
      }

      const phoneSet = normalizePhoneMatchSet(phone || email);
      const accountsRes = await readPrefixFromStore<StoredAccountRecord>('accounts/');
      const matched =
        (authSes.accountId ? accountsRes.items.find((a) => a.id === authSes.accountId) : undefined) ||
        accountsRes.items.find((a) => {
          if (a.id === PROTECTED_OWNER_ACCOUNT_ID && (!email || email === '07711448594' || a.em?.toLowerCase() === email)) {
            return true;
          }
          if (email && (String(a.em || '').toLowerCase() === email || String(a.e || '').toLowerCase() === email || String(a.username || '').toLowerCase() === email)) {
            return true;
          }
          if (phoneSet.size > 0) {
            const accPhones = normalizePhoneMatchSet(String(a.phone || a.ph || ''));
            for (const k of accPhones) {
              if (phoneSet.has(k)) return true;
            }
          }
          return false;
        }) ||
        accountsRes.items.find((a) => isProtectedOwnerRecord(a) || a.admin === true || a.r === 'admin');

      const ownerPhone = String(matched?.phone || matched?.ph || phone || matched?.em || '07711448594').trim();
      return res.json({
        success: true,
        profile: {
          kind: 'owner' as const,
          id: matched?.id || PROTECTED_OWNER_ACCOUNT_ID,
          name: String(matched?.n || 'مدير المنصة').trim(),
          email: ownerPhone,
          phone: ownerPhone,
          roleTitle: String(matched?.roleTitle || 'مالك المنصة والمدير العام').trim(),
          createdAt: formatRegistrationDate(matched?.created || matched?.at) || 'منذ التأسيس',
          active: true,
          isProtected: matched ? isProtectedOwnerRecord(matched) : true,
          permissions: FULL_OWNER_PERMISSIONS,
        },
        source: accountsRes.source,
      });
    } catch (err: unknown) {
      console.error('[GET /api/my-account] Error:', formatStoreError(err));
      return res.status(500).json({ success: false, error: 'فشل في جلب بيانات الحساب الشخصي' });
    }
  });

  router.put('/api/my-account', requireAdminOrStaff(), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const authSes = req.authSession!;
      const body = (req.body || {}) as Record<string, unknown>;
      const staffId = authSes.role === 'staff'
        ? String(authSes.staffId || '')
        : body.staffId
        ? String(body.staffId).trim()
        : '';
      const targetAccountId = authSes.role === 'staff'
        ? ''
        : body.accountId
        ? String(body.accountId).trim()
        : String(authSes.accountId || '').trim();
      const name = String(body.name || '').trim();
      const phone = String(body.phone || body.email || '').trim();
      const email = phone.toLowerCase();
      const roleTitle = String(body.roleTitle || '').trim();
      const newPassword = body.newPassword !== undefined ? String(body.newPassword || '').trim() : '';

      if (!name) {
        return res.status(400).json({ success: false, error: 'الاسم الكامل مطلوب' });
      }
      if (!phone) {
        return res.status(400).json({ success: false, error: 'رقم الهاتف مطلوب' });
      }
      if (newPassword && newPassword.length < 8) {
        return res.status(400).json({ success: false, error: 'كلمة المرور الجديدة يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)' });
      }

      // 1) Staff self-edit (full edit of personal info & password; permissions stay managed by admin)
      if (staffId) {
        const staffRes = await readPrefixFromStore<StoredStaffRecord>('staff/');
        const existing = staffRes.items.find((s) => s.id === staffId);
        if (!existing) {
          return res.status(404).json({ success: false, error: 'حساب الموظف غير موجود في قاعدة البيانات' });
        }

        const oldPhoneSet = normalizePhoneMatchSet(String(existing.phone || existing.email || ''));
        const newPhoneKeys = normalizePhoneMatchSet(phone);
        let phoneChanged = oldPhoneSet.size === 0;
        for (const k of newPhoneKeys) {
          if (oldPhoneSet.has(k)) {
            phoneChanged = false;
            break;
          }
          phoneChanged = true;
        }
        if (phoneChanged && !newPassword) {
          return res.status(400).json({
            success: false,
            error: 'عند تغيير رقم الهاتف، يرجى إدخال كلمة المرور الجديدة للحفاظ على صلاحية دخولك',
          });
        }

        const duplicatePhone = staffRes.items.find((s) => {
          if (s.id === staffId) return false;
          const candidates = [String(s.phone || ''), String(s.email || '')].filter(Boolean);
          for (const cand of candidates) {
            for (const k of normalizePhoneMatchSet(cand)) {
              if (newPhoneKeys.has(k)) return true;
            }
          }
          return false;
        });
        if (duplicatePhone) {
          return res.status(409).json({
            success: false,
            error: 'يوجد موظف آخر مسجل بنفس رقم الهاتف',
          });
        }

        const passwordHash = newPassword
          ? hashCredential(phone, newPassword)
          : existing.passwordHash || existing.pw;

        const updatedStaff: StoredStaffRecord & { id: string } = {
          ...existing,
          id: staffId,
          name,
          email: newPassword ? email : String(existing.email || email),
          phone,
          roleTitle: roleTitle || existing.roleTitle || 'موظف إدارة',
          ...(passwordHash ? { passwordHash } : {}),
          updatedAt: new Date().toISOString(),
        };

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const saveRes = await upsertRecordInStore(`staff/${staffId}`, updatedStaff);
        if (!saveRes.ok || (dbGuard.configured && !saveRes.persisted)) {
          return res.status(502).json({
            success: false,
            error: saveRes.error || getLastMysqlError() || 'تعذر حفظ تعديلات حسابك في قاعدة البيانات',
          });
        }

        return res.json({
          success: true,
          persisted: saveRes.persisted,
          source: saveRes.source,
          profile: {
            kind: 'staff' as const,
            id: updatedStaff.id,
            name: updatedStaff.name,
            email: updatedStaff.phone || updatedStaff.email,
            phone: updatedStaff.phone || '',
            roleTitle: updatedStaff.roleTitle,
            createdAt: updatedStaff.createdAt || todayIsoDate(),
            active: updatedStaff.active !== false,
            isProtected: false,
            permissions: sanitizePermissions(updatedStaff.permissions),
          },
          sessionPatch: {
            name: updatedStaff.name,
            email: updatedStaff.phone || updatedStaff.email,
            phone: updatedStaff.phone || '',
            roleTitle: updatedStaff.roleTitle,
          },
        });
      }

      // 2) Owner / Admin personal account update
      const accountsRes = await readPrefixFromStore<StoredAccountRecord>('accounts/');
      const existingOwner =
        (targetAccountId ? accountsRes.items.find((a) => a.id === targetAccountId) : undefined) ||
        accountsRes.items.find((a) => a.id === PROTECTED_OWNER_ACCOUNT_ID) ||
        accountsRes.items.find((a) => a.admin === true || a.r === 'admin');

      const accId = existingOwner?.id || PROTECTED_OWNER_ACCOUNT_ID;
      const isPrimaryOwnerAcc =
        accId === PROTECTED_OWNER_ACCOUNT_ID ||
        accountMatchesPhoneHelper(existingOwner, isPrimaryPlatformOwnerPhone) ||
        isPrimaryPlatformOwnerPhone(phone);
      const isCapBurgerAcc =
        accId === CAP_BURGER_ACCOUNT_ID ||
        accountMatchesPhoneHelper(existingOwner, isCapBurgerAdminPhone) ||
        isCapBurgerAdminPhone(phone);

      const normalizedDigits = phone.replace(/\D/g, '');
      const hashId =
        accId === PROTECTED_OWNER_ACCOUNT_ID &&
        (normalizedDigits === '07711448594' || normalizedDigits === '9647711448594' || normalizedDigits === '7711448594')
          ? '07711448594'
          : phone;

      const updatedPw = newPassword ? hashCredential(hashId, newPassword) : existingOwner?.pw;
      if (!updatedPw) {
        return res.status(400).json({
          success: false,
          error: 'يرجى إدخال كلمة المرور الجديدة لحفظ الحساب.',
        });
      }

      const updatedAcc: StoredAccountRecord & { id: string } = {
        ...(existingOwner || {}),
        id: accId,
        n: name,
        em: phone,
        e: phone,
        username: phone,
        phone,
        ph: phone,
        roleTitle: roleTitle || existingOwner?.roleTitle || 'مالك المنصة والمدير العام',
        pw: updatedPw,
        passwordHash: updatedPw,
        ...(isPrimaryOwnerAcc
          ? { projectName: 'إدارة المنصة' }
          : isCapBurgerAcc
          ? { rid: 'demo', projectName: 'كاب برجر', projectType: 'restaurant', isProtected: true }
          : existingOwner?.rid
          ? { rid: existingOwner.rid }
          : {}),
        r: 'admin',
        role: 'owner',
        admin: true,
        active: true,
        isActive: true,
        at: existingOwner?.at || todayIsoDate(),
        created: existingOwner?.created || todayIsoDate(),
        updatedAt: new Date().toISOString(),
      };
      if (isPrimaryOwnerAcc) {
        delete updatedAcc.rid;
        delete updatedAcc.extraRids;
        delete updatedAcc.projectType;
      }

      const dbGuard = await checkMysqlWriteReady();
      if (!dbGuard.ok) {
        return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
      }
      const saveRes = await upsertRecordInStore(`accounts/${accId}`, updatedAcc);
      if (!saveRes.ok || (dbGuard.configured && !saveRes.persisted)) {
        return res.status(502).json({
          success: false,
          error: saveRes.error || getLastMysqlError() || 'تعذر حفظ بيانات الحساب في قاعدة البيانات',
        });
      }

      return res.json({
        success: true,
        persisted: saveRes.persisted,
        source: saveRes.source,
        profile: {
          kind: 'owner' as const,
          id: accId,
          name: updatedAcc.n || name,
          email: updatedAcc.phone || phone,
          phone: updatedAcc.phone || phone,
          roleTitle: updatedAcc.roleTitle || 'مالك المنصة والمدير العام',
          createdAt: formatRegistrationDate(updatedAcc.created || updatedAcc.at) || 'منذ التأسيس',
          active: true,
          isProtected: isProtectedOwnerRecord(updatedAcc),
          permissions: FULL_OWNER_PERMISSIONS,
        },
        sessionPatch: {
          name: updatedAcc.n || name,
          email: updatedAcc.phone || phone,
          phone: updatedAcc.phone || phone,
          roleTitle: updatedAcc.roleTitle || 'مالك المنصة والمدير العام',
        },
      });
    } catch (err: unknown) {
      console.error('[PUT /api/my-account] Error:', formatStoreError(err));
      return res.status(500).json({ success: false, error: 'فشل في حفظ بيانات الحساب الشخصي' });
    }
  });

  const appendDbAuditLog = async (
    req: Request,
    action: string,
    details: string,
    type: 'system' | 'plan' | 'partner' | 'auth' = 'system'
  ) => {
    const ses = req.authSession;
    await recordChangeLog({
      action,
      entityType: type,
      actor: ses?.phone || ses?.email || ses?.name || 'مدير المنصة',
      details,
      ip: req.ip || req.socket?.remoteAddress || undefined,
      type,
    });
  };

  // ============================================================================
  // INTERNAL TELEGRAM BOT SETTINGS ROUTES (/api/admin/telegram/*)
  // ============================================================================
  router.get('/api/admin/telegram/settings', requireAdminOrStaff('canManageSettings'), async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const config = await getAdminTelegramConfig();
      return res.json({ success: true, config });
    } catch (err: unknown) {
      console.error('[GET /api/admin/telegram/settings] Error:', formatStoreError(err));
      return res.status(500).json({
        success: false,
        error: 'تعذر تحميل إعدادات تيليجرام',
      });
    }
  });

  router.put('/api/admin/telegram/settings', requireAdminOrStaff('canManageSettings'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const config = await updateAdminTelegramConfig({
        enabled: body.enabled !== false,
        botUsername: typeof body.botUsername === 'string' ? body.botUsername : undefined,
        botTokenOverride: typeof body.botTokenOverride === 'string' ? body.botTokenOverride : undefined,
        clearTokenOverride: body.clearTokenOverride === true,
        proxyUrl: typeof body.proxyUrl === 'string' ? body.proxyUrl : undefined,
        welcomeSharePhoneText:
          typeof body.welcomeSharePhoneText === 'string' ? body.welcomeSharePhoneText : undefined,
        verifiedSuccessText:
          typeof body.verifiedSuccessText === 'string' ? body.verifiedSuccessText : undefined,
        orderHeaderText:
          typeof body.orderHeaderText === 'string' ? body.orderHeaderText : undefined,
        orderFooterText:
          typeof body.orderFooterText === 'string' ? body.orderFooterText : undefined,
      });
      await appendDbAuditLog(req, 'تحديث إعدادات بوت تيليجرام', `المعرف: @${config.botUsername}`, 'system');
      return res.json({ success: true, config });
    } catch (err: unknown) {
      console.error('[PUT /api/admin/telegram/settings] Error:', formatStoreError(err));
      return res.status(500).json({
        success: false,
        error: 'تعذر حفظ إعدادات تيليجرام',
      });
    }
  });

  router.post('/api/admin/telegram/test-connection', requireAdminOrStaff('canManageSettings'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const customToken = typeof req.body?.botToken === 'string' ? req.body.botToken : undefined;
      const result = await testTelegramBotConnection(customToken);
      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err: unknown) {
      console.error('[POST /api/admin/telegram/test-connection] Error:', formatStoreError(err));
      return res.status(500).json({
        ok: false,
        error: 'تعذر اختبار اتصال البوت',
      });
    }
  });

  router.post('/api/admin/telegram/send-test', requireAdminOrStaff('canManageSettings'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const target = String(req.body?.target || '').trim();
      const message = typeof req.body?.message === 'string' ? req.body.message : undefined;
      const result = await sendTelegramTestMessage(target, message);
      return res.status(result.ok ? 200 : 400).json(result);
    } catch (err: unknown) {
      console.error('[POST /api/admin/telegram/send-test] Error:', formatStoreError(err));
      return res.status(500).json({
        ok: false,
        message: 'تعذر إرسال الرسالة التجريبية',
      });
    }
  });

  // ============================================================================
  // AI MENU IMPORTER & DEMO REGISTRY ROUTES (/api/admin/menu-importer/*)
  // ============================================================================
  const sanitizeMediaValue = (raw: unknown): string => {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(str) && str.length <= 2_600_000) {
      return str.replace(/\s+/g, '');
    }
    if ((str.startsWith('/uploads/') || str.startsWith('/assets/') || /^https?:\/\//i.test(str)) && str.length <= 1000) {
      return str;
    }
    return '';
  };

  const sanitizeImporterCategories = (rawCategories: unknown[]) =>
    rawCategories
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c) => {
        const name = String(c.name || '').trim();
        const emoji = String(c.emoji || '🍽️').trim() || '🍽️';
        const subtitle = String(c.subtitle || '').trim();
        const rawItems = Array.isArray(c.items) ? c.items : [];
        const items = rawItems
          .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
          .map((it) => {
            const itemName = String(it.name || '').trim();
            const description = String(it.description || '').trim();
            const calories = String(it.calories || '').trim();
            const img = sanitizeMediaValue(it.image ?? it.img);
            const sizes = (Array.isArray(it.sizes) ? it.sizes : [])
              .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
              .map((s) => {
                const sPrice = Math.max(0, Math.round((Number(s.price) || 0) * 100) / 100);
                const sCal = String(s.calories || '').trim();
                return {
                  n: String(s.name || '').trim(),
                  p: sPrice,
                  pr: sPrice,
                  ...(sCal ? { cal: sCal } : {}),
                };
              })
              .filter((s) => s.n.length > 0);
            const extras = (Array.isArray(it.extras) ? it.extras : [])
              .filter((ex): ex is Record<string, unknown> => Boolean(ex && typeof ex === 'object'))
              .map((ex) => {
                const ePrice = Math.max(0, Math.round((Number(ex.price) || 0) * 100) / 100);
                return { n: String(ex.name || '').trim(), p: ePrice, pr: ePrice };
              })
              .filter((ex) => ex.n.length > 0);
            const choices = Array.isArray(it.choices)
              ? it.choices.map((ch) => String(ch || '').trim()).filter(Boolean)
              : [];

            let price = Math.max(0, Math.round((Number(it.price) || 0) * 100) / 100);
            if (price === 0 && sizes.length > 0) {
              const positive = sizes.map((s) => s.p).filter((p) => p > 0);
              if (positive.length > 0) price = Math.min(...positive);
            }
            const beforePrice = Math.max(0, Math.round((Number(it.beforePrice) || 0) * 100) / 100);

            return {
              name: itemName,
              description,
              price,
              beforePrice: beforePrice > price && price > 0 ? beforePrice : 0,
              calories,
              img,
              sizes,
              extras,
              choices,
            };
          })
          .filter((it) => it.name.length > 0);

        return { name, emoji, subtitle, items };
      })
      .filter((c) => c.name.length > 0 && c.items.length > 0);

  router.post(
    '/api/admin/menu-importer/extract',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      req.setTimeout(120_000);
      res.setTimeout(120_000);
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const rawImages = Array.isArray(body.images) ? body.images : [];
        const images: InputMenuImage[] = rawImages
          .filter((img): img is Record<string, unknown> => Boolean(img && typeof img === 'object'))
          .map((img) => ({
            dataBase64: String(img.dataBase64 || ''),
            mimeType: String(img.mimeType || 'image/jpeg'),
            ...(typeof img.name === 'string' && img.name.trim() ? { name: img.name.trim() } : {}),
          }));

        const extracted = await extractMenuFromImagesWithGemini({
          images,
          restaurantNameHint: typeof body.restaurantNameHint === 'string' ? body.restaurantNameHint : '',
          currencyHint: typeof body.currencyHint === 'string' ? body.currencyHint : 'د.ع',
          projectTypeHint: typeof body.projectTypeHint === 'string' ? body.projectTypeHint : 'restaurant',
          extraNotes: typeof body.extraNotes === 'string' ? body.extraNotes : '',
          generateMissingDescriptions: body.generateMissingDescriptions !== false,
          detectImages: body.detectImages !== false,
        });

        return res.json({
          success: true,
          extracted,
        });
      } catch (err: unknown) {
        if (err instanceof MenuImporterError) {
          return res.status(err.statusCode).json({
            success: false,
            error: err.message,
          });
        }
        const msg = err instanceof Error ? err.message : 'فشل تحليل صور المنيو';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.post(
    '/api/admin/menu-importer/auto-fill-images',
    requireAdminOrStaff('canCreatePartner'),
    async (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, images: {} });
    }
  );

  router.post(
    '/api/admin/menu-importer/publish',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const mode: 'demo_support' | 'create_new' | 'existing' =
          body.mode === 'existing'
            ? 'existing'
            : body.mode === 'create_new'
            ? 'create_new'
            : 'demo_support';
        const rawCategories = Array.isArray(body.categories) ? body.categories : [];

        if (rawCategories.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'يرجى إضافة قسم واحد وصنف واحد على الأقل قبل اعتماد المنيو.',
          });
        }

        const sanitizedCats = sanitizeImporterCategories(rawCategories);

        if (sanitizedCats.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'يجب أن يحتوي المنيو على قسم واحد وصنف واحد على الأقل باسم صالح.',
          });
        }

        // Items without a cropped photo remain without a web image and display
        // the Light/Dark "لا توجد صورة متاحة" placeholder automatically in menus.

        const putMap: Record<string, unknown> = {};
        const delKeys: string[] = [];
        const todayDate = todayIsoDate();

        const cleanLogo = sanitizeMediaValue(body.logo);
        const cleanCover = sanitizeMediaValue(body.coverImage);
        const aboutText = String(body.aboutText || '').trim().slice(0, 600);
        const cuisineTags = Array.isArray(body.cuisineTags)
          ? body.cuisineTags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 8)
          : [];
        const prepTime = String(body.prepTime || '').trim().slice(0, 60);
        const deliveryTime = String(body.deliveryTime || '').trim().slice(0, 60);
        const taxNote = String(body.taxNote || '').trim().slice(0, 180);
        const cleanSocial = sanitizeSocialInput(body.social);
        const viewOnlyMode = body.viewOnlyMode === true;

        let targetRid = '';
        let finalSlug = '';
        let finalProjectName = '';
        let startCatOrder = 0;

        if (mode === 'demo_support' || mode === 'create_new') {
          const projectName = String(body.projectName || body.restaurantName || '').trim();
          if (!projectName) {
            return res.status(400).json({ success: false, error: 'اسم المطعم أو المشروع مطلوب.' });
          }

          const isDemoMode = mode === 'demo_support';
          const [plansRes, restaurantsRes, subRules, siteRes] = await Promise.all([
            readPrefixFromStore<StoredPlanSettingsRecord>('settings/plans'),
            readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
            getSubdomainRulesFromStore(),
            readPrefixFromStore<Record<string, unknown>>('settings/site'),
          ]);

          const siteRec = siteRes.items[0] || {};
          const platformSupportPhone = String(
            siteRec.supportWhatsapp || siteRec.wa || '07724799679'
          ).trim();

          const ownerName = isDemoMode
            ? String(body.ownerName || 'منيو تجريبي - دعم المنصة').trim()
            : String(body.ownerName || projectName).trim() || projectName;
          const phone = isDemoMode
            ? platformSupportPhone
            : String(body.phone || '').trim();
          const password = isDemoMode ? '' : String(body.password || '').trim();

          if (!isDemoMode && password && password.length < 8) {
            return res.status(400).json({
              success: false,
              error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل.',
            });
          }

          const projectType = String(body.projectType || 'restaurant').trim() || 'restaurant';
          const planId = String(body.planId || '').trim();
          const requestedPlanName = String(body.planName || '').trim();
          const durationDays = Math.max(
            1,
            Math.min(3650, Number(body.durationDays) || (isDemoMode ? 14 : 30))
          );
          const isPaidOverride = body.isPaid;
          const currency = String(body.currency || 'د.ع').trim() || 'د.ع';
          const tagline = String(body.tagline || '').trim();
          const themeShape = String(body.themeShape || 'toters').trim() || 'toters';
          const color = /^#[0-9a-fA-F]{3,8}$/.test(String(body.color || '').trim())
            ? String(body.color).trim()
            : '#059669';

          const plansList = plansRes.items[0]?.list || [];
          const matchedPlan =
            plansList.find(
              (pl) => (planId && pl.id === planId) || (requestedPlanName && pl.n === requestedPlanName)
            ) || plansList[0];

          const resolvedPlanId = isDemoMode ? matchedPlan?.id || 'pro' : planId || matchedPlan?.id || 'starter';
          const resolvedPlanName = isDemoMode
            ? 'منيو تجريبي (دعم المنصة)'
            : requestedPlanName || matchedPlan?.n || 'الباقة الاقتصادية';
          const resolvedIsPaid = isDemoMode
            ? true
            : typeof isPaidOverride === 'boolean'
            ? isPaidOverride
            : matchedPlan
            ? Number(matchedPlan.pr || 0) > 0
            : true;

          const takenSlugs = collectTakenMenuSlugs(restaurantsRes.items);
          const requestedSlug = sanitizeSubdomainValue(String(body.slug || ''));
          if (requestedSlug) {
            if (requestedSlug.length < 3) {
              return res.status(400).json({
                success: false,
                error: 'الرابط المختصر يجب أن يكون 3 أحرف إنجليزية أو أرقام على الأقل.',
              });
            }
            if (SYSTEM_RESERVED_SUBDOMAINS.has(requestedSlug)) {
              return res.status(400).json({
                success: false,
                error: 'هذا الرابط محجوز للنظام، يرجى اختيار رابط آخر.',
              });
            }
            if (takenSlugs.has(requestedSlug)) {
              return res.status(409).json({
                success: false,
                error: 'هذا الرابط مستخدم بالفعل لمطعم آخر، يرجى اختيار رابط مختلف.',
              });
            }
          }

          finalSlug = requestedSlug || generateUniqueMenuCode(takenSlugs);
          targetRid = generateUid(isDemoMode ? 'demo_' : 'r_');
          finalProjectName = projectName;
          const expiry = addDaysFromDate(durationDays);
          const actorLabel =
            req.authSession?.name || req.authSession?.phone || req.authSession?.email || 'مدير المنصة';

          const newRest: StoredRestaurantRecord & { id: string } = {
            id: targetRid,
            n: projectName,
            ow: ownerName,
            ph: phone,
            projectType,
            p: resolvedPlanName,
            planId: resolvedPlanId,
            e: expiry,
            a: 1,
            o: 0,
            v: 0,
            done: 1,
            lay: 'list',
            themeMode: 'light',
            themePreset: 'clean-light',
            themeShape,
            color,
            currency,
            ...(tagline ? { tagline } : {}),
            ...(aboutText ? { aboutText } : {}),
            ...(cuisineTags.length > 0 ? { cuisineTags } : {}),
            ...(prepTime ? { prepTime } : {}),
            ...(deliveryTime ? { deliveryTime } : {}),
            ...(taxNote ? { taxNote } : {}),
            ...(cleanLogo ? { logo: cleanLogo } : {}),
            ...(cleanCover ? { coverImages: [cleanCover] } : {}),
            ...(cleanSocial ? { social: cleanSocial } : {}),
            ...(viewOnlyMode ? { viewOnlyMode: true } : {}),
            h: { m: '24' },
            isPaid: resolvedIsPaid,
            slug: finalSlug,
            subdomain: resolvedIsPaid && subRules.enabled ? finalSlug : '',
            createdAt: todayDate,
            ...(isDemoMode
              ? {
                  isDemoMenu: true,
                  demoSource: 'ai_importer',
                  demoCreatedBy: actorLabel,
                  demoCreatedAt: Date.now(),
                }
              : {}),
          };

          putMap[`restaurants/${targetRid}`] = newRest;

          if (!isDemoMode && phone) {
            const accId = generateUid('acc_');
            const accPayload: StoredAccountRecord & { id: string } = {
              id: accId,
              n: ownerName,
              phone,
              ph: phone,
              projectName,
              projectType,
              rid: targetRid,
              r: 'partner',
              admin: false,
              active: true,
              at: todayDate,
              created: todayDate,
              ...(password ? { pw: hashCredential(phone, password), username: phone } : {}),
            };
            putMap[`accounts/${accId}`] = accPayload;
          }
        } else {
          const requestedRid = String(body.targetRid || '').trim();
          if (!isValidRecordId(requestedRid)) {
            return res.status(400).json({ success: false, error: 'يرجى اختيار مطعم أو متجر صالح.' });
          }

          const [restRes, catsRes, itemsRes] = await Promise.all([
            readPrefixFromStore<StoredRestaurantRecord>(`restaurants/${requestedRid}`),
            readPrefixFromStore<Record<string, unknown>>('cats/'),
            readPrefixFromStore<Record<string, unknown>>('items/'),
          ]);

          const existingRest = restRes.items.find((r) => r.id === requestedRid) || restRes.items[0];
          if (!existingRest) {
            return res.status(404).json({ success: false, error: 'لم يتم العثور على المطعم المحدد.' });
          }

          targetRid = requestedRid;
          finalProjectName = String(existingRest.n || 'المطعم').trim();
          finalSlug = String(existingRest.slug || targetRid).trim();

          const replaceExisting = body.replaceExisting === true;
          const existingCats = catsRes.items.filter((c) => String(c.rid || '') === targetRid);
          const existingItems = itemsRes.items.filter((it) => String(it.rid || '') === targetRid);

          if (replaceExisting) {
            for (const c of existingCats) {
              if (c.id) delKeys.push(`cats/${String(c.id)}`);
            }
            for (const it of existingItems) {
              if (it.id) delKeys.push(`items/${String(it.id)}`);
            }
            startCatOrder = 0;
          } else {
            const maxOrder = existingCats.reduce((max, c) => {
              const oVal = Number(c.o);
              return Number.isFinite(oVal) && oVal > max ? oVal : max;
            }, -1);
            startCatOrder = Math.max(existingCats.length, maxOrder + 1);
          }

          const nextCurrency = String(body.currency || '').trim();
          const nextTagline = String(body.tagline || '').trim();
          const nextColor = /^#[0-9a-fA-F]{3,8}$/.test(String(body.color || '').trim())
            ? String(body.color).trim()
            : '';
          if (body.updateRestaurantMeta === true) {
            putMap[`restaurants/${targetRid}`] = {
              ...existingRest,
              id: targetRid,
              ...(nextCurrency ? { currency: nextCurrency } : {}),
              ...(nextTagline ? { tagline: nextTagline } : {}),
              ...(aboutText ? { aboutText } : {}),
              ...(nextColor ? { color: nextColor } : {}),
              ...(cleanLogo ? { logo: cleanLogo } : {}),
              ...(cleanCover ? { coverImages: [cleanCover] } : {}),
              ...(cuisineTags.length > 0 ? { cuisineTags } : {}),
              ...(cleanSocial ? { social: { ...(existingRest.social || {}), ...cleanSocial } } : {}),
            };
          }
        }

        let totalItems = 0;
        sanitizedCats.forEach((cat, catIdx) => {
          const cid = generateUid('c_');
          putMap[`cats/${cid}`] = {
            id: cid,
            rid: targetRid,
            n: cat.name,
            emoji: cat.emoji,
            ...(cat.subtitle ? { subtitle: cat.subtitle } : {}),
            o: startCatOrder + catIdx,
            published: true,
            date: todayDate,
          };

          cat.items.forEach((item, itemIdx) => {
            const iid = generateUid('i_');
            totalItems += 1;
            putMap[`items/${iid}`] = {
              id: iid,
              rid: targetRid,
              cat: cid,
              n: item.name,
              ...(item.description ? { d: item.description } : {}),
              ...(item.img ? { img: item.img } : {}),
              pr: item.price,
              ...(item.beforePrice > 0 ? { beforePrice: item.beforePrice } : {}),
              ...(item.calories ? { calories: item.calories } : {}),
              ...(item.sizes.length > 0 ? { sizes: item.sizes } : {}),
              ...(item.extras.length > 0 ? { extras: item.extras } : {}),
              ...(item.choices.length > 0 ? { choices: item.choices } : {}),
              published: true,
              available: true,
              o: itemIdx,
              date: todayDate,
            };
          });
        });

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const applyRes = await applyChanges({ put: putMap, del: delKeys });
        if (dbGuard.configured && (!applyRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر حفظ المنيو المستورد في قاعدة بيانات MySQL');
        }

        await appendDbAuditLog(
          req,
          mode === 'demo_support'
            ? 'إنشاء منيو ديمو تجريبي بالذكاء الاصطناعي'
            : mode === 'create_new'
            ? 'إنشاء منيو جديد بالذكاء الاصطناعي'
            : 'استيراد أقسام وأصناف بالذكاء الاصطناعي',
          `${finalProjectName} — ${sanitizedCats.length} أقسام و ${totalItems} صنف`,
          'partner'
        );

        return res.status(201).json({
          success: true,
          mode,
          rid: targetRid,
          slug: finalSlug,
          menuUrl: `/${finalSlug}`,
          restaurantName: finalProjectName,
          catsCount: sanitizedCats.length,
          itemsCount: totalItems,
          persisted: applyRes.persisted,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'فشل في اعتماد ونشر المنيو';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.get(
    '/api/admin/menu-importer/demos',
    requireAdminOrStaff('canCreatePartner'),
    async (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const [siteRes, restRes, catsRes, itemsRes] = await Promise.all([
          readPrefixFromStore<Record<string, unknown>>('settings/site'),
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
        ]);

        const siteRec = siteRes.items[0] || {};
        const platformSupportPhone = String(
          siteRec.supportWhatsapp || siteRec.wa || '07724799679'
        ).trim();

        const countsByRid = new Map<string, { cats: number; items: number }>();
        for (const c of catsRes.items) {
          const r = String(c.rid || '').trim();
          if (!r) continue;
          const cur = countsByRid.get(r) || { cats: 0, items: 0 };
          cur.cats += 1;
          countsByRid.set(r, cur);
        }
        for (const it of itemsRes.items) {
          const r = String(it.rid || '').trim();
          if (!r) continue;
          const cur = countsByRid.get(r) || { cats: 0, items: 0 };
          cur.items += 1;
          countsByRid.set(r, cur);
        }

        const todayStr = todayIsoDate();
        const demos = restRes.items
          .filter((r) => Boolean(r.isDemoMenu))
          .map((r) => {
            const rid = String(r.id || '');
            const slug = String(r.slug || rid);
            const counts = countsByRid.get(rid) || { cats: 0, items: 0 };
            const expiresAt = String(r.e || '');
            const isExpired = Boolean(expiresAt && expiresAt < todayStr);
            return {
              id: rid,
              name: String(r.n || 'منيو تجريبي').trim(),
              slug,
              menuUrl: `/${slug}`,
              logo: typeof r.logo === 'string' ? r.logo : '',
              coverImage: Array.isArray(r.coverImages) && typeof r.coverImages[0] === 'string' ? r.coverImages[0] : '',
              phone: String(r.ph || platformSupportPhone),
              projectType: String(r.projectType || 'restaurant'),
              themeShape: String(r.themeShape || 'toters'),
              color: String(r.color || '#059669'),
              currency: String(r.currency || 'د.ع'),
              tagline: String(r.tagline || ''),
              viewOnlyMode: Boolean(r.viewOnlyMode),
              active: r.a !== 0,
              createdAt: formatRegistrationDate(r.createdAt || r.demoCreatedAt),
              demoCreatedAt: Number(r.demoCreatedAt || 0),
              expiresAt,
              isExpired,
              catsCount: counts.cats,
              itemsCount: counts.items,
              viewsCount: Number(r.v || 0),
              ordersCount: Number(r.o || 0),
              demoCreatedBy: String(r.demoCreatedBy || 'الإدارة'),
            };
          })
          .sort((a, b) => (b.demoCreatedAt || 0) - (a.demoCreatedAt || 0) || b.createdAt.localeCompare(a.createdAt));

        return res.json({
          success: true,
          platformSupportPhone,
          demos,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تحميل سجل المنيوات التجريبية';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.get(
    '/api/admin/menu-importer/demos/:rid',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const rid = String(req.params.rid || '').trim();
        if (!isValidRecordId(rid)) {
          return res.status(400).json({ success: false, error: 'معرّف المنيو غير صالح.' });
        }

        const [restRes, catsRes, itemsRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>(`restaurants/${rid}`),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
        ]);

        const rest = restRes.items.find((r) => r.id === rid) || restRes.items[0];
        if (!rest) {
          return res.status(404).json({ success: false, error: 'المنيو غير موجود.' });
        }

        const restCats = catsRes.items
          .filter((c) => String(c.rid || '') === rid)
          .sort((a, b) => (Number(a.o) || 0) - (Number(b.o) || 0));

        const itemsByCat = new Map<string, Array<Record<string, unknown>>>();
        for (const it of itemsRes.items) {
          if (String(it.rid || '') !== rid) continue;
          const cid = String(it.cat || '');
          const list = itemsByCat.get(cid) || [];
          list.push(it);
          itemsByCat.set(cid, list);
        }

        const categories = restCats.map((c) => {
          const cid = String(c.id || '');
          const rawItems = (itemsByCat.get(cid) || []).sort(
            (a, b) => (Number(a.o) || 0) - (Number(b.o) || 0)
          );
          return {
            name: String(c.n || '').trim(),
            emoji: String(c.emoji || '🍽️').trim() || '🍽️',
            subtitle: String(c.subtitle || '').trim(),
            items: rawItems.map((it) => ({
              name: String(it.n || '').trim(),
              description: String(it.d || '').trim(),
              price: Number(it.pr) || 0,
              beforePrice: Number(it.beforePrice) || 0,
              calories: String(it.calories || '').trim(),
              image: typeof it.img === 'string' ? it.img : '',
              sizes: Array.isArray(it.sizes)
                ? it.sizes.map((s: Record<string, unknown>) => ({
                    name: String(s?.n || '').trim(),
                    price: Number(s?.p ?? s?.pr ?? 0) || 0,
                    ...(s?.cal ? { calories: String(s.cal) } : {}),
                  }))
                : [],
              extras: Array.isArray(it.extras)
                ? it.extras.map((ex: Record<string, unknown>) => ({
                    name: String(ex?.n || '').trim(),
                    price: Number(ex?.p ?? ex?.pr ?? 0) || 0,
                  }))
                : [],
              choices: Array.isArray(it.choices)
                ? it.choices.map((ch) => String(ch || '').trim()).filter(Boolean)
                : [],
            })),
          };
        });

        const slug = String(rest.slug || rid);
        return res.json({
          success: true,
          restaurant: {
            id: rid,
            name: String(rest.n || '').trim(),
            slug,
            menuUrl: `/${slug}`,
            phone: String(rest.ph || '').trim(),
            projectType: String(rest.projectType || 'restaurant'),
            themeShape: String(rest.themeShape || 'toters'),
            color: String(rest.color || '#059669'),
            currency: String(rest.currency || 'د.ع'),
            tagline: String(rest.tagline || ''),
            aboutText: String(rest.aboutText || ''),
            cuisineTags: Array.isArray(rest.cuisineTags) ? rest.cuisineTags : [],
            prepTime: String(rest.prepTime || ''),
            deliveryTime: String(rest.deliveryTime || ''),
            taxNote: String(rest.taxNote || ''),
            logo: typeof rest.logo === 'string' ? rest.logo : '',
            coverImage:
              Array.isArray(rest.coverImages) && typeof rest.coverImages[0] === 'string'
                ? rest.coverImages[0]
                : '',
            viewOnlyMode: Boolean(rest.viewOnlyMode),
            expiresAt: String(rest.e || ''),
            createdAt: formatRegistrationDate(rest.createdAt || rest.demoCreatedAt),
            isDemoMenu: Boolean(rest.isDemoMenu),
          },
          categories,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تحميل تفاصيل المنيو';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.put(
    '/api/admin/menu-importer/demos/:rid',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const rid = String(req.params.rid || '').trim();
        if (!isValidRecordId(rid)) {
          return res.status(400).json({ success: false, error: 'معرّف المنيو غير صالح.' });
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const [allRestRes, catsRes, itemsRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
        ]);

        const existingRest = allRestRes.items.find((r) => r.id === rid);
        if (!existingRest) {
          return res.status(404).json({ success: false, error: 'المنيو غير موجود.' });
        }

        const nextName = String(body.name || existingRest.n || '').trim();
        if (!nextName) {
          return res.status(400).json({ success: false, error: 'اسم المطعم مطلوب.' });
        }

        const requestedSlug = sanitizeSubdomainValue(String(body.slug || existingRest.slug || ''));
        let finalSlug = String(existingRest.slug || rid);
        if (requestedSlug && requestedSlug !== existingRest.slug) {
          if (requestedSlug.length < 3) {
            return res.status(400).json({
              success: false,
              error: 'الرابط المختصر يجب أن يكون 3 أحرف إنجليزية أو أرقام على الأقل.',
            });
          }
          if (SYSTEM_RESERVED_SUBDOMAINS.has(requestedSlug)) {
            return res.status(400).json({
              success: false,
              error: 'هذا الرابط محجوز للنظام.',
            });
          }
          const taken = collectTakenMenuSlugs(allRestRes.items.filter((r) => r.id !== rid));
          if (taken.has(requestedSlug)) {
            return res.status(409).json({
              success: false,
              error: 'هذا الرابط مستخدم لمطعم آخر.',
            });
          }
          finalSlug = requestedSlug;
        }

        const rawCategories = Array.isArray(body.categories) ? body.categories : [];
        const sanitizedCats = sanitizeImporterCategories(rawCategories);

        if (sanitizedCats.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'يجب أن يحتوي المنيو على قسم واحد وصنف واحد على الأقل.',
          });
        }

        const cleanLogo = body.logo === '' ? '' : sanitizeMediaValue(body.logo);
        const cleanCover = body.coverImage === '' ? '' : sanitizeMediaValue(body.coverImage);
        const nextColor = /^#[0-9a-fA-F]{3,8}$/.test(String(body.color || '').trim())
          ? String(body.color).trim()
          : String(existingRest.color || '#059669');

        const updatedRest: StoredRestaurantRecord & { id: string } = {
          ...existingRest,
          id: rid,
          n: nextName,
          slug: finalSlug,
          projectType: String(body.projectType || existingRest.projectType || 'restaurant').trim(),
          themeShape: String(body.themeShape || existingRest.themeShape || 'toters').trim(),
          color: nextColor,
          currency: String(body.currency || existingRest.currency || 'د.ع').trim() || 'د.ع',
          tagline: String(body.tagline ?? existingRest.tagline ?? '').trim(),
          aboutText: String(body.aboutText ?? existingRest.aboutText ?? '').trim(),
          prepTime: String(body.prepTime ?? existingRest.prepTime ?? '').trim(),
          deliveryTime: String(body.deliveryTime ?? existingRest.deliveryTime ?? '').trim(),
          taxNote: String(body.taxNote ?? existingRest.taxNote ?? '').trim(),
          viewOnlyMode: body.viewOnlyMode === true,
          logo: body.logo !== undefined ? cleanLogo : existingRest.logo,
          coverImages:
            body.coverImage !== undefined
              ? cleanCover
                ? [cleanCover]
                : []
              : existingRest.coverImages,
        };

        const putMap: Record<string, unknown> = {
          [`restaurants/${rid}`]: updatedRest,
        };
        const delKeys: string[] = [];

        for (const c of catsRes.items) {
          if (String(c.rid || '') === rid && c.id) delKeys.push(`cats/${String(c.id)}`);
        }
        for (const it of itemsRes.items) {
          if (String(it.rid || '') === rid && it.id) delKeys.push(`items/${String(it.id)}`);
        }

        const todayDate = todayIsoDate();
        let totalItems = 0;
        sanitizedCats.forEach((cat, catIdx) => {
          const cid = generateUid('c_');
          putMap[`cats/${cid}`] = {
            id: cid,
            rid,
            n: cat.name,
            emoji: cat.emoji,
            ...(cat.subtitle ? { subtitle: cat.subtitle } : {}),
            o: catIdx,
            published: true,
            date: todayDate,
          };

          cat.items.forEach((item, itemIdx) => {
            const iid = generateUid('i_');
            totalItems += 1;
            putMap[`items/${iid}`] = {
              id: iid,
              rid,
              cat: cid,
              n: item.name,
              ...(item.description ? { d: item.description } : {}),
              ...(item.img ? { img: item.img } : {}),
              pr: item.price,
              ...(item.beforePrice > 0 ? { beforePrice: item.beforePrice } : {}),
              ...(item.calories ? { calories: item.calories } : {}),
              ...(item.sizes.length > 0 ? { sizes: item.sizes } : {}),
              ...(item.extras.length > 0 ? { extras: item.extras } : {}),
              ...(item.choices.length > 0 ? { choices: item.choices } : {}),
              published: true,
              available: true,
              o: itemIdx,
              date: todayDate,
            };
          });
        });

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const demoApplyRes = await applyChanges({ put: putMap, del: delKeys });
        if (dbGuard.configured && (!demoApplyRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر حفظ تعديلات المنيو في قاعدة بيانات MySQL');
        }
        await appendDbAuditLog(
          req,
          'تعديل منيو تجريبي',
          `${nextName} — ${sanitizedCats.length} أقسام و ${totalItems} صنف`,
          'partner'
        );

        return res.json({
          success: true,
          rid,
          slug: finalSlug,
          menuUrl: `/${finalSlug}`,
          catsCount: sanitizedCats.length,
          itemsCount: totalItems,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر حفظ تعديلات المنيو';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.patch(
    '/api/admin/menu-importer/demos/:rid/slug',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const rid = String(req.params.rid || '').trim();
        if (!isValidRecordId(rid)) {
          return res.status(400).json({ success: false, error: 'معرّف المنيو غير صالح.' });
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const nextSlug = sanitizeSubdomainValue(String(body.slug || ''));

        if (!nextSlug || nextSlug.length < 3) {
          return res.status(400).json({
            success: false,
            error: 'الرابط المختصر يجب أن يكون 3 أحرف إنجليزية أو أرقام على الأقل.',
          });
        }
        if (SYSTEM_RESERVED_SUBDOMAINS.has(nextSlug)) {
          return res.status(400).json({
            success: false,
            error: 'هذا الرابط محجوز للنظام، يرجى اختيار رابط آخر.',
          });
        }

        const [allRestRes, subRules] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          getSubdomainRulesFromStore(),
        ]);

        const existingRest = allRestRes.items.find((r) => r.id === rid);
        if (!existingRest) {
          return res.status(404).json({ success: false, error: 'المنيو غير موجود.' });
        }

        const taken = collectTakenMenuSlugs(allRestRes.items.filter((r) => r.id !== rid));
        if (taken.has(nextSlug)) {
          return res.status(409).json({
            success: false,
            error: 'هذا الرابط مستخدم بالفعل لمطعم آخر، يرجى اختيار رابط مختلف.',
          });
        }

        const updatedRest: StoredRestaurantRecord & { id: string } = {
          ...existingRest,
          id: rid,
          slug: nextSlug,
          ...(existingRest.isPaid && subRules.enabled ? { subdomain: nextSlug } : {}),
        };

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const slugApplyRes = await applyChanges({
          put: {
            [`restaurants/${rid}`]: updatedRest,
          },
        });
        if (dbGuard.configured && (!slugApplyRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر تحديث الرابط المختصر في قاعدة بيانات MySQL');
        }

        await appendDbAuditLog(
          req,
          'تعديل الرابط المختصر للمنيو',
          `${String(existingRest.n || rid)} ← /${nextSlug}`,
          'partner'
        );

        return res.json({
          success: true,
          rid,
          slug: nextSlug,
          menuUrl: `/${nextSlug}`,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تحديث الرابط المختصر';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.delete(
    '/api/admin/menu-importer/demos/:rid',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const rid = String(req.params.rid || '').trim();
        if (!isValidRecordId(rid)) {
          return res.status(400).json({ success: false, error: 'معرّف المنيو غير صالح.' });
        }

        const [restRes, catsRes, itemsRes, ordersRes, reviewsRes, accsRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>(`restaurants/${rid}`),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
          readPrefixFromStore<Record<string, unknown>>('orders/'),
          readPrefixFromStore<Record<string, unknown>>('reviews/'),
          readPrefixFromStore<StoredAccountRecord>('accounts/'),
        ]);

        const targetRest = restRes.items.find((r) => r.id === rid) || restRes.items[0];
        if (!targetRest) {
          return res.status(404).json({ success: false, error: 'المنيو التجريبي غير موجود.' });
        }
        if (!targetRest.isDemoMenu) {
          return res.status(403).json({
            success: false,
            error: 'هذا السجل يعود لمطعم عميل فعلي وليس منيو تجريبي. يمكنك حذفه من قسم الحسابات.',
          });
        }

        const delKeys: string[] = [`restaurants/${rid}`];
        for (const c of catsRes.items) {
          if (String(c.rid || '') === rid && c.id) delKeys.push(`cats/${String(c.id)}`);
        }
        for (const it of itemsRes.items) {
          if (String(it.rid || '') === rid && it.id) delKeys.push(`items/${String(it.id)}`);
        }
        for (const ord of ordersRes.items) {
          if (String(ord.rid || '') === rid && ord.id) delKeys.push(`orders/${String(ord.id)}`);
        }
        for (const rev of reviewsRes.items) {
          if (String(rev.rid || '') === rid && rev.id) delKeys.push(`reviews/${String(rev.id)}`);
        }
        for (const acc of accsRes.items) {
          if (String(acc.rid || '') === rid && acc.id && !acc.admin) {
            delKeys.push(`accounts/${String(acc.id)}`);
          }
        }

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const delDemoRes = await applyChanges({ del: delKeys });
        if (dbGuard.configured && (!delDemoRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر حذف المنيو التجريبي من قاعدة بيانات MySQL');
        }
        await appendDbAuditLog(
          req,
          'حذف منيو تجريبي',
          `تم حذف المنيو التجريبي "${String(targetRest.n || rid)}" (${delKeys.length} سجل)`,
          'partner'
        );

        return res.json({
          success: true,
          deletedId: rid,
          deletedRecords: delKeys.length,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر حذف المنيو التجريبي';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.post(
    '/api/admin/menu-importer/demos/cleanup-expired',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const [restRes, catsRes, itemsRes, ordersRes, reviewsRes] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
          readPrefixFromStore<Record<string, unknown>>('orders/'),
          readPrefixFromStore<Record<string, unknown>>('reviews/'),
        ]);

        const todayStr = todayIsoDate();
        const expiredIds = new Set(
          restRes.items
            .filter((r) => Boolean(r.isDemoMenu) && Boolean(r.e) && String(r.e) < todayStr)
            .map((r) => String(r.id || ''))
            .filter(Boolean)
        );

        if (expiredIds.size === 0) {
          return res.json({ success: true, deletedDemos: 0, deletedRecords: 0 });
        }

        const delKeys: string[] = [];
        for (const rid of expiredIds) delKeys.push(`restaurants/${rid}`);
        for (const c of catsRes.items) {
          if (expiredIds.has(String(c.rid || '')) && c.id) delKeys.push(`cats/${String(c.id)}`);
        }
        for (const it of itemsRes.items) {
          if (expiredIds.has(String(it.rid || '')) && it.id) delKeys.push(`items/${String(it.id)}`);
        }
        for (const ord of ordersRes.items) {
          if (expiredIds.has(String(ord.rid || '')) && ord.id) delKeys.push(`orders/${String(ord.id)}`);
        }
        for (const rev of reviewsRes.items) {
          if (expiredIds.has(String(rev.rid || '')) && rev.id) delKeys.push(`reviews/${String(rev.id)}`);
        }

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const cleanupRes = await applyChanges({ del: delKeys });
        if (dbGuard.configured && (!cleanupRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر تنظيف المنيوات المنتهية في قاعدة بيانات MySQL');
        }
        await appendDbAuditLog(
          req,
          'تنظيف المنيوات التجريبية المنتهية',
          `تم حذف ${expiredIds.size} منيو تجريبي منتهي الصلاحية`,
          'system'
        );

        return res.json({
          success: true,
          deletedDemos: expiredIds.size,
          deletedRecords: delKeys.length,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تنظيف المنيوات المنتهية';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.get(
    '/api/admin/menu-importer/target-accounts',
    requireAdminOrStaff('canCreatePartner'),
    async (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const [accountsRes, restaurantsRes, telegramUsers] = await Promise.all([
          readPrefixFromStore<StoredAccountRecord>('accounts/'),
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          listTelegramUsers(false),
        ]);
        const { accounts } = buildAdminAccountsView(accountsRes.items, restaurantsRes.items, telegramUsers);
        const targets = accounts
          .filter((a) => a.role !== 'admin' && a.id !== PROTECTED_OWNER_ACCOUNT_ID)
          .map((a) => {
            const accMenus = 'menus' in a && Array.isArray(a.menus) ? a.menus : [];
            return {
              id: a.id,
              source: a.source,
              name: a.name,
              phone: a.phone,
              email: a.email || '',
              rid: a.rid || '',
              restaurantName: a.restaurantName || a.projectName || '',
              planId: a.planId || '',
              planName: a.planName || '',
              expiresAt: a.expiresAt || '',
              menusCount: accMenus.length > 0 ? accMenus.length : a.rid ? 1 : 0,
              menus: accMenus,
              active: a.active,
            };
          });
        return res.json({ success: true, accounts: targets });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تحميل قائمة الحسابات';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  router.post(
    '/api/admin/menu-importer/demos/:rid/promote',
    requireAdminOrStaff('canCreatePartner'),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const rid = String(req.params.rid || '').trim();
        if (!isValidRecordId(rid)) {
          return res.status(400).json({ success: false, error: 'معرّف المنيو غير صالح.' });
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const adoptionType: 'create_new' | 'attach_existing' =
          body.adoptionType === 'attach_existing' ? 'attach_existing' : 'create_new';
        const attachStrategy: 'add_menu' | 'replace_existing_menu' =
          body.attachStrategy === 'replace_existing_menu' ? 'replace_existing_menu' : 'add_menu';

        const planId = String(body.planId || '').trim();
        const durationDays = Math.max(1, Math.min(3650, Number(body.durationDays) || 30));

        const [allRestRes, plansRes, accountsRes, catsRes, itemsRes, tgUsers] = await Promise.all([
          readPrefixFromStore<StoredRestaurantRecord>('restaurants/'),
          readPrefixFromStore<StoredPlanSettingsRecord>('settings/plans'),
          readPrefixFromStore<StoredAccountRecord>('accounts/'),
          readPrefixFromStore<Record<string, unknown>>('cats/'),
          readPrefixFromStore<Record<string, unknown>>('items/'),
          listTelegramUsers(false),
        ]);

        const existingRest = allRestRes.items.find((r) => r.id === rid);
        if (!existingRest) {
          return res.status(404).json({ success: false, error: 'المنيو التجريبي غير موجود.' });
        }

        const plansList = plansRes.items[0]?.list || [];
        const matchedPlan =
          plansList.find((pl) => planId && pl.id === planId) || plansList[0];

        const resolvedPlanId = matchedPlan?.id || planId || String(existingRest.planId || 'starter');
        const resolvedPlanName = matchedPlan?.n || String(existingRest.p || 'الباقة الاقتصادية');
        const resolvedIsPaid = matchedPlan ? Number(matchedPlan.pr || 0) > 0 : true;

        if (adoptionType === 'attach_existing') {
          const targetAccountId = String(body.targetAccountId || '').trim();
          if (!targetAccountId) {
            return res.status(400).json({
              success: false,
              error: 'يرجى اختيار الحساب الموجود المراد ربط المنيو به.',
            });
          }

          let targetAcc = accountsRes.items.find((a) => a.id === targetAccountId);
          let targetRest: (StoredRestaurantRecord & { id: string }) | undefined;
          let targetTg: TelegramUserRecord | undefined;

          if (!targetAcc && targetAccountId.startsWith('rest_')) {
            const targetRestId = targetAccountId.slice('rest_'.length);
            targetRest = allRestRes.items.find((r) => r.id === targetRestId);
          } else if (!targetAcc && targetAccountId.startsWith('tg_')) {
            const rawTgKey = targetAccountId.slice('tg_'.length);
            const tgNorms = normalizePhoneMatchSet(rawTgKey);
            targetTg = tgUsers.find(
              (t) =>
                t.phone === rawTgKey ||
                t.normalizedPhone === rawTgKey ||
                Array.from(normalizePhoneMatchSet(t.normalizedPhone || t.phone)).some((k) =>
                  tgNorms.has(k)
                )
            );
          } else if (targetAcc?.rid) {
            targetRest = allRestRes.items.find((r) => r.id === String(targetAcc!.rid));
          }

          if (!targetAcc && !targetRest && !targetTg) {
            return res.status(404).json({
              success: false,
              error: 'الحساب المحدد غير موجود.',
            });
          }

          const ownerNameResolved = String(
            targetAcc?.n ||
              targetRest?.ow ||
              targetRest?.n ||
              targetTg?.firstName ||
              existingRest.n ||
              'شريك'
          ).trim();
          const ownerPhoneResolved = String(
            targetAcc?.phone ||
              targetAcc?.ph ||
              targetRest?.ph ||
              targetTg?.phone ||
              targetTg?.normalizedPhone ||
              ''
          ).trim();
          const existingPrimaryRid = String(targetAcc?.rid || targetRest?.id || '').trim();
          const hasExistingStore = Boolean(
            existingPrimaryRid &&
              existingPrimaryRid !== 'demo' &&
              existingPrimaryRid !== rid &&
              allRestRes.items.some((r) => r.id === existingPrimaryRid)
          );

          const putMap: Record<string, unknown> = {};
          const delKeys: string[] = [];

          if (hasExistingStore && attachStrategy === 'replace_existing_menu') {
            const destRest = allRestRes.items.find((r) => r.id === existingPrimaryRid)!;
            const demoCats = catsRes.items.filter((c) => String(c.rid || '') === rid);
            const demoItems = itemsRes.items.filter((it) => String(it.rid || '') === rid);

            for (const c of catsRes.items) {
              if (String(c.rid || '') === existingPrimaryRid && c.id) {
                delKeys.push(`cats/${String(c.id)}`);
              }
            }
            for (const it of itemsRes.items) {
              if (String(it.rid || '') === existingPrimaryRid && it.id) {
                delKeys.push(`items/${String(it.id)}`);
              }
            }

            for (const c of demoCats) {
              if (!c.id) continue;
              const cid = String(c.id);
              putMap[`cats/${cid}`] = { ...c, rid: existingPrimaryRid };
            }
            for (const it of demoItems) {
              if (!it.id) continue;
              const iid = String(it.id);
              putMap[`items/${iid}`] = { ...it, rid: existingPrimaryRid };
            }

            const updatedDestRest: StoredRestaurantRecord & { id: string } = {
              ...destRest,
              id: existingPrimaryRid,
              n: String(existingRest.n || destRest.n || 'متجر').trim(),
              ow: ownerNameResolved || destRest.ow,
              ph: ownerPhoneResolved || destRest.ph,
              projectType: String(existingRest.projectType || destRest.projectType || 'restaurant'),
              themeShape: String(existingRest.themeShape || destRest.themeShape || 'toters'),
              color: String(existingRest.color || destRest.color || '#059669'),
              currency: String(existingRest.currency || destRest.currency || 'د.ع'),
              ...(existingRest.tagline ? { tagline: existingRest.tagline } : {}),
              ...(existingRest.aboutText ? { aboutText: existingRest.aboutText } : {}),
              ...(Array.isArray(existingRest.cuisineTags) && existingRest.cuisineTags.length > 0
                ? { cuisineTags: existingRest.cuisineTags }
                : {}),
              ...(existingRest.prepTime ? { prepTime: existingRest.prepTime } : {}),
              ...(existingRest.deliveryTime ? { deliveryTime: existingRest.deliveryTime } : {}),
              ...(existingRest.taxNote ? { taxNote: existingRest.taxNote } : {}),
              ...(existingRest.logo ? { logo: existingRest.logo } : {}),
              ...(Array.isArray(existingRest.coverImages) && existingRest.coverImages.length > 0
                ? { coverImages: existingRest.coverImages }
                : {}),
              ...(existingRest.social ? { social: existingRest.social } : {}),
              planId: planId ? resolvedPlanId : String(destRest.planId || resolvedPlanId),
              p: planId ? resolvedPlanName : String(destRest.p || resolvedPlanName),
              e: body.durationDays ? addDaysFromDate(durationDays) : String(destRest.e || addDaysFromDate(durationDays)),
              isPaid: planId ? resolvedIsPaid : Boolean(destRest.isPaid),
              isDemoMenu: false,
              done: 1,
              a: 1,
            };

            putMap[`restaurants/${existingPrimaryRid}`] = updatedDestRest;
            delKeys.push(`restaurants/${rid}`);

            if (targetAcc) {
              putMap[`accounts/${targetAcc.id}`] = {
                ...targetAcc,
                projectName: updatedDestRest.n,
                projectType: updatedDestRest.projectType,
                updatedAt: new Date().toISOString(),
              };
            }

            const dbGuard = await checkMysqlWriteReady();
            if (!dbGuard.ok) {
              return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
            }
            const promoteApplyRes = await applyChanges({ put: putMap, del: delKeys });
            if (dbGuard.configured && (!promoteApplyRes.persisted || getDatabaseAdapter().driver !== 'database')) {
              throw new Error(getLastMysqlError() || 'تعذر اعتماد المنيو في قاعدة بيانات MySQL');
            }
            await appendDbAuditLog(
              req,
              'اعتماد منيو تجريبي وتطبيقه على حساب موجود',
              `تم تطبيق "${String(existingRest.n || rid)}" على حساب ${ownerNameResolved} (${ownerPhoneResolved})`,
              'partner'
            );

            const destSlug = String(updatedDestRest.slug || existingPrimaryRid);
            return res.json({
              success: true,
              rid: existingPrimaryRid,
              slug: destSlug,
              menuUrl: `/${destSlug}`,
              adoptionType,
              attachStrategy,
              accountName: ownerNameResolved,
            });
          }

          // Otherwise: promote this menu as a real partner menu and attach it to the existing account
          const nextRest: StoredRestaurantRecord & { id: string } = {
            ...existingRest,
            id: rid,
            ow: ownerNameResolved || String(existingRest.n || 'شريك'),
            ph: ownerPhoneResolved || String(existingRest.ph || ''),
            planId: resolvedPlanId,
            p: resolvedPlanName,
            e: addDaysFromDate(durationDays),
            isPaid: resolvedIsPaid,
            isDemoMenu: false,
            done: 1,
            a: 1,
          };
          putMap[`restaurants/${rid}`] = nextRest;

          if (targetAcc) {
            const prevExtras = Array.isArray(targetAcc.extraRids)
              ? targetAcc.extraRids.map((x) => String(x || '').trim()).filter(Boolean)
              : [];
            if (hasExistingStore) {
              const nextExtras = Array.from(new Set([...prevExtras, rid]));
              putMap[`accounts/${targetAcc.id}`] = {
                ...targetAcc,
                extraRids: nextExtras,
                updatedAt: new Date().toISOString(),
              };
            } else {
              putMap[`accounts/${targetAcc.id}`] = {
                ...targetAcc,
                rid,
                projectName: String(existingRest.n || targetAcc.projectName || ''),
                projectType: String(existingRest.projectType || targetAcc.projectType || 'restaurant'),
                updatedAt: new Date().toISOString(),
              };
            }
          } else if (targetRest) {
            const accId = generateUid('acc_');
            putMap[`accounts/${accId}`] = {
              id: accId,
              n: ownerNameResolved,
              phone: ownerPhoneResolved,
              ph: ownerPhoneResolved,
              projectName: String(targetRest.n || existingRest.n || ''),
              projectType: String(targetRest.projectType || existingRest.projectType || 'restaurant'),
              rid: targetRest.id,
              extraRids: [rid],
              r: 'partner',
              admin: false,
              active: true,
              at: todayIsoDate(),
              created: todayIsoDate(),
            };
          } else if (targetTg) {
            const accId = generateUid('acc_');
            putMap[`accounts/${accId}`] = {
              id: accId,
              n: ownerNameResolved,
              phone: ownerPhoneResolved,
              ph: ownerPhoneResolved,
              projectName: String(existingRest.n || ''),
              projectType: String(existingRest.projectType || 'restaurant'),
              rid,
              r: 'partner',
              admin: false,
              active: true,
              telegramVerified: true,
              authMethod: 'telegram_bot',
              at: todayIsoDate(),
              created: todayIsoDate(),
            };
          }

          const dbGuard = await checkMysqlWriteReady();
          if (!dbGuard.ok) {
            return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
          }
          const attachApplyRes = await applyChanges({ put: putMap });
          if (dbGuard.configured && (!attachApplyRes.persisted || getDatabaseAdapter().driver !== 'database')) {
            throw new Error(getLastMysqlError() || 'تعذر ربط المنيو بالحساب في قاعدة بيانات MySQL');
          }
          await appendDbAuditLog(
            req,
            'اعتماد منيو تجريبي وإضافته لحساب موجود',
            `تم ربط "${String(existingRest.n || rid)}" بحساب ${ownerNameResolved} (${ownerPhoneResolved})`,
            'partner'
          );

          const finalSlug = String(nextRest.slug || rid);
          return res.json({
            success: true,
            rid,
            slug: finalSlug,
            menuUrl: `/${finalSlug}`,
            adoptionType,
            attachStrategy,
            accountName: ownerNameResolved,
          });
        }

        // Default Mode: Create a brand new partner account for this menu
        const phone = String(body.phone || '').trim();
        const ownerName = String(body.ownerName || '').trim();
        const password = String(body.password || '').trim();
        const requestedSlug = sanitizeSubdomainValue(String(body.slug || ''));

        if (!phone) {
          return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف صاحب المنيو.' });
        }
        if (password && password.length < 8) {
          return res.status(400).json({
            success: false,
            error: 'كلمة المرور يجب أن تكون 8 خانات على الأقل.',
          });
        }

        let finalSlug = String(existingRest.slug || rid);
        if (requestedSlug && requestedSlug !== existingRest.slug) {
          if (requestedSlug.length < 3) {
            return res.status(400).json({
              success: false,
              error: 'الرابط المختصر يجب أن يكون 3 أحرف إنجليزية أو أرقام على الأقل.',
            });
          }
          if (SYSTEM_RESERVED_SUBDOMAINS.has(requestedSlug)) {
            return res.status(400).json({
              success: false,
              error: 'هذا الرابط محجوز للنظام، يرجى اختيار رابط آخر.',
            });
          }
          const taken = collectTakenMenuSlugs(allRestRes.items.filter((r) => r.id !== rid));
          if (taken.has(requestedSlug)) {
            return res.status(409).json({
              success: false,
              error: 'هذا الرابط مستخدم بالفعل لمطعم آخر، يرجى اختيار رابط مختلف.',
            });
          }
          finalSlug = requestedSlug;
        }

        const subRules = await getSubdomainRulesFromStore();
        const nextRest: StoredRestaurantRecord & { id: string } = {
          ...existingRest,
          id: rid,
          ow: ownerName || String(existingRest.n || 'شريك'),
          ph: phone,
          slug: finalSlug,
          subdomain: resolvedIsPaid && subRules.enabled ? finalSlug : '',
          planId: resolvedPlanId,
          p: resolvedPlanName,
          e: addDaysFromDate(durationDays),
          isPaid: resolvedIsPaid,
          isDemoMenu: false,
          done: 1,
          a: 1,
        };

        const accId = generateUid('acc_');
        const newAcc: StoredAccountRecord & { id: string } = {
          id: accId,
          n: ownerName || String(existingRest.n || 'شريك'),
          phone,
          ph: phone,
          projectName: String(existingRest.n || ''),
          projectType: String(existingRest.projectType || 'restaurant'),
          rid,
          r: 'partner',
          admin: false,
          active: true,
          at: todayIsoDate(),
          created: todayIsoDate(),
          ...(password ? { pw: hashCredential(phone, password), username: phone } : {}),
        };

        const dbGuard = await checkMysqlWriteReady();
        if (!dbGuard.ok) {
          return res.status(dbGuard.status).json({ success: false, error: dbGuard.error });
        }
        const createDemoAccRes = await applyChanges({
          put: {
            [`restaurants/${rid}`]: nextRest,
            [`accounts/${accId}`]: newAcc,
          },
        });
        if (dbGuard.configured && (!createDemoAccRes.persisted || getDatabaseAdapter().driver !== 'database')) {
          throw new Error(getLastMysqlError() || 'تعذر اعتماد المنيو وحفظ الحساب في قاعدة بيانات MySQL');
        }

        await appendDbAuditLog(
          req,
          'اعتماد منيو تجريبي وإنشاء حساب شريك جديد',
          `${String(existingRest.n || rid)} — ${phone}`,
          'partner'
        );

        return res.json({
          success: true,
          rid,
          slug: finalSlug,
          menuUrl: `/${finalSlug}`,
          adoptionType: 'create_new',
          accountName: newAcc.n,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر اعتماد المنيو التجريبي';
        return res.status(500).json({ success: false, error: msg });
      }
    }
  );

  // =========================================================================
  // Platform Owner Database Health, Load Metrics & Direct Table Editor
  // =========================================================================
  const assertPlatformOwnerAdmin = (req: Request, res: Response): boolean => {
    const ses = req.authSession;
    if (!ses || ses.admin !== true || (ses.staffId && ses.role !== 'owner')) {
      res.status(403).json({
        success: false,
        error: 'هذا القسم مخصص لمدير ومالك المنصة فقط.',
      });
      return false;
    }
    return true;
  };

  router.get('/api/admin/database/overview', requireAdminOrStaff(), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!assertPlatformOwnerAdmin(req, res)) return;
    try {
      const overview = await getAdminDatabaseOverview();
      return res.json({ success: true, ...overview });
    } catch (err: unknown) {
      console.error('[GET /api/admin/database/overview] Error:', formatStoreError(err));
      return res.status(500).json({ success: false, error: 'تعذر قراءة حالة قاعدة البيانات' });
    }
  });

  router.post('/api/admin/database/reconnect', requireAdminOrStaff(), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!assertPlatformOwnerAdmin(req, res)) return;
    try {
      const checkResult = await runMysqlDbCheck();
      let bootstrapResult: {
        owner: { promotedCount: number; matchedIds: string[] };
        demoUpdated: boolean;
        hmoSeededCount: number;
      } | null = null;
      if (checkResult.connected) {
        bootstrapResult = await ensurePlatformDataPersistedToMysql({ forceRead: true });
      }
      const overview = await getAdminDatabaseOverview();
      await appendDbAuditLog(
        req,
        'فحص وإعادة ربط قاعدة البيانات',
        `connected=${checkResult.connected}`,
        'system'
      );
      return res.json({
        success: true,
        checkResult,
        bootstrapResult,
        overview,
      });
    } catch (err: unknown) {
      console.error('[POST /api/admin/database/reconnect] Error:', formatStoreError(err));
      return res.status(500).json({ success: false, error: 'تعذر فحص اتصال قاعدة البيانات' });
    }
  });

  router.get(
    '/api/admin/database/tables/:table/rows',
    requireAdminOrStaff(),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!assertPlatformOwnerAdmin(req, res)) return;
      try {
        const table = String(req.params.table || '').trim();
        if (!isAllowedAdminDbTable(table)) {
          return res.status(400).json({ success: false, error: 'اسم الجدول غير مسموح به.' });
        }
        const page = Math.max(1, Number(req.query.page || '1') || 1);
        const limit = Math.min(100, Math.max(5, Number(req.query.limit || '25') || 25));
        const search = String(req.query.search || '').trim();
        const result = await listAdminDatabaseTableRows(table, { page, limit, search });
        return res.json({ success: true, ...result });
      } catch (err: unknown) {
        console.error('[GET /api/admin/database/tables/rows] Error:', formatStoreError(err));
        return res.status(500).json({ success: false, error: 'تعذر جلب صفوف الجدول' });
      }
    }
  );

  router.put(
    '/api/admin/database/tables/:table/rows/:id',
    requireAdminOrStaff(),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!assertPlatformOwnerAdmin(req, res)) return;
      try {
        const table = String(req.params.table || '').trim();
        const id = decodeURIComponent(String(req.params.id || '').trim());
        if (!isAllowedAdminDbTable(table)) {
          return res.status(400).json({ success: false, error: 'اسم الجدول غير مسموح به.' });
        }
        if (!id) {
          return res.status(400).json({ success: false, error: 'معرف السجل مطلوب.' });
        }
        const rawBody = req.body;
        if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
          return res.status(400).json({ success: false, error: 'بيانات التعديل غير صالحة.' });
        }
        const payload = { ...(rawBody as Record<string, unknown>) };

        if (table === 'accounts') {
          const allSnap = await readAll(false).catch(() => ({} as Record<string, unknown>));
          const existingAcc = (allSnap[`accounts/${id}`] || allSnap[`staff/${id}`]) as StoredAccountRecord | undefined;
          if (isProtectedOwnerRecord(existingAcc) || isProtectedOwnerRecord(payload as StoredAccountRecord)) {
            if (payload.active === false || payload.admin === false || (payload.r && payload.r !== 'admin')) {
              return res.status(403).json({
                success: false,
                error: 'لا يمكن تعطيل أو تخفيض صلاحية حساب مالك المنصة الأساسي.',
              });
            }
          }
          const newPw = typeof payload.newPassword === 'string' ? payload.newPassword.trim() : '';
          delete payload.newPassword;
          delete payload._hasPassword;
          if (newPw) {
            if (newPw.length < 6) {
              return res.status(400).json({
                success: false,
                error: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.',
              });
            }
            const hashed = hashPasswordScrypt(newPw);
            payload.pw = hashed;
            payload.passwordHash = hashed;
          }
        }

        const actor = req.authSession?.phone || req.authSession?.email || req.authSession?.name || 'owner';
        const ip = req.ip || req.socket.remoteAddress || undefined;
        const result = await updateAdminDatabaseTableRow(table, id, payload, actor, ip);
        if (!result.ok) {
          return res.status(400).json({ success: false, error: result.error || 'تعذر تحديث السجل' });
        }

        await appendDbAuditLog(req, `تعديل سجل في جدول ${table}`, `معرف السجل: ${id}`, 'system');
        return res.json({ success: true, source: result.source, row: result.row });
      } catch (err: unknown) {
        console.error('[PUT /api/admin/database/tables/rows] Error:', formatStoreError(err));
        return res.status(500).json({ success: false, error: 'تعذر تعديل السجل' });
      }
    }
  );

  router.delete(
    '/api/admin/database/tables/:table/rows/:id',
    requireAdminOrStaff(),
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!assertPlatformOwnerAdmin(req, res)) return;
      try {
        const table = String(req.params.table || '').trim();
        const id = decodeURIComponent(String(req.params.id || '').trim());
        if (!isAllowedAdminDbTable(table)) {
          return res.status(400).json({ success: false, error: 'اسم الجدول غير مسموح به.' });
        }
        if (!id) {
          return res.status(400).json({ success: false, error: 'معرف السجل مطلوب.' });
        }

        const confirmHeader = String(req.headers['x-confirm-delete'] || '').toLowerCase() === 'true';
        const confirmBody = Boolean((req.body as { confirm?: unknown } | undefined)?.confirm === true);
        if (!confirmHeader && !confirmBody) {
          return res.status(400).json({ success: false, error: 'يتطلب الحذف تأكيداً صريحاً من المدير.' });
        }

        if (table === 'accounts') {
          if (req.authSession?.accountId === id) {
            return res.status(403).json({ success: false, error: 'لا يمكنك حذف حسابك النشط حالياً.' });
          }
          const allSnap = await readAll(false).catch(() => ({} as Record<string, unknown>));
          const existingAcc = (allSnap[`accounts/${id}`] || allSnap[`staff/${id}`]) as StoredAccountRecord | undefined;
          if (isProtectedOwnerRecord(existingAcc)) {
            return res.status(403).json({ success: false, error: 'لا يمكن حذف حساب مالك المنصة الأساسي.' });
          }
        }

        const actor = req.authSession?.phone || req.authSession?.email || req.authSession?.name || 'owner';
        const ip = req.ip || req.socket.remoteAddress || undefined;
        const result = await deleteAdminDatabaseTableRow(table, id, actor, ip);
        if (!result.ok) {
          return res.status(400).json({ success: false, error: result.error || 'تعذر حذف السجل' });
        }

        if (table === 'accounts') {
          await clearAuthSessionsByTarget(undefined, id).catch(() => {});
        }

        await appendDbAuditLog(req, `حذف سجل من جدول ${table}`, `تم حذف السجل: ${id}`, 'system');
        return res.json({ success: true, deleted: result.deleted, source: result.source });
      } catch (err: unknown) {
        console.error('[DELETE /api/admin/database/tables/rows] Error:', formatStoreError(err));
        return res.status(500).json({ success: false, error: 'تعذر حذف السجل' });
      }
    }
  );

  return router;
}
