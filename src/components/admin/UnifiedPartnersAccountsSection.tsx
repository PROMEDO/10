/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  Trash2,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { PricingPlan, Session } from '../../types';
import { AppSelect } from '../AppSelect';
import { VerifiedPartnerName } from '../VerifiedPartnerName';
import {
  AccountsStats,
  createPartnerApi,
  deleteAccountApi,
  fetchAccountsApi,
  ManagedAccountRecord,
  updateAccountApi,
} from '../../utils/adminApi';
import {
  formatNumber,
  getExpiryDetails,
  impersonateWithServer,
  logActivity,
  setSession,
  syncFromServer,
  today,
} from '../../utils/storage';

interface UnifiedPartnersAccountsSectionProps {
  session: Session;
  plans: PricingPlan[];
  pageTitle?: string;
  canManagePartners: boolean;
  canCreatePartner?: boolean;
  canSuspendPartner?: boolean;
  canEditPartnerProfile?: boolean;
  canEditPartnerLinks?: boolean;
  canDeletePartner: boolean;
  canExtendSubscription: boolean;
  canEditPartnerPlan: boolean;
  canImpersonatePartner: boolean;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  showToast: (msg: string) => void;
}

type UnifiedFilter = 'all' | 'newest' | 'highest' | 'incomplete' | 'admin' | 'expired';
type ActionModalView = 'menu' | 'plan' | 'edit' | 'links' | 'delete';

const EMPTY_STATS: AccountsStats = {
  total: 0,
  active: 0,
  suspended: 0,
  telegramVerified: 0,
  admins: 0,
  partners: 0,
  paid: 0,
};

const PROJECT_TYPE_OPTIONS = [
  { value: 'restaurant', label: 'مطعم' },
  { value: 'cafe', label: 'كافيه ومشروبات' },
  { value: 'sweets', label: 'حلويات ومخبوزات' },
  { value: 'store', label: 'متجر إلكتروني' },
  { value: 'market', label: 'سوبرماركت' },
  { value: 'other', label: 'مشروع آخر' },
];

const DURATION_PRESETS = [
  { days: 30, label: 'شهر (30 يوم)' },
  { days: 90, label: '3 أشهر (90 يوم)' },
  { days: 180, label: '6 أشهر (180 يوم)' },
  { days: 365, label: 'سنة (365 يوم)' },
];

const CURRENCY_OPTIONS = [
  { value: 'د.ع', label: 'دينار عراقي (د.ع)' },
  { value: 'USD', label: 'دولار أمريكي (USD)' },
  { value: 'SAR', label: 'ريال سعودي (SAR)' },
  { value: 'AED', label: 'درهم إماراتي (AED)' },
  { value: 'JOD', label: 'دينار أردني (JOD)' },
  { value: 'KWD', label: 'دينار كويتي (KWD)' },
];

function normalizePhoneDigitsForCheck(raw: string): string {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('964') && d.length >= 12) d = '0' + d.slice(3);
  else if (d.startsWith('7') && d.length === 10) d = '0' + d;
  return d;
}

function computeFutureIsoDate(days: number): string {
  const safe = Math.max(1, Math.min(3650, Math.round(days || 30)));
  const dt = new Date();
  dt.setUTCDate(dt.getUTCDate() + safe);
  return dt.toISOString().slice(0, 10);
}

function generateStrongPassword(len = 10): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%';
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < len) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export const UnifiedPartnersAccountsSection: React.FC<UnifiedPartnersAccountsSectionProps> = ({
  session,
  plans,
  pageTitle,
  canManagePartners,
  canCreatePartner = canManagePartners,
  canSuspendPartner = canManagePartners,
  canEditPartnerProfile = canManagePartners,
  canEditPartnerLinks = canManagePartners,
  canDeletePartner,
  canExtendSubscription,
  canEditPartnerPlan,
  canImpersonatePartner,
  onNavigate,
  onRefresh,
  showToast,
}) => {
  const [records, setRecords] = useState<ManagedAccountRecord[]>([]);
  const [stats, setStats] = useState<AccountsStats>(EMPTY_STATS);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filterType, setFilterType] = useState<UnifiedFilter>('all');
  const [visibleLimit, setVisibleLimit] = useState(60);
  const loadMoreDesktopRef = useRef<HTMLDivElement | null>(null);
  const loadMoreMobileRef = useRef<HTMLDivElement | null>(null);

  // Unified "اتخذ إجراء" modal state
  const [actionTarget, setActionTarget] = useState<ManagedAccountRecord | null>(null);
  const [actionView, setActionView] = useState<ActionModalView>('menu');
  const [modalError, setModalError] = useState('');
  const [isSavingAction, setIsSavingAction] = useState(false);
  const [impersonatingRid, setImpersonatingRid] = useState<string | null>(null);

  // Plan & Duration state inside action modal
  const [grantPlanId, setGrantPlanId] = useState('');
  const [grantDurationDays, setGrantDurationDays] = useState<number>(30);
  const [grantIsPaid, setGrantIsPaid] = useState(true);

  // Edit account & project details inside action modal
  const [editPhone, setEditPhone] = useState('');
  const [editProjectName, setEditProjectName] = useState('');
  const [editProjectType, setEditProjectType] = useState('restaurant');
  const [editOwnerName, setEditOwnerName] = useState('');
  const [editRole, setEditRole] = useState<'admin' | 'partner'>('partner');
  const [editNewPassword, setEditNewPassword] = useState('');

  // Edit Menu Slug, Subdomain & Socials inside action modal
  const [editSlug, setEditSlug] = useState('');
  const [editSubdomain, setEditSubdomain] = useState('');
  const [editInstagram, setEditInstagram] = useState('');
  const [editFacebook, setEditFacebook] = useState('');
  const [editTiktok, setEditTiktok] = useState('');
  const [editX, setEditX] = useState('');
  const [editWhatsapp, setEditWhatsapp] = useState('');

  // Delete confirmation inside action modal
  const [confirmRealOwnerDelete, setConfirmRealOwnerDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Add Account & Project Modal (Overhauled 360°)
  const [showAddModal, setShowAddModal] = useState(false);
  const [newRole, setNewRole] = useState<'partner' | 'admin'>('partner');
  const [newProjectName, setNewProjectName] = useState('');
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newProjectType, setNewProjectType] = useState('restaurant');
  const [newCurrency, setNewCurrency] = useState('د.ع');
  const [newCustomSlug, setNewCustomSlug] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newWhatsapp, setNewWhatsapp] = useState('');
  const [newPlanId, setNewPlanId] = useState(plans[0]?.id || 'starter');
  const [newDurationDays, setNewDurationDays] = useState<number>(30);
  const [newIsPaid, setNewIsPaid] = useState(Boolean(plans[0] ? Number(plans[0].pr || 0) > 0 : true));
  const [newVerifiedPartner, setNewVerifiedPartner] = useState(false);
  const [newActiveImmediately, setNewActiveImmediately] = useState(true);
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newAllowOtpOnly, setNewAllowOtpOnly] = useState(false);
  const [addError, setAddError] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [createdResult, setCreatedResult] = useState<{
    account: ManagedAccountRecord;
    phone: string;
    password: string;
    slug: string;
    projectName: string;
    role: 'partner' | 'admin';
    expiresAt?: string;
    copied?: boolean;
  } | null>(null);
  const addModalBodyRef = useRef<HTMLDivElement | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    setErrorMessage('');
    try {
      const res = await fetchAccountsApi();
      setRecords(res.accounts || []);
      setStats(res.stats || EMPTY_STATS);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : 'تعذر تحميل البيانات من الخادم');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openActionModal = (item: ManagedAccountRecord) => {
    const matchedPlan =
      plans.find((pl) => (item.planId && pl.id === item.planId) || (item.planName && pl.n === item.planName)) ||
      plans[0];

    setActionTarget(item);
    setActionView('menu');
    setGrantPlanId(matchedPlan?.id || 'starter');
    setGrantDurationDays(30);
    setGrantIsPaid(Boolean(item.isPaid ?? (matchedPlan ? matchedPlan.pr > 0 : false)));

    setEditPhone(item.phone === '-' ? '' : item.phone);
    setEditProjectName(item.projectName || item.restaurantName || '');
    setEditProjectType(
      item.projectType && PROJECT_TYPE_OPTIONS.some((o) => o.value === item.projectType)
        ? item.projectType
        : 'restaurant'
    );
    setEditOwnerName(item.name || '');
    setEditRole(item.role === 'admin' ? 'admin' : 'partner');
    setEditNewPassword('');

    setEditSlug(item.slug || '');
    setEditSubdomain(item.subdomain || '');
    setEditInstagram(item.social?.instagram || '');
    setEditFacebook(item.social?.facebook || '');
    setEditTiktok(item.social?.tiktok || '');
    setEditX(item.social?.x || '');
    setEditWhatsapp(item.social?.whatsapp || '');

    setConfirmRealOwnerDelete(false);
    setModalError('');
  };

  const handleGrantPlanAndDuration = async () => {
    if (!actionTarget) return;
    if (!canEditPartnerPlan && !canExtendSubscription) {
      setModalError('ليس لديك صلاحية تعديل الباقات أو المدد');
      return;
    }
    const safeDays = Math.max(1, Math.min(3650, Number(grantDurationDays) || 30));
    const chosenPlan = plans.find((pl) => pl.id === grantPlanId || pl.n === grantPlanId) || plans[0];

    setIsSavingAction(true);
    setModalError('');
    try {
      const res = await updateAccountApi(actionTarget.id, {
        planId: chosenPlan?.id || grantPlanId,
        planName: chosenPlan?.n || 'الباقة المحددة',
        isPaid: grantIsPaid,
        durationDays: safeDays,
        active: true,
        projectName: editProjectName.trim() || actionTarget.projectName || actionTarget.name,
        projectType: editProjectType,
      });

      logActivity(
        session.phone || session.email || 'المدير',
        'إعطاء باقة وتحديد المدة',
        `تم منح "${chosenPlan?.n || grantPlanId}" لمدة ${safeDays} يوم لـ ${res.account.projectName || res.account.phone}`,
        'plan'
      );

      await syncFromServer();
      await loadData(true);
      onRefresh();
      setActionTarget(res.account);
      setActionView('menu');
      showToast('تم تطبيق التغيرات');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر حفظ الباقة والمدة');
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleSaveAccountDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionTarget || !canEditPartnerProfile) return;

    if (editNewPassword.trim() && editNewPassword.trim().length < 8) {
      setModalError('كلمة المرور الجديدة يجب أن تكون 8 خانات على الأقل (أرقام أو أحرف أو رموز)');
      return;
    }

    setIsSavingAction(true);
    setModalError('');
    try {
      const res = await updateAccountApi(actionTarget.id, {
        phone: editPhone.trim(),
        projectName: editProjectName.trim(),
        projectType: editProjectType,
        name: editOwnerName.trim(),
        ...(actionTarget.isProtected || actionTarget.role === 'telegram_only' ? {} : { role: editRole }),
        ...(editNewPassword.trim() ? { newPassword: editNewPassword.trim() } : {}),
      });

      logActivity(
        session.phone || session.email || 'المدير',
        'تعديل حساب ومشروع',
        `تم تحديث بيانات: ${res.account.projectName || res.account.phone}`,
        'restaurant'
      );

      await syncFromServer();
      await loadData(true);
      onRefresh();
      setActionTarget(res.account);
      setEditNewPassword('');
      setActionView('menu');
      showToast('تم تطبيق التغيرات');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر حفظ تعديلات الحساب');
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleSavePartnerLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionTarget || !canEditPartnerLinks) return;

    setIsSavingAction(true);
    setModalError('');
    try {
      const res = await updateAccountApi(actionTarget.id, {
        slug: editSlug.trim(),
        subdomain: editSubdomain.trim(),
        social: {
          instagram: editInstagram.trim(),
          facebook: editFacebook.trim(),
          tiktok: editTiktok.trim(),
          x: editX.trim(),
          whatsapp: editWhatsapp.trim(),
        },
      });

      logActivity(
        session.phone || session.email || 'المدير',
        'تعديل رابط المنيو والسوشيال',
        `${res.account.projectName || res.account.phone} -> /${res.account.slug || res.account.rid || ''}`,
        'restaurant'
      );

      await syncFromServer();
      await loadData(true);
      onRefresh();
      setActionTarget(res.account);
      setActionView('menu');
      showToast('تم تطبيق التغيرات');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر حفظ رابط المنيو');
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleToggleSuspend = async () => {
    if (!actionTarget || actionTarget.isProtected || !canSuspendPartner) return;
    const nextActive = !actionTarget.active;
    setIsSavingAction(true);
    setModalError('');
    try {
      const res = await updateAccountApi(actionTarget.id, { active: nextActive });
      logActivity(
        session.phone || session.email || 'المدير',
        nextActive ? 'تفعيل حساب' : 'إيقاف حساب',
        `${actionTarget.projectName || actionTarget.phone}`,
        'restaurant'
      );
      await syncFromServer();
      await loadData(true);
      onRefresh();
      setActionTarget(res.account);
      showToast('تم تطبيق التغيرات');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر تغيير حالة الحساب');
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleToggleVerifyPartner = async () => {
    if (!actionTarget || !actionTarget.rid || (!canEditPartnerProfile && !canManagePartners)) return;
    const nextVerified = !actionTarget.verifiedPartner;
    setIsSavingAction(true);
    setModalError('');
    try {
      const res = await updateAccountApi(actionTarget.id, { verifiedPartner: nextVerified });
      logActivity(
        session.phone || session.email || 'المدير',
        nextVerified ? 'توثيق شريك' : 'إلغاء توثيق شريك',
        `${actionTarget.projectName || actionTarget.phone}`,
        'restaurant'
      );
      await syncFromServer();
      await loadData(true);
      onRefresh();
      setActionTarget(res.account);
      showToast(nextVerified ? 'تم توثيق الشريك بنجاح' : 'تم إلغاء توثيق الشريك');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر تحديث حالة توثيق الشريك');
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleConfirmDelete = async () => {
    const isSelfAccount = Boolean(actionTarget?.isCurrentUser || (session.accountId && actionTarget?.id === session.accountId));
    if (!actionTarget || actionTarget.isProtected || isSelfAccount || !canDeletePartner) return;
    setIsDeleting(true);
    setModalError('');
    try {
      await deleteAccountApi(actionTarget.id, false);
      logActivity(
        session.phone || session.email || 'المدير',
        'حذف حساب ومشروع نهائياً',
        `${actionTarget.projectName || actionTarget.name} (${actionTarget.phone})`,
        'restaurant'
      );
      setActionTarget(null);
      setActionView('menu');
      await syncFromServer();
      await loadData(true);
      onRefresh();
      showToast('تم تطبيق التغيرات');
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'تعذر حذف السجل');
    } finally {
      setIsDeleting(false);
    }
  };

  const canCreateAdminRole = !session.staffId && Boolean(session.admin);

  const resetAddModalForm = useCallback(() => {
    const defaultPlan = plans[0];
    setNewRole('partner');
    setNewProjectName('');
    setNewOwnerName('');
    setNewPhone('');
    setNewEmail('');
    setNewProjectType('restaurant');
    setNewCurrency('د.ع');
    setNewCustomSlug('');
    setNewAddress('');
    setNewWhatsapp('');
    setNewPlanId(defaultPlan?.id || 'starter');
    setNewDurationDays(30);
    setNewIsPaid(Boolean(defaultPlan ? Number(defaultPlan.pr || 0) > 0 : true));
    setNewVerifiedPartner(false);
    setNewActiveImmediately(true);
    setNewPassword('');
    setShowNewPassword(false);
    setNewAllowOtpOnly(false);
    setAddError('');
    setCreatedResult(null);
    window.requestAnimationFrame(() => {
      if (addModalBodyRef.current) {
        addModalBodyRef.current.scrollTop = 0;
      }
    });
  }, [plans]);

  const cleanNewPhoneDigits = normalizePhoneDigitsForCheck(newPhone);
  const duplicatePhoneMatch = useMemo(() => {
    if (cleanNewPhoneDigits.length < 7) return null;
    return (
      records.find((r) => {
        const rd = normalizePhoneDigitsForCheck(r.phone || r.identifier || '');
        return rd && rd === cleanNewPhoneDigits;
      }) || null
    );
  }, [records, cleanNewPhoneDigits]);

  const cleanNewEmail = newEmail.trim().toLowerCase();
  const duplicateEmailMatch = useMemo(() => {
    if (!cleanNewEmail || !cleanNewEmail.includes('@')) return null;
    return (
      records.find((r) => (r.email || '').trim().toLowerCase() === cleanNewEmail) || null
    );
  }, [records, cleanNewEmail]);

  const normalizedCustomSlug = useMemo(
    () => newCustomSlug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, ''),
    [newCustomSlug]
  );

  const duplicateSlugMatch = useMemo(() => {
    if (normalizedCustomSlug.length < 3) return null;
    return (
      records.find(
        (r) =>
          (r.slug || '').toLowerCase() === normalizedCustomSlug ||
          (r.subdomain || '').toLowerCase() === normalizedCustomSlug
      ) || null
    );
  }, [records, normalizedCustomSlug]);

  const handleAddPartnerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreatePartner) return;

    const trimmedPhone = newPhone.trim();
    const digitsCount = trimmedPhone.replace(/\D/g, '').length;
    if (!trimmedPhone || digitsCount < 7) {
      setAddError('يرجى إدخال رقم هاتف صحيح للحساب (7 أرقام فأكثر)');
      return;
    }
    if (duplicatePhoneMatch) {
      setAddError(
        `رقم الهاتف مسجل مسبقاً (${duplicatePhoneMatch.projectName || duplicatePhoneMatch.name})`
      );
      return;
    }
    if (cleanNewEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanNewEmail)) {
      setAddError('صيغة البريد الإلكتروني غير صحيحة');
      return;
    }
    if (duplicateEmailMatch) {
      setAddError('البريد الإلكتروني مستخدم في حساب آخر');
      return;
    }

    if (newRole === 'partner' && !newProjectName.trim()) {
      setAddError('يرجى إدخال اسم المشروع أو المطعم');
      return;
    }

    if (newRole === 'partner' && newCustomSlug.trim()) {
      if (normalizedCustomSlug.length < 3) {
        setAddError('الرابط المخصص يجب أن يتكون من 3 أحرف أو أرقام إنجليزية على الأقل');
        return;
      }
      if (duplicateSlugMatch) {
        setAddError(`الرابط "${normalizedCustomSlug}" محجوز لحساب آخر`);
        return;
      }
    }

    const trimmedPassword = newPassword.trim();
    const passwordRequired = newRole === 'admin' || !newAllowOtpOnly;
    if (passwordRequired && trimmedPassword.length < 8) {
      setAddError(
        newRole === 'admin'
          ? 'حساب الإدارة يتطلب كلمة مرور من 8 خانات على الأقل'
          : 'أدخل كلمة مرور من 8 خانات على الأقل (أو فعّل الدخول عبر تيليجرام فقط)'
      );
      return;
    }
    if (trimmedPassword && trimmedPassword.length < 8) {
      setAddError('كلمة المرور يجب أن تكون 8 خانات على الأقل');
      return;
    }

    const chosenPlan = plans.find((pl) => pl.id === newPlanId || pl.n === newPlanId) || plans[0];
    const safeDays = Math.max(1, Math.min(3650, Number(newDurationDays) || 30));

    setIsAdding(true);
    setAddError('');
    try {
      const res = await createPartnerApi({
        role: newRole,
        phone: trimmedPhone,
        ...(cleanNewEmail ? { email: cleanNewEmail } : {}),
        ...(newRole === 'partner'
          ? {
              projectName: newProjectName.trim(),
              ownerName: newOwnerName.trim() || newProjectName.trim(),
              projectType: newProjectType,
              planId: chosenPlan?.id || 'starter',
              planName: chosenPlan?.n || 'الباقة الاقتصادية',
              durationDays: safeDays,
              isPaid: newIsPaid,
              currency: newCurrency,
              ...(normalizedCustomSlug ? { slug: normalizedCustomSlug } : {}),
              ...(newAddress.trim() ? { address: newAddress.trim() } : {}),
              ...(newWhatsapp.trim() ? { whatsapp: newWhatsapp.trim() } : {}),
              verifiedPartner: newVerifiedPartner,
            }
          : {
              ownerName: newOwnerName.trim() || 'مدير النظام',
            }),
        active: newActiveImmediately,
        ...(trimmedPassword ? { password: trimmedPassword } : {}),
      });

      logActivity(
        session.phone || session.email || 'المدير',
        newRole === 'admin' ? 'إضافة حساب إداري' : 'إضافة شريك جديد',
        newRole === 'admin'
          ? `${newOwnerName.trim() || trimmedPhone} (${trimmedPhone})`
          : `${newProjectName.trim()} · ${chosenPlan?.n || 'الباقة الاقتصادية'} (${safeDays} يوم)`,
        newRole === 'admin' ? 'auth' : 'restaurant'
      );

      setCreatedResult({
        account: res.account,
        phone: trimmedPhone,
        password: trimmedPassword,
        slug: res.restaurant?.slug || res.account.slug || res.account.rid || '',
        projectName:
          newRole === 'admin'
            ? newOwnerName.trim() || 'مدير النظام'
            : newProjectName.trim(),
        role: newRole,
        expiresAt: res.account.expiresAt,
        copied: false,
      });

      await syncFromServer();
      await loadData(true);
      onRefresh();
      showToast('تم إنشاء الحساب بنجاح');
    } catch (err: unknown) {
      setAddError(err instanceof Error ? err.message : 'تعذر إضافة الحساب');
    } finally {
      setIsAdding(false);
    }
  };

  const handleImpersonate = async (rid: string) => {
    if (!canImpersonatePartner) {
      showToast('ليس لديك صلاحية الدخول كشريك');
      return;
    }
    if (impersonatingRid) return;
    setImpersonatingRid(rid);
    try {
      const res = await impersonateWithServer(rid);
      if (!res.ok) {
        showToast(res.error || 'تعذر فتح لوحة الشريك');
        return;
      }
      setSession({
        ...session,
        ...(res.session || {}),
        personalRid: res.session?.personalRid ?? session.personalRid,
        rid,
        admin: true,
        menuLoggedOut: false,
      });
      onNavigate('/dashboard/home');
    } finally {
      setImpersonatingRid(null);
    }
  };

  const todayStr = today();

  const planPriceMap = useMemo(() => {
    const map = new Map<string, number>();
    plans.forEach((p) => {
      if (p.id) map.set(p.id, Number(p.pr || 0));
      if (p.n) map.set(p.n, Number(p.pr || 0));
    });
    return map;
  }, [plans]);

  const isExpiredAccount = useCallback(
    (item: ManagedAccountRecord) =>
      item.role !== 'admin' && Boolean(!item.active || (item.expiresAt && item.expiresAt < todayStr)),
    [todayStr]
  );

  const isIncompleteAccount = useCallback(
    (item: ManagedAccountRecord) =>
      item.role === 'telegram_only' || (item.role === 'partner' && (!item.rid || item.done !== 1)),
    []
  );

  const filteredRecords = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return records
      .filter((item) => {
        if (filterType === 'highest' && !item.isPaid) return false;
        if (filterType === 'incomplete' && !isIncompleteAccount(item)) return false;
        if (filterType === 'admin' && item.role !== 'admin') return false;
        if (filterType === 'expired' && !isExpiredAccount(item)) return false;

        if (!q) return true;
        return (
          item.phone.toLowerCase().includes(q) ||
          item.name.toLowerCase().includes(q) ||
          (item.projectName || '').toLowerCase().includes(q) ||
          (item.restaurantName || '').toLowerCase().includes(q) ||
          (item.projectTypeLabel || '').toLowerCase().includes(q) ||
          (item.planName || '').toLowerCase().includes(q) ||
          (item.slug || '').toLowerCase().includes(q) ||
          (item.telegramUsername || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (filterType === 'highest') {
          const pa = planPriceMap.get(a.planId || a.planName || '') || 0;
          const pb = planPriceMap.get(b.planId || b.planName || '') || 0;
          const priceDiff = pb - pa;
          if (priceDiff !== 0) return priceDiff;
        }
        if (filterType === 'newest' || filterType === 'all') {
          const da = a.registrationDate || '';
          const db = b.registrationDate || '';
          if (db !== da) return db.localeCompare(da);
        }
        return 0;
      });
  }, [records, filterType, deferredSearchQuery, planPriceMap, isIncompleteAccount, isExpiredAccount]);

  const { paidCount, incompleteCount, adminCount, expiredCount } = useMemo(
    () => ({
      paidCount: records.filter((r) => r.isPaid && r.rid !== 'demo').length,
      incompleteCount: records.filter(isIncompleteAccount).length,
      adminCount: records.filter((r) => r.role === 'admin').length,
      expiredCount: records.filter(isExpiredAccount).length,
    }),
    [records, isIncompleteAccount, isExpiredAccount]
  );

  useEffect(() => {
    setVisibleLimit(60);
  }, [deferredSearchQuery, filterType]);

  const visibleRecords = useMemo(
    () => filteredRecords.slice(0, visibleLimit),
    [filteredRecords, visibleLimit]
  );

  useEffect(() => {
    if (visibleLimit >= filteredRecords.length) return;
    const targets = [loadMoreDesktopRef.current, loadMoreMobileRef.current].filter(Boolean) as HTMLElement[];
    if (targets.length === 0 || typeof IntersectionObserver === 'undefined') return;

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((prev) => Math.min(prev + 60, filteredRecords.length));
        }
      },
      { rootMargin: '260px' }
    );
    targets.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [visibleLimit, filteredRecords.length]);

  const renderSubscriptionCell = (item: ManagedAccountRecord) => {
    if (item.role === 'admin') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <span
            className="tag"
            style={{
              background: 'rgba(245, 158, 11, 0.16)',
              color: '#f59e0b',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              fontSize: '11px',
              fontWeight: 700,
              width: 'fit-content',
            }}
          >
            {item.roleLabel || (item.isProtected ? 'مالك المنصة' : 'مدير النظام')}
          </span>
          <span className="muted" style={{ fontSize: '11px' }}>صلاحية دائمة</span>
        </div>
      );
    }

    if (item.role === 'telegram_only') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
          <span
            className="tag"
            style={{
              background: 'rgba(14, 165, 233, 0.14)',
              color: '#38bdf8',
              fontSize: '11px',
              fontWeight: 700,
              width: 'fit-content',
            }}
          >
            غير مكتمل (تيليجرام فقط)
          </span>
          <span className="muted" style={{ fontSize: '11px' }}>بانتظار إكمال التسجيل</span>
        </div>
      );
    }

    const exp = getExpiryDetails(item.expiresAt);
    const isStopped = !item.active;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
          <b style={{ fontSize: '12.5px', color: 'var(--ink)' }}>
            {item.planName || 'الباقة الاقتصادية'}
          </b>
          <span
            className="tag"
            style={{
              fontSize: '10px',
              padding: '1px 6px',
              background: item.isPaid ? 'rgba(245, 158, 11, 0.16)' : 'var(--soft)',
              color: item.isPaid ? '#fbbf24' : 'var(--brand-ink, #34D399)',
              fontWeight: 700,
            }}
          >
            {item.isPaid ? 'مدفوع' : 'قيد التفعيل'}
          </span>
          {item.done !== 1 && (
            <span className="tag" style={{ fontSize: '10px', padding: '1px 6px', background: 'rgba(14,165,233,0.14)', color: '#38bdf8' }}>
              غير مكتمل
            </span>
          )}
          {isStopped ? (
            <span className="tag" style={{ fontSize: '10px', padding: '1px 6px', background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}>
              موقوف
            </span>
          ) : exp.isExp ? (
            <span className="tag" style={{ fontSize: '10px', padding: '1px 6px', background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}>
              منتهي
            </span>
          ) : null}
        </div>
        <span
          className="muted"
          style={{ fontSize: '11px', color: exp.isExp || isStopped ? '#f87171' : 'var(--muted)' }}
        >
          {item.expiresAt ? exp.text : 'غير محدد المدة'}
        </span>
      </div>
    );
  };

  const actionModalContent =
    actionTarget && typeof document !== 'undefined'
      ? createPortal(
          <div className="mp-act-backdrop" onClick={() => setActionTarget(null)}>
            <div
              className="mp-act-modal-box"
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              {/* Modal Header */}
              <div className="mp-act-modal-head">
                <div className="mp-act-modal-title-wrap">
                  <h3>
                    <VerifiedPartnerName
                      name={actionTarget.projectName || actionTarget.name}
                      verified={Boolean(actionTarget.verifiedPartner)}
                      badgeSize={17}
                    />
                  </h3>
                  <div className="mp-act-modal-sub">
                    <span className="tabular-nums" dir="ltr">
                      {actionTarget.phone}
                    </span>
                    {actionTarget.planName && <span>· {actionTarget.planName}</span>}
                  </div>
                </div>
                <div className="mp-act-modal-head-btns">
                  {actionView !== 'menu' && (
                    <button
                      type="button"
                      className="btn s mp-act-head-btn"
                      onClick={() => {
                        setModalError('');
                        setActionView('menu');
                      }}
                    >
                      <ArrowRight size={14} />
                      <span>رجوع</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn s mp-act-head-close"
                    onClick={() => setActionTarget(null)}
                    aria-label="إغلاق"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {/* Modal Scrollable Body */}
              <div className="mp-act-modal-body">
                {modalError && (
                  <div className="mp-act-error" role="alert">
                    <AlertCircle size={15} style={{ flexShrink: 0 }} />
                    <span>{modalError}</span>
                  </div>
                )}

                {/* VIEW 0: ACTION BUTTONS MENU */}
                {actionView === 'menu' && (
                  <div className="mp-act-menu-stack">
                    {!actionTarget.isProtected &&
                      actionTarget.role !== 'admin' &&
                      (canEditPartnerPlan || canExtendSubscription) && (
                        <button
                          type="button"
                          className="mp-act-primary-cta"
                          onClick={() => setActionView('plan')}
                        >
                          <span className="mp-act-primary-cta-main">
                            <span className="mp-act-primary-cta-ico">
                              <Crown size={17} />
                            </span>
                            <span>ترقية / تغيير الباقة والمدة</span>
                          </span>
                          <span className="mp-act-primary-cta-badge">إدارة الاشتراك</span>
                        </button>
                      )}

                    <div className="mp-act-tile-grid">
                      {canEditPartnerProfile && (
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => setActionView('edit')}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <Pencil size={15} />
                          </span>
                          <span>تعديل البيانات وكلمة المرور</span>
                        </button>
                      )}

                      {actionTarget.rid && canEditPartnerLinks && (
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => setActionView('links')}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <Link2 size={15} />
                          </span>
                          <span>رابط المنيو والسوشيال ميديا</span>
                        </button>
                      )}

                      {actionTarget.rid && canImpersonatePartner && (
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => {
                            const rid = actionTarget.rid!;
                            setActionTarget(null);
                            void handleImpersonate(rid);
                          }}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <KeyRound size={15} />
                          </span>
                          <span>فتح لوحة تحكم الحساب</span>
                        </button>
                      )}

                      {actionTarget.rid && (canEditPartnerProfile || canManagePartners) && (
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          disabled={isSavingAction}
                          onClick={() => void handleToggleVerifyPartner()}
                          style={
                            actionTarget.verifiedPartner
                              ? {
                                  borderColor: 'rgba(16, 185, 129, 0.45)',
                                  background: 'rgba(16, 185, 129, 0.1)',
                                }
                              : undefined
                          }
                        >
                          <span className="mp-act-tile-btn-ico">
                            <img
                              src="/assets/verified-badge.png"
                              alt="توثيق شريك"
                              style={{ width: '18px', height: '18px', objectFit: 'contain' }}
                            />
                          </span>
                          <span>
                            {actionTarget.verifiedPartner ? 'توثيق شريك (موثق ✓ — إلغاء)' : 'توثيق شريك'}
                          </span>
                        </button>
                      )}

                      {actionTarget.rid && (
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => {
                            const slugOrRid =
                              actionTarget.rid === 'demo' && (!actionTarget.slug || actionTarget.slug === 'cap-burger')
                                ? 'cap'
                                : actionTarget.slug || actionTarget.rid!;
                            setActionTarget(null);
                            onNavigate(`/${slugOrRid}`);
                          }}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <Eye size={15} />
                          </span>
                          <span>معاينة المنيو العام</span>
                        </button>
                      )}
                    </div>

                    {((!actionTarget.isProtected &&
                      actionTarget.role !== 'telegram_only' &&
                      canSuspendPartner) ||
                      (!actionTarget.isProtected &&
                        !(
                          actionTarget.isCurrentUser ||
                          (session.accountId && actionTarget.id === session.accountId)
                        ) &&
                        canDeletePartner)) && (
                      <>
                        <div className="mp-act-divider" />
                        <div className="mp-act-danger-grid">
                          {!actionTarget.isProtected &&
                            actionTarget.role !== 'telegram_only' &&
                            canSuspendPartner && (
                              <button
                                type="button"
                                className={`mp-act-danger-btn${actionTarget.active ? '' : ' is-restore'}`}
                                disabled={isSavingAction}
                                onClick={() => void handleToggleSuspend()}
                              >
                                {actionTarget.active ? <Ban size={15} /> : <CheckCircle2 size={15} />}
                                <span>{actionTarget.active ? 'إيقاف الحساب مؤقتاً' : 'تفعيل الحساب'}</span>
                              </button>
                            )}

                          {!actionTarget.isProtected &&
                            !(
                              actionTarget.isCurrentUser ||
                              (session.accountId && actionTarget.id === session.accountId)
                            ) &&
                            canDeletePartner && (
                              <button
                                type="button"
                                className="mp-act-danger-btn"
                                onClick={() => {
                                  setConfirmRealOwnerDelete(false);
                                  setActionView('delete');
                                }}
                              >
                                <Trash2 size={15} />
                                <span>حذف الحساب نهائياً</span>
                              </button>
                            )}
                        </div>
                      </>
                    )}

                    {(actionTarget.isProtected ||
                      actionTarget.isCurrentUser ||
                      (session.accountId && actionTarget.id === session.accountId)) && (
                      <div className="mp-act-protected-note">
                        <Shield size={14} style={{ flexShrink: 0 }} />
                        <span>
                          {actionTarget.isProtected
                            ? 'هذا الحساب الإداري محمي من الإيقاف أو الحذف أو تغيير الصلاحية'
                            : 'هذا حسابك النشط حالياً ولا يمكن حذفه أثناء استخدامه'}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* VIEW 1: GRANT PLAN & DURATION */}
                {actionView === 'plan' && (
                  <div className="mp-act-subview">
                    <div className="mp-act-form-grid">
                      <div className="f mp-act-field">
                        <span>اختر الباقة</span>
                        <AppSelect
                          title="اختر الباقة"
                          value={grantPlanId}
                          onChange={(val) => {
                            setGrantPlanId(val);
                            const pl = plans.find((x) => x.id === val || x.n === val);
                            if (pl) setGrantIsPaid(pl.pr > 0);
                          }}
                          options={plans.map((pl) => ({
                            value: pl.id,
                            label: pl.n,
                            hint: `${formatNumber(pl.pr)} د.ع`,
                          }))}
                        />
                      </div>

                      <label className="f mp-act-field">
                        <span>المدة بالأيام</span>
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          dir="ltr"
                          value={grantDurationDays}
                          onChange={(e) => setGrantDurationDays(Math.max(1, Number(e.target.value) || 30))}
                        />
                      </label>
                    </div>

                    <div className="mp-act-presets">
                      {DURATION_PRESETS.map((preset) => (
                        <button
                          key={preset.days}
                          type="button"
                          className={`mp-act-preset-btn${grantDurationDays === preset.days ? ' is-active' : ''}`}
                          onClick={() => setGrantDurationDays(preset.days)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="mp-act-footer is-split">
                      <label className="mp-act-check">
                        <input
                          type="checkbox"
                          checked={grantIsPaid}
                          onChange={(e) => setGrantIsPaid(e.target.checked)}
                        />
                        <span>تصنيف الاشتراك: مدفوع</span>
                      </label>

                      <button
                        type="button"
                        className="btn p mp-act-submit"
                        disabled={isSavingAction}
                        onClick={() => void handleGrantPlanAndDuration()}
                      >
                        {isSavingAction ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                        <span>تفعيل الباقة ({grantDurationDays} يوم)</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* VIEW 2: EDIT ACCOUNT & PROJECT DETAILS */}
                {actionView === 'edit' && (
                  <form className="mp-act-subview" onSubmit={(e) => void handleSaveAccountDetails(e)}>
                    <div className="mp-act-form-grid">
                      <label className="f mp-act-field">
                        <span>رقم الهاتف</span>
                        <input
                          type="tel"
                          dir="ltr"
                          value={editPhone}
                          onChange={(e) => setEditPhone(e.target.value)}
                          placeholder="0770..."
                        />
                      </label>

                      <label className="f mp-act-field">
                        <span>اسم المشروع</span>
                        <input
                          type="text"
                          value={editProjectName}
                          onChange={(e) => setEditProjectName(e.target.value)}
                          placeholder="اسم المطعم أو المتجر"
                        />
                      </label>

                      <div className="f mp-act-field">
                        <span>نوع المشروع</span>
                        <AppSelect
                          title="نوع المشروع"
                          value={editProjectType}
                          onChange={(val) => setEditProjectType(val)}
                          options={PROJECT_TYPE_OPTIONS.map((opt) => ({
                            value: opt.value,
                            label: opt.label,
                          }))}
                        />
                      </div>

                      <label className="f mp-act-field">
                        <span>اسم صاحب الحساب</span>
                        <input
                          type="text"
                          value={editOwnerName}
                          onChange={(e) => setEditOwnerName(e.target.value)}
                          placeholder="الاسم الكامل"
                        />
                      </label>

                      {!actionTarget.isProtected && actionTarget.role !== 'telegram_only' && (
                        <div className="f mp-act-field">
                          <span>صلاحية الحساب</span>
                          <AppSelect
                            title="صلاحية الحساب"
                            value={editRole}
                            onChange={(val) => setEditRole(val as 'admin' | 'partner')}
                            options={[
                              { value: 'partner', label: 'شريك متجر' },
                              { value: 'admin', label: 'مدير منصة' },
                            ]}
                          />
                        </div>
                      )}

                      <label className="f mp-act-field">
                        <span>كلمة مرور جديدة (اختياري)</span>
                        <input
                          type="password"
                          dir="ltr"
                          value={editNewPassword}
                          onChange={(e) => setEditNewPassword(e.target.value)}
                          placeholder="اتركه فارغاً للإبقاء"
                        />
                      </label>
                    </div>

                    <div className="mp-act-footer">
                      <button type="submit" className="btn p mp-act-submit" disabled={isSavingAction}>
                        {isSavingAction ? <Loader2 size={14} className="animate-spin" /> : null}
                        <span>حفظ التعديلات</span>
                      </button>
                    </div>
                  </form>
                )}

                {/* VIEW 3: EDIT MENU SLUG, SUBDOMAIN & SOCIAL LINKS */}
                {actionView === 'links' && (
                  <form className="mp-act-subview" onSubmit={(e) => void handleSavePartnerLinks(e)}>
                    <div className="mp-act-form-grid">
                      <label className="f mp-act-field">
                        <span>معرّف الرابط (Slug)</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={editSlug}
                          onChange={(e) =>
                            setEditSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                          }
                          placeholder="my-store"
                        />
                      </label>
                      <label className="f mp-act-field">
                        <span>النطاق الفرعي (Subdomain)</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={editSubdomain}
                          onChange={(e) =>
                            setEditSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                          }
                          placeholder="my-store"
                        />
                      </label>
                      <label className="f mp-act-field">
                        <span>انستغرام (Instagram)</span>
                        <input
                          dir="ltr"
                          value={editInstagram}
                          onChange={(e) => setEditInstagram(e.target.value)}
                          placeholder="https://instagram.com/..."
                        />
                      </label>
                      <label className="f mp-act-field">
                        <span>فيسبوك (Facebook)</span>
                        <input
                          dir="ltr"
                          value={editFacebook}
                          onChange={(e) => setEditFacebook(e.target.value)}
                          placeholder="https://facebook.com/..."
                        />
                      </label>
                      <label className="f mp-act-field">
                        <span>تيك توك (TikTok)</span>
                        <input
                          dir="ltr"
                          value={editTiktok}
                          onChange={(e) => setEditTiktok(e.target.value)}
                          placeholder="https://tiktok.com/@..."
                        />
                      </label>
                      <label className="f mp-act-field">
                        <span>إكس / تويتر (X)</span>
                        <input
                          dir="ltr"
                          value={editX}
                          onChange={(e) => setEditX(e.target.value)}
                          placeholder="https://x.com/..."
                        />
                      </label>
                      <label className="f mp-act-field is-full">
                        <span>واتساب التواصل</span>
                        <input
                          dir="ltr"
                          value={editWhatsapp}
                          onChange={(e) => setEditWhatsapp(e.target.value)}
                          placeholder="0770..."
                        />
                      </label>
                    </div>

                    <div className="mp-act-footer">
                      <button type="submit" className="btn p mp-act-submit" disabled={isSavingAction}>
                        {isSavingAction ? <Loader2 size={14} className="animate-spin" /> : null}
                        <span>حفظ الرابط والتواصل</span>
                      </button>
                    </div>
                  </form>
                )}

                {/* VIEW 4: CONFIRM PHYSICAL DELETE */}
                {actionView === 'delete' &&
                  (() => {
                    const isRealMenuOwner = Boolean(
                      actionTarget.hasOwnedMenu ||
                        (actionTarget.role === 'partner' &&
                          actionTarget.rid &&
                          actionTarget.rid !== 'demo')
                    );
                    const isSelfRegistered = Boolean(actionTarget.isSelfRegisteredMenuOwner);

                    return (
                      <div className="mp-danger-banner">
                        <div className="mp-danger-head">
                          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
                          <div>
                            <div style={{ fontSize: '14px', fontWeight: 800 }}>
                              {isRealMenuOwner
                                ? 'تأكيد أخير: هذا الحساب يمتلك منيو حقيقي'
                                : 'هل أنت متأكد من الحذف النهائي لهذا الحساب؟'}
                            </div>
                            <div style={{ fontSize: '12.5px', opacity: 0.9, marginTop: '3px', lineHeight: 1.55 }}>
                              {isRealMenuOwner
                                ? isSelfRegistered
                                  ? 'هذا الزبون سجّل بنفسه ويمتلك منيو فعلي في المنصة.'
                                  : 'يوجد مشروع ومنيو مرتبط بهذا الحساب سيتم حذفه نهائياً.'
                                : 'سيتم حذف الحساب والمتجر من المنصة فقط مع الإبقاء على توثيق الرقم في قاعدة بيانات تيليجرام.'}
                            </div>
                          </div>
                        </div>

                        {isRealMenuOwner && (
                          <>
                            <div className="mp-danger-meta">
                              <div>
                                <span className="muted" style={{ display: 'block', fontSize: '11.5px' }}>
                                  المشروع
                                </span>
                                <b>{actionTarget.projectName || actionTarget.restaurantName || actionTarget.name}</b>
                              </div>
                              <div>
                                <span className="muted" style={{ display: 'block', fontSize: '11.5px' }}>
                                  الباقة
                                </span>
                                <b>{actionTarget.planName || 'الباقة الاقتصادية'}</b>
                              </div>
                              <div style={{ gridColumn: '1 / -1' }}>
                                <span className="muted" style={{ display: 'block', fontSize: '11.5px' }}>
                                  حالة المنيو
                                </span>
                                <b>{actionTarget.done === 1 ? 'مكتمل ومفعّل' : 'قيد الإعداد'}</b>
                                {typeof actionTarget.itemsCount === 'number' && (
                                  <span className="muted tabular-nums">
                                    {` · ${actionTarget.catsCount || 0} قسم · ${actionTarget.itemsCount} صنف · ${actionTarget.ordersCount || 0} طلب`}
                                  </span>
                                )}
                              </div>
                            </div>

                            <label className={`mp-confirm-check${confirmRealOwnerDelete ? ' is-checked' : ''}`}>
                              <input
                                type="checkbox"
                                checked={confirmRealOwnerDelete}
                                onChange={(e) => setConfirmRealOwnerDelete(e.target.checked)}
                              />
                              <span>أؤكد أن هذا الحساب ليس مهماً لي وأريد حذفه مع المنيو نهائياً</span>
                            </label>
                          </>
                        )}

                        <div className="mp-act-footer">
                          <button
                            type="button"
                            className="btn s"
                            onClick={() => {
                              setConfirmRealOwnerDelete(false);
                              setActionView('menu');
                            }}
                          >
                            إلغاء
                          </button>
                          <button
                            type="button"
                            className="btn s p d"
                            disabled={isDeleting || (isRealMenuOwner && !confirmRealOwnerDelete)}
                            onClick={() => void handleConfirmDelete()}
                          >
                            {isDeleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                            <span>
                              {isRealMenuOwner ? 'تأكيد الحذف النهائي للمشروع والحساب' : 'تأكيد الحذف النهائي'}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })()}
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  const handleCopyCreatedCredentials = async () => {
    if (!createdResult) return;
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const lines = [
      `تم تفعيل حسابك بنجاح: ${createdResult.projectName}`,
      `رقم الهاتف: ${createdResult.phone}`,
      createdResult.password
        ? `كلمة المرور: ${createdResult.password}`
        : 'طريقة الدخول: عبر رمز التحقق (تيليجرام)',
      `رابط الدخول للوحة التحكم: ${origin}/login`,
      createdResult.role === 'partner' && createdResult.slug
        ? `رابط المنيو العام: ${origin}/${createdResult.slug}`
        : '',
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCreatedResult((prev) => (prev ? { ...prev, copied: true } : prev));
      showToast('تم نسخ بيانات الحساب والرابط');
    } catch {
      showToast('تعذر النسخ التلقائي');
    }
  };

  const addModalContent =
    showAddModal && typeof document !== 'undefined'
      ? createPortal(
          <div className="mp-act-backdrop" onClick={() => setShowAddModal(false)}>
            <div
              className="mp-act-modal-box mp-add-acc-box"
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
              aria-labelledby="mp-add-account-title"
            >
              <div className="mp-act-modal-head">
                <div className="mp-act-modal-title-wrap">
                  <h3 id="mp-add-account-title">
                    {createdResult ? 'تم إنشاء الحساب بنجاح' : 'إضافة حساب ومشروع جديد'}
                  </h3>
                  <div className="mp-act-modal-sub">
                    <span>
                      {createdResult
                        ? 'الحساب جاهز ومفعّل — يمكنك نسخ بيانات الدخول أو فتح اللوحة مباشرة'
                        : 'تسجيل حساب جديد جاهز للدخول وتفعيل باقته ورابطه مباشرة'}
                    </span>
                  </div>
                </div>
                <div className="mp-act-modal-head-btns">
                  <button
                    type="button"
                    className="btn s mp-act-head-close"
                    onClick={() => setShowAddModal(false)}
                    aria-label="إغلاق"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              {createdResult ? (
                <>
                  <div className="mp-act-modal-body" ref={addModalBodyRef}>
                    <div className="mp-add-success-card">
                      <div className="mp-add-success-head">
                        <span className="mp-add-success-ico">
                          <CheckCircle2 size={22} />
                        </span>
                        <div>
                          <b>{createdResult.projectName}</b>
                          <span>
                            {createdResult.role === 'admin' ? 'حساب مدير نظام' : 'حساب شريك متكامل'}
                            {createdResult.expiresAt ? ` · ينتهي ${createdResult.expiresAt}` : ''}
                          </span>
                        </div>
                      </div>

                      <div className="mp-add-cred-list">
                        <div className="mp-add-cred-row">
                          <span className="muted">رقم الدخول:</span>
                          <b dir="ltr" className="tabular-nums">{createdResult.phone}</b>
                        </div>
                        <div className="mp-add-cred-row">
                          <span className="muted">كلمة المرور:</span>
                          <b dir="ltr">
                            {createdResult.password || 'عبر تيليجرام OTP فقط'}
                          </b>
                        </div>
                        {createdResult.role === 'partner' && createdResult.slug && (
                          <div className="mp-add-cred-row">
                            <span className="muted">رابط المنيو:</span>
                            <b dir="ltr">/{createdResult.slug}</b>
                          </div>
                        )}
                      </div>

                      <div className="mp-add-success-actions">
                        <button
                          type="button"
                          className="btn s"
                          onClick={() => void handleCopyCreatedCredentials()}
                          style={{ flex: 1, justifyContent: 'center' }}
                        >
                          {createdResult.copied ? <Check size={15} /> : <Copy size={15} />}
                          <span>{createdResult.copied ? 'تم النسخ' : 'نسخ بيانات الدخول'}</span>
                        </button>

                        {createdResult.role === 'partner' && createdResult.account.rid && canImpersonatePartner && (
                          <button
                            type="button"
                            className="btn p"
                            onClick={() => {
                              const ridTarget = createdResult.account.rid!;
                              setShowAddModal(false);
                              void handleImpersonate(ridTarget);
                            }}
                            style={{ flex: 1, justifyContent: 'center' }}
                          >
                            <KeyRound size={15} />
                            <span>دخول للوحة المشروع</span>
                          </button>
                        )}

                        {createdResult.role === 'partner' && createdResult.slug && (
                          <button
                            type="button"
                            className="btn s"
                            onClick={() => {
                              const slugPath = `/${createdResult.slug}`;
                              setShowAddModal(false);
                              onNavigate(slugPath);
                            }}
                          >
                            <Eye size={15} />
                            <span>معاينة المنيو</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mp-act-modal-foot-bar">
                    <button
                      type="button"
                      className="btn s"
                      onClick={() => resetAddModalForm()}
                    >
                      <Plus size={15} />
                      <span>إضافة حساب آخر</span>
                    </button>
                    <button
                      type="button"
                      className="btn p mp-act-submit"
                      onClick={() => setShowAddModal(false)}
                    >
                      <span>إغلاق</span>
                    </button>
                  </div>
                </>
              ) : (
                <form className="mp-add-acc-form" onSubmit={(e) => void handleAddPartnerSubmit(e)} noValidate>
                  <div className="mp-act-modal-body" ref={addModalBodyRef}>
                    {addError && (
                      <div className="mp-act-error" role="alert">
                        <AlertCircle size={15} style={{ flexShrink: 0 }} />
                        <span>{addError}</span>
                      </div>
                    )}

                    {/* Section 1: Account & Login Credentials */}
                    <div className="mp-add-sec">
                      <div className="mp-add-sec-title">
                        <Shield size={14} />
                        <span>1. بيانات الدخول والحساب</span>
                      </div>

                      {canCreateAdminRole && (
                        <div className="mp-add-role-switch" role="radiogroup" aria-label="نوع الحساب">
                          <button
                            type="button"
                            className={`mp-add-role-btn${newRole === 'partner' ? ' is-active' : ''}`}
                            onClick={() => setNewRole('partner')}
                          >
                            <Building2 size={14} />
                            <span>شريك (مطعم / متجر)</span>
                          </button>
                          <button
                            type="button"
                            className={`mp-add-role-btn${newRole === 'admin' ? ' is-active' : ''}`}
                            onClick={() => {
                              setNewRole('admin');
                              setNewAllowOtpOnly(false);
                            }}
                          >
                            <Crown size={14} />
                            <span>مدير نظام</span>
                          </button>
                        </div>
                      )}

                      <div className="mp-act-form-grid">
                        <label className="f mp-act-field">
                          <span>رقم الهاتف (للدخول) *</span>
                          <input
                            type="tel"
                            dir="ltr"
                            value={newPhone}
                            onChange={(e) => {
                              setNewPhone(e.target.value);
                              if (addError) setAddError('');
                            }}
                            placeholder="07701234567"
                            autoComplete="off"
                            required
                          />
                          {duplicatePhoneMatch && (
                            <small className="mp-add-field-err">
                              مسجل مسبقاً: {duplicatePhoneMatch.projectName || duplicatePhoneMatch.name}
                            </small>
                          )}
                        </label>

                        <label className="f mp-act-field">
                          <span>اسم المسؤول / المالك</span>
                          <input
                            type="text"
                            value={newOwnerName}
                            onChange={(e) => setNewOwnerName(e.target.value)}
                            placeholder="اختياري (يأخذ اسم المشروع تلقائياً)"
                          />
                        </label>

                        <label className="f mp-act-field is-full">
                          <span>البريد الإلكتروني (اختياري)</span>
                          <input
                            type="email"
                            dir="ltr"
                            value={newEmail}
                            onChange={(e) => setNewEmail(e.target.value)}
                            placeholder="owner@example.com"
                            autoComplete="off"
                          />
                          {duplicateEmailMatch && (
                            <small className="mp-add-field-err">البريد الإلكتروني مستخدم مسبقاً</small>
                          )}
                        </label>

                        <div className="f mp-act-field is-full">
                          <div className="mp-add-pw-head">
                            <span>
                              كلمة مرور الدخول {newRole === 'admin' || !newAllowOtpOnly ? '*' : '(اختياري)'}
                            </span>
                            {newRole === 'partner' && (
                              <label className="mp-add-inline-opt">
                                <input
                                  type="checkbox"
                                  checked={newAllowOtpOnly}
                                  onChange={(e) => setNewAllowOtpOnly(e.target.checked)}
                                />
                                <span>بدون كلمة مرور (تيليجرام فقط)</span>
                              </label>
                            )}
                          </div>

                          {(!newAllowOtpOnly || newRole === 'admin') && (
                            <>
                              <div className="mp-add-pw-wrap">
                                <input
                                  type={showNewPassword ? 'text' : 'password'}
                                  dir="ltr"
                                  value={newPassword}
                                  onChange={(e) => {
                                    setNewPassword(e.target.value);
                                    if (addError) setAddError('');
                                  }}
                                  placeholder="••••••••"
                                  autoComplete="new-password"
                                />
                                <button
                                  type="button"
                                  className="mp-add-pw-icon-btn"
                                  onClick={() => setShowNewPassword((p) => !p)}
                                  title={showNewPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                                  aria-label={showNewPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                                >
                                  {showNewPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                                </button>
                                <button
                                  type="button"
                                  className="mp-add-pw-gen-btn"
                                  onClick={() => {
                                    setNewPassword(generateStrongPassword(10));
                                    setShowNewPassword(true);
                                    if (addError) setAddError('');
                                  }}
                                  title="توليد كلمة مرور قوية"
                                >
                                  <Wand2 size={13} />
                                  <span>توليد</span>
                                </button>
                              </div>
                              <small
                                className={
                                  newPassword.trim().length >= 8 ? 'mp-add-field-ok' : 'mp-add-field-hint'
                                }
                              >
                                {newPassword.trim().length >= 8
                                  ? 'كلمة المرور صالحة وجاهزة لتسجيل الدخول ✓'
                                  : `الحد الأدنى 8 خانات (${newPassword.trim().length}/8)`}
                              </small>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Section 2: Project & Menu Details (only for partner) */}
                    {newRole === 'partner' && (
                      <div className="mp-add-sec">
                        <div className="mp-add-sec-title">
                          <Building2 size={14} />
                          <span>2. بيانات المشروع والمنيو</span>
                        </div>

                        <div className="mp-act-form-grid">
                          <label className="f mp-act-field is-full">
                            <span>اسم المشروع (المطعم / المتجر) *</span>
                            <input
                              type="text"
                              value={newProjectName}
                              onChange={(e) => {
                                setNewProjectName(e.target.value);
                                if (addError) setAddError('');
                              }}
                              placeholder="مثال: مطعم البركة"
                              required
                            />
                          </label>

                          <div className="f mp-act-field">
                            <span>نوع المشروع</span>
                            <AppSelect
                              title="نوع المشروع"
                              value={newProjectType}
                              onChange={(val) => setNewProjectType(val)}
                              options={PROJECT_TYPE_OPTIONS.map((opt) => ({
                                value: opt.value,
                                label: opt.label,
                              }))}
                            />
                          </div>

                          <div className="f mp-act-field">
                            <span>العملة</span>
                            <AppSelect
                              title="العملة"
                              value={newCurrency}
                              onChange={(val) => setNewCurrency(val)}
                              options={CURRENCY_OPTIONS}
                            />
                          </div>

                          <label className="f mp-act-field is-full">
                            <span>رابط المنيو المخصص (اختياري)</span>
                            <div className="mp-add-slug-wrap" dir="ltr">
                              <span className="mp-add-slug-prefix">
                                <Link2 size={13} />
                                <span>/</span>
                              </span>
                              <input
                                type="text"
                                dir="ltr"
                                value={newCustomSlug}
                                onChange={(e) => setNewCustomSlug(e.target.value)}
                                placeholder="my-menu (يُولَّد تلقائياً إذا تُرك فارغاً)"
                              />
                            </div>
                            {newCustomSlug.trim() && (
                              <small
                                className={
                                  duplicateSlugMatch || normalizedCustomSlug.length < 3
                                    ? 'mp-add-field-err'
                                    : 'mp-add-field-ok'
                                }
                              >
                                {normalizedCustomSlug.length < 3
                                  ? 'أدخل 3 أحرف إنجليزية أو أرقام على الأقل'
                                  : duplicateSlugMatch
                                  ? `الرابط /${normalizedCustomSlug} مستخدم مسبقاً`
                                  : `الرابط /${normalizedCustomSlug} متاح ✓`}
                              </small>
                            )}
                          </label>

                          <label className="f mp-act-field">
                            <span>العنوان / المنطقة (اختياري)</span>
                            <input
                              type="text"
                              value={newAddress}
                              onChange={(e) => setNewAddress(e.target.value)}
                              placeholder="بغداد - المنصور"
                            />
                          </label>

                          <label className="f mp-act-field">
                            <span>واتساب الطلبات (اختياري)</span>
                            <input
                              type="tel"
                              dir="ltr"
                              value={newWhatsapp}
                              onChange={(e) => setNewWhatsapp(e.target.value)}
                              placeholder="نفس رقم الهاتف أو رقم آخر"
                            />
                          </label>
                        </div>
                      </div>
                    )}

                    {/* Section 3: Plan, Duration & Status */}
                    <div className="mp-add-sec">
                      <div className="mp-add-sec-title">
                        <BadgeCheck size={14} />
                        <span>
                          {newRole === 'partner' ? '3. الباقة والاشتراك والحالة' : '2. حالة الحساب'}
                        </span>
                      </div>

                      {newRole === 'partner' && (
                        <div className="mp-act-form-grid" style={{ marginBottom: '10px' }}>
                          <div className="f mp-act-field">
                            <span>الباقة</span>
                            <AppSelect
                              title="الباقة"
                              value={newPlanId}
                              onChange={(val) => {
                                setNewPlanId(val);
                                const pl = plans.find((x) => x.id === val || x.n === val);
                                if (pl) setNewIsPaid(Number(pl.pr || 0) > 0);
                              }}
                              options={plans.map((pl) => ({
                                value: pl.id,
                                label: pl.n,
                                hint: Number(pl.pr || 0) > 0 ? `${formatNumber(pl.pr)} د.ع` : 'مجانية',
                              }))}
                            />
                          </div>

                          <label className="f mp-act-field">
                            <span>مدة الباقة (أيام)</span>
                            <input
                              type="number"
                              min={1}
                              max={3650}
                              dir="ltr"
                              value={newDurationDays}
                              onChange={(e) =>
                                setNewDurationDays(Math.max(1, Math.min(3650, Number(e.target.value) || 30)))
                              }
                            />
                          </label>

                          <div className="mp-act-field is-full">
                            <div className="mp-act-presets">
                              {DURATION_PRESETS.map((preset) => (
                                <button
                                  key={preset.days}
                                  type="button"
                                  className={`mp-act-preset-btn${newDurationDays === preset.days ? ' is-active' : ''}`}
                                  onClick={() => setNewDurationDays(preset.days)}
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                            <small className="mp-add-field-hint" style={{ marginTop: '4px' }}>
                              تاريخ الانتهاء المتوقع:{' '}
                              <b dir="ltr" className="tabular-nums">
                                {computeFutureIsoDate(newDurationDays)}
                              </b>
                            </small>
                          </div>
                        </div>
                      )}

                      <div className="mp-add-toggles">
                        {newRole === 'partner' && (
                          <>
                            <div className="mp-add-toggle-row">
                              <div>
                                <b>اشتراك مدفوع</b>
                                <span>يفعّل المزايا الكاملة والنطاق الفرعي للباقة</span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={newIsPaid}
                                onClick={() => setNewIsPaid((p) => !p)}
                                className={`ios-switch ${newIsPaid ? 'on' : 'off'}`}
                              >
                                <span className="ios-switch-thumb" />
                              </button>
                            </div>

                            <div className="mp-add-toggle-row">
                              <div>
                                <b>توثيق الشريك (العلامة الخضراء)</b>
                                <span>إظهار شارة التوثيق بجانب اسم المشروع</span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={newVerifiedPartner}
                                onClick={() => setNewVerifiedPartner((p) => !p)}
                                className={`ios-switch ${newVerifiedPartner ? 'on' : 'off'}`}
                              >
                                <span className="ios-switch-thumb" />
                              </button>
                            </div>
                          </>
                        )}

                        <div className="mp-add-toggle-row">
                          <div>
                            <b>تفعيل الحساب فوراً</b>
                            <span>يسمح بتسجيل الدخول وعرض المنيو مباشرة بعد الإنشاء</span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={newActiveImmediately}
                            onClick={() => setNewActiveImmediately((p) => !p)}
                            className={`ios-switch ${newActiveImmediately ? 'on' : 'off'}`}
                          >
                            <span className="ios-switch-thumb" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mp-act-modal-foot-bar">
                    <button type="button" className="btn s" onClick={() => setShowAddModal(false)}>
                      إلغاء
                    </button>
                    <button type="submit" className="btn p mp-act-submit" disabled={isAdding}>
                      {isAdding ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                      <span>
                        {newRole === 'admin' ? 'إنشاء حساب الإدارة' : 'حفظ وإضافة الحساب'}
                      </span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div className="mp-acc-page">
      {/* Header Row */}
      <div className="mp-acc-head">
        <div className="mp-acc-head-text">
          <h1>
            <span className="mp-acc-head-ico">
              <Users size={19} />
            </span>
            <span>{pageTitle || 'الحسابات'}</span>
          </h1>
          <p className="muted">
            إدارة حسابات الشركاء والإدارة المسجلة، الفلاتر، والباقات والصلاحيات.
          </p>
        </div>

        <div className="mp-acc-head-actions">
          {canCreatePartner && (
            <button
              type="button"
              className="btn s p mp-acc-add-btn"
              onClick={() => {
                resetAddModalForm();
                setShowAddModal(true);
              }}
            >
              <Plus size={15} />
              <span>إضافة حساب</span>
            </button>
          )}
          <button
            type="button"
            className="btn s mp-acc-refresh-btn"
            onClick={() => void loadData()}
            disabled={isLoading}
            title="تحديث من قاعدة البيانات"
            aria-label="تحديث البيانات"
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Symmetrical 4-KPI Summary Grid */}
      <div className="mp-acc-kpi-grid">
        <div className="card mp-acc-kpi-card">
          <span className="mp-acc-kpi-label">إجمالي الحسابات</span>
          <strong className="mp-acc-kpi-val tabular-nums">{stats.total || records.length}</strong>
        </div>
        <div className="card mp-acc-kpi-card">
          <span className="mp-acc-kpi-label">الاشتراكات المدفوعة</span>
          <strong className="mp-acc-kpi-val tabular-nums" style={{ color: '#f59e0b' }}>
            {paidCount}
          </strong>
        </div>
        <div className="card mp-acc-kpi-card">
          <span className="mp-acc-kpi-label">حسابات غير مكتملة</span>
          <strong className="mp-acc-kpi-val tabular-nums" style={{ color: 'var(--brand-ink, #34D399)' }}>
            {incompleteCount}
          </strong>
        </div>
        <div className="card mp-acc-kpi-card">
          <span className="mp-acc-kpi-label">اشتراكات منتهية</span>
          <strong
            className="mp-acc-kpi-val tabular-nums"
            style={{ color: expiredCount > 0 ? 'var(--bad)' : 'var(--muted)' }}
          >
            {expiredCount}
          </strong>
        </div>
      </div>

      {/* Unified Search & Filter Toolbar */}
      <div className="card mp-acc-toolbar">
        <div className="mp-acc-search-wrap">
          <Search size={15} className="mp-acc-search-ico" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث برقم الهاتف، اسم المشروع، أو الرابط..."
          />
        </div>

        <div className="mp-acc-filters">
          {([
            { id: 'all', label: `الكل (${records.length})` },
            { id: 'newest', label: 'الأحدث' },
            { id: 'highest', label: `الأكبر اشتراكاً (${paidCount})` },
            { id: 'incomplete', label: `غير مكتمل (${incompleteCount})` },
            { id: 'admin', label: `الإدارة (${adminCount})` },
            { id: 'expired', label: `منتهي (${expiredCount})` },
          ] as const).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`mp-acc-filter-btn${filterType === f.id ? ' is-active' : ''}`}
              onClick={() => setFilterType(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {errorMessage && (
        <div
          className="card"
          style={{
            borderColor: 'rgba(239, 68, 68, 0.45)',
            background: 'rgba(239, 68, 68, 0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            color: '#ef4444',
          }}
        >
          <AlertCircle size={16} />
          <span style={{ fontSize: '13px' }}>{errorMessage}</span>
        </div>
      )}

      {/* Desktop Symmetrical Table */}
      <div className="card tw desktop-only-table mp-acc-table-card">
        {isLoading ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--muted)' }}>
            <Loader2 size={22} className="animate-spin" style={{ margin: '0 auto 8px' }} />
            <div>جاري تحميل الحسابات...</div>
          </div>
        ) : (
          <table className="mp-acc-table">
            <thead>
              <tr>
                <th style={{ width: '21%' }}>رقم الهاتف</th>
                <th style={{ width: '25%' }}>اسم المشروع</th>
                <th style={{ width: '28%' }}>الاشتراك والحالة</th>
                <th style={{ width: '26%', textAlign: 'end' }}>الإجراءات</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', padding: '28px', color: 'var(--muted)' }}>
                    لا توجد حسابات مطابقة للفلتر أو البحث الحالي.
                  </td>
                </tr>
              ) : (
                visibleRecords.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {item.isProtected && <Crown size={14} style={{ color: '#f59e0b', flexShrink: 0 }} />}
                        <b className="tabular-nums" dir="ltr" style={{ fontSize: '13px' }}>
                          {item.phone}
                        </b>
                      </div>
                      <div className="muted mp-acc-owner-meta">
                        <span>{item.name}</span>
                        {item.telegramLinked && (
                          <span className="mp-acc-tg-tag">
                            <Send size={10} />
                            تيليجرام
                          </span>
                        )}
                      </div>
                    </td>

                    <td>
                      <b style={{ fontSize: '13.5px', display: 'block' }}>
                        <VerifiedPartnerName
                          name={
                            item.projectName ||
                            item.restaurantName ||
                            (item.role === 'admin' ? 'إدارة المنصة' : 'بدون مشروع')
                          }
                          verified={Boolean(item.verifiedPartner)}
                          badgeSize={15}
                        />
                      </b>
                      <div className="muted tabular-nums" style={{ fontSize: '11.5px', marginTop: '3px' }}>
                        {item.registrationDate ? `مسجل: ${item.registrationDate}` : ''}
                        {item.slug ? ` · /${item.slug}` : ''}
                      </div>
                    </td>

                    <td>{renderSubscriptionCell(item)}</td>

                    <td>
                      <div className="mp-acc-actions-cell">
                        {item.rid && canImpersonatePartner && (
                          <button
                            type="button"
                            className="btn s mp-acc-login-btn"
                            disabled={Boolean(impersonatingRid)}
                            onClick={() => handleImpersonate(item.rid!)}
                            title="دخول سريع للوحة التحكم"
                          >
                            {impersonatingRid === item.rid ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <KeyRound size={13} />
                            )}
                            <span>دخول للوحة</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn s p mp-acc-do-btn"
                          onClick={() => openActionModal(item)}
                        >
                          اتخذ إجراء
                        </button>
                        {item.rid && (
                          <button
                            type="button"
                            className="btn s mp-acc-eye-btn"
                            onClick={() =>
                              onNavigate(
                                item.rid === 'demo' && (!item.slug || item.slug === 'cap-burger')
                                  ? '/cap'
                                  : `/${item.slug || item.rid}`
                              )
                            }
                            title="فتح المنيو"
                            aria-label="فتح المنيو"
                          >
                            <Eye size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
        {visibleLimit < filteredRecords.length && (
          <div
            ref={loadMoreDesktopRef}
            style={{ padding: '10px', textAlign: 'center', fontSize: '12px', color: 'var(--muted)' }}
          >
            جاري عرض المزيد...
          </div>
        )}
      </div>

      {/* Mobile Cards */}
      <div className="mobile-cards-only mp-acc-mobile-list">
        {isLoading ? (
          <div className="card" style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)' }}>
            جاري التحميل...
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', padding: '20px', color: 'var(--muted)' }}>
            لا توجد حسابات مطابقة.
          </div>
        ) : (
          visibleRecords.map((item) => (
            <div key={item.id} className="card mp-acc-mobile-card">
              <div className="mp-acc-mobile-top">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="mp-acc-mobile-project">
                    {item.isProtected && <Crown size={14} style={{ color: '#f59e0b', flexShrink: 0 }} />}
                    <b>
                      <VerifiedPartnerName
                        name={
                          item.projectName ||
                          item.restaurantName ||
                          (item.role === 'admin' ? 'إدارة المنصة' : item.name)
                        }
                        verified={Boolean(item.verifiedPartner)}
                        badgeSize={15}
                      />
                    </b>
                  </div>
                  <div className="mp-acc-owner-meta muted">
                    <span className="tabular-nums" dir="ltr">
                      {item.phone}
                    </span>
                    {item.telegramLinked && (
                      <span className="mp-acc-tg-tag">
                        <Send size={10} />
                        تيليجرام
                      </span>
                    )}
                  </div>
                </div>
                {item.registrationDate && (
                  <span className="muted tabular-nums mp-acc-mobile-date" dir="ltr">
                    {item.registrationDate}
                  </span>
                )}
              </div>

              <div className="mp-acc-mobile-status">{renderSubscriptionCell(item)}</div>

              <div className="mp-acc-mobile-actions">
                {item.rid && canImpersonatePartner && (
                  <button
                    type="button"
                    className="btn s mp-acc-login-btn"
                    disabled={Boolean(impersonatingRid)}
                    onClick={() => handleImpersonate(item.rid!)}
                  >
                    {impersonatingRid === item.rid ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <KeyRound size={13} />
                    )}
                    <span>دخول للوحة</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn s p mp-acc-do-btn"
                  onClick={() => openActionModal(item)}
                >
                  اتخذ إجراء
                </button>
                {item.rid && (
                  <button
                    type="button"
                    className="btn s mp-acc-eye-btn"
                    onClick={() =>
                      onNavigate(
                        item.rid === 'demo' && (!item.slug || item.slug === 'cap-burger')
                          ? '/cap'
                          : `/${item.slug || item.rid}`
                      )
                    }
                    title="فتح المنيو"
                    aria-label="فتح المنيو"
                  >
                    <Eye size={15} />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
        {visibleLimit < filteredRecords.length && (
          <div
            ref={loadMoreMobileRef}
            style={{ padding: '10px', textAlign: 'center', fontSize: '12px', color: 'var(--muted)' }}
          >
            جاري عرض المزيد...
          </div>
        )}
      </div>

      {actionModalContent}
      {addModalContent}
    </div>
  );
};
