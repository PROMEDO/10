/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  History,
  Layers,
  Link2,
  Loader2,
  Pencil,
  Phone,
  QrCode,
  RefreshCw,
  Replace,
  Search,
  Sparkles,
  Store,
  Trash2,
  UploadCloud,
  UserCheck,
  UserPlus,
  Wand2,
  X,
} from 'lucide-react';
import { PricingPlan, Session } from '../../types';
import { AppSelect } from '../AppSelect';
import { QRCodeView, QrBgPreset } from '../QRCodeView';
import {
  cleanupExpiredDemoMenusApi,
  deleteDemoMenuApi,
  DemoMenuRecord,
  extractMenuFromImagesApi,
  fetchDemoMenusApi,
  fetchImporterTargetAccountsApi,
  MenuImageRegion,
  MenuImporterCategory,
  MenuImporterItem,
  promoteDemoMenuApi,
  publishImportedMenuApi,
  TargetAccountOption,
  updateDemoMenuSlugApi,
} from '../../utils/adminApi';
import {
  impersonateWithServer,
  isValidUploadImageFile,
  logActivity,
  setSession,
  syncFromServer,
} from '../../utils/storage';

interface AdminMenuImporterSectionProps {
  session: Session;
  plans: PricingPlan[];
  pageTitle?: string;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  showToast: (msg: string) => void;
}

interface AttachedMenuImage {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
}

interface PendingImportJob {
  tempId: string;
  previewUrl: string;
  imageCount: number;
  statusText: string;
  progressPct: number;
  error?: string;
}

const MAX_IMAGES = 12;

const PARTNER_DURATION_PRESETS = [
  { value: '30', label: 'شهر (30 يوم)' },
  { value: '90', label: '3 أشهر (90 يوم)' },
  { value: '180', label: '6 أشهر (180 يوم)' },
  { value: '365', label: 'سنة (365 يوم)' },
];

const QR_QUICK_THEMES: Array<{ id: QrBgPreset; label: string }> = [
  { id: 'white', label: 'أبيض نقي' },
  { id: 'emerald', label: 'زمردي أنيق' },
  { id: 'dark', label: 'داكن فاخر' },
  { id: 'obsidian', label: 'أوبسيديان' },
];

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeSlugTyping(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
}

function finalizeSlugValue(raw: string): string {
  return normalizeSlugTyping(raw).replace(/^-+|-+$/g, '');
}

function generateRandomShortSlug(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

const MiniQrThumb: React.FC<{
  url: string;
  size?: number;
  onClick?: () => void;
  title?: string;
}> = ({ url, size = 50, onClick, title }) => {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, {
      width: 160,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((res) => {
        if (!cancelled) setDataUrl(res);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={title || 'عرض وتحميل رمز QR للمنيو'}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        padding: '4px',
        borderRadius: '10px',
        background: '#ffffff',
        border: '1px solid var(--mp-glass-border, var(--line))',
        boxShadow: '0 2px 8px rgba(0, 0, 0, 0.12)',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        transition: 'transform 0.15s ease, border-color 0.15s ease',
      }}
    >
      {dataUrl ? (
        <img
          src={dataUrl}
          alt="QR"
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            borderRadius: '4px',
            objectFit: 'contain',
          }}
        />
      ) : (
        <QrCode size={22} style={{ color: '#0f172a' }} />
      )}
    </button>
  );
};

async function compressSingleImageFile(file: File, maxDim = 1200, quality = 0.84): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.readAsDataURL(file);
  });

  if (file.type === 'image/gif') return rawDataUrl;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('img-load-error'));
      el.src = rawDataUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  } catch {
    return rawDataUrl;
  }
}

async function compressMenuImageFile(file: File): Promise<AttachedMenuImage> {
  const compressedDataUrl = await compressSingleImageFile(file, 1800, 0.86);
  return {
    id: makeUid('img'),
    name: file.name || 'menu.jpg',
    mimeType: file.type === 'image/gif' ? 'image/gif' : 'image/jpeg',
    dataBase64: compressedDataUrl,
    previewUrl: compressedDataUrl,
  };
}

async function cropImageRegion(
  images: AttachedMenuImage[],
  region: MenuImageRegion | undefined,
  maxOutDim = 480,
  padPct = 0.03
): Promise<string> {
  if (!region) return '';
  const source = images[region.imageIndex];
  if (!source) return '';

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('crop-load-fail'));
      el.src = source.previewUrl;
    });

    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;

    const rawW = (region.xmax - region.xmin) / 1000;
    const rawH = (region.ymax - region.ymin) / 1000;
    const padX = rawW * padPct;
    const padY = rawH * padPct;

    const x0 = Math.max(0, Math.floor((region.xmin / 1000 - padX) * w));
    const y0 = Math.max(0, Math.floor((region.ymin / 1000 - padY) * h));
    const x1 = Math.min(w, Math.ceil((region.xmax / 1000 + padX) * w));
    const y1 = Math.min(h, Math.ceil((region.ymax / 1000 + padY) * h));

    const cropW = Math.max(16, x1 - x0);
    const cropH = Math.max(16, y1 - y0);
    const scale = Math.min(1, maxOutDim / Math.max(cropW, cropH));
    const outW = Math.max(16, Math.round(cropW * scale));
    const outH = Math.max(16, Math.round(cropH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, x0, y0, cropW, cropH, 0, 0, outW, outH);
    return canvas.toDataURL('image/jpeg', 0.84);
  } catch {
    return '';
  }
}

export const AdminMenuImporterSection: React.FC<AdminMenuImporterSectionProps> = ({
  session,
  plans,
  pageTitle,
  onNavigate,
  onRefresh,
  showToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Main View: Upload & Registry
  const [isDragging, setIsDragging] = useState(false);
  const [customUploadSlug, setCustomUploadSlug] = useState('');
  const [pendingJobs, setPendingJobs] = useState<PendingImportJob[]>([]);
  const [platformSupportPhone, setPlatformSupportPhone] = useState('07724799679');
  const [demos, setDemos] = useState<DemoMenuRecord[]>([]);
  const [demosLoading, setDemosLoading] = useState(true);
  const [newlyCreatedRid, setNewlyCreatedRid] = useState<string | null>(null);
  const [demoSearch, setDemoSearch] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingDemoId, setDeletingDemoId] = useState<string | null>(null);
  const [cleaningExpired, setCleaningExpired] = useState(false);
  const [openingDashboardRid, setOpeningDashboardRid] = useState<string | null>(null);

  // QR Code Modal State
  const [qrTarget, setQrTarget] = useState<DemoMenuRecord | null>(null);
  const [qrBgPreset, setQrBgPreset] = useState<QrBgPreset>('white');

  // Custom Short Link Modal State
  const [slugTarget, setSlugTarget] = useState<DemoMenuRecord | null>(null);
  const [slugInput, setSlugInput] = useState('');
  const [slugError, setSlugError] = useState('');
  const [savingSlug, setSavingSlug] = useState(false);

  // External "اعتماد المنيو" Modal State
  const [adoptTarget, setAdoptTarget] = useState<DemoMenuRecord | null>(null);
  const [adoptionType, setAdoptionType] = useState<'create_new' | 'attach_existing'>('create_new');
  const [adoptOwnerName, setAdoptOwnerName] = useState('');
  const [adoptPhone, setAdoptPhone] = useState('');
  const [adoptPassword, setAdoptPassword] = useState('');
  const [adoptSlug, setAdoptSlug] = useState('');
  const [adoptPlanId, setAdoptPlanId] = useState(() => plans[0]?.id || 'starter');
  const [adoptDurationDays, setAdoptDurationDays] = useState('30');
  const [attachStrategy, setAttachStrategy] = useState<'add_menu' | 'replace_existing_menu'>('add_menu');
  const [targetAccounts, setTargetAccounts] = useState<TargetAccountOption[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountSearch, setAccountSearch] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [adoptError, setAdoptError] = useState('');
  const [isAdopting, setIsAdopting] = useState(false);

  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const originHost = typeof window !== 'undefined' ? window.location.host : 'menu.plus';

  const loadDemosRegistry = useCallback(async () => {
    setDemosLoading(true);
    try {
      const res = await fetchDemoMenusApi();
      setPlatformSupportPhone(res.platformSupportPhone || '07724799679');
      setDemos(res.demos || []);
    } catch {
      // keep existing state if offline
    } finally {
      setDemosLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDemosRegistry();
  }, [loadDemosRegistry]);

  const loadTargetAccounts = useCallback(async () => {
    setAccountsLoading(true);
    try {
      const res = await fetchImporterTargetAccountsApi();
      setTargetAccounts(res.accounts || []);
    } catch (err: unknown) {
      setAdoptError(err instanceof Error ? err.message : 'تعذر تحميل قائمة الحسابات الحالية');
    } finally {
      setAccountsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!adoptTarget && !qrTarget && !slugTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (adoptTarget && !isAdopting) {
        setAdoptTarget(null);
      } else if (slugTarget && !savingSlug) {
        setSlugTarget(null);
      } else if (qrTarget) {
        setQrTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [adoptTarget, isAdopting, qrTarget, savingSlug, slugTarget]);

  const planOptions = useMemo(
    () =>
      (plans || []).map((pl) => ({
        value: pl.id,
        label: pl.n,
        hint: pl.pr > 0 ? `${pl.pr.toLocaleString()} د.ع` : 'مجانية',
      })),
    [plans]
  );

  const filteredDemos = useMemo(() => {
    const q = demoSearch.trim().toLowerCase();
    if (!q) return demos;
    return demos.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.slug.toLowerCase().includes(q) ||
        d.phone.toLowerCase().includes(q)
    );
  }, [demos, demoSearch]);

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    if (!q) return targetAccounts;
    return targetAccounts.filter((acc) => {
      const menuText = (acc.menus || []).map((m) => `${m.name} ${m.slug}`).join(' ').toLowerCase();
      return (
        acc.name.toLowerCase().includes(q) ||
        acc.phone.toLowerCase().includes(q) ||
        acc.restaurantName.toLowerCase().includes(q) ||
        menuText.includes(q)
      );
    });
  }, [targetAccounts, accountSearch]);

  const selectedExistingAccount = useMemo(
    () => targetAccounts.find((a) => a.id === selectedAccountId) || null,
    [targetAccounts, selectedAccountId]
  );

  const expiredDemosCount = useMemo(
    () => demos.filter((d) => d.isExpired).length,
    [demos]
  );

  const updateJob = useCallback((tempId: string, patch: Partial<PendingImportJob>) => {
    setPendingJobs((prev) =>
      prev.map((j) => (j.tempId === tempId ? { ...j, ...patch } : j))
    );
  }, []);

  const dismissJob = useCallback((tempId: string) => {
    setPendingJobs((prev) => prev.filter((j) => j.tempId !== tempId));
  }, []);

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming: File[] = [];
      for (const f of Array.from(fileList || [])) {
        if (await isValidUploadImageFile(f)) {
          incoming.push(f);
        }
      }
      if (incoming.length === 0) {
        return;
      }

      const cleanRequestedSlug = finalizeSlugValue(customUploadSlug);
      if (cleanRequestedSlug && cleanRequestedSlug.length < 3) {
        showToast('الرابط المختصر المخصص يجب أن يكون 3 أحرف أو أرقام إنجليزية على الأقل.');
        return;
      }

      const slice = incoming.slice(0, MAX_IMAGES);
      if (incoming.length > MAX_IMAGES) {
        showToast(`سيتم رفع أول ${MAX_IMAGES} صورة لهذا المنيو`);
      }

      const tempId = makeUid('job');
      const quickPreview = URL.createObjectURL(slice[0]);

      // Clear optional custom upload slug so consecutive uploads don't reuse the same slug
      if (cleanRequestedSlug) {
        setCustomUploadSlug('');
      }

      setPendingJobs((prev) => [
        {
          tempId,
          previewUrl: quickPreview,
          imageCount: slice.length,
          statusText: 'جارٍ تجهيز وضغط الصور...',
          progressPct: 14,
        },
        ...prev,
      ]);

      try {
        const compressedImages = await Promise.all(
          slice.map((file) => compressMenuImageFile(file))
        );

        updateJob(tempId, {
          previewUrl: compressedImages[0]?.previewUrl || quickPreview,
          statusText: 'جارٍ استخراج اسم المطعم والهوية والأصناف...',
          progressPct: 40,
        });

        const extractRes = await extractMenuFromImagesApi({
          images: compressedImages.map((img) => ({
            dataBase64: img.dataBase64,
            mimeType: img.mimeType,
            name: img.name,
          })),
          currencyHint: 'د.ع',
          generateMissingDescriptions: true,
          detectImages: true,
        });

        const draft = extractRes.extracted;

        updateJob(tempId, {
          statusText: 'جارٍ قص الشعار والغلاف وصور الأطباق...',
          progressPct: 68,
        });

        const [croppedLogo, croppedCover] = await Promise.all([
          cropImageRegion(compressedImages, draft.logoRegion, 400, 0.08),
          cropImageRegion(compressedImages, draft.coverRegion, 1200, 0.03),
        ]);

        const cleanCategories: MenuImporterCategory[] = await Promise.all(
          (draft.categories || []).map(async (cat) => {
            const items = await Promise.all(
              (cat.items || []).map(async (it): Promise<MenuImporterItem> => {
                const croppedDish = it.imageRegion
                  ? await cropImageRegion(compressedImages, it.imageRegion, 420, 0.02)
                  : '';
                return {
                  name: it.name,
                  ...(it.description ? { description: it.description } : {}),
                  ...(croppedDish ? { image: croppedDish } : {}),
                  price: Math.max(0, Number(it.price) || 0),
                  ...(it.beforePrice && Number(it.beforePrice) > (Number(it.price) || 0)
                    ? { beforePrice: Number(it.beforePrice) }
                    : {}),
                  ...(it.calories ? { calories: it.calories } : {}),
                  ...(it.sizes?.length ? { sizes: it.sizes } : {}),
                  ...(it.extras?.length ? { extras: it.extras } : {}),
                  ...(it.choices?.length ? { choices: it.choices } : {}),
                };
              })
            );
            return {
              name: cat.name,
              emoji: cat.emoji || '🍽️',
              ...(cat.subtitle ? { subtitle: cat.subtitle } : {}),
              items,
            };
          })
        );

        updateJob(tempId, {
          statusText: 'جارٍ حفظ وإضافة المنيو في السجل وإنشاء رمز QR...',
          progressPct: 90,
        });

        const publishResult = await publishImportedMenuApi({
          mode: 'demo_support',
          autoFillMissingImages: false,
          ...(cleanRequestedSlug ? { slug: cleanRequestedSlug } : {}),
          projectName: (draft.restaurantName || '').trim() || 'منيو تجريبي',
          ownerName: 'منيو تجريبي - دعم المنصة',
          projectType: draft.projectType || 'restaurant',
          durationDays: 14,
          isPaid: true,
          currency: (draft.currency || '').trim() || 'د.ع',
          tagline: draft.tagline || '',
          aboutText: draft.aboutText || '',
          cuisineTags: draft.cuisineTags || [],
          prepTime: draft.prepTime || '',
          deliveryTime: draft.deliveryTime || '',
          taxNote: draft.taxNote || '',
          logo: croppedLogo || undefined,
          coverImage: croppedCover || undefined,
          social: draft.social,
          themeShape: 'toters',
          color: draft.brandColor || '#059669',
          categories: cleanCategories,
        });

        await syncFromServer();
        await loadDemosRegistry();

        dismissJob(tempId);
        setNewlyCreatedRid(publishResult.rid);
        logActivity(
          session.phone || session.email || 'الإدارة',
          'إنشاء منيو ديمو تجريبي تلقائياً',
          `${publishResult.restaurantName} (${publishResult.catsCount} أقسام، ${publishResult.itemsCount} صنف)`,
          'partner'
        );
        onRefresh();
        showToast(`تم إنشاء "${publishResult.restaurantName}" وتجهيز الرابط ورمز QR`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'تعذر تحليل الصور وإنشاء المنيو';
        updateJob(tempId, {
          statusText: 'تعذر إكمال إنشاء المنيو',
          progressPct: 100,
          error: msg,
        });
      } finally {
        URL.revokeObjectURL(quickPreview);
      }
    },
    [
      customUploadSlug,
      dismissJob,
      loadDemosRegistry,
      onRefresh,
      session.email,
      session.phone,
      showToast,
      updateJob,
    ]
  );

  const handlePasteImages = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (adoptTarget || qrTarget || slugTarget) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        void handleFilesSelected(files);
      }
    },
    [adoptTarget, handleFilesSelected, qrTarget, slugTarget]
  );

  // Enter FULL Store Dashboard for a Demo Menu
  const openDemoFullDashboard = useCallback(
    async (rid: string) => {
      if (openingDashboardRid) return;
      setOpeningDashboardRid(rid);
      try {
        const res = await impersonateWithServer(rid);
        if (!res.ok) {
          showToast(res.error || 'تعذر فتح لوحة التحكم الكاملة للمنيو');
          return;
        }
        setSession({
          ...session,
          ...(res.session || {}),
          personalRid: res.session?.personalRid ?? session.personalRid,
          rid,
          admin: true,
          impersonating: true,
          menuLoggedOut: false,
        });
        onNavigate('/dashboard/home');
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : 'تعذر فتح لوحة التحكم الكاملة للمنيو');
      } finally {
        setOpeningDashboardRid(null);
      }
    },
    [onNavigate, openingDashboardRid, session, showToast]
  );

  const openSlugModal = useCallback((demo: DemoMenuRecord) => {
    setSlugTarget(demo);
    setSlugInput(demo.slug || '');
    setSlugError('');
  }, []);

  const handleSaveCustomSlug = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slugTarget || savingSlug) return;
    setSlugError('');

    const cleaned = finalizeSlugValue(slugInput);
    if (!cleaned || cleaned.length < 3) {
      setSlugError('الرابط المختصر يجب أن يكون 3 أحرف إنجليزية أو أرقام على الأقل.');
      return;
    }

    setSavingSlug(true);
    try {
      const res = await updateDemoMenuSlugApi(slugTarget.id, cleaned);
      setDemos((prev) =>
        prev.map((d) =>
          d.id === slugTarget.id ? { ...d, slug: res.slug, menuUrl: res.menuUrl } : d
        )
      );
      if (qrTarget && qrTarget.id === slugTarget.id) {
        setQrTarget((prev) =>
          prev ? { ...prev, slug: res.slug, menuUrl: res.menuUrl } : null
        );
      }
      await syncFromServer();
      onRefresh();
      setSlugTarget(null);
      showToast(`تم تحديث الرابط المختصر إلى ${res.menuUrl} وتحديث رمز QR`);
    } catch (err: unknown) {
      setSlugError(err instanceof Error ? err.message : 'تعذر تحديث الرابط المختصر');
    } finally {
      setSavingSlug(false);
    }
  };

  const openAdoptModal = useCallback(
    (demo: DemoMenuRecord) => {
      setAdoptTarget(demo);
      setAdoptionType('create_new');
      setAdoptOwnerName(demo.name || '');
      setAdoptPhone('');
      setAdoptPassword('');
      setAdoptSlug(demo.slug || '');
      setAdoptPlanId(plans[0]?.id || 'starter');
      setAdoptDurationDays('30');
      setAttachStrategy('add_menu');
      setSelectedAccountId('');
      setAccountSearch('');
      setAdoptError('');
      void loadTargetAccounts();
    },
    [loadTargetAccounts, plans]
  );

  const handleAdoptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adoptTarget || isAdopting) return;
    setAdoptError('');

    if (adoptionType === 'create_new') {
      if (!adoptPhone.trim()) {
        setAdoptError('يرجى إدخال رقم هاتف صاحب المنيو.');
        return;
      }
      if (adoptPassword.trim() && adoptPassword.trim().length < 8) {
        setAdoptError('كلمة المرور يجب أن تكون 8 خانات على الأقل.');
        return;
      }
    } else {
      if (!selectedAccountId) {
        setAdoptError('يرجى اختيار الحساب الموجود المراد إضافة أو تطبيق المنيو عليه.');
        return;
      }
    }

    setIsAdopting(true);
    try {
      const cleanAdoptSlug = finalizeSlugValue(adoptSlug);
      const res = await promoteDemoMenuApi(adoptTarget.id, {
        adoptionType,
        ...(adoptionType === 'create_new'
          ? {
              phone: adoptPhone.trim(),
              ownerName: adoptOwnerName.trim() || adoptTarget.name,
              password: adoptPassword.trim() || undefined,
              slug: cleanAdoptSlug || undefined,
            }
          : {
              targetAccountId: selectedAccountId,
              attachStrategy,
            }),
        planId: adoptPlanId,
        durationDays: Math.max(1, Number(adoptDurationDays) || 30),
      });

      await syncFromServer();
      await loadDemosRegistry();
      if (newlyCreatedRid === adoptTarget.id) setNewlyCreatedRid(null);

      logActivity(
        session.phone || session.email || 'الإدارة',
        adoptionType === 'create_new'
          ? 'اعتماد منيو تجريبي وإنشاء حساب شريك'
          : 'اعتماد منيو تجريبي وربطه بحساب موجود',
        `${adoptTarget.name} ← ${res.accountName || adoptPhone.trim() || selectedAccountId}`,
        'partner'
      );

      onRefresh();
      const successMsg =
        adoptionType === 'create_new'
          ? `تم اعتماد "${adoptTarget.name}" وإنشاء حساب الشريك بنجاح`
          : attachStrategy === 'replace_existing_menu'
          ? `تم اعتماد وتطبيق "${adoptTarget.name}" على حساب ${res.accountName || 'العميل'} بنجاح`
          : `تم اعتماد "${adoptTarget.name}" وإضافته كمنيو لحساب ${res.accountName || 'العميل'} بنجاح`;
      setAdoptTarget(null);
      showToast(successMsg);
    } catch (err: unknown) {
      setAdoptError(err instanceof Error ? err.message : 'تعذر اعتماد المنيو');
    } finally {
      setIsAdopting(false);
    }
  };

  const handleDeleteDemo = async (rid: string) => {
    setDeletingDemoId(rid);
    try {
      await deleteDemoMenuApi(rid);
      await syncFromServer();
      setDemos((prev) => prev.filter((d) => d.id !== rid));
      setConfirmDeleteId(null);
      if (newlyCreatedRid === rid) setNewlyCreatedRid(null);
      onRefresh();
      showToast('تم حذف المنيو التجريبي نهائياً');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'تعذر حذف المنيو التجريبي');
    } finally {
      setDeletingDemoId(null);
    }
  };

  const handleCleanupExpired = async () => {
    setCleaningExpired(true);
    try {
      const res = await cleanupExpiredDemoMenusApi();
      await syncFromServer();
      await loadDemosRegistry();
      onRefresh();
      showToast(
        res.deletedDemos > 0
          ? `تم حذف ${res.deletedDemos} منيو منتهي الصلاحية`
          : 'لا توجد منيوات منتهية الصلاحية'
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'تعذر تنظيف المنيوات المنتهية');
    } finally {
      setCleaningExpired(false);
    }
  };

  const copyMenuPath = async (menuUrl: string, keyId: string) => {
    const fullUrl = `${originUrl}${menuUrl}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedKey(keyId);
      showToast('تم نسخ رابط المنيو المختصر');
      setTimeout(() => setCopiedKey((cur) => (cur === keyId ? null : cur)), 2000);
    } catch {
      showToast(fullUrl);
    }
  };

  // ===========================================================================
  // PORTALED MODALS (Native .mp-act-* glass theme — adapts to Dark & Light Mode)
  // ===========================================================================

  const adoptionModal =
    adoptTarget && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="mp-act-backdrop"
            onClick={() => {
              if (!isAdopting) setAdoptTarget(null);
            }}
          >
            <div
              className="mp-act-modal-box"
              style={{ width: 'min(660px, 100%)', maxHeight: 'min(90dvh, 780px)' }}
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="mp-act-modal-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: '40px',
                      height: '40px',
                      borderRadius: '11px',
                      background: 'color-mix(in srgb, var(--brand) 16%, transparent)',
                      color: 'var(--brand-ink, var(--brand))',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <CheckCircle2 size={20} />
                  </div>
                  <div className="mp-act-modal-title-wrap">
                    <h3>اعتماد المنيو: {adoptTarget.name}</h3>
                    <div className="mp-act-modal-sub">
                      <span dir="ltr">{adoptTarget.menuUrl}</span>
                      <span>·</span>
                      <span>{adoptTarget.catsCount} قسم</span>
                      <span>·</span>
                      <span>{adoptTarget.itemsCount} صنف</span>
                    </div>
                  </div>
                </div>
                <div className="mp-act-modal-head-btns">
                  <button
                    type="button"
                    className="btn s mp-act-head-close"
                    disabled={isAdopting}
                    onClick={() => setAdoptTarget(null)}
                    aria-label="إغلاق"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <div className="mp-act-modal-body">
                {adoptError && (
                  <div className="mp-act-error" role="alert">
                    <AlertCircle size={15} style={{ flexShrink: 0 }} />
                    <span>{adoptError}</span>
                  </div>
                )}

                <form
                  className="mp-act-subview"
                  autoComplete="off"
                  onSubmit={(e) => void handleAdoptSubmit(e)}
                >
                  {/* Step 1: Choose Create New vs Attach Existing */}
                  <div className="mp-act-tile-grid">
                    <button
                      type="button"
                      className="mp-act-tile-btn"
                      onClick={() => {
                        setAdoptionType('create_new');
                        setAdoptError('');
                      }}
                      style={{
                        alignItems: 'flex-start',
                        borderColor:
                          adoptionType === 'create_new' ? 'var(--brand)' : undefined,
                        background:
                          adoptionType === 'create_new'
                            ? 'color-mix(in srgb, var(--brand) 14%, transparent)'
                            : undefined,
                      }}
                    >
                      <span className="mp-act-tile-btn-ico">
                        <UserPlus size={16} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '13px', color: 'var(--ink)' }}>
                          إنشاء حساب جديد لصاحب المنيو
                        </div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 500,
                            color: 'var(--muted)',
                            marginTop: '3px',
                          }}
                        >
                          تفعيل المنيو وإنشاء حساب جديد برقم هاتف العميل والباقة
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      className="mp-act-tile-btn"
                      onClick={() => {
                        setAdoptionType('attach_existing');
                        setAdoptError('');
                        if (targetAccounts.length === 0 && !accountsLoading) {
                          void loadTargetAccounts();
                        }
                      }}
                      style={{
                        alignItems: 'flex-start',
                        borderColor:
                          adoptionType === 'attach_existing' ? 'var(--brand)' : undefined,
                        background:
                          adoptionType === 'attach_existing'
                            ? 'color-mix(in srgb, var(--brand) 14%, transparent)'
                            : undefined,
                      }}
                    >
                      <span className="mp-act-tile-btn-ico">
                        <UserCheck size={16} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '13px', color: 'var(--ink)' }}>
                          إضافة وتطبيق على حساب موجود مسبقاً
                        </div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 500,
                            color: 'var(--muted)',
                            marginTop: '3px',
                          }}
                        >
                          ربط المنيو بحساب شريك مسجّل (إضافته كمنيو جديد أو استبدال منيوه)
                        </div>
                      </div>
                    </button>
                  </div>

                  {/* Option A: Create New Owner Account */}
                  {adoptionType === 'create_new' && (
                    <div
                      style={{
                        padding: '14px',
                        borderRadius: '14px',
                        border: '1px solid var(--mp-glass-border, var(--line))',
                        background: 'var(--mp-glass-subsurface, var(--soft))',
                      }}
                    >
                      <div className="mp-act-form-grid">
                        <label className="f mp-act-field">
                          <span>اسم صاحب المنيو</span>
                          <input
                            type="text"
                            autoComplete="off"
                            value={adoptOwnerName}
                            onChange={(e) => setAdoptOwnerName(e.target.value)}
                            placeholder={adoptTarget.name}
                          />
                        </label>

                        <label className="f mp-act-field">
                          <span>رقم الهاتف *</span>
                          <input
                            type="tel"
                            dir="ltr"
                            autoComplete="off"
                            value={adoptPhone}
                            onChange={(e) => setAdoptPhone(e.target.value)}
                            placeholder="07xxxxxxxxx"
                            required
                          />
                        </label>

                        <label className="f mp-act-field">
                          <span>كلمة المرور (اختياري)</span>
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={adoptPassword}
                            onChange={(e) => setAdoptPassword(e.target.value)}
                            placeholder="8 خانات فأكثر (أو دخول بالبوت)"
                          />
                        </label>

                        <label className="f mp-act-field">
                          <span>الرابط المختصر (Slug)</span>
                          <input
                            type="text"
                            dir="ltr"
                            autoComplete="off"
                            value={adoptSlug}
                            onChange={(e) => setAdoptSlug(normalizeSlugTyping(e.target.value))}
                            placeholder={adoptTarget.slug}
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  {/* Option B: Attach & Apply to Existing Account */}
                  {adoptionType === 'attach_existing' && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                        padding: '14px',
                        borderRadius: '14px',
                        border: '1px solid var(--mp-glass-border, var(--line))',
                        background: 'var(--mp-glass-subsurface, var(--soft))',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ position: 'relative', flex: 1 }}>
                          <Search
                            size={14}
                            style={{
                              position: 'absolute',
                              right: '11px',
                              top: '50%',
                              transform: 'translateY(-50%)',
                              color: 'var(--muted)',
                              pointerEvents: 'none',
                            }}
                          />
                          <input
                            className="inp"
                            value={accountSearch}
                            onChange={(e) => setAccountSearch(e.target.value)}
                            placeholder="ابحث عن حساب بالاسم أو رقم الهاتف أو اسم المتجر..."
                            style={{ paddingRight: '34px', width: '100%' }}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn s"
                          disabled={accountsLoading}
                          onClick={() => void loadTargetAccounts()}
                          style={{ padding: '8px 10px', flexShrink: 0 }}
                          title="تحديث قائمة الحسابات"
                        >
                          <RefreshCw
                            size={14}
                            style={accountsLoading ? { animation: 'spin 1s linear infinite' } : undefined}
                          />
                        </button>
                      </div>

                      {/* Accounts list */}
                      <div
                        style={{
                          maxHeight: '200px',
                          overflowY: 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          padding: '6px',
                          borderRadius: '12px',
                          border: '1px solid var(--mp-glass-border, var(--line))',
                          background: 'var(--mp-glass-control, var(--surface))',
                        }}
                      >
                        {accountsLoading && targetAccounts.length === 0 ? (
                          <div
                            style={{
                              padding: '20px',
                              textAlign: 'center',
                              color: 'var(--muted)',
                              fontSize: '12.5px',
                            }}
                          >
                            جارٍ تحميل الحسابات...
                          </div>
                        ) : filteredAccounts.length === 0 ? (
                          <div
                            style={{
                              padding: '20px',
                              textAlign: 'center',
                              color: 'var(--muted)',
                              fontSize: '12.5px',
                            }}
                          >
                            لا توجد حسابات مطابقة لبحثك.
                          </div>
                        ) : (
                          filteredAccounts.map((acc) => {
                            const selected = selectedAccountId === acc.id;
                            return (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={() => {
                                  setSelectedAccountId(acc.id);
                                  setAdoptError('');
                                }}
                                style={{
                                  textAlign: 'right',
                                  padding: '9px 12px',
                                  borderRadius: '10px',
                                  cursor: 'pointer',
                                  border: `1.5px solid ${
                                    selected ? 'var(--brand)' : 'transparent'
                                  }`,
                                  background: selected
                                    ? 'color-mix(in srgb, var(--brand) 14%, transparent)'
                                    : 'transparent',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: '10px',
                                }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div
                                    style={{
                                      fontWeight: 800,
                                      fontSize: '13px',
                                      color: 'var(--ink)',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '6px',
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    <span>{acc.name}</span>
                                    {acc.restaurantName && (
                                      <span
                                        style={{
                                          fontSize: '11.5px',
                                          fontWeight: 600,
                                          color: 'var(--muted)',
                                        }}
                                      >
                                        — {acc.restaurantName}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: '11.5px',
                                      color: 'var(--muted)',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '10px',
                                      marginTop: '2px',
                                      flexWrap: 'wrap',
                                    }}
                                  >
                                    {acc.phone && <span dir="ltr">{acc.phone}</span>}
                                    <span>
                                      {acc.menusCount > 0
                                        ? `${acc.menusCount} منيو مرتبط`
                                        : 'حساب بدون منيو حالياً'}
                                    </span>
                                    {acc.planName && <span>{acc.planName}</span>}
                                  </div>
                                </div>
                                {selected && (
                                  <Check
                                    size={16}
                                    style={{ color: 'var(--brand-ink, var(--brand))', flexShrink: 0 }}
                                  />
                                )}
                              </button>
                            );
                          })
                        )}
                      </div>

                      {/* Attach Strategy */}
                      <div className="mp-act-tile-grid">
                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => setAttachStrategy('add_menu')}
                          style={{
                            alignItems: 'flex-start',
                            borderColor:
                              attachStrategy === 'add_menu' ? 'var(--brand)' : undefined,
                            background:
                              attachStrategy === 'add_menu'
                                ? 'color-mix(in srgb, var(--brand) 14%, transparent)'
                                : undefined,
                          }}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <Layers size={15} />
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '12.5px', color: 'var(--ink)' }}>
                              إضافة كمنيو إضافي للحساب
                            </div>
                            <div
                              style={{
                                fontSize: '11px',
                                fontWeight: 500,
                                color: 'var(--muted)',
                                marginTop: '2px',
                              }}
                            >
                              يحتفظ العميل بمنيوه الحالي ويتمكن من التبديل بين المنيوات
                            </div>
                          </div>
                        </button>

                        <button
                          type="button"
                          className="mp-act-tile-btn"
                          onClick={() => setAttachStrategy('replace_existing_menu')}
                          style={{
                            alignItems: 'flex-start',
                            borderColor:
                              attachStrategy === 'replace_existing_menu'
                                ? 'var(--brand)'
                                : undefined,
                            background:
                              attachStrategy === 'replace_existing_menu'
                                ? 'color-mix(in srgb, var(--brand) 14%, transparent)'
                                : undefined,
                          }}
                        >
                          <span className="mp-act-tile-btn-ico">
                            <Replace size={15} />
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '12.5px', color: 'var(--ink)' }}>
                              تطبيق على منيو الحساب الحالي
                            </div>
                            <div
                              style={{
                                fontSize: '11px',
                                fontWeight: 500,
                                color: 'var(--muted)',
                                marginTop: '2px',
                              }}
                            >
                              {selectedExistingAccount && !selectedExistingAccount.rid
                                ? 'سيُعيَّن هذا المنيو كالمنيو الأساسي للحساب'
                                : 'يستبدل أقسام وأصناف وهوية المنيو الحالي بهذا المنيو'}
                            </div>
                          </div>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Plan & Duration */}
                  <div className="mp-act-form-grid">
                    <div className="f mp-act-field">
                      <span>الباقة</span>
                      <AppSelect
                        value={adoptPlanId}
                        onChange={setAdoptPlanId}
                        options={planOptions}
                      />
                    </div>
                    <div className="f mp-act-field">
                      <span>مدة الاشتراك</span>
                      <AppSelect
                        value={adoptDurationDays}
                        onChange={setAdoptDurationDays}
                        options={PARTNER_DURATION_PRESETS}
                      />
                    </div>
                  </div>

                  {/* Footer Buttons */}
                  <div className="mp-act-footer">
                    <button
                      type="button"
                      className="btn s mp-act-submit"
                      disabled={isAdopting}
                      onClick={() => setAdoptTarget(null)}
                    >
                      إلغاء
                    </button>
                    <button type="submit" className="btn p mp-act-submit" disabled={isAdopting}>
                      {isAdopting ? (
                        <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                      ) : (
                        <CheckCircle2 size={15} />
                      )}
                      <span>{isAdopting ? 'جارٍ الاعتماد...' : 'تأكيد واعتماد المنيو'}</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  const customSlugModal =
    slugTarget && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="mp-act-backdrop"
            onClick={() => {
              if (!savingSlug) setSlugTarget(null);
            }}
          >
            <div
              className="mp-act-modal-box"
              style={{ width: 'min(520px, 100%)' }}
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="mp-act-modal-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '10px',
                      background: 'color-mix(in srgb, var(--brand) 15%, transparent)',
                      color: 'var(--brand-ink, var(--brand))',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Link2 size={18} />
                  </div>
                  <div className="mp-act-modal-title-wrap">
                    <h3>تعديل الرابط المختصر للمنيو</h3>
                    <div className="mp-act-modal-sub">
                      <span>{slugTarget.name}</span>
                    </div>
                  </div>
                </div>
                <div className="mp-act-modal-head-btns">
                  <button
                    type="button"
                    className="btn s mp-act-head-close"
                    disabled={savingSlug}
                    onClick={() => setSlugTarget(null)}
                    aria-label="إغلاق"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <div className="mp-act-modal-body">
                {slugError && (
                  <div className="mp-act-error" role="alert">
                    <AlertCircle size={15} style={{ flexShrink: 0 }} />
                    <span>{slugError}</span>
                  </div>
                )}

                <form
                  className="mp-act-subview"
                  autoComplete="off"
                  onSubmit={(e) => void handleSaveCustomSlug(e)}
                >
                  <label className="f mp-act-field is-full">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                      }}
                    >
                      <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--muted)' }}>
                        اكتب الرابط المختصر يدوياً (أحرف إنجليزية وأرقام وشرطة -)
                      </span>
                      <button
                        type="button"
                        className="btn s"
                        style={{ padding: '4px 9px', fontSize: '11.5px', minHeight: '28px' }}
                        onClick={() => setSlugInput(generateRandomShortSlug())}
                      >
                        <Wand2 size={12} />
                        <span>اقتراح عشوائي</span>
                      </button>
                    </div>
                    <div
                      dir="ltr"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        borderRadius: '12px',
                        border: '1px solid var(--mp-glass-border, var(--line))',
                        background: 'var(--mp-glass-subsurface, var(--soft))',
                        overflow: 'hidden',
                      }}
                    >
                      <span
                        style={{
                          padding: '0 12px',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          color: 'var(--muted)',
                          borderRight: '1px solid var(--mp-glass-border, var(--line))',
                          whiteSpace: 'nowrap',
                          userSelect: 'none',
                        }}
                      >
                        {originHost}/
                      </span>
                      <input
                        type="text"
                        autoFocus
                        dir="ltr"
                        value={slugInput}
                        onChange={(e) => {
                          setSlugInput(normalizeSlugTyping(e.target.value));
                          setSlugError('');
                        }}
                        placeholder="my-menu-name"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          border: 'none',
                          background: 'transparent',
                          padding: '10px 12px',
                          color: 'var(--ink)',
                          fontSize: '13.5px',
                          fontWeight: 700,
                          outline: 'none',
                        }}
                      />
                    </div>
                  </label>

                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: '1px solid var(--mp-glass-border, var(--line))',
                      background: 'var(--mp-glass-subsurface, var(--soft))',
                      fontSize: '12px',
                      color: 'var(--muted)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span>الرابط النهائي الكامل:</span>
                    <strong dir="ltr" style={{ color: 'var(--brand-ink, var(--brand))' }}>
                      {originUrl}/{finalizeSlugValue(slugInput) || slugTarget.slug}
                    </strong>
                  </div>

                  <div className="mp-act-footer">
                    <button
                      type="button"
                      className="btn s mp-act-submit"
                      disabled={savingSlug}
                      onClick={() => setSlugTarget(null)}
                    >
                      إلغاء
                    </button>
                    <button type="submit" className="btn p mp-act-submit" disabled={savingSlug}>
                      {savingSlug ? (
                        <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                      ) : (
                        <Check size={15} />
                      )}
                      <span>{savingSlug ? 'جارٍ الحفظ...' : 'حفظ الرابط وتحديث QR'}</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  const qrModal =
    qrTarget && typeof document !== 'undefined'
      ? createPortal(
          <div className="mp-act-backdrop" onClick={() => setQrTarget(null)}>
            <div
              className="mp-act-modal-box"
              style={{ width: 'min(520px, 100%)', maxHeight: 'min(92dvh, 780px)' }}
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              role="dialog"
              aria-modal="true"
            >
              <div className="mp-act-modal-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '10px',
                      background: 'color-mix(in srgb, var(--brand) 15%, transparent)',
                      color: 'var(--brand-ink, var(--brand))',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <QrCode size={18} />
                  </div>
                  <div className="mp-act-modal-title-wrap">
                    <h3>رمز QR: {qrTarget.name}</h3>
                    <div className="mp-act-modal-sub">
                      <span dir="ltr">{originUrl}{qrTarget.menuUrl}</span>
                    </div>
                  </div>
                </div>
                <div className="mp-act-modal-head-btns">
                  <button
                    type="button"
                    className="btn s mp-act-head-close"
                    onClick={() => setQrTarget(null)}
                    aria-label="إغلاق"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>

              <div className="mp-act-modal-body">
                {/* Quick QR card theme selector */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    flexWrap: 'wrap',
                    marginBottom: '14px',
                  }}
                >
                  {QR_QUICK_THEMES.map((th) => {
                    const active = qrBgPreset === th.id;
                    return (
                      <button
                        key={th.id}
                        type="button"
                        className={`mp-act-preset-btn${active ? ' is-active' : ''}`}
                        style={{ padding: '0 12px', height: '30px' }}
                        onClick={() => setQrBgPreset(th.id)}
                      >
                        {th.label}
                      </button>
                    );
                  })}
                </div>

                <div style={{ width: '100%', maxWidth: '400px', margin: '0 auto' }}>
                  <QRCodeView
                    url={`${originUrl}${qrTarget.menuUrl}`}
                    restaurantName={qrTarget.name}
                    logoUrl={qrTarget.logo || undefined}
                    showLogo={Boolean(qrTarget.logo)}
                    centerMode={qrTarget.logo ? 'logo' : 'utensils'}
                    bgPreset={qrBgPreset}
                    showUrlFooter={true}
                    size={210}
                    onCopied={() => showToast('تم نسخ رابط المنيو')}
                  />
                </div>

                <div className="mp-act-footer is-split" style={{ marginTop: '14px' }}>
                  <button
                    type="button"
                    className="btn s mp-act-submit"
                    onClick={() => {
                      const t = qrTarget;
                      setQrTarget(null);
                      openSlugModal(t);
                    }}
                  >
                    <Link2 size={14} />
                    <span>تعديل الرابط المختصر</span>
                  </button>
                  <button
                    type="button"
                    className="btn p mp-act-submit"
                    onClick={() => setQrTarget(null)}
                  >
                    تم
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }} onPaste={handlePasteImages}>
      {/* 1. Upload Button / Dropzone Card */}
      <div className="mp-framed-wrap">
        <div className="mp-framed-title">
          <Sparkles size={15} style={{ color: 'var(--brand-ink, #34D399)' }} />
          <span>{pageTitle || 'إضافة منيو جديد'}</span>
        </div>
        <div className="mp-framed-box" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleFilesSelected(e.target.files);
              }
              e.target.value = '';
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer?.files?.length) {
                void handleFilesSelected(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            style={{
              border: `2px dashed ${
                isDragging ? 'var(--brand)' : 'var(--mp-glass-border, var(--line))'
              }`,
              background: isDragging
                ? 'color-mix(in srgb, var(--brand) 10%, transparent)'
                : 'var(--mp-glass-subsurface, var(--soft))',
              borderRadius: '14px',
              padding: '30px 18px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 0.2s ease',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <div
              style={{
                width: '54px',
                height: '54px',
                borderRadius: '14px',
                background: 'color-mix(in srgb, var(--brand) 15%, transparent)',
                color: 'var(--brand-ink, var(--brand))',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <UploadCloud size={28} />
            </div>
            <div className="btn p" style={{ pointerEvents: 'none', fontSize: '14px' }}>
              <UploadCloud size={16} />
              <span>رفع صور المنيو (صورة أو عدة صور)</span>
            </div>
            <div style={{ fontSize: '12.5px', color: 'var(--muted)', maxWidth: '560px' }}>
              اسحب الصور أو انقر للاختيار أو الصق بـ Ctrl+V (حتى {MAX_IMAGES} صورة). سيُحلَّل المنيو تلقائياً
              مع عرض صورة افتراضية متوافقة مع الوضع الليلي والنهاري لأي صنف بدون صورة وتوليد رابط مختصر ورمز QR على رقم دعم المنصة (
              <span dir="ltr">{platformSupportPhone}</span>).
            </div>
          </div>

          {/* Optional Manual Short Link Before Upload */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              flexWrap: 'wrap',
              padding: '10px 12px',
              borderRadius: '12px',
              border: '1px solid var(--mp-glass-border, var(--line))',
              background: 'var(--mp-glass-subsurface, var(--soft))',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px' }}>
              <Link2 size={15} style={{ color: 'var(--brand-ink, var(--brand))', flexShrink: 0 }} />
              <span style={{ fontWeight: 700, color: 'var(--ink)' }}>
                رابط مختصر مخصص (اختياري):
              </span>
              <span style={{ color: 'var(--muted)', fontSize: '12px' }}>
                اتركه فارغاً للتوليد التلقائي أو اكتبه بيدك قبل الرفع
              </span>
            </div>

            <div
              dir="ltr"
              style={{
                display: 'flex',
                alignItems: 'center',
                flex: '1 1 240px',
                maxWidth: '380px',
                borderRadius: '10px',
                border: '1px solid var(--mp-glass-border, var(--line))',
                background: 'var(--mp-glass-control, var(--surface))',
                overflow: 'hidden',
              }}
            >
              <span
                style={{
                  padding: '0 10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: 'var(--muted)',
                  borderRight: '1px solid var(--mp-glass-border, var(--line))',
                  whiteSpace: 'nowrap',
                }}
              >
                /
              </span>
              <input
                type="text"
                dir="ltr"
                value={customUploadSlug}
                onChange={(e) => setCustomUploadSlug(normalizeSlugTyping(e.target.value))}
                placeholder="مثال: my-burger"
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 'none',
                  background: 'transparent',
                  padding: '7px 10px',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  color: 'var(--ink)',
                  outline: 'none',
                }}
              />
              {customUploadSlug && (
                <button
                  type="button"
                  onClick={() => setCustomUploadSlug('')}
                  title="مسح"
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--muted)',
                    padding: '0 8px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Demo Menus Registry */}
      <div className="mp-framed-wrap">
        <div className="mp-framed-title">
          <History size={15} style={{ color: 'var(--brand-ink, #34D399)' }} />
          <span>سجل المنيوات التجريبية ({demos.length})</span>
        </div>
        <div className="mp-framed-box" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {(demos.length > 0 || pendingJobs.length > 0) && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              {demos.length > 3 ? (
                <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: '340px' }}>
                  <Search
                    size={14}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    className="inp"
                    value={demoSearch}
                    onChange={(e) => setDemoSearch(e.target.value)}
                    placeholder="بحث باسم المنيو أو الرابط..."
                    style={{ paddingRight: '32px' }}
                  />
                </div>
              ) : (
                <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
                  لكل منيو رمز <strong>QR جاهز</strong> ورابط مختصر قابل للتعديل يدوياً، أو اضغط{' '}
                  <strong>اعتماد المنيو</strong> لتحويله لحساب فعلي.
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                {expiredDemosCount > 0 && (
                  <button
                    type="button"
                    className="btn s"
                    disabled={cleaningExpired}
                    onClick={() => void handleCleanupExpired()}
                    style={{ color: '#f59e0b' }}
                  >
                    <Trash2 size={14} />
                    <span>حذف المنتهية ({expiredDemosCount})</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn s"
                  disabled={demosLoading}
                  onClick={() => void loadDemosRegistry()}
                >
                  <RefreshCw
                    size={14}
                    style={demosLoading ? { animation: 'spin 1s linear infinite' } : undefined}
                  />
                  <span>تحديث</span>
                </button>
              </div>
            </div>
          )}

          {/* Pending Jobs Queue at the VERY TOP */}
          {pendingJobs.map((job) => (
            <div
              key={job.tempId}
              style={{
                border: `1px solid ${job.error ? 'rgba(239, 68, 68, 0.45)' : 'var(--brand)'}`,
                background: job.error
                  ? 'rgba(239, 68, 68, 0.08)'
                  : 'color-mix(in srgb, var(--brand) 9%, var(--mp-glass-subsurface, var(--soft)))',
                borderRadius: '14px',
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 260px' }}>
                <div
                  style={{
                    width: '48px',
                    height: '48px',
                    borderRadius: '10px',
                    overflow: 'hidden',
                    border: '1px solid var(--mp-glass-border, var(--line))',
                    background: 'var(--mp-glass-control, var(--surface))',
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {job.previewUrl ? (
                    <img
                      src={job.previewUrl}
                      alt="قيد الإنشاء"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <Store size={20} style={{ color: 'var(--muted)' }} />
                  )}
                </div>

                <div style={{ flex: 1, minWidth: '180px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      marginBottom: '6px',
                    }}
                  >
                    {job.error ? (
                      <AlertCircle size={16} style={{ color: '#ef4444', flexShrink: 0 }} />
                    ) : (
                      <Loader2
                        size={16}
                        style={{
                          color: 'var(--brand-ink, var(--brand))',
                          animation: 'spin 1s linear infinite',
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <span style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--ink)' }}>
                      منيو جديد ({job.imageCount} {job.imageCount === 1 ? 'صورة' : 'صور'})
                    </span>
                  </div>

                  {!job.error ? (
                    <>
                      <div
                        style={{
                          height: '6px',
                          borderRadius: '999px',
                          background: 'var(--mp-glass-border, var(--soft))',
                          overflow: 'hidden',
                          marginBottom: '5px',
                        }}
                      >
                        <div
                          style={{
                            width: `${job.progressPct}%`,
                            height: '100%',
                            background: 'var(--brand)',
                            transition: 'width 0.35s ease',
                          }}
                        />
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--muted)' }}>{job.statusText}</div>
                    </>
                  ) : (
                    <div style={{ fontSize: '12.5px', color: '#ef4444' }}>{job.error}</div>
                  )}
                </div>
              </div>

              {job.error ? (
                <button
                  type="button"
                  className="btn s"
                  onClick={() => dismissJob(job.tempId)}
                  style={{ padding: '6px 12px', fontSize: '12px' }}
                >
                  إغلاق
                </button>
              ) : (
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: 700,
                    color: 'var(--brand-ink, var(--brand))',
                    padding: '6px 12px',
                    borderRadius: '8px',
                    background: 'color-mix(in srgb, var(--brand) 14%, transparent)',
                  }}
                >
                  جارٍ الإنشاء... {job.progressPct}%
                </div>
              )}
            </div>
          ))}

          {/* Empty state */}
          {!demosLoading && pendingJobs.length === 0 && filteredDemos.length === 0 && (
            <div
              style={{
                padding: '24px 16px',
                textAlign: 'center',
                borderRadius: '14px',
                border: '1px dashed var(--mp-glass-border, var(--line))',
                background: 'var(--mp-glass-subsurface, var(--soft))',
                color: 'var(--muted)',
                fontSize: '13px',
              }}
            >
              {demos.length === 0
                ? 'لا توجد منيوات مضافة حتى الآن. ارفع صور المنيو أعلاه وسيتم إضافتها هنا تلقائياً مع رمز QR ورابط مختصر.'
                : 'لا توجد نتائج مطابقة للبحث.'}
            </div>
          )}

          {/* Completed Demo Menus List */}
          {filteredDemos.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {filteredDemos.map((d) => {
                const isNew = newlyCreatedRid === d.id;
                const isOpening = openingDashboardRid === d.id;
                const fullMenuUrl = `${originUrl}${d.menuUrl}`;
                return (
                  <div
                    key={d.id}
                    style={{
                      border: `1px solid ${
                        isNew
                          ? 'var(--brand)'
                          : d.isExpired
                          ? 'rgba(245, 158, 11, 0.45)'
                          : 'var(--mp-glass-border, var(--line))'
                      }`,
                      background: isNew
                        ? 'color-mix(in srgb, var(--brand) 8%, var(--mp-glass-subsurface, var(--soft)))'
                        : 'var(--mp-glass-subsurface, var(--soft))',
                      borderRadius: '14px',
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                      {/* Auto-generated QR Code right in the registry */}
                      <MiniQrThumb
                        url={fullMenuUrl}
                        size={50}
                        onClick={() => setQrTarget(d)}
                        title={`عرض وتحميل QR لمنيو ${d.name}`}
                      />

                      {/* Logo Thumbnail */}
                      <div
                        style={{
                          width: '48px',
                          height: '48px',
                          borderRadius: '10px',
                          overflow: 'hidden',
                          border: '1px solid var(--mp-glass-border, var(--line))',
                          background: 'var(--mp-glass-control, var(--surface))',
                          flexShrink: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {d.logo ? (
                          <img
                            src={d.logo}
                            alt={d.name}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                          />
                        ) : (
                          <Store size={20} style={{ color: 'var(--muted)' }} />
                        )}
                      </div>

                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <span style={{ fontWeight: 800, fontSize: '14px', color: 'var(--ink)' }}>
                            {d.name}
                          </span>
                          {isNew && (
                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: '6px',
                                background: 'color-mix(in srgb, var(--brand) 16%, transparent)',
                                color: 'var(--brand-ink, var(--brand))',
                              }}
                            >
                              جديد
                            </span>
                          )}
                          {d.isExpired && (
                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: '6px',
                                background: 'rgba(245, 158, 11, 0.15)',
                                color: '#f59e0b',
                              }}
                            >
                              منتهي
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: '10px',
                            fontSize: '12px',
                            color: 'var(--muted)',
                            marginTop: '4px',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => openSlugModal(d)}
                            title="تعديل الرابط المختصر يدوياً"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '2px 8px',
                              borderRadius: '7px',
                              border: '1px solid var(--mp-glass-border, var(--line))',
                              background: 'var(--mp-glass-control, var(--surface))',
                              color: 'var(--brand-ink, var(--brand))',
                              fontSize: '11.5px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            <Link2 size={11} />
                            <span dir="ltr">{d.menuUrl}</span>
                            <Pencil size={10} style={{ opacity: 0.75 }} />
                          </button>

                          <span>
                            {d.catsCount} قسم · {d.itemsCount} صنف
                          </span>
                          <span
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                          >
                            <Phone size={11} />
                            <span dir="ltr">{d.phone}</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn p"
                        style={{ padding: '7px 14px', fontSize: '12.5px' }}
                        onClick={() => openAdoptModal(d)}
                      >
                        <CheckCircle2 size={14} />
                        <span>اعتماد المنيو</span>
                      </button>

                      <button
                        type="button"
                        className="btn s"
                        disabled={Boolean(openingDashboardRid)}
                        style={{ padding: '7px 12px', fontSize: '12.5px' }}
                        onClick={() => void openDemoFullDashboard(d.id)}
                        title="فتح لوحة التحكم الكاملة لهذا المنيو"
                      >
                        {isOpening ? (
                          <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} />
                        ) : (
                          <Pencil size={13} />
                        )}
                        <span>{isOpening ? 'جارٍ الدخول...' : 'تعديل'}</span>
                      </button>

                      <button
                        type="button"
                        className="btn s"
                        style={{ padding: '6px 10px', fontSize: '12px' }}
                        onClick={() => setQrTarget(d)}
                        title="عرض وتحميل رمز QR الخاص بالمنيو"
                      >
                        <QrCode size={13} />
                        <span>QR</span>
                      </button>

                      <button
                        type="button"
                        className="btn s"
                        style={{ padding: '6px 10px', fontSize: '12px' }}
                        onClick={() => openSlugModal(d)}
                        title="تعديل الرابط المختصر يدوياً"
                      >
                        <Link2 size={13} />
                        <span>تعديل الرابط</span>
                      </button>

                      <button
                        type="button"
                        className="btn s"
                        style={{ padding: '6px 10px', fontSize: '12px' }}
                        onClick={() => onNavigate(d.menuUrl)}
                      >
                        <ExternalLink size={13} />
                        <span>معاينة</span>
                      </button>

                      <button
                        type="button"
                        className="btn s"
                        style={{ padding: '6px 10px', fontSize: '12px' }}
                        onClick={() => void copyMenuPath(d.menuUrl, `demo_${d.id}`)}
                      >
                        {copiedKey === `demo_${d.id}` ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedKey === `demo_${d.id}` ? 'تم' : 'نسخ'}</span>
                      </button>

                      {confirmDeleteId === d.id ? (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <button
                            type="button"
                            className="btn s"
                            disabled={deletingDemoId === d.id}
                            onClick={() => void handleDeleteDemo(d.id)}
                            style={{
                              padding: '6px 10px',
                              fontSize: '12px',
                              background: 'rgba(239, 68, 68, 0.14)',
                              borderColor: 'rgba(239, 68, 68, 0.45)',
                              color: '#ef4444',
                            }}
                          >
                            {deletingDemoId === d.id ? 'جارٍ الحذف...' : 'تأكيد الحذف'}
                          </button>
                          <button
                            type="button"
                            className="btn s"
                            style={{ padding: '6px 8px', fontSize: '12px' }}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            إلغاء
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="btn s"
                          style={{ padding: '6px 10px', fontSize: '12px', color: '#ef4444' }}
                          onClick={() => setConfirmDeleteId(d.id)}
                        >
                          <Trash2 size={13} />
                          <span>حذف</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {adoptionModal}
      {customSlugModal}
      {qrModal}
    </div>
  );
};
