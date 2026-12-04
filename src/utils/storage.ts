/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ActivityLog,
  AdminNote,
  Category,
  FontTypographyConfig,
  HomeSettings,
  MenuItem,
  MenuLayout,
  MenuThemeShape,
  PricingPlan,
  Restaurant,
  RestaurantHours,
  Session,
  SiteSettings,
  StaffPermissions,
  ThemeSettings,
} from '../types';
import { DEFAULT_PLANS_V2 } from './plans';
import {
  ensureRestaurantDefaults,
  generateRandomMenuCode,
  isReservedSlug,
  isValidSixCharCode,
  sanitizeSlug,
} from './businessDefaults';
import { isDashboardPath, parsePathRoute } from './router';
import { DEFAULT_MOTION_CONFIG, syncDashboardMotionFromSite } from './dashboardMotion';

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Calculates remaining days and generates an Arabic description
 */
export function getExpiryDetails(eDate?: string): { days: number; text: string; isExp: boolean } {
  if (!eDate) {
    return {
      days: 0,
      text: 'غير محدد',
      isExp: false,
    };
  }
  const target = new Date(eDate).getTime();
  const now = new Date(today()).getTime();
  const diffDays = Math.round((target - now) / 86400000);
  if (diffDays < 0) {
    const absDays = Math.abs(diffDays);
    return {
      days: diffDays,
      text: `منتهي منذ ${absDays} يوم (${eDate})`,
      isExp: true,
    };
  }
  if (diffDays === 0) {
    return {
      days: 0,
      text: `ينتهي اليوم (${eDate})`,
      isExp: false,
    };
  }
  if (diffDays > 30) {
    const months = Math.floor(diffDays / 30);
    const remDays = diffDays % 30;
    const mText = months === 1 ? 'شهر' : months === 2 ? 'شهرين' : `${months} أشهر`;
    const dText = remDays > 0 ? ` و ${remDays} يوم` : '';
    return { days: diffDays, text: `باقي ${mText}${dText} (${eDate})`, isExp: false };
  }
  return {
    days: diffDays,
    text: `باقي ${diffDays} يوماً (${eDate})`,
    isExp: false,
  };
}

/**
 * Cleans and formats phone numbers, converting standard Iraqi numbers
 * (e.g. 0770..., 0780..., 0750...) to international WhatsApp format (9647...).
 */
export function waNum(p: string): string {
  let clean = String(p || '').replace(/\D/g, '');
  if (clean.startsWith('00')) {
    clean = clean.slice(2);
  } else if (clean.startsWith('0')) {
    clean = '964' + clean.slice(1);
  } else if (
    !clean.startsWith('964') &&
    (clean.startsWith('77') || clean.startsWith('78') || clean.startsWith('75') || clean.startsWith('79'))
  ) {
    clean = '964' + clean;
  }
  return clean;
}

export function waLink(p: string, t?: string): string {
  return `https://wa.me/${waNum(p)}${t ? `?text=${encodeURIComponent(t)}` : ''}`;
}

export function sanitizeSafeHref(
  raw?: string | null,
  options?: { allowRelative?: boolean }
): string {
  const val = String(raw ?? '').trim();
  if (!val) return '';
  if (options?.allowRelative && val.startsWith('/') && !val.startsWith('//')) {
    return val;
  }
  const withProto = /^https?:\/\//i.test(val)
    ? val
    : /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:[/:?#]|$)/i.test(val)
    ? `https://${val}`
    : '';
  if (!withProto) return '';
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function sanitizeTelNumber(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/[^0-9+*#-]/g, '');
}

export function formatNumber(n: number | string): string {
  return Number(n || 0).toLocaleString('en-US');
}

export function parseMinutes(s?: string): number {
  const parts = String(s || '0:0').split(':');
  return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
}

export function isOpen(h?: RestaurantHours, now = new Date()): boolean {
  if (!h || h.m !== 'c') return true;
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const from = parseMinutes(h.f || '09:00');
  const to = parseMinutes(h.t || '23:00');
  return from <= to
    ? currentMinutes >= from && currentMinutes < to
    : currentMinutes >= from || currentMinutes < to;
}

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export function isRestaurantOpenNow(rest?: Restaurant, now = new Date()): boolean {
  if (!rest) return true;
  if (rest.h?.m === '24') return true;
  if (rest.weeklyHours && Object.keys(rest.weeklyHours).length > 0) {
    const todayKey = DAY_KEYS[now.getDay()];
    const dayCfg = rest.weeklyHours[todayKey];
    if (dayCfg) {
      if (!dayCfg.open) return false;
      const cur = now.getHours() * 60 + now.getMinutes();
      const from = parseMinutes(dayCfg.from || '09:00');
      const toStr = dayCfg.to || '23:59';
      const to = parseMinutes(toStr);
      const isEndOfDay = toStr === '23:59';
      return from <= to
        ? cur >= from && (isEndOfDay ? cur <= to : cur < to)
        : cur >= from || (isEndOfDay ? cur <= to : cur < to);
    }
  }
  return isOpen(rest.h, now);
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
}

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_SET = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const ALLOWED_IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)$/i;

export async function isValidUploadImageFile(file: File | null | undefined): Promise<boolean> {
  if (!file || file.size <= 0 || file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return false;
  }
  const mime = String(file.type || '').trim().toLowerCase();
  if (mime) {
    if (!ALLOWED_IMAGE_MIME_SET.has(mime)) {
      return false;
    }
  } else if (!ALLOWED_IMAGE_EXT_RE.test(String(file.name || '').trim())) {
    return false;
  }
  try {
    const headerBuf = await file.slice(0, 12).arrayBuffer();
    const bytes = new Uint8Array(headerBuf);
    if (bytes.length < 12) return false;
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return true;
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return true;
    }
    // WebP: RIFF....WEBP
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return true;
    }
    // GIF: GIF87a or GIF89a
    if (
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function compressImage(
  file: File,
  variant: 'logo' | 'banner' | 'item' = 'item'
): Promise<string> {
  const valid = await isValidUploadImageFile(file);
  if (!valid) {
    throw new Error('invalid_image');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = variant === 'logo' ? 280 : variant === 'banner' ? 1000 : 640;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('canvas_unavailable'));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.76));
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function uploadCompressedImageToUrl(
  file: File,
  variant: 'logo' | 'banner' | 'item' = 'item'
): Promise<string> {
  const compressedDataUrl = await compressImage(file, variant);
  if (typeof fetch === 'undefined') {
    return compressedDataUrl;
  }
  try {
    const res = await fetch('/api/media/upload', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify({
        fileName: file.name || `${variant}.jpg`,
        dataBase64: compressedDataUrl,
      }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as { ok?: boolean; url?: string } | null;
      if (data?.ok && data.url) {
        return data.url;
      }
    } else if (res.status === 400 || res.status === 413 || res.status === 415) {
      throw new Error('rejected_image');
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'rejected_image') {
      throw err;
    }
    // fallback safely to compressed inline data URL when unauthenticated or offline
  }
  return compressedDataUrl;
}

export interface SuggestedImageItem {
  id: string;
  thumb: string;
  url: string;
  title: string;
  source?: string;
}

export async function searchSuggestedImages(
  query: string,
  limit = 16,
  offset = 0,
  seed = 0,
  excludeUrls: string[] = []
): Promise<SuggestedImageItem[]> {
  const clean = query.trim();
  if (!clean) return [];
  try {
    const params = new URLSearchParams({
      q: clean,
      limit: String(limit),
      offset: String(offset),
      seed: String(seed),
    });
    if (excludeUrls.length > 0) {
      params.set('exclude', excludeUrls.slice(0, 40).join(','));
    }
    const res = await fetch(`/api/search-images?${params.toString()}`, { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { images?: SuggestedImageItem[] };
    return Array.isArray(data.images) ? data.images : [];
  } catch {
    return [];
  }
}

export function isDarkHex(hex: string): boolean {
  const clean = String(hex || '#000000').replace('#', '');
  const num = parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) < 140;
}

/**
 * Default Theme: Clean Calm Light (النهار النقي الهادئ)
 */
export const DEFAULT_THEME: ThemeSettings = {
  c1: '#0F766E', // Restrained Teal primary CTA & accent
  c2: '#FFFFFF', // Crisp surface
  c3: '#059669', // Clean Emerald accent
  bg: '#F8FAFC', // Soft Slate White canvas
  mode: 'light',
  c4: '#F1F5F9', // Soft subtle surface tint
  c5: '#0F766E',
  font: 'zain',
  preset: 'clean_light',
};

const SYSTEM_FALLBACK_STACK = 'system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
export const ZAIN_FONT_STACK = `"Zain", ${SYSTEM_FALLBACK_STACK}`;

export const DEFAULT_TYPOGRAPHY: Required<FontTypographyConfig> = {
  fontKey: 'zain',
  headingScale: 100,
  bodySize: 16,
  descSize: 14,
  headingWeight: 800,
  subHeadingWeight: 700,
  bodyWeight: 400,
  descWeight: 300,
  headingLineHeight: 1.24,
  bodyLineHeight: 1.65,
  letterSpacing: 0,
};

function syncZainFontOverrideStyle(fontStack: string): void {
  if (typeof document === 'undefined') return;
  const legacyCustomStyle = document.getElementById('menuplus-custom-fonts-style');
  if (legacyCustomStyle) {
    legacyCustomStyle.remove();
  }
  const overrideStyleId = 'menuplus-platform-font-override';
  let overrideEl = document.getElementById(overrideStyleId) as HTMLStyleElement | null;
  document.documentElement.setAttribute('data-platform-custom-font', '1');
  if (!overrideEl) {
    overrideEl = document.createElement('style');
    overrideEl.id = overrideStyleId;
    document.head.appendChild(overrideEl);
  }
  overrideEl.textContent = `
:root[data-platform-custom-font="1"],
:root[data-platform-custom-font="1"] body,
:root[data-platform-custom-font="1"] .shell,
:root[data-platform-custom-font="1"] .admin-shell,
:root[data-platform-custom-font="1"] .mp-bg-store-root,
:root[data-platform-custom-font="1"] .pm-page,
:root[data-platform-custom-font="1"] .pm-page[data-shape] {
  --font: ${fontStack} !important;
  --font-body: ${fontStack} !important;
  --font-heading: ${fontStack} !important;
  --font-sans: ${fontStack} !important;
  --default-font-family: ${fontStack} !important;
  font-family: ${fontStack} !important;
}
:root[data-platform-custom-font="1"] body,
:root[data-platform-custom-font="1"] body *:not(code):not(pre):not(kbd),
:root[data-platform-custom-font="1"] button,
:root[data-platform-custom-font="1"] input,
:root[data-platform-custom-font="1"] textarea,
:root[data-platform-custom-font="1"] select,
:root[data-platform-custom-font="1"] h1,
:root[data-platform-custom-font="1"] h2,
:root[data-platform-custom-font="1"] h3,
:root[data-platform-custom-font="1"] h4,
:root[data-platform-custom-font="1"] h5,
:root[data-platform-custom-font="1"] h6 {
  font-family: ${fontStack} !important;
}
`;
}

export function applyPlatformTypography(t?: ThemeSettings): void {
  if (typeof document === 'undefined') return;
  const theme = t || getTheme();
  const root = document.documentElement.style;
  const typo: FontTypographyConfig = {
    ...DEFAULT_TYPOGRAPHY,
    ...(theme.typography || {}),
  };

  syncZainFontOverrideStyle(ZAIN_FONT_STACK);

  if ('fonts' in document && typeof document.fonts?.load === 'function') {
    for (const w of [300, 400, 700, 800, 900]) {
      void document.fonts.load(`${w} 16px "Zain"`).catch(() => {});
    }
  }

  const headingScalePct = Math.min(140, Math.max(75, Number(typo.headingScale) || 100));
  const bodySizePx = Math.min(22, Math.max(13, Number(typo.bodySize) || 16));
  const descSizePx = Math.min(20, Math.max(12, Number(typo.descSize) || 14));
  const headingWeight = Math.min(900, Math.max(700, Number(typo.headingWeight) || 800));
  const subHeadingWeight = Math.min(900, Math.max(700, Number(typo.subHeadingWeight) || 700));
  const bodyWeight = Math.min(700, Math.max(300, Number(typo.bodyWeight) || 400));
  const descWeight = Math.min(700, Math.max(200, Number(typo.descWeight) || 300));
  const headingLh = Math.min(1.6, Math.max(1.05, Number(typo.headingLineHeight) || 1.24));
  const bodyLh = Math.min(2.1, Math.max(1.3, Number(typo.bodyLineHeight) || 1.65));
  const trackingEm = Math.min(0.06, Math.max(-0.04, Number(typo.letterSpacing) || 0));

  root.setProperty('--font', ZAIN_FONT_STACK);
  root.setProperty('--font-body', ZAIN_FONT_STACK);
  root.setProperty('--font-heading', ZAIN_FONT_STACK);
  root.setProperty('--font-sans', ZAIN_FONT_STACK);
  root.setProperty('--default-font-family', ZAIN_FONT_STACK);
  root.setProperty('--font-serif', ZAIN_FONT_STACK);
  root.setProperty('--font-scale', (headingScalePct / 100).toFixed(3));
  root.setProperty('--font-desc-scale', (descSizePx / 14).toFixed(3));
  root.setProperty('--font-body-size', `${bodySizePx}px`);
  root.setProperty('--font-desc-size', `${descSizePx}px`);
  root.setProperty('--font-heading-weight', String(headingWeight));
  root.setProperty('--font-subheading-weight', String(subHeadingWeight));
  root.setProperty('--font-body-weight', String(bodyWeight));
  root.setProperty('--font-desc-weight', String(descWeight));
  root.setProperty('--font-heading-lh', String(headingLh));
  root.setProperty('--font-body-lh', String(bodyLh));
  root.setProperty('--font-tracking', `${trackingEm}em`);
  root.setProperty('--font-stretch', '100%');

  document.documentElement.style.fontFamily = ZAIN_FONT_STACK;
  if (document.body) {
    document.body.style.fontFamily = ZAIN_FONT_STACK;
  }
}

export const DEFAULT_SITE: SiteSettings = {
  name: 'Menu Plus',
  wa: '07724799679',
  supportWhatsapp: '07724799679',
  em: 'support@menuplus.io',
  su: 0,
  tr: 30,
  bn: '',
  logoText: 'Menu Plus',
  enablePaidPlans: true,
  googleAuthEnabled: false,
  signupEnabled: false,
  subdomainRules: {
    enabled: false,
    baseDomain: 'menuplus.io',
    maxLength: 32,
    blockedKeywords: ['admin', 'www', 'api', 'mail', 'root', 'support', 'menu', 'app', 'dashboard', 'billing', 'staff'],
    allowHyphens: true,
  },
  defaultCountry: 'العراق',
  defaultCurrency: 'د.ع',
  homeThemeMode: 'light',
  adminThemeMode: 'light',
  adminBackdrop: 'grid',
  dashboardBackdrop: 'grid',
  adminTabOrder: ['home', 'notes', 'partners', 'staff', 'home_editor', 'reports', 'settings'],
  adminTabLabels: {
    home: 'الصفحة الرئيسية',
    notes: 'الملاحظات',
    partners: 'الحسابات',
    staff: 'الادارة',
    home_editor: 'تعديل الرئيسية',
    reports: 'البلاغات',
    settings: 'الإعدادات',
  },
  dashboardTabOrder: ['home', 'stats', 'cats', 'menu', 'orders', 'appearance', 'branches', 'addons', 'qr', 'set'],
  dashboardTabLabels: {
    home: 'الصفحة الرئيسية',
    stats: 'احصائيات احترافية',
    cats: 'الأقسام',
    menu: 'العناصر',
    orders: 'الطلبات',
    appearance: 'المظهر',
    branches: 'عدة أفرع',
    addons: 'الإضافات',
    qr: 'كود QR',
    set: 'الإعدادات',
  },
  motionConfig: { ...DEFAULT_MOTION_CONFIG },
};

export const DEFAULT_HOME: HomeSettings = {
  sections: {
    hero: true,
    explore: true,
    services: true,
    faq: true,
    pricing: true,
    footer: true,
  },
  nav: {
    home: 'الرئيسية',
    services: 'المميزات',
    faq: 'الأسئلة الشائعة',
    pricing: 'الأسعار',
    enterNow: 'ادخل الآن',
    dashboard: 'لوحة التحكم',
    adminDashboard: 'لوحة تحكم الإدارة',
    modalLogin: 'تسجيل الدخول',
    modalSignup: 'إنشاء حساب',
    logout: 'تسجيل الخروج',
    login: 'تسجيل الدخول',
    demo: 'جرّب المنيو الآن',
  },
  hero: {
    titleLine1: 'المنيو الأذكى بالعراق',
    titleLine2: 'لمتجرك أو مطعمك',
    title: 'المنيو الأذكى بالعراق لمتجرك أو مطعمك',
    lead: 'أطلق متجرك الآن واستقبل الطلبات',
    cta1: 'جرّب المنيو الآن',
    cta1Link: '/cap',
    cta1Visible: true,
    cta2: 'معاينة المنيو التجريبي',
  },
  services: {
    badge: '✨ مميزاتنا',
    title: 'كل ما يحتاجه مطعمك أو متجرك لبيع أكثر',
    sub: 'منيو سريع يفتح بلمسة واحدة، وطلبات تصل منظمة مباشرة لواتسابك بدون تعقيد.',
    list: [
      {
        i: '💸',
        t: 'صفر عمولة.. وأرباحك 100% لك',
        d: 'استقبل مئات الطلبات يومياً بدون اقتطاع أي نسبة مئوية أو رسوم خفية؛ كل دينار يدخل حسابك بالكامل.',
      },
      {
        i: '📲',
        t: 'طلبات مرتبة على واتسابك بلحظة',
        d: 'يتصفح الزبون الصور ويضيف للسلة ويرسل لك فاتورة جاهزة بالأسعار والعنوان وموقع GPS فوراً.',
      },
      {
        i: '⚡',
        t: 'تحكم فوري بالأسعار والأصناف',
        d: 'نفدت وجبة أو تغيّر سعر؟ عدّل الأسعار وأخفِ الأصناف أو أطلق خصماً من موبايلك بنفس الثانية.',
      },
      {
        i: '📷',
        t: 'باركود QR خاص لطاولاتك وإعلاناتك',
        d: 'باركود بتصميم أنيق وشعار مطعمك، يمسحه الزبون بكاميرا هاتفه ليفتح المنيو فوراً دون تحميل تطبيق.',
      },
      {
        i: '🎯',
        t: 'أدوات ذكية تضاعف قيمة الفاتورة',
        d: 'عجلة حظ، كوبونات خصم، ومقترحات إضافية داخل السلة تشجّع الزبون على زيادة طلبه تلقائياً.',
      },
      {
        i: '📊',
        t: 'لوحة مبيعات وتقارير لحظية',
        d: 'تعرّف على عدد الزوار، أكثر الأصناف طلباً، وأوقات الذروة بوضوح لتتخذ قرارات تزيد مبيعاتك.',
      },
    ],
  },
  steps: {
    title: 'كيف تبدأ مع Menu Plus؟',
    sub: 'أربع خطوات بسيطة وسريعة لتستقبل الطلبات خلال دقائق:',
    list: [
      {
        t: '1. سجّل حسابك',
        d: 'أنشئ حساب مطعمك أو متجرك برقم هاتفك واسم مشروعك في ثوانٍ معدودة وبدون أي تعقيد.',
      },
      {
        t: '2. أضف منتجاتك وأسعارك',
        d: 'رتّب أقسامك وأضف الوجبات والمنتجات مع الصور والأسعار بدقة.',
      },
      {
        t: '3. انشر الرابط وكود الـ QR',
        d: 'اطبع كود الـ QR أو شارك الرابط لزبائنك على منصات التواصل الاجتماعي.',
      },
      {
        t: '4. استقبل الطلبات بالواتساب مع إحصائيات كاملة',
        d: 'يصلك الطلب فوراً ومفصلاً بالواتساب، مع متابعة دقيقة لمبيعاتك وتقارير أرباحك.',
      },
    ],
  },
  demo: {
    title: 'نبذة عن Menu Plus',
    sub: 'معاينة تفاعلية حية تحاكي هاتف الزبون: تصفح الأطباق والمنتجات، أضف للسلة، وجرب إرسال الطلب للواتساب.',
    btn: 'احصل على المنيو الآن 🚀',
    items: [
      { e: '🍢', n: 'نفر كباب لحم عراقي', d: 'مشوي على الفحم مع خبز حار وطماطم وبصل مشوي', p: 12000 },
      { e: '🍔', n: 'برجر لحم فاخر دبل تشيز', d: 'لحم أنجوس طازج مع شيدر وبصل مكرمل وصوص خاص', p: 7500 },
      { e: '🍕', n: 'بيتزا بيبروني إيطالية', d: 'عجينة رقيقة متخمرة مع موتزاريلا وبيبروني فاخر', p: 10000 },
      { e: '🌯', n: 'شاورما لحم عراقي صاج', d: 'خبز صاج مع ثومية ومخلل وبطاطا مقرمشة', p: 4500 },
      { e: '🥤', n: 'موهيتو باشن فروت منعش', d: 'ليمون ونعناع وصودا باردة مع باشن فروت طبيعي', p: 3500 },
    ],
  },
  pricing: {
    badge: '💎 الأسعار والباقات',
    title: 'اختر الباقة المناسبة لمشروعك',
    sub: 'اشترك بالباقة المناسبة لمشروعك بدون أي عمولة على مبيعاتك، وطوّر باقتك في أي وقت مع نمو طلباتك.',
    monthlyLabel: 'اشتراك شهري',
    annualLabel: 'اشتراك سنوي',
    annualBadge: 'احصل على شهر مجاني',
    hotBadge: 'الأكثر اختياراً 🔥',
    vipBadge: 'شاملة بلا حدود 👑',
    growthBadge: 'باقة متنامية',
    paidCtaPrefix: 'اشترك في',
    helpText: 'هل تحتاج مساعدة في اختيار الباقة الأنسب أو لديك استفسار عن خدماتنا؟',
    whatsappBtnText: 'تواصل معنا مباشرة للاستفسار عن الباقات والخدمات',
  },
  faq: {
    enabled: true,
    title: 'الأسئلة الشائعة',
    sub: 'إجابات واضحة تساعدك على اختيار الباقة الأنسب لنشاطك.',
    items: [
      {
        id: 'faq_1',
        q: 'ما هو المنيو والكتالوج الإلكتروني الذكي؟',
        a: 'هو رابط خاص وباركود QR باسم مشروعك يفتحه الزبون فوراً من متصفح هاتفه دون الحاجة لتحميل أي تطبيق؛ يتصفح الأقسام والوجبات أو المنتجات بالصور والأسعار، يضيفها إلى السلة، ويرسل لك الطلب مرتباً بالكامل على واتساب.',
        visible: true,
      },
      {
        id: 'faq_2',
        q: 'هل منصة Menu Plus مناسبة لمطعمي أو متجري؟',
        a: 'نعم، المنصة مصممة بمرونة كاملة لتناسب المطاعم، الكافيهات، محلات الحلويات والعصائر، وكذلك المتاجر الإلكترونية ومحلات العطور والملابس والإكسسوارات مع تغيير المصطلحات والأقسام تلقائياً حسب نوع نشاطك.',
        visible: true,
      },
      {
        id: 'faq_3',
        q: 'هل يمكنني استخدام اسمي وشعاري وتغيير الألوان والمظهر؟',
        a: 'بالتأكيد! يمكنك رفع شعار مشروعك، والاختيار بين المظهر النهاري الفاتح والمظهر الليلي الداكن مع قوالب ألوان احترافية ورابط مخصص باسم مشروعك ليعكس هويتك بالكامل.',
        visible: true,
      },
      {
        id: 'faq_4',
        q: 'هل توجد نسبة أو عمولة على المبيعات والطلبات؟',
        a: 'لا، 0% عمولة على مبيعاتك للأبد. كل أرباح طلبات التوصيل والاستلام والطاولات تبقى لك بالكامل وتستلمها مباشرة على رقم الواتساب الخاص بك.',
        visible: true,
      },
      {
        id: 'faq_5',
        q: 'كيف يتم تفعيل الاشتراك وما هي الباقات المتوفرة؟',
        a: 'نوفر 3 باقات مرنة (الاقتصادية، الاحترافية، وباقة الأعمال الشاملة) باشتراك شهري أو سنوي بدون أي عمولات على مبيعاتك، ويمكنك الترقية بين الباقات في أي وقت.',
        visible: true,
      },
      {
        id: 'faq_6',
        q: 'هل يمكنني تفعيل مشروعي وتعديل الأسعار فوراً؟',
        a: 'نعم، خلال دقائق معدودة تسجّل برقم هاتفك، تضيف أقسامك ومنتجاتك، وتطبع رمز الـ QR لتبدأ باستقبال الطلبات فوراً مع إمكانية تعديل الأسعار وإيقاف أي صنف بلمسة واحدة.',
        visible: true,
      },
    ],
  },
  footer: '© Menu Plus – المنصة الأحدث للمطاعم والمتاجر في العراق والوطن العربي',
};

export const DEFAULT_STAFF_PERMISSIONS: StaffPermissions = {
  canViewHome: true,
  canManageFinance: false,
  canManageRestaurants: true,
  canCreatePartner: true,
  canEditPartnerPlan: true,
  canSuspendPartner: true,
  canEditPartnerProfile: true,
  canEditPartnerLinks: true,
  canImpersonatePartner: true,
  canDeletePartner: false,
  canUseNotes: true,
  canViewReports: true,
  canManagePlans: false,
  canManageStaff: false,
  canManageSettings: false,
  canEditTabLabels: false,
  canReorderTabs: false,
  canManageThemeMode: false,
  canManageSubdomains: false,
  canRunMaintenance: false,
  canEditHomePage: false,
};

export function ink(hex: string): string {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#071B2B' : '#ffffff';
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveEffectiveThemeMode(pref?: 'light' | 'dark' | 'auto' | null): 'light' | 'dark' {
  if (pref === 'dark') return 'dark';
  if (pref === 'auto') return getSystemPrefersDark() ? 'dark' : 'light';
  return 'light';
}

export function buildThemeForMode(mode: 'light' | 'dark' | 'auto', base?: ThemeSettings): ThemeSettings {
  const cur = base || getTheme();
  const isDark = resolveEffectiveThemeMode(mode) === 'dark';
  return {
    ...cur,
    mode: isDark ? 'dark' : 'light',
    bg: isDark ? '#0F1419' : '#F8FAFC',
    c2: isDark ? '#161B22' : '#FFFFFF',
    c4: isDark ? '#1C222B' : '#F1F5F9',
    preset: isDark ? 'aura_emerald' : 'clean_light',
  };
}

export function applyShellBackdrop(style: 'grid' | 'liquid-image') {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute(
    'data-shell-backdrop',
    style === 'liquid-image' ? 'liquid-image' : 'grid'
  );
}

export function applyScopedTheme(pathname?: string) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const path = (pathname ?? window.location.pathname ?? '/').toLowerCase();
  const host = (window.location.hostname || '').toLowerCase();

  const parsedRoute = parsePathRoute(path);
  // Do not override public storefront / QR menu colors, clean up any admin/dashboard shell styles, and apply platform typography
  if (parsedRoute.page === 'menu' || Boolean((window as any).__MENUPLUS_SUBDOMAIN__)) {
    document.documentElement.removeAttribute('data-shell-backdrop');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-mode');
    document.documentElement.style.colorScheme = '';
    document.documentElement.style.backgroundColor = '';
    if (document.body) {
      document.body.style.backgroundColor = '';
      document.body.style.color = '';
    }
    applyPlatformTypography(getTheme());
    return;
  }

  let mode: 'light' | 'dark' = 'light';
  const curSite = getSite();
  if (path.startsWith('/admin')) {
    mode = resolveEffectiveThemeMode(curSite.adminThemeMode || 'light');
    applyShellBackdrop(curSite.adminBackdrop === 'liquid-image' ? 'liquid-image' : 'grid');
  } else if (isDashboardPath(path)) {
    const curSes = getSession();
    const curRest = curSes?.rid ? getItem<Restaurant>(`restaurants/${curSes.rid}`) : null;
    const storePref = curRest?.dashboardThemeMode;
    const effectivePref =
      storePref === 'light' || storePref === 'dark' || storePref === 'auto'
        ? storePref
        : curSite.dashboardThemeMode || 'light';
    mode = resolveEffectiveThemeMode(effectivePref);
    applyShellBackdrop(curSite.dashboardBackdrop === 'liquid-image' ? 'liquid-image' : 'grid');
  } else {
    // Public site pages (/ , /login, /signup, /forgot, /onboard) use homeThemeMode only
    mode = resolveEffectiveThemeMode(curSite.homeThemeMode || 'light');
    applyShellBackdrop('grid');
  }
  syncDashboardMotionFromSite(curSite, path);
  void host;
  applyTheme(buildThemeForMode(mode, getTheme()), { silent: true });
}

export function applyTheme(t?: ThemeSettings, opts?: { silent?: boolean }) {
  const theme = t || getTheme();
  const root = document.documentElement.style;

  let bg = theme.bg || DEFAULT_THEME.bg;
  const isDark = theme.mode === 'light' ? false : theme.mode === 'dark' ? true : isDarkHex(bg);

  if (!isDark && isDarkHex(bg)) {
    bg = '#F8FAFC';
  } else if (isDark && (!isDarkHex(bg) || bg.toUpperCase() === '#050807')) {
    bg = '#0F1419';
  }

  const c1 = theme.c1 || DEFAULT_THEME.c1;
  const c2 = isDark ? (theme.c2 && theme.c2.toUpperCase() !== '#0D3B2E' ? theme.c2 : '#161B22') : '#FFFFFF';
  const c3 = theme.c3 || DEFAULT_THEME.c3;
  const c4 = isDark
    ? (theme.c4 && theme.c4.toUpperCase() !== '#0A120F' ? theme.c4 : '#1C222B')
    : '#F1F5F9';
  const c5 = theme.c5 || '#F59E0B';

  // Set explicit theme attributes so mobile browsers never override
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme-mode', theme.mode || (isDark ? 'dark' : 'light'));
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  document.documentElement.style.backgroundColor = bg;

  root.setProperty('--c1', c1);
  root.setProperty('--c2', c2);
  root.setProperty('--c3', c3);
  root.setProperty('--bg', bg);
  root.setProperty('--c4', c4);
  root.setProperty('--c5', c5);

  root.setProperty('--on-c1', ink(c1));
  root.setProperty('--on-c2', isDark ? ink(c2) : '#0F172A');
  root.setProperty('--on-c3', ink(c3));
  root.setProperty('--on-bg', isDark ? '#F8FAFC' : '#0F172A');

  const brandIsDark = isDarkHex(c1);
  const accentIsBright = c3 ? !isDarkHex(c3) : false;
  const brandInk = isDark
    ? brandIsDark
      ? accentIsBright
        ? c3
        : '#34D399'
      : c1
    : '#0F766E';

  root.setProperty('--brand', c1);
  root.setProperty('--brand-ink', brandInk);
  root.setProperty('--on-brand', ink(c1));
  root.setProperty('--navy', c2);
  root.setProperty('--on-navy', isDark ? ink(c2) : '#0F172A');
  root.setProperty('--accent', c3);
  root.setProperty('--on-accent', ink(c3));

  // Adaptive background, surfaces, calm hairline neutral borders, and crisp contrast
  root.setProperty('--surface', isDark ? '#161B22' : '#FFFFFF');
  root.setProperty('--panel', isDark ? '#1C222B' : '#F8FAFC');
  root.setProperty('--ink', isDark ? '#F8FAFC' : '#0F172A');
  root.setProperty('--muted', isDark ? '#94A3B8' : '#475569');
  root.setProperty('--line', isDark ? 'rgba(255, 255, 255, 0.12)' : '#CBD5E1');
  root.setProperty('--sel', isDark ? 'rgba(255, 255, 255, 0.08)' : '#EEF2F6');
  root.setProperty('--soft', isDark ? 'rgba(15, 118, 110, 0.14)' : 'rgba(15, 118, 110, 0.08)');

  applyPlatformTypography(theme);

  if (typeof document !== 'undefined' && document.body) {
    document.body.style.backgroundColor = bg;
    document.body.style.color = isDark ? '#F8FAFC' : '#0F172A';
  }

  if (typeof window !== 'undefined' && !opts?.silent) {
    window.dispatchEvent(new CustomEvent('menuplus_theme_changed', { detail: theme }));
  }
}

// Session is cached locally and synced with server-side storage (/api/session).
const SESSION_KEY = 'menuplus_ses_v3';
const SESSION_ID_KEY = 'menuplus_sid_v1';
const LEGACY_AUTH_TOKEN_KEY = 'menuplus_auth_token_v1';

export function getAuthToken(): string {
  return '';
}

export function setAuthToken(_token: string | null): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

export function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  let csrf = '';
  try {
    if (typeof document !== 'undefined' && document.cookie) {
      for (const part of document.cookie.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        if (part.slice(0, idx).trim() === 'mp_csrf') {
          const raw = part.slice(idx + 1).trim();
          csrf = decodeURIComponent(raw);
          break;
        }
      }
    }
  } catch {
    // ignore
  }
  return {
    ...extra,
    ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
  };
}

interface StoreData {
  [key: string]: unknown;
}

declare global {
  interface Window {
    __MENUPLUS_INITIAL_MENU__?: {
      rid?: string;
      mainRid?: string;
      slug?: string;
      records?: StoreData;
    };
    __MENUPLUS_INITIAL_HOME__?: {
      version?: number;
      records?: StoreData;
    };
  }
}

const LOCAL_STORAGE_KEY = 'menuplus_standalone_db_v1';
let memoryDb: StoreData | null = null;
let dbRevision = 0;
let initialWindowMenuHydrated = false;
let localPersistTimerId: number | null = null;
let localPersistListenersAttached = false;
let lastServerSyncAt = 0;
let lastStoreVersion = 0;
let lastHomeVersion = 0;
let lastHomeBootAt = 0;

export function getDbRevision(): number {
  return dbRevision;
}

function hydrateWindowInitialMenu(base: StoreData): StoreData {
  if (initialWindowMenuHydrated || typeof window === 'undefined') return base;
  initialWindowMenuHydrated = true;
  const bootMenu = window.__MENUPLUS_INITIAL_MENU__;
  const menuRecords = bootMenu?.records;
  const homeRecords = window.__MENUPLUS_INITIAL_HOME__?.records;
  const homeVersion = Number(window.__MENUPLUS_INITIAL_HOME__?.version || 0);
  if (homeVersion > 0) {
    lastHomeVersion = homeVersion;
    lastHomeBootAt = Date.now();
  }
  if (
    (!menuRecords || typeof menuRecords !== 'object') &&
    (!homeRecords || typeof homeRecords !== 'object')
  ) {
    return base;
  }
  const next: StoreData = { ...base };

  // Authoritatively prune stale duplicate-slug restaurants and deleted cats/items for the SSR-bootstrapped menu family
  if (menuRecords && typeof menuRecords === 'object') {
    const authRids = new Set<string>();
    const authSlugs = new Set<string>();
    if (bootMenu?.rid) authRids.add(String(bootMenu.rid).trim());
    if (bootMenu?.mainRid) authRids.add(String(bootMenu.mainRid).trim());
    if (bootMenu?.slug) {
      const s = sanitizeSlug(String(bootMenu.slug));
      if (s) authSlugs.add(s);
    }
    for (const [k, v] of Object.entries(menuRecords)) {
      if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/') && v && typeof v === 'object') {
        const rid = k.slice('restaurants/'.length).trim();
        if (rid) authRids.add(rid);
        const r = v as Partial<Restaurant>;
        const s1 = sanitizeSlug(String(r.slug || ''));
        const s2 = sanitizeSlug(String(r.subdomain || ''));
        if (s1) authSlugs.add(s1);
        if (s2) authSlugs.add(s2);
      }
    }
    const prunedRids = new Set<string>();
    for (const [k, v] of Object.entries(next)) {
      if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/') && v && typeof v === 'object') {
        const rid = k.slice('restaurants/'.length).trim();
        if (!rid || authRids.has(rid)) continue;
        const r = v as Partial<Restaurant>;
        const s1 = sanitizeSlug(String(r.slug || ''));
        const s2 = sanitizeSlug(String(r.subdomain || ''));
        if ((s1 && authSlugs.has(s1)) || (s2 && authSlugs.has(s2))) {
          delete next[k];
          prunedRids.add(rid);
        }
      }
    }
    const familyAndPrunedRids = new Set<string>([...authRids, ...prunedRids]);
    for (const [k, v] of Object.entries(next)) {
      if ((k.startsWith('cats/') || k.startsWith('items/')) && v && typeof v === 'object') {
        const recRid = String((v as { rid?: unknown }).rid || '').trim();
        if (recRid && familyAndPrunedRids.has(recRid) && !Object.prototype.hasOwnProperty.call(menuRecords, k)) {
          delete next[k];
        }
      }
    }
  }

  const mergeBootEntries = (records?: StoreData) => {
    if (!records || typeof records !== 'object') return;
    for (const [k, v] of Object.entries(records)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        next[k] = v;
        continue;
      }
      const existing = next[k];
      if (
        (k.startsWith('restaurants/') || k.startsWith('items/') || k.startsWith('cats/')) &&
        existing &&
        typeof existing === 'object' &&
        !Array.isArray(existing)
      ) {
        // Preserve cached inline logo/coverImages/img only when bootstrap stripped >16KB data URLs until full fetch resolves
        const remoteObj = v as StoreData;
        const mergedObj: StoreData = { ...remoteObj };
        if (k.startsWith('restaurants/')) {
          if (remoteObj.logo === undefined && typeof (existing as StoreData).logo === 'string' && String((existing as StoreData).logo).startsWith('data:')) {
            mergedObj.logo = (existing as StoreData).logo;
          }
          if (remoteObj.coverImages === undefined && Array.isArray((existing as StoreData).coverImages)) {
            mergedObj.coverImages = (existing as StoreData).coverImages;
          }
        } else if (k.startsWith('items/')) {
          if (remoteObj.img === undefined && typeof (existing as StoreData).img === 'string' && String((existing as StoreData).img).startsWith('data:')) {
            mergedObj.img = (existing as StoreData).img;
          }
        }
        next[k] = mergedObj;
      } else {
        next[k] = v;
      }
    }
  };
  mergeBootEntries(homeRecords);
  mergeBootEntries(menuRecords);
  dbRevision += 1;
  return next;
}

export function loadStore(): StoreData {
  if (memoryDb) {
    if (!initialWindowMenuHydrated) {
      memoryDb = hydrateWindowInitialMenu(memoryDb);
    }
    return memoryDb;
  }
  let base: StoreData = {};
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) {
        base = JSON.parse(raw) || {};
      }
    }
  } catch {
    // fallback to memory
  }
  memoryDb = hydrateWindowInitialMenu(base);
  dbRevision += 1;
  return memoryDb;
}

function flushPendingLocalStorageSave(): void {
  if (localPersistTimerId !== null && typeof window !== 'undefined') {
    window.clearTimeout(localPersistTimerId);
    localPersistTimerId = null;
  }
  if (!memoryDb) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(memoryDb));
    }
  } catch {
    // storage fallback
  }
}

export function saveStore(store: StoreData) {
  memoryDb = store;
  dbRevision += 1;
  if (typeof window === 'undefined') {
    flushPendingLocalStorageSave();
    return;
  }
  if (!localPersistListenersAttached) {
    localPersistListenersAttached = true;
    const onHideOrUnload = () => flushPendingLocalStorageSave();
    window.addEventListener('pagehide', onHideOrUnload);
    window.addEventListener('beforeunload', onHideOrUnload);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushPendingLocalStorageSave();
      });
    }
  }
  if (localPersistTimerId !== null) {
    window.clearTimeout(localPersistTimerId);
  }
  localPersistTimerId = window.setTimeout(() => {
    localPersistTimerId = null;
    flushPendingLocalStorageSave();
  }, 220);
}

const recentLocalWriteTs = new Map<string, number>();
let isPushRunning = false;
let activePushKeys = new Set<string>();
let queuedPut: Record<string, unknown> = {};
let queuedDel = new Set<string>();
type PushDiffResult = {
  assignedOrderSeqs?: Record<string, number>;
  assignedOrderNumbers?: Record<string, string>;
  assignedReportSeqs?: Record<string, number>;
};

let queuedWaiters: Array<{
  resolve: (val: PushDiffResult) => void;
  reject: (err: unknown) => void;
}> = [];
let activePushPromise: Promise<unknown> | null = null;
const DB_FETCH_TIMEOUT_MS = 8000;

let syncChannel: BroadcastChannel | null = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    syncChannel = new BroadcastChannel('menuplus_sync');
  }
} catch {
  syncChannel = null;
}

const CLIENT_CACHE_TTL_MS = 180_000;
const loadedMenuVersionByKey = new Map<string, number>();
const loadedMenuFetchedAtByKey = new Map<string, number>();
const lastDashBootAtByRid = new Map<string, number>();
const ordersArchiveMetaByRid = new Map<
  string,
  { ordersTruncated: boolean; totalOrdersCount: number; loadedAll: boolean }
>();
const popularItemsCacheByRid = new Map<string, { counts: Record<string, number>; fetchedAt: number }>();
const inFlightPopularFetch = new Map<string, Promise<Record<string, number>>>();

const AUTH_ME_CACHE_TTL_MS = 30_000;
const OWNED_MENUS_CACHE_TTL_MS = 60_000;
let cachedSessionState: Session | null | undefined = undefined;
let sessionStorageListenerAttached = false;
let cachedAuthMeAt = 0;
let cachedAuthMeVal: Session | null = null;
let inFlightAuthMe: Promise<Session | null> | null = null;
let cachedOwnedMenus: { key: string; menus: OwnedMenuSummary[]; fetchedAt: number } | null = null;
let inFlightOwnedMenus: Promise<OwnedMenuSummary[]> | null = null;

export function invalidateClientCaches(keys?: string[]): void {
  try {
    lastServerSyncAt = 0;
    lastHomeBootAt = 0;
    loadedMenuVersionByKey.clear();
    loadedMenuFetchedAtByKey.clear();
    lastDashBootAtByRid.clear();
    if (!keys || keys.length === 0 || keys.some((k) => k.startsWith('orders/'))) {
      popularItemsCacheByRid.clear();
    }
    if (!keys || keys.length === 0 || keys.some((k) => k.startsWith('restaurants/') || k.startsWith('accounts/'))) {
      cachedOwnedMenus = null;
    }
  } catch {
    // ignore cache cleanup errors
  }
}

function broadcastLocalDiff(put?: Record<string, unknown>, del?: string[]) {
  const touchedKeys = [
    ...(put ? Object.keys(put) : []),
    ...(Array.isArray(del) ? del : []),
  ];
  invalidateClientCaches(touchedKeys);
  if (!syncChannel) return;
  try {
    syncChannel.postMessage({ type: 'diff', put, del });
  } catch {
    // ignore closed/unavailable channel
  }
}

function markLocalWriteKeys(put?: Record<string, unknown>, del?: string[]) {
  const now = Date.now();
  if (put) {
    for (const k of Object.keys(put)) {
      recentLocalWriteTs.set(k, now);
    }
  }
  if (del) {
    for (const k of del) {
      recentLocalWriteTs.set(k, now);
    }
  }
  if (recentLocalWriteTs.size > 150) {
    for (const [k, ts] of recentLocalWriteTs.entries()) {
      if (now - ts > 30000) recentLocalWriteTs.delete(k);
    }
  }
}

function collectDiffKeys(diff: { put?: Record<string, unknown>; del?: string[] }): Set<string> {
  const keys = new Set<string>();
  if (diff.put) {
    for (const k of Object.keys(diff.put)) keys.add(k);
  }
  if (diff.del) {
    for (const k of diff.del) keys.add(k);
  }
  return keys;
}

async function performPushDbDiff(diff: {
  put?: Record<string, unknown>;
  del?: string[];
}): Promise<PushDiffResult> {
  if (typeof fetch === 'undefined') return {};
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId =
    controller && typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), DB_FETCH_TIMEOUT_MS)
      : null;
  try {
    const res = await fetch('/api/db', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify(diff),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      assignedOrderSeqs?: Record<string, number>;
      assignedOrderNumbers?: Record<string, string>;
      assignedReportSeqs?: Record<string, number>;
    } | null;
    if (!res.ok || data?.ok === false) {
      throw new Error(data?.error || `فشل حفظ التغييرات في قاعدة البيانات (HTTP ${res.status})`);
    }
    const store = loadStore();
    let mutated = false;
    if (data?.assignedOrderSeqs && typeof data.assignedOrderSeqs === 'object') {
      for (const [ordId, seqNum] of Object.entries(data.assignedOrderSeqs)) {
        const orderKey = `orders/${ordId}`;
        const existing = store[orderKey] as Record<string, unknown> | undefined;
        const orderNumber = data.assignedOrderNumbers?.[ordId];
        if (existing && typeof existing === 'object' && seqNum > 0) {
          store[orderKey] = {
            ...existing,
            seq: seqNum,
            orderSeq: seqNum,
            ...(orderNumber ? { orderNumber } : {}),
          };
          const rid = String(existing.rid || '').trim();
          if (rid && store[`restaurants/${rid}`] && typeof store[`restaurants/${rid}`] === 'object') {
            const rObj = store[`restaurants/${rid}`] as Record<string, unknown>;
            store[`restaurants/${rid}`] = {
              ...rObj,
              o: Math.max(Number(rObj.o || 0) || 0, seqNum),
            };
          }
          mutated = true;
        }
      }
    }
    if (data?.assignedReportSeqs && typeof data.assignedReportSeqs === 'object') {
      for (const [repId, seqNum] of Object.entries(data.assignedReportSeqs)) {
        const repKey = `reports/${repId}`;
        const existing = store[repKey] as Record<string, unknown> | undefined;
        if (existing && typeof existing === 'object' && seqNum > 0) {
          store[repKey] = { ...existing, seq: seqNum, reportSeq: seqNum };
          mutated = true;
        }
      }
    }
    if (mutated) {
      saveStore(store);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
      }
    }
    return {
      ...(data?.assignedOrderSeqs ? { assignedOrderSeqs: data.assignedOrderSeqs } : {}),
      ...(data?.assignedOrderNumbers ? { assignedOrderNumbers: data.assignedOrderNumbers } : {}),
      ...(data?.assignedReportSeqs ? { assignedReportSeqs: data.assignedReportSeqs } : {}),
    };
  } catch (err) {
    if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بقاعدة البيانات، يرجى المحاولة مرة أخرى.');
    }
    throw err instanceof Error ? err : new Error('تعذر الاتصال بقاعدة البيانات.');
  } finally {
    if (timeoutId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
  }
}

async function drainQueuedDiffs() {
  while (Object.keys(queuedPut).length > 0 || queuedDel.size > 0) {
    const batchPut = queuedPut;
    const batchDel = Array.from(queuedDel);
    const waiters = queuedWaiters;
    queuedPut = {};
    queuedDel = new Set<string>();
    queuedWaiters = [];

    const payload: { put?: Record<string, unknown>; del?: string[] } = {};
    if (Object.keys(batchPut).length > 0) payload.put = batchPut;
    if (batchDel.length > 0) payload.del = batchDel;
    activePushKeys = collectDiffKeys(payload);

    try {
      const result = await performPushDbDiff(payload);
      for (const w of waiters) {
        w.resolve(result);
      }
    } catch (err) {
      for (const w of waiters) {
        w.reject(err);
      }
    }
  }
}

export function pushDbDiff(diff: {
  put?: Record<string, unknown>;
  del?: string[];
}): Promise<PushDiffResult> {
  markLocalWriteKeys(diff.put, diff.del);

  if (!isPushRunning) {
    isPushRunning = true;
    activePushKeys = collectDiffKeys(diff);
    const runPromise = (async () => {
      try {
        return await performPushDbDiff(diff);
      } finally {
        try {
          await drainQueuedDiffs();
        } finally {
          activePushKeys = new Set<string>();
          isPushRunning = false;
          activePushPromise = null;
          if (queuedWaiters.length > 0) {
            const strayWaiters = queuedWaiters;
            queuedWaiters = [];
            for (const w of strayWaiters) w.resolve({});
          }
        }
      }
    })();
    activePushPromise = runPromise;
    return runPromise;
  }

  // Coalesce concurrent writes into a single batched follow-up request
  if (diff.put) {
    for (const [k, v] of Object.entries(diff.put)) {
      queuedPut[k] = v;
      queuedDel.delete(k);
    }
  }
  if (diff.del) {
    for (const k of diff.del) {
      queuedDel.add(k);
      delete queuedPut[k];
    }
  }

  return new Promise((resolve, reject) => {
    queuedWaiters.push({ resolve, reject });
  });
}

export async function flushPendingDbSync(): Promise<void> {
  if (activePushPromise) {
    try {
      await activePushPromise;
    } catch {
      // ignore transient flush error
    }
  }
}

export async function flushRemoteSync(): Promise<void> {
  // Synchronous localStorage persistence + async server sync
  const store = loadStore();
  await pushDbDiff({ put: store });
}

function replaceBrandTextDeep<T>(val: T): T {
  if (typeof val === 'string') {
    return val
      .replace(/منيو\s*بلس\s*\|\s*Menu\+|Menu\+\s*\|\s*منيو\s*بلس|منيو\s*بلس\s*\(Menu\+\)|إي\s*منيو|اي\s*منيو|منيو\s*بلس/g, 'Menu Plus')
      .replace(/مینیۆ\s*پڵەس|ئی\s*مینیۆ/g, 'Menu Plus')
      .replace(/\beMenu\b|Menu\+(?![a-zA-Z0-9_])/gi, 'Menu Plus')
      .replace(/support@emenu\.iq/gi, 'support@menuplus.io') as unknown as T;
  }
  if (Array.isArray(val)) {
    return val.map((item) => replaceBrandTextDeep(item)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = replaceBrandTextDeep(v);
    }
    return out as T;
  }
  return val;
}

export function migrateBrandInStore(store: StoreData, syncRemote = false): void {
  const site = store['settings/site'] as SiteSettings | undefined;
  const home = store['settings/home'] as HomeSettings | undefined;
  let changed = false;
  const diffPut: Record<string, unknown> = {};

  if (site) {
    const nextSite = replaceBrandTextDeep(site);
    if (JSON.stringify(nextSite) !== JSON.stringify(site)) {
      store['settings/site'] = nextSite;
      diffPut['settings/site'] = nextSite;
      changed = true;
    }
  }
  if (home) {
    let nextHome = replaceBrandTextDeep(home);
    if (nextHome.hero?.cta1 === 'جرب المنيو الان') {
      nextHome = { ...nextHome, hero: { ...nextHome.hero, cta1: 'جرّب المنيو الآن' } };
    }
    if (nextHome.faq?.title === 'أسئلة ممكن تجي في بالك') {
      nextHome = { ...nextHome, faq: { ...nextHome.faq, title: 'الأسئلة الشائعة' } };
    }
    if (JSON.stringify(nextHome) !== JSON.stringify(home)) {
      store['settings/home'] = nextHome;
      diffPut['settings/home'] = nextHome;
      changed = true;
    }
  }

  const savedPlans = store['settings/plans'] as
    | {
        list?: PricingPlan[];
        planSchemaV2?: boolean;
        planPriceV2?: boolean;
        planCardV3?: boolean;
        planAnnual11V4?: boolean;
        planMultiBranchV5?: boolean;
        planNamesV6?: boolean;
        planThemesV7?: boolean;
        planNoFreeV8?: boolean;
      }
    | undefined;
  const officialPlanNamesById: Record<string, string> = {
    starter: 'الباقة الاقتصادية',
    pro: 'الباقة الاحترافية',
    vip: 'باقة الاعمال الشاملة',
  };
  if (!savedPlans || !savedPlans.planSchemaV2 || !Array.isArray(savedPlans.list) || savedPlans.list.length < 3) {
    const nextPlansDoc = {
      list: DEFAULT_PLANS_V2,
      planSchemaV2: true,
      planPriceV2: true,
      planCardV3: true,
      planAnnual11V4: true,
      planMultiBranchV5: true,
      planNamesV6: true,
      planThemesV7: true,
      planNoFreeV8: true,
    };
    store['settings/plans'] = nextPlansDoc;
    diffPut['settings/plans'] = nextPlansDoc;
    changed = true;
  } else if (
    !savedPlans.planPriceV2 ||
    !savedPlans.planCardV3 ||
    !savedPlans.planAnnual11V4 ||
    !savedPlans.planMultiBranchV5 ||
    !savedPlans.planNamesV6 ||
    !savedPlans.planThemesV7 ||
    !savedPlans.planNoFreeV8 ||
    savedPlans.list.some((pl) => pl.id === 'free' || Number(pl.pr) <= 0)
  ) {
    const priceUpdates: Record<string, { pr: number; annualPr: number; oldPrs: number[]; oldAnnuals: number[] }> = {
      starter: { pr: 9000, annualPr: 99000, oldPrs: [15000], oldAnnuals: [86000, 144000] },
      pro: { pr: 20000, annualPr: 220000, oldPrs: [21000, 29000], oldAnnuals: [192000, 201000, 278000] },
      vip: { pr: 29000, annualPr: 319000, oldPrs: [49000], oldAnnuals: [278000, 470000] },
    };
    const filteredList = savedPlans.list.filter((pl) => pl.id !== 'free' && Number(pl.pr) > 0);
    const baseList = filteredList.length > 0 ? filteredList : DEFAULT_PLANS_V2;
    const nextList = baseList.map((pl) => {
      const def = DEFAULT_PLANS_V2.find((d) => d.id === pl.id);
      const target = priceUpdates[pl.id];
      const shouldUpdatePrice = target && target.oldPrs.includes(Number(pl.pr));
      const shouldUpdateAnnual =
        target &&
        (shouldUpdatePrice ||
          target.oldAnnuals.includes(Number(pl.annualPr)) ||
          Number(pl.annualPr) === Math.round((Number(pl.pr) || 0) * 12 * 0.8));
      const nextFeatures = {
        ...(def?.featuresMap || {}),
        ...(pl.featuresMap || {}),
        ...(def && !savedPlans.planMultiBranchV5 && pl.featuresMap?.customSlug === undefined
          ? { customSlug: def.featuresMap?.customSlug }
          : {}),
      };
      const officialName = !savedPlans.planNamesV6 && officialPlanNamesById[pl.id] ? officialPlanNamesById[pl.id] : pl.n;
      const upgradedThemeCount =
        !savedPlans.planThemesV7 && def
          ? {
              maxThemes: def.maxThemes,
              ...(pl.id === 'starter' || pl.id === 'pro' ? { f: def.f } : {}),
            }
          : {};
      return {
        ...pl,
        n: officialName,
        ...(shouldUpdatePrice ? { pr: target.pr } : {}),
        ...(shouldUpdateAnnual
          ? { annualPr: shouldUpdatePrice ? target.annualPr : Math.round((Number(pl.pr) || 0) * 11) }
          : {}),
        ...(def && !savedPlans.planCardV3
          ? {
              tagline: def.tagline,
              f: def.f,
              ...(def.addonsHighlights ? { addonsHighlights: def.addonsHighlights } : {}),
            }
          : {}),
        ...(def && typeof pl.maxBranches !== 'number' ? { maxBranches: def.maxBranches } : {}),
        ...upgradedThemeCount,
        featuresMap: nextFeatures,
      };
    });
    const nextPlansDoc = {
      ...savedPlans,
      list: nextList,
      planPriceV2: true,
      planCardV3: true,
      planAnnual11V4: true,
      planMultiBranchV5: true,
      planNamesV6: true,
      planThemesV7: true,
      planNoFreeV8: true,
    };
    store['settings/plans'] = nextPlansDoc;
    diffPut['settings/plans'] = nextPlansDoc;
    changed = true;
  }

  const legacyPlanNameMap: Record<string, string> = {
    'البداية المجانية': 'الباقة الاقتصادية',
    'الباقة المجانية': 'الباقة الاقتصادية',
    'باقة الأعمال': 'الباقة الاقتصادية',
    'الأعمال الفضية': 'الباقة الاقتصادية',
    'الباقة الشاملة VIP': 'باقة الاعمال الشاملة',
    'الـ VIP الذهبية': 'باقة الاعمال الشاملة',
  };

  // Ensure every existing restaurant has default logo, coverImages, bio, and official plan names
  for (const key of Object.keys(store)) {
    if (key.startsWith('restaurants/') && !key.slice('restaurants/'.length).includes('/')) {
      const rest = store[key] as Restaurant | undefined;
      if (rest && typeof rest === 'object') {
        const mappedPlanName = rest.p && legacyPlanNameMap[rest.p.trim()] ? legacyPlanNameMap[rest.p.trim()] : rest.p;
        const isFreePlanId = rest.planId === 'free' || (rest.p && rest.p.trim() === 'الباقة المجانية');
        const patchedRest: Restaurant = {
          ...rest,
          ...(mappedPlanName !== rest.p ? { p: mappedPlanName } : {}),
          ...(isFreePlanId
            ? {
                planId: 'starter',
                p: mappedPlanName || 'الباقة الاقتصادية',
                isPaid: true,
              }
            : {}),
        };
        const normalized = ensureRestaurantDefaults(patchedRest);
        if (
          normalized.p !== rest.p ||
          normalized.planId !== rest.planId ||
          normalized.isPaid !== rest.isPaid ||
          normalized.logo !== rest.logo ||
          JSON.stringify(normalized.coverImages) !== JSON.stringify(rest.coverImages) ||
          normalized.aboutText !== rest.aboutText ||
          normalized.tagline !== rest.tagline
        ) {
          store[key] = normalized;
          diffPut[key] = normalized;
          changed = true;
        }
      }
    }
  }

  const demoRest = store['restaurants/demo'] as Restaurant | undefined;
  const needCapBurgerPhoneFix = !store['migrations/cap_burger_phone_07833239944_v1'];
  if (
    demoRest &&
    (demoRest.planId !== 'vip' ||
      demoRest.p !== 'باقة الاعمال الشاملة' ||
      demoRest.slug !== 'cap' ||
      (needCapBurgerPhoneFix && demoRest.ph !== '07724799679'))
  ) {
    const nextDemo: Restaurant = {
      ...demoRest,
      planId: 'vip',
      p: 'باقة الاعمال الشاملة',
      isPaid: true,
      slug: !demoRest.slug || demoRest.slug === 'cap-burger' ? 'cap' : demoRest.slug,
      ...(needCapBurgerPhoneFix ? { ph: '07724799679' } : {}),
    };
    store['restaurants/demo'] = nextDemo;
    diffPut['restaurants/demo'] = nextDemo;
    changed = true;
  }
  if (needCapBurgerPhoneFix && demoRest) {
    store['migrations/cap_burger_phone_07833239944_v1'] = true;
    diffPut['migrations/cap_burger_phone_07833239944_v1'] = true;
    changed = true;
  }

  if (!store['migrations/demo_verified_partner_v1']) {
    const latestDemo = (store['restaurants/demo'] as Restaurant | undefined) || demoRest;
    if (latestDemo) {
      const verifiedDemo: Restaurant = {
        ...latestDemo,
        verifiedPartner: true,
      };
      store['restaurants/demo'] = verifiedDemo;
      diffPut['restaurants/demo'] = verifiedDemo;
    }
    store['migrations/demo_verified_partner_v1'] = true;
    diffPut['migrations/demo_verified_partner_v1'] = true;
    changed = true;
  }

  if (!store['migrations/platform_phone_07724799679_v1']) {
    const curSite =
      store['settings/site'] && typeof store['settings/site'] === 'object'
        ? (store['settings/site'] as SiteSettings)
        : ({ ...DEFAULT_SITE } as SiteSettings);
    const oldPlaceholders = new Set(['', '07833239944', '9647833239944', '+9647833239944', '07701234567']);
    const curWa = String(curSite.wa || '').trim();
    const curSupportWa = String(curSite.supportWhatsapp || '').trim();
    if (oldPlaceholders.has(curWa) || oldPlaceholders.has(curSupportWa)) {
      const nextSite: SiteSettings = {
        ...curSite,
        wa: oldPlaceholders.has(curWa) ? '07724799679' : curWa,
        supportWhatsapp: oldPlaceholders.has(curSupportWa) ? '07724799679' : curSupportWa,
      };
      store['settings/site'] = nextSite;
      diffPut['settings/site'] = nextSite;
    }

    const curDemo = store['restaurants/demo'] as Restaurant | undefined;
    if (curDemo) {
      const curDemoSocialWa = String(curDemo.social?.whatsapp || '').trim();
      const nextDemo: Restaurant = {
        ...curDemo,
        ph: '07724799679',
        social: {
          ...(curDemo.social || {}),
          whatsapp:
            !curDemoSocialWa || curDemoSocialWa === '9647711448594' || curDemoSocialWa.includes('7833239944')
              ? '9647724799679'
              : curDemoSocialWa,
        },
      };
      store['restaurants/demo'] = nextDemo;
      diffPut['restaurants/demo'] = nextDemo;
    }

    store['migrations/platform_phone_07724799679_v1'] = true;
    diffPut['migrations/platform_phone_07724799679_v1'] = true;
    changed = true;
  }

  if (!store['migrations/disable_signup_default_v1']) {
    const curSite =
      store['settings/site'] && typeof store['settings/site'] === 'object'
        ? (store['settings/site'] as SiteSettings)
        : ({ ...DEFAULT_SITE } as SiteSettings);
    const nextSite: SiteSettings = {
      ...curSite,
      signupEnabled: false,
      su: 0,
    };
    store['settings/site'] = nextSite;
    store['migrations/disable_signup_default_v1'] = true;
    diffPut['settings/site'] = nextSite;
    diffPut['migrations/disable_signup_default_v1'] = true;
    changed = true;
  }

  const samplePartnerKeys = [
    'restaurants/1',
    'restaurants/2',
    'restaurants/3',
    'restaurants/4',
    'restaurants/5',
    'restaurants/6',
    'accounts/acc_r1',
    'accounts/acc_r2',
    'accounts/acc_r3',
    'accounts/acc_r4',
    'accounts/acc_r5',
    'accounts/acc_r6',
    'cats/c1',
    'cats/c2',
    'cats/c3',
    'cats/c4',
    'items/i1',
    'items/i2',
    'items/i3',
    'items/i4',
    'items/i5',
    'items/i6',
    'items/i7',
    'items/i8',
    'items/i9',
  ];
  const sampleRestaurantNames = new Set([
    'مطعم الأصالة العراقي',
    'برجر هاوس بغداد',
    'شاورما الشام والأصيل',
    'مطعم وكباب السندباد',
    'كافيه ومقهى ريحان',
    'مطعم دجلة للمأكولات البحرية',
  ]);
  const samplePartnerPhones = new Set([
    '07701234567',
    '07802345678',
    '07713456789',
    '07814567890',
    '07725678901',
    '07826789012',
  ]);
  const normDigits = (v: unknown) => {
    const d = String(v || '').replace(/\D/g, '');
    return d.startsWith('964') && d.length >= 13 ? `0${d.slice(3)}` : d;
  };
  const purgedRids = new Set<string>(['1', '2', '3', '4', '5', '6']);
  const keysToPurge = new Set<string>(samplePartnerKeys);
  for (const [k, v] of Object.entries(store)) {
    if (!v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/')) {
      const rid = k.slice('restaurants/'.length);
      if (rid === 'demo') continue;
      if (sampleRestaurantNames.has(String(rec.n || '').trim()) || samplePartnerPhones.has(normDigits(rec.ph || rec.ow || ''))) {
        keysToPurge.add(k);
        purgedRids.add(rid);
      }
    }
  }
  for (const [k, v] of Object.entries(store)) {
    if (!v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    if (k.startsWith('accounts/')) {
      const id = k.slice('accounts/'.length);
      if (id.startsWith('acc_admin_') || id === 'acc_menu_demo') continue;
      const rid = String(rec.rid || '');
      const projectName = String(rec.projectName || rec.n || '').trim();
      const ph = normDigits(rec.phone || rec.ph || rec.projectPhone || rec.em || rec.username || '');
      if (purgedRids.has(rid) || sampleRestaurantNames.has(projectName) || samplePartnerPhones.has(ph)) {
        keysToPurge.add(k);
      }
    } else if ((k.startsWith('cats/') || k.startsWith('items/') || k.startsWith('orders/')) && purgedRids.has(String(rec.rid || ''))) {
      keysToPurge.add(k);
    }
  }
  const deletedSampleKeys: string[] = [];
  for (const sk of keysToPurge) {
    if (Object.prototype.hasOwnProperty.call(store, sk)) {
      delete store[sk];
      deletedSampleKeys.push(sk);
      changed = true;
    }
  }
  if (!store['migrations/purged_sample_partners_v8']) {
    store['migrations/purged_sample_partners_v8'] = true;
    diffPut['migrations/purged_sample_partners_v8'] = true;
    changed = true;
  }

  if (!store['migrations/default_light_platform_v1']) {
    const existingSite =
      store['settings/site'] && typeof store['settings/site'] === 'object'
        ? (store['settings/site'] as SiteSettings)
        : ({ ...DEFAULT_SITE } as SiteSettings);
    const nextSite: SiteSettings = { ...existingSite, homeThemeMode: 'light' };
    const existingTheme =
      store['settings/theme'] && typeof store['settings/theme'] === 'object'
        ? (store['settings/theme'] as ThemeSettings)
        : ({ ...DEFAULT_THEME } as ThemeSettings);
    const nextTheme: ThemeSettings = {
      ...DEFAULT_THEME,
      font: existingTheme.font || DEFAULT_THEME.font,
    };
    store['settings/site'] = nextSite;
    store['settings/theme'] = nextTheme;
    store['migrations/default_light_platform_v1'] = true;
    diffPut['settings/site'] = nextSite;
    diffPut['settings/theme'] = nextTheme;
    diffPut['migrations/default_light_platform_v1'] = true;
    changed = true;
  }

  if (!store['migrations/purged_7833239944_v3']) {
    const isTargetPhone7833 = (val: unknown): boolean => {
      const d = String(val || '').replace(/\D/g, '');
      const normalized = d.startsWith('964') && d.length >= 13 ? `0${d.slice(3)}` : d;
      return normalized === '07833239944' || normalized === '7833239944' || normalized === '9647833239944';
    };
    for (const [k, v] of Object.entries(store)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      if (k.startsWith('accounts/')) {
        const isProtectedAdmin =
          k === 'accounts/acc_admin_owner' || rec.admin === true || rec.r === 'admin';
        if (
          !isProtectedAdmin &&
          (isTargetPhone7833(rec.phone) ||
            isTargetPhone7833(rec.projectPhone) ||
            isTargetPhone7833(rec.em) ||
            isTargetPhone7833(rec.username) ||
            isTargetPhone7833(rec.e) ||
            isTargetPhone7833(rec.u))
        ) {
          delete store[k];
          changed = true;
        }
      } else if (k.startsWith('staff/')) {
        if (isTargetPhone7833(rec.phone) || isTargetPhone7833(rec.email)) {
          delete store[k];
          changed = true;
        }
      } else if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/')) {
        if (isTargetPhone7833(rec.ph) || isTargetPhone7833(rec.ow)) {
          store[k] = {
            ...rec,
            ...(isTargetPhone7833(rec.ph) ? { ph: '' } : {}),
            ...(isTargetPhone7833(rec.ow) ? { ow: '' } : {}),
          };
          changed = true;
        }
      }
    }
    store['migrations/purged_7833239944_v3'] = true;
    changed = true;
  }

  if (!store['migrations/hero_iraq_copy_v1']) {
    const existingHome = (store['settings/home'] as HomeSettings | undefined) || DEFAULT_HOME;
    const existingHero = existingHome.hero || DEFAULT_HOME.hero;
    const nextHome: HomeSettings = {
      ...existingHome,
      hero: {
        ...existingHero,
        titleLine1: 'المنيو الأذكى بالعراق',
        titleLine2: 'لمتجرك أو مطعمك',
        title: 'المنيو الأذكى بالعراق لمتجرك أو مطعمك',
        lead: 'أطلق متجرك الآن واستقبل الطلبات',
      },
    };
    store['settings/home'] = nextHome;
    store['migrations/hero_iraq_copy_v1'] = true;
    diffPut['settings/home'] = nextHome;
    diffPut['migrations/hero_iraq_copy_v1'] = true;
    changed = true;
  }

  if (!store['migrations/home_features_2col_v2']) {
    const existingHome = (store['settings/home'] as HomeSettings | undefined) || DEFAULT_HOME;
    const nextHome: HomeSettings = {
      ...DEFAULT_HOME,
      ...existingHome,
      hero: {
        ...DEFAULT_HOME.hero,
        ...(existingHome.hero || {}),
        cta1: 'جرّب المنيو الآن',
        cta1Link: existingHome.hero?.cta1Link === '/menu/demo' || existingHome.hero?.cta1Link === '/cap-burger' ? '/cap' : (existingHome.hero?.cta1Link || '/cap'),
        cta1Visible: true,
      },
      services: DEFAULT_HOME.services,
    };
    store['settings/home'] = nextHome;
    store['migrations/home_features_2col_v2'] = true;
    diffPut['settings/home'] = nextHome;
    diffPut['migrations/home_features_2col_v2'] = true;
    changed = true;
  }

  if (!store['migrations/root_codes_and_disable_google_subdomain_v1']) {
    const curSite =
      store['settings/site'] && typeof store['settings/site'] === 'object'
        ? (store['settings/site'] as SiteSettings)
        : ({ ...DEFAULT_SITE } as SiteSettings);
    const nextSite: SiteSettings = {
      ...curSite,
      googleAuthEnabled: false,
      subdomainRules: {
        enabled: false,
        baseDomain: curSite.subdomainRules?.baseDomain || 'menuplus.io',
        maxLength: curSite.subdomainRules?.maxLength || 32,
        blockedKeywords:
          curSite.subdomainRules?.blockedKeywords?.length
            ? curSite.subdomainRules.blockedKeywords
            : ['admin', 'www', 'api', 'mail', 'root', 'support', 'menu', 'app', 'dashboard', 'billing', 'staff'],
        allowHyphens: curSite.subdomainRules?.allowHyphens !== false,
      },
    };
    store['settings/site'] = nextSite;

    const curHome = (store['settings/home'] as HomeSettings | undefined) || DEFAULT_HOME;
    if (curHome?.hero?.cta1Link === '/menu/demo' || curHome?.hero?.cta1Link === '/cap-burger') {
      store['settings/home'] = {
        ...curHome,
        hero: { ...curHome.hero, cta1Link: '/cap' },
      };
    }

    const takenSlugs = new Set<string>(['cap']);
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('restaurants/') || k.slice('restaurants/'.length).includes('/') || !v || typeof v !== 'object') {
        continue;
      }
      const r = v as Restaurant;
      const rid = k.slice('restaurants/'.length);
      if (rid === 'demo') continue;
      const isFree = r.planId === 'free' || (!r.planId && !r.isPaid);
      const s = sanitizeSlug(r.slug || r.subdomain || '');
      if (!isFree && s && s.length >= 3 && !isReservedSlug(s)) {
        takenSlugs.add(s);
      }
    }
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('restaurants/') || k.slice('restaurants/'.length).includes('/') || !v || typeof v !== 'object') {
        continue;
      }
      const r = v as Restaurant;
      const rid = k.slice('restaurants/'.length);
      if (rid === 'demo') {
        const cleanDemoSlug = sanitizeSlug(r.slug || '');
        store[k] = { ...r, slug: !cleanDemoSlug || cleanDemoSlug === 'cap-burger' ? 'cap' : cleanDemoSlug, subdomain: '', isPaid: true };
        continue;
      }
      const isFree = r.planId === 'free' || (!r.planId && !r.isPaid);
      const s = sanitizeSlug(r.slug || r.subdomain || '');
      let nextSlug = s;
      if (isFree) {
        nextSlug = isValidSixCharCode(s) && !isReservedSlug(s) && !takenSlugs.has(s) ? s : generateRandomMenuCode(takenSlugs);
      } else if (!s || s.length < 3 || isReservedSlug(s)) {
        nextSlug = generateRandomMenuCode(takenSlugs);
      }
      takenSlugs.add(nextSlug);
      store[k] = { ...r, isPaid: !isFree, slug: nextSlug, subdomain: '' };
    }

    store['migrations/root_codes_and_disable_google_subdomain_v1'] = true;
    changed = true;
  }

  if (!store['migrations/zain_font_only_v1']) {
    const curTheme =
      store['settings/theme'] && typeof store['settings/theme'] === 'object'
        ? (store['settings/theme'] as ThemeSettings)
        : ({ ...DEFAULT_THEME } as ThemeSettings);
    const nextTheme: ThemeSettings = {
      ...curTheme,
      font: 'zain',
      typography: {
        ...DEFAULT_TYPOGRAPHY,
      },
    };
    store['settings/theme'] = nextTheme;
    store['migrations/zain_font_only_v1'] = true;
    diffPut['settings/theme'] = nextTheme;
    diffPut['migrations/zain_font_only_v1'] = true;
    changed = true;
  }

  if (!store['migrations/cap_burger_admin_and_owner_nomenu_v1']) {
    const normIraqPhone = (val: unknown): string => {
      const digits = String(val || '').replace(/\D/g, '');
      if (digits.startsWith('964') && digits.length >= 13) return `0${digits.slice(3)}`;
      if (digits.length === 10 && digits.startsWith('7')) return `0${digits}`;
      return digits;
    };
    const isPrimaryOwnerPhoneVal = (val: unknown): boolean => normIraqPhone(val) === '07711448594';
    const isCapBurgerPhoneVal = (val: unknown): boolean => normIraqPhone(val) === '07724799679';

    // 1. Strip any non-demo restaurant owned solely by 07711448594
    const ownerPurgedRids = new Set<string>();
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('restaurants/') || k.slice('restaurants/'.length).includes('/') || !v || typeof v !== 'object') {
        continue;
      }
      const rid = k.slice('restaurants/'.length);
      if (rid === 'demo') continue;
      const r = v as Record<string, unknown>;
      if (
        isPrimaryOwnerPhoneVal(r.ph) ||
        isPrimaryOwnerPhoneVal(r.ow) ||
        isPrimaryOwnerPhoneVal(r.telegramPhone) ||
        String(r.n || '').trim() === '11111111111'
      ) {
        ownerPurgedRids.add(rid);
        delete store[k];
        deletedSampleKeys.push(k);
        changed = true;
      }
    }
    if (ownerPurgedRids.size > 0) {
      for (const [k, v] of Object.entries(store)) {
        if (!v || typeof v !== 'object') continue;
        const rec = v as Record<string, unknown>;
        const recRid = String(rec.rid || rec.parentRid || '').trim();
        if (
          (k.startsWith('restaurants/') ||
            k.startsWith('cats/') ||
            k.startsWith('items/') ||
            k.startsWith('orders/') ||
            k.startsWith('reports/')) &&
          recRid &&
          ownerPurgedRids.has(recRid)
        ) {
          delete store[k];
          deletedSampleKeys.push(k);
          changed = true;
        }
      }
    }

    // 2. Keep 07711448594 menu-free (platform owner only)
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('accounts/') || !v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      const id = k.slice('accounts/'.length);
      const isPrimary =
        id === 'acc_admin_owner' ||
        isPrimaryOwnerPhoneVal(rec.phone) ||
        isPrimaryOwnerPhoneVal(rec.ph) ||
        isPrimaryOwnerPhoneVal(rec.u) ||
        isPrimaryOwnerPhoneVal(rec.username) ||
        isPrimaryOwnerPhoneVal(rec.em);
      if (!isPrimary) continue;
      const cleanedAcc: Record<string, unknown> = {
        ...rec,
        id,
        n: String(rec.n || '').trim() === '11111111111' || !String(rec.n || '').trim() ? 'مدير المنصة' : rec.n,
        projectName: 'إدارة المنصة',
        r: 'admin',
        role: 'owner',
        admin: true,
        active: true,
        isActive: true,
        isProtected: true,
      };
      delete cleanedAcc.rid;
      delete cleanedAcc.extraRids;
      delete cleanedAcc.projectType;
      store[k] = cleanedAcc;
      diffPut[k] = cleanedAcc;
      changed = true;
    }

    // 3. Ensure protected Cap Burger demo platform manager account (07724799679)
    const existingCapDemo =
      (store['accounts/acc_menu_demo'] as Record<string, unknown> | undefined) || undefined;
    let preservedPw = existingCapDemo?.pw || existingCapDemo?.passwordHash;
    let preservedTelegramChatId = existingCapDemo?.telegramChatId;
    let preservedTelegramUsername = existingCapDemo?.telegramUsername;
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('accounts/') || k === 'accounts/acc_menu_demo' || !v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      if (
        isCapBurgerPhoneVal(rec.phone) ||
        isCapBurgerPhoneVal(rec.ph) ||
        isCapBurgerPhoneVal(rec.u) ||
        isCapBurgerPhoneVal(rec.username) ||
        isCapBurgerPhoneVal(rec.em)
      ) {
        if (!preservedPw) preservedPw = rec.pw || rec.passwordHash;
        if (!preservedTelegramChatId) preservedTelegramChatId = rec.telegramChatId;
        if (!preservedTelegramUsername) preservedTelegramUsername = rec.telegramUsername;
        delete store[k];
        deletedSampleKeys.push(k);
        changed = true;
      }
    }
    const nextCapDemoAcc: Record<string, unknown> = {
      ...(existingCapDemo || {}),
      id: 'acc_menu_demo',
      u: '07724799679',
      username: '07724799679',
      phone: '07724799679',
      ph: '07724799679',
      em: '07724799679',
      n: 'كاب برجر',
      projectName: 'كاب برجر',
      projectType: 'restaurant',
      rid: 'demo',
      r: 'admin',
      role: 'owner',
      admin: true,
      active: true,
      isActive: true,
      isProtected: true,
      roleTitle: 'مدير المنصة - كاب برجر',
      createdAt: String(existingCapDemo?.createdAt || today()),
      ...(preservedPw ? { pw: preservedPw, passwordHash: preservedPw } : {}),
      ...(preservedTelegramChatId ? { telegramChatId: preservedTelegramChatId } : {}),
      ...(preservedTelegramUsername ? { telegramUsername: preservedTelegramUsername } : {}),
    };
    store['accounts/acc_menu_demo'] = nextCapDemoAcc;
    diffPut['accounts/acc_menu_demo'] = nextCapDemoAcc;

    store['migrations/cap_burger_admin_and_owner_nomenu_v1'] = true;
    diffPut['migrations/cap_burger_admin_and_owner_nomenu_v1'] = true;
    changed = true;
  }

  if (!store['migrations/dedupe_primary_owner_single_account_v1']) {
    const normOwnerPhone = (val: unknown): string => {
      const d = String(val || '').replace(/\D/g, '');
      if (d.startsWith('964') && d.length >= 13) return `0${d.slice(3)}`;
      if (d.length === 10 && d.startsWith('7')) return `0${d}`;
      return d;
    };
    const primaryKeys: Array<{ key: string; id: string; rec: Record<string, unknown> }> = [];
    for (const [k, v] of Object.entries(store)) {
      if (!k.startsWith('accounts/') || !v || typeof v !== 'object') continue;
      const id = k.slice('accounts/'.length);
      const rec = v as Record<string, unknown>;
      const matches =
        id === 'acc_admin_owner' ||
        [rec.phone, rec.ph, rec.u, rec.username, rec.em, rec.e].some(
          (c) => normOwnerPhone(c) === '07711448594'
        );
      if (matches) {
        primaryKeys.push({ key: k, id, rec });
      }
    }
    if (primaryKeys.length > 0) {
      const canonical = primaryKeys.find((x) => x.id === 'acc_admin_owner')?.rec || primaryKeys[0].rec;
      const singleOwnerAcc: Record<string, unknown> = {
        ...canonical,
        id: 'acc_admin_owner',
        u: '07711448594',
        username: '07711448594',
        phone: '07711448594',
        ph: '07711448594',
        em: '07711448594',
        n: 'مدير المنصة',
        projectName: 'إدارة المنصة',
        r: 'admin',
        role: 'owner',
        admin: true,
        active: true,
        isActive: true,
        isProtected: true,
      };
      delete singleOwnerAcc.rid;
      delete singleOwnerAcc.extraRids;
      delete singleOwnerAcc.projectType;
      store['accounts/acc_admin_owner'] = singleOwnerAcc;
      diffPut['accounts/acc_admin_owner'] = singleOwnerAcc;
      for (const item of primaryKeys) {
        if (item.id !== 'acc_admin_owner') {
          delete store[item.key];
          deletedSampleKeys.push(item.key);
        }
      }
      changed = true;
    }
    store['migrations/dedupe_primary_owner_single_account_v1'] = true;
    diffPut['migrations/dedupe_primary_owner_single_account_v1'] = true;
    changed = true;
  }

  if (!store['migrations/remove_free_plan_v1']) {
    const curHome = (store['settings/home'] as HomeSettings | undefined) || DEFAULT_HOME;
    const curPricing = { ...(curHome.pricing || DEFAULT_HOME.pricing) } as Record<string, unknown>;
    delete curPricing.freeBadge;
    delete curPricing.freeCta;
    if (typeof curPricing.sub !== 'string' || /مجان|مجانية/i.test(curPricing.sub)) {
      curPricing.sub = DEFAULT_HOME.pricing.sub;
    }
    const curNav = { ...(curHome.nav || DEFAULT_HOME.nav) };
    if (curNav.modalSignup === 'إنشاء حساب مجاني') {
      curNav.modalSignup = 'إنشاء حساب';
    }
    const curHero = { ...(curHome.hero || DEFAULT_HOME.hero) };
    if (typeof curHero.cta1 === 'string' && /مجانا|مجاناً/i.test(curHero.cta1)) {
      curHero.cta1 = 'جرّب المنيو الآن';
    }
    const curFaqItems = Array.isArray(curHome.faq?.items)
      ? curHome.faq.items.map((item) =>
          item.id === 'faq_5' || /الباقة المجانية|أبدأ مجاناً/i.test(`${item.q || ''} ${item.a || ''}`)
            ? {
                ...item,
                q: DEFAULT_HOME.faq!.items[4].q,
                a: DEFAULT_HOME.faq!.items[4].a,
              }
            : item
        )
      : DEFAULT_HOME.faq!.items;
    const nextHome: HomeSettings = {
      ...curHome,
      nav: curNav,
      hero: curHero,
      pricing: curPricing as HomeSettings['pricing'],
      faq: {
        enabled: curHome.faq?.enabled !== false,
        title: curHome.faq?.title || DEFAULT_HOME.faq!.title,
        sub: curHome.faq?.sub || DEFAULT_HOME.faq!.sub,
        items: curFaqItems,
      },
    };
    store['settings/home'] = nextHome;
    diffPut['settings/home'] = nextHome;
    store['migrations/remove_free_plan_v1'] = true;
    diffPut['migrations/remove_free_plan_v1'] = true;
    changed = true;
  }

  if (!store['migrations/demo_slug_cap_v1']) {
    const curDemo = store['restaurants/demo'] as Restaurant | undefined;
    if (curDemo && (!curDemo.slug || curDemo.slug === 'cap-burger')) {
      const nextDemo: Restaurant = {
        ...curDemo,
        slug: 'cap',
        ...(curDemo.subdomain === 'cap-burger' ? { subdomain: '' } : {}),
      };
      store['restaurants/demo'] = nextDemo;
      diffPut['restaurants/demo'] = nextDemo;
    }
    const curHome = store['settings/home'] as HomeSettings | undefined;
    const rawCta = String(curHome?.hero?.cta1Link || '').trim();
    if (
      curHome?.hero &&
      (rawCta === '/cap-burger' ||
        rawCta === 'cap-burger' ||
        /^https?:\/\/(www\.)?menuplus\.io\/cap-burger\/?$/i.test(rawCta))
    ) {
      const nextHome: HomeSettings = {
        ...curHome,
        hero: {
          ...curHome.hero,
          cta1Link: '/cap',
        },
      };
      store['settings/home'] = nextHome;
      diffPut['settings/home'] = nextHome;
    }
    store['migrations/demo_slug_cap_v1'] = true;
    diffPut['migrations/demo_slug_cap_v1'] = true;
    changed = true;
  }

  if (changed) {
    saveStore(store);
    if (diffPut['settings/theme'] && typeof document !== 'undefined') {
      applyScopedTheme();
    }
    if (syncRemote) {
      void pushDbDiff({
        ...(Object.keys(diffPut).length > 0 ? { put: diffPut } : {}),
        ...(deletedSampleKeys.length > 0 ? { del: deletedSampleKeys } : {}),
      });
    }
  }
}

let inFlightSyncPromise: Promise<boolean> | null = null;

function isKeyLocallyProtected(k: string, fetchStartedAt: number): boolean {
  const writeTs = recentLocalWriteTs.get(k);
  if (writeTs !== undefined && writeTs >= fetchStartedAt - 6000) {
    return true;
  }
  return (
    activePushKeys.has(k) ||
    Object.prototype.hasOwnProperty.call(queuedPut, k) ||
    queuedDel.has(k)
  );
}

function mergeRemoteRecordsIntoStore(
  remote: StoreData,
  fetchStartedAt: number,
  options?: {
    pruneUnauthPrivate?: boolean;
    replaceExistingScope?: boolean;
    scopeMode?: 'menu' | 'dashboard' | 'full';
    scopeRids?: string[];
    scopeSlug?: string;
    pruneOrders?: boolean;
  }
): void {
  const curSes = getSession();
  const latestLocal = loadStore();
  const cleanedLocal: StoreData = { ...latestLocal };
  if (options?.pruneUnauthPrivate && !curSes) {
    for (const k of Object.keys(cleanedLocal)) {
      if (
        (k.startsWith('accounts/') &&
          !k.startsWith('accounts/acc_admin_') &&
          k !== 'accounts/acc_menu_demo') ||
        k.startsWith('staff/')
      ) {
        delete cleanedLocal[k];
      }
    }
  }

  const scopeMode = options?.scopeMode || (options?.replaceExistingScope ? 'full' : undefined);
  if (scopeMode === 'menu' || scopeMode === 'dashboard') {
    const authRids = new Set<string>();
    for (const r of options?.scopeRids || []) {
      const cleanR = String(r || '').trim();
      if (cleanR) authRids.add(cleanR);
    }
    const authSlugs = new Set<string>();
    if (options?.scopeSlug) {
      const s = sanitizeSlug(options.scopeSlug);
      if (s) authSlugs.add(s);
    }
    for (const [k, v] of Object.entries(remote)) {
      if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/') && v && typeof v === 'object') {
        const rid = k.slice('restaurants/'.length).trim();
        if (rid) authRids.add(rid);
        const r = v as Partial<Restaurant>;
        const s1 = sanitizeSlug(String(r.slug || ''));
        const s2 = sanitizeSlug(String(r.subdomain || ''));
        if (s1) authSlugs.add(s1);
        if (s2) authSlugs.add(s2);
      }
    }

    const prunedDuplicateRids = new Set<string>();
    for (const [k, v] of Object.entries(cleanedLocal)) {
      if (isKeyLocallyProtected(k, fetchStartedAt)) continue;
      if (k.startsWith('restaurants/') && !k.slice('restaurants/'.length).includes('/') && v && typeof v === 'object') {
        const rid = k.slice('restaurants/'.length).trim();
        if (!rid || authRids.has(rid)) continue;
        const r = v as Partial<Restaurant>;
        const s1 = sanitizeSlug(String(r.slug || ''));
        const s2 = sanitizeSlug(String(r.subdomain || ''));
        if ((s1 && authSlugs.has(s1)) || (s2 && authSlugs.has(s2))) {
          delete cleanedLocal[k];
          prunedDuplicateRids.add(rid);
        }
      }
    }

    const scopedRidSet = new Set<string>([...authRids, ...prunedDuplicateRids]);
    for (const [k, v] of Object.entries(cleanedLocal)) {
      if (isKeyLocallyProtected(k, fetchStartedAt)) continue;
      const isCatalogKey = k.startsWith('cats/') || k.startsWith('items/');
      const isDashScopedKey =
        scopeMode === 'dashboard' &&
        (k.startsWith('reports/') ||
          k.startsWith('loyalty/') ||
          (Boolean(options?.pruneOrders) && k.startsWith('orders/')));
      if (!isCatalogKey && !isDashScopedKey) continue;
      if (!v || typeof v !== 'object') continue;
      const recRid = String((v as { rid?: unknown }).rid || '').trim();
      if (recRid && scopedRidSet.has(recRid) && !Object.prototype.hasOwnProperty.call(remote, k)) {
        delete cleanedLocal[k];
      }
    }
  } else if (scopeMode === 'full') {
    for (const k of Object.keys(cleanedLocal)) {
      if (isKeyLocallyProtected(k, fetchStartedAt)) continue;
      const isAuthoritativeFullPrefix =
        k.startsWith('restaurants/') ||
        k.startsWith('cats/') ||
        k.startsWith('items/') ||
        k.startsWith('reports/') ||
        k.startsWith('loyalty/') ||
        (Boolean(curSes) && k.startsWith('orders/'));
      if (isAuthoritativeFullPrefix && !Object.prototype.hasOwnProperty.call(remote, k)) {
        delete cleanedLocal[k];
      }
    }
  }

  const merged: StoreData = { ...cleanedLocal, ...remote };
  // Protect any key written locally right before/during fetch or still queued/in-flight
  for (const [k, writeTs] of recentLocalWriteTs.entries()) {
    const isQueuedOrInFlight =
      activePushKeys.has(k) ||
      Object.prototype.hasOwnProperty.call(queuedPut, k) ||
      queuedDel.has(k);
    if (isQueuedOrInFlight || writeTs >= fetchStartedAt - 6000) {
      if (Object.prototype.hasOwnProperty.call(cleanedLocal, k)) {
        merged[k] = cleanedLocal[k];
      } else {
        delete merged[k];
      }
    }
  }
  const localDemo = latestLocal['restaurants/demo'] as Restaurant | undefined;
  const remoteDemo = remote['restaurants/demo'] as Restaurant | undefined;
  if (localDemo?.demoVersion === 'cap_burger_menux_v15' && remoteDemo?.demoVersion !== 'cap_burger_menux_v15') {
    merged['restaurants/demo'] = localDemo;
  }
  memoryDb = merged;
  saveStore(merged);
  lastServerSyncAt = Date.now();
}

export async function syncFromServer(force = false): Promise<boolean> {
  if (!force && inFlightSyncPromise) {
    return inFlightSyncPromise;
  }
  try {
    if (
      !force &&
      lastServerSyncAt > 0 &&
      Date.now() - lastServerSyncAt < CLIENT_CACHE_TTL_MS &&
      !activePushPromise
    ) {
      return true;
    }
  } catch {
    // ignore TTL check fallback
  }

  const runSync = (async (): Promise<boolean> => {
    await flushPendingDbSync();
    const fetchStartedAt = Date.now();
    let remoteSynced = false;
    if (typeof fetch !== 'undefined') {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId =
        controller && typeof window !== 'undefined'
          ? window.setTimeout(() => controller.abort(), DB_FETCH_TIMEOUT_MS)
          : null;
      try {
        const versionQuery = !force && lastStoreVersion > 0 ? `?v=${lastStoreVersion}` : '';
        const res = await fetch(`/api/db${versionQuery}`, {
          cache: 'no-store',
          credentials: 'include',
          headers: getAuthHeaders(),
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (res.ok) {
          remoteSynced = true;
          const headerVer = Number(res.headers.get('X-Store-Version') || 0);
          const remote = (await res.json()) as StoreData & { unchanged?: boolean; version?: number };
          const resolvedVer = Number(remote?.version || headerVer || 0);
          if (remote?.unchanged) {
            if (resolvedVer > 0) lastStoreVersion = resolvedVer;
            lastServerSyncAt = Date.now();
            return true;
          }
          if (remote && typeof remote === 'object' && Object.keys(remote).length > 0) {
            mergeRemoteRecordsIntoStore(remote, fetchStartedAt, {
              pruneUnauthPrivate: true,
              scopeMode: 'full',
            });
            if (resolvedVer > 0) lastStoreVersion = resolvedVer;
          }
        }
      } catch {
        // standalone offline mode or timeout
      } finally {
        if (timeoutId !== null && typeof window !== 'undefined') {
          window.clearTimeout(timeoutId);
        }
      }
    }
    migrateBrandInStore(loadStore(), remoteSynced && Boolean(getSession()));
    ensureDemoRestaurant();
    applyScopedTheme();
    return true;
  })().finally(() => {
    if (inFlightSyncPromise === runSync) {
      inFlightSyncPromise = null;
    }
  });

  inFlightSyncPromise = runSync;
  return runSync;
}

const inFlightMenuFetch = new Map<
  string,
  Promise<{ ok: boolean; unchanged?: boolean; rid?: string; slug?: string }>
>();

export async function fetchPublicMenuFast(
  slugOrId: string,
  opts?: { force?: boolean; onlyIfChanged?: boolean; bypassTtl?: boolean }
): Promise<{ ok: boolean; unchanged?: boolean; rid?: string; slug?: string }> {
  const clean = String(slugOrId || '').trim();
  if (!clean) return { ok: false };
  const cacheKey = clean.toLowerCase();
  if (!opts?.force && !opts?.bypassTtl && !activePushPromise) {
    try {
      const lastFetched = loadedMenuFetchedAtByKey.get(cacheKey) || 0;
      if (lastFetched > 0 && Date.now() - lastFetched < CLIENT_CACHE_TTL_MS) {
        const localRest = resolveRestaurantByIdOrSlug(clean);
        if (localRest) {
          return { ok: true, unchanged: true, rid: localRest.id, slug: localRest.slug };
        }
      }
    } catch {
      // ignore TTL read failure
    }
  }
  const existingPromise = !opts?.force ? inFlightMenuFetch.get(cacheKey) : undefined;
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<{ ok: boolean; unchanged?: boolean; rid?: string; slug?: string }> => {
    if (typeof fetch === 'undefined') {
      const localRest = resolveRestaurantByIdOrSlug(clean);
      return localRest ? { ok: true, unchanged: true, rid: localRest.id, slug: localRest.slug } : { ok: false };
    }
    const fetchStartedAt = Date.now();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 12000)
        : null;
    try {
      const knownMenuVer = loadedMenuVersionByKey.get(cacheKey) || 0;
      const vQuery = opts?.onlyIfChanged && knownMenuVer > 0 ? `?v=${knownMenuVer}` : '';
      const res = await fetch(`/api/public/menu/${encodeURIComponent(clean)}${vQuery}`, {
        cache: 'no-store',
        credentials: 'include',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        if (res.status === 404) return { ok: false };
        const fallback = resolveRestaurantByIdOrSlug(clean);
        return fallback ? { ok: true, unchanged: true, rid: fallback.id, slug: fallback.slug } : { ok: false };
      }
      const data = (await res.json()) as {
        ok?: boolean;
        unchanged?: boolean;
        version?: number;
        buildId?: string;
        rid?: string;
        slug?: string;
        records?: StoreData;
      };
      const serverBuildId = String(data.buildId || res.headers.get('X-App-Build') || '').trim();
      const clientBuildId =
        typeof window !== 'undefined'
          ? String((window as { __MENUPLUS_BUILD__?: string }).__MENUPLUS_BUILD__ || '').trim()
          : '';
      if (
        typeof window !== 'undefined' &&
        serverBuildId &&
        clientBuildId &&
        serverBuildId !== clientBuildId
      ) {
        try {
          const reloadKey = `menuplus_build_reload_${serverBuildId}`;
          if (!window.sessionStorage.getItem(reloadKey)) {
            window.sessionStorage.setItem(reloadKey, '1');
            if ('serviceWorker' in navigator) {
              await navigator.serviceWorker
                .getRegistrations()
                .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => false))))
                .catch(() => {});
            }
            if (typeof caches !== 'undefined') {
              await caches
                .keys()
                .then((keys) => Promise.all(keys.map((k) => caches.delete(k).catch(() => false))))
                .catch(() => {});
            }
            const nextUrl = new URL(window.location.href);
            nextUrl.searchParams.set('_v', serverBuildId);
            window.location.replace(nextUrl.toString());
            return { ok: true, rid: data.rid, slug: data.slug };
          }
        } catch {
          // ignore WebView storage/navigation errors
        }
      }
      const fetchedNow = Date.now();
      loadedMenuFetchedAtByKey.set(cacheKey, fetchedNow);
      if (data.rid) loadedMenuFetchedAtByKey.set(String(data.rid).toLowerCase(), fetchedNow);
      if (data.slug) loadedMenuFetchedAtByKey.set(String(data.slug).toLowerCase(), fetchedNow);

      if (data.unchanged) {
        const localRest = resolveRestaurantByIdOrSlug(clean);
        return { ok: true, unchanged: true, rid: localRest?.id || data.rid, slug: localRest?.slug || data.slug };
      }
      if (data.records && typeof data.records === 'object') {
        mergeRemoteRecordsIntoStore(data.records, fetchStartedAt, {
          scopeMode: 'menu',
          scopeRids: data.rid ? [data.rid] : [],
          scopeSlug: data.slug || clean,
        });
        const isDemoTarget =
          cacheKey === 'demo' ||
          cacheKey === 'cap' ||
          cacheKey === 'cap-burger' ||
          String(data.rid || '').trim().toLowerCase() === 'demo' ||
          String(data.slug || '').trim().toLowerCase() === 'cap' ||
          String(data.slug || '').trim().toLowerCase() === 'cap-burger';
        if (isDemoTarget) {
          ensureDemoRestaurant();
        }
        applyScopedTheme();
        if (data.version && data.version > 0) {
          loadedMenuVersionByKey.set(cacheKey, data.version);
          if (data.rid) loadedMenuVersionByKey.set(String(data.rid).toLowerCase(), data.version);
          if (data.slug) loadedMenuVersionByKey.set(String(data.slug).toLowerCase(), data.version);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
        }
      }
      return { ok: true, unchanged: false, rid: data.rid, slug: data.slug };
    } catch {
      const localRest = resolveRestaurantByIdOrSlug(clean);
      return localRest ? { ok: true, unchanged: true, rid: localRest.id, slug: localRest.slug } : { ok: false };
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      inFlightMenuFetch.delete(cacheKey);
    }
  })();

  inFlightMenuFetch.set(cacheKey, task);
  return task;
}

let inFlightHomeFetch: Promise<{ ok: boolean; unchanged?: boolean }> | null = null;

export async function fetchPublicHomeFast(opts?: {
  force?: boolean;
  onlyIfChanged?: boolean;
  bypassTtl?: boolean;
}): Promise<{ ok: boolean; unchanged?: boolean }> {
  loadStore();
  if (!opts?.force && !opts?.bypassTtl && !activePushPromise) {
    if (lastHomeBootAt > 0 && Date.now() - lastHomeBootAt < CLIENT_CACHE_TTL_MS && getSite()?.n) {
      return { ok: true, unchanged: true };
    }
  }
  if (!opts?.force && inFlightHomeFetch) return inFlightHomeFetch;

  const task = (async (): Promise<{ ok: boolean; unchanged?: boolean }> => {
    if (typeof fetch === 'undefined') {
      return { ok: Boolean(getSite()?.n) };
    }
    const fetchStartedAt = Date.now();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 8000)
        : null;
    try {
      const vQuery = opts?.onlyIfChanged && lastHomeVersion > 0 ? `?v=${lastHomeVersion}` : '';
      const res = await fetch(`/api/public/home-bootstrap${vQuery}`, {
        cache: 'no-store',
        credentials: 'include',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) {
        return { ok: Boolean(getSite()?.n) };
      }
      const data = (await res.json()) as {
        ok?: boolean;
        unchanged?: boolean;
        version?: number;
        records?: StoreData;
      };
      if (data.version && data.version > 0) {
        lastHomeVersion = data.version;
      }
      lastHomeBootAt = Date.now();
      if (data.unchanged) {
        return { ok: true, unchanged: true };
      }
      if (data.records && typeof data.records === 'object') {
        mergeRemoteRecordsIntoStore(data.records, fetchStartedAt);
        ensureDemoRestaurant();
        applyScopedTheme();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
        }
      }
      return { ok: true };
    } catch {
      return { ok: Boolean(getSite()?.n) };
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      inFlightHomeFetch = null;
    }
  })();

  inFlightHomeFetch = task;
  return task;
}

let inFlightDashBoot: Promise<{
  ok: boolean;
  unchanged?: boolean;
  unauthorized?: boolean;
  forbidden?: boolean;
  targetRid?: string;
  session?: Session | null;
  ordersTruncated?: boolean;
  totalOrdersCount?: number;
}> | null = null;

export async function fetchDashboardBootstrapFast(opts?: {
  rid?: string;
  slug?: string;
  force?: boolean;
  onlyIfChanged?: boolean;
  bypassTtl?: boolean;
}): Promise<{
  ok: boolean;
  unchanged?: boolean;
  unauthorized?: boolean;
  forbidden?: boolean;
  targetRid?: string;
  session?: Session | null;
  ordersTruncated?: boolean;
  totalOrdersCount?: number;
}> {
  const scopeKey = String(opts?.rid || opts?.slug || '__default__').trim();
  if (!opts?.force && !opts?.bypassTtl && !activePushPromise) {
    try {
      const lastBoot = lastDashBootAtByRid.get(scopeKey) || 0;
      if (lastBoot > 0 && Date.now() - lastBoot < CLIENT_CACHE_TTL_MS) {
        const curSes = getSession();
        if (curSes) {
          const meta = ordersArchiveMetaByRid.get(opts?.rid || curSes.rid || scopeKey);
          return {
            ok: true,
            unchanged: true,
            targetRid: opts?.rid || curSes.rid || undefined,
            session: curSes,
            ...(meta ? { ordersTruncated: meta.ordersTruncated, totalOrdersCount: meta.totalOrdersCount } : {}),
          };
        }
      }
    } catch {
      // ignore cache fallback
    }
  }

  if (!opts?.force && inFlightDashBoot) return inFlightDashBoot;

  const task = (async () => {
    if (typeof fetch === 'undefined') {
      return { ok: Boolean(getSession()), session: getSession() };
    }
    const fetchStartedAt = Date.now();
    const params = new URLSearchParams();
    if (opts?.slug) params.set('slug', opts.slug);
    if (opts?.rid) params.set('rid', opts.rid);
    if (opts?.onlyIfChanged && lastStoreVersion > 0) params.set('v', String(lastStoreVersion));
    const qs = params.toString();

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 5500)
        : null;
    try {
      const res = await fetch(`/api/dashboard/bootstrap${qs ? `?${qs}` : ''}`, {
        cache: 'no-store',
        credentials: 'include',
        headers: getAuthHeaders(),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.status === 401) {
        setAuthToken(null);
        setLocalSessionOnly(null);
        return { ok: false, unauthorized: true, session: null };
      }
      if (res.status === 403) {
        return { ok: false, forbidden: true, session: getSession() };
      }
      if (!res.ok) {
        return { ok: false, session: getSession() };
      }
      const data = (await res.json()) as {
        ok?: boolean;
        unchanged?: boolean;
        version?: number;
        targetRid?: string;
        ownedRids?: string[];
        session?: Session | null;
        ordersTruncated?: boolean;
        totalOrdersCount?: number;
        records?: StoreData;
      };
      if (data.version && data.version > 0) {
        lastStoreVersion = data.version;
      }
      const now = Date.now();
      lastDashBootAtByRid.set(scopeKey, now);
      if (data.targetRid) {
        lastDashBootAtByRid.set(data.targetRid, now);
      }

      let nextSes = getSession();
      if (data.session) {
        nextSes = setLocalSessionOnly(data.session);
      }
      const effectiveRid = String(data.targetRid || opts?.rid || nextSes?.rid || '').trim();
      if (data.unchanged) {
        const meta = effectiveRid ? ordersArchiveMetaByRid.get(effectiveRid) : undefined;
        return {
          ok: true,
          unchanged: true,
          targetRid: data.targetRid,
          session: nextSes,
          ...(meta ? { ordersTruncated: meta.ordersTruncated, totalOrdersCount: meta.totalOrdersCount } : {}),
        };
      }
      if (effectiveRid && typeof data.ordersTruncated === 'boolean') {
        const prevMeta = ordersArchiveMetaByRid.get(effectiveRid);
        const alreadyLoadedAll = Boolean(prevMeta?.loadedAll);
        ordersArchiveMetaByRid.set(effectiveRid, {
          ordersTruncated: alreadyLoadedAll ? false : data.ordersTruncated,
          totalOrdersCount: Number(data.totalOrdersCount || 0),
          loadedAll: alreadyLoadedAll || !data.ordersTruncated,
        });
      }
      if (data.records && typeof data.records === 'object') {
        mergeRemoteRecordsIntoStore(data.records, fetchStartedAt, {
          scopeMode: 'dashboard',
          scopeRids: [
            ...(Array.isArray(data.ownedRids) ? data.ownedRids : []),
            ...(effectiveRid ? [effectiveRid] : []),
          ],
          pruneOrders: data.ordersTruncated === false,
        });
        ensureDemoRestaurant();
        applyScopedTheme();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
        }
      }
      const meta = effectiveRid ? ordersArchiveMetaByRid.get(effectiveRid) : undefined;
      return {
        ok: true,
        targetRid: data.targetRid,
        session: nextSes,
        ...(meta ? { ordersTruncated: meta.ordersTruncated, totalOrdersCount: meta.totalOrdersCount } : {}),
      };
    } catch {
      return { ok: false, session: getSession() };
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    }
  })();

  inFlightDashBoot = task;
  return task.finally(() => {
    if (inFlightDashBoot === task) inFlightDashBoot = null;
  });
}

export function getOrdersArchiveMeta(rid: string): {
  ordersTruncated: boolean;
  totalOrdersCount: number;
  loadedAll: boolean;
} {
  const cleanRid = String(rid || '').trim();
  const existing = cleanRid ? ordersArchiveMetaByRid.get(cleanRid) : undefined;
  return existing || { ordersTruncated: false, totalOrdersCount: 0, loadedAll: true };
}

export async function fetchDashboardOrdersArchive(
  rid: string
): Promise<{ ok: boolean; totalCount?: number }> {
  const cleanRid = String(rid || '').trim();
  if (!cleanRid || typeof fetch === 'undefined') return { ok: false };
  const fetchStartedAt = Date.now();
  try {
    const res = await fetch(
      `/api/dashboard/orders?rid=${encodeURIComponent(cleanRid)}&scope=all`,
      {
        cache: 'no-store',
        credentials: 'include',
        headers: getAuthHeaders(),
      }
    );
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as {
      ok?: boolean;
      totalCount?: number;
      records?: StoreData;
    };
    if (!data.ok) return { ok: false };
    if (data.records && typeof data.records === 'object') {
      mergeRemoteRecordsIntoStore(data.records, fetchStartedAt);
    }
    const totalCount = Number(data.totalCount || 0);
    ordersArchiveMetaByRid.set(cleanRid, {
      ordersTruncated: false,
      totalOrdersCount: totalCount,
      loadedAll: true,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
    }
    return { ok: true, totalCount };
  } catch {
    return { ok: false };
  }
}

export async function fetchPopularItemsCached(
  rid: string,
  opts?: { force?: boolean }
): Promise<Record<string, number>> {
  const cleanRid = String(rid || '').trim();
  if (!cleanRid || typeof fetch === 'undefined') return {};
  try {
    const cached = popularItemsCacheByRid.get(cleanRid);
    if (!opts?.force && cached && Date.now() - cached.fetchedAt < CLIENT_CACHE_TTL_MS) {
      return cached.counts;
    }
  } catch {
    // ignore cache read failure
  }
  const existing = !opts?.force ? inFlightPopularFetch.get(cleanRid) : undefined;
  if (existing) return existing;

  const task = (async (): Promise<Record<string, number>> => {
    try {
      const res = await fetch(`/api/public/popular-items/${encodeURIComponent(cleanRid)}`);
      if (!res.ok) return {};
      const data = (await res.json().catch(() => null)) as {
        counts?: Record<string, number>;
      } | null;
      const counts =
        data && data.counts && typeof data.counts === 'object' ? data.counts : {};
      popularItemsCacheByRid.set(cleanRid, { counts, fetchedAt: Date.now() });
      return counts;
    } catch {
      return popularItemsCacheByRid.get(cleanRid)?.counts || {};
    } finally {
      inFlightPopularFetch.delete(cleanRid);
    }
  })();

  inFlightPopularFetch.set(cleanRid, task);
  return task;
}

interface RealtimeChannelEntry {
  listeners: Set<(ev: { version?: number; rids?: string[] }) => void>;
  timer: number | null;
  lastVersion: number | null;
  inFlight: boolean;
  lastCheckedAt: number;
  stopped: boolean;
  cleanup: () => void;
}

const activeRealtimeChannels = new Map<string, RealtimeChannelEntry>();

export function subscribeServerRealtime(opts: {
  scope: 'dashboard' | 'menu';
  rid?: string;
  onUpdate: (ev: { version?: number; rids?: string[] }) => void;
}): () => void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return () => {};
  }

  const cleanRid = String(opts.rid || '').trim();
  const channelKey = `${opts.scope}:${cleanRid || '*'}`;
  let entry = activeRealtimeChannels.get(channelKey);

  if (!entry) {
    const intervalMs = opts.scope === 'dashboard' ? 5_000 : 45_000;
    let sseSource: EventSource | null = null;
    let sseReconnectTimer: number | null = null;
    let sseConnected = false;
    let sseRetryCount = 0;

    const newEntry: RealtimeChannelEntry = {
      listeners: new Set(),
      timer: null,
      lastVersion: null,
      inFlight: false,
      lastCheckedAt: 0,
      stopped: false,
      cleanup: () => {},
    };

    const notifyListeners = (ev: { version?: number; rids?: string[] }) => {
      invalidateClientCaches();
      for (const cb of Array.from(newEntry.listeners)) {
        try {
          cb(ev);
        } catch {
          // ignore listener errors
        }
      }
    };

    const closeSse = () => {
      sseConnected = false;
      if (sseReconnectTimer !== null) {
        window.clearTimeout(sseReconnectTimer);
        sseReconnectTimer = null;
      }
      if (sseSource) {
        try {
          sseSource.close();
        } catch {
          // ignore
        }
        sseSource = null;
      }
    };

    const connectSse = () => {
      if (newEntry.stopped || opts.scope !== 'dashboard' || typeof EventSource === 'undefined') return;
      closeSse();
      try {
        const params = new URLSearchParams({ scope: 'dashboard' });
        if (cleanRid) params.set('rid', cleanRid);
        const es = new EventSource(`/api/realtime/events?${params.toString()}`, {
          withCredentials: true,
        });
        sseSource = es;

        es.addEventListener('ready', (msgEvent) => {
          sseConnected = true;
          sseRetryCount = 0;
          try {
            const payload = JSON.parse((msgEvent as MessageEvent).data || '{}') as { version?: number };
            const ver = Number(payload?.version || 0);
            if (Number.isFinite(ver) && ver > 0) {
              if (newEntry.lastVersion !== null && ver !== newEntry.lastVersion) {
                newEntry.lastVersion = ver;
                notifyListeners({ version: ver });
              } else if (newEntry.lastVersion === null) {
                newEntry.lastVersion = ver;
              }
            }
          } catch {
            // ignore parse errors
          }
        });

        es.addEventListener('update', (msgEvent) => {
          sseConnected = true;
          sseRetryCount = 0;
          try {
            const payload = JSON.parse((msgEvent as MessageEvent).data || '{}') as {
              version?: number;
              rids?: string[];
            };
            const ver = Number(payload?.version || 0);
            if (Number.isFinite(ver) && ver > 0) {
              newEntry.lastVersion = ver;
            }
            notifyListeners({
              ...(Number.isFinite(ver) && ver > 0 ? { version: ver } : {}),
              ...(Array.isArray(payload?.rids) ? { rids: payload.rids } : {}),
            });
          } catch {
            notifyListeners({});
          }
        });

        es.addEventListener('reconnect', () => {
          closeSse();
          if (!newEntry.stopped) {
            sseReconnectTimer = window.setTimeout(connectSse, 350);
          }
        });

        es.onerror = () => {
          closeSse();
          if (newEntry.stopped) return;
          sseRetryCount += 1;
          const delay = Math.min(10_000, 1_500 * Math.pow(1.6, Math.min(sseRetryCount, 4)));
          sseReconnectTimer = window.setTimeout(connectSse, delay);
        };
      } catch {
        sseConnected = false;
      }
    };

    const checkVersion = async (force = false) => {
      if (newEntry.stopped || newEntry.inFlight || newEntry.listeners.size === 0) return;
      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (isHidden && opts.scope !== 'dashboard' && !force) return;
      if (sseConnected && !force) return;
      const now = Date.now();
      const minGap = isHidden
        ? 20_000
        : opts.scope === 'dashboard'
        ? sseConnected
          ? 15_000
          : 3_000
        : 15_000;
      if (!force && now - newEntry.lastCheckedAt < minGap) {
        return;
      }
      newEntry.inFlight = true;
      newEntry.lastCheckedAt = now;
      try {
        const params = new URLSearchParams({ scope: opts.scope });
        if (cleanRid) params.set('rid', cleanRid);
        const res = await fetch(`/api/realtime/version?${params.toString()}`, {
          cache: 'no-store',
          credentials: 'include',
          headers: getAuthHeaders(),
        });
        if (res.status === 401 || res.status === 403 || res.status === 400) {
          newEntry.stopped = true;
          closeSse();
          return;
        }
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { ok?: boolean; version?: number } | null;
        const ver = Number(data?.version || 0);
        if (!Number.isFinite(ver) || ver <= 0) return;
        if (newEntry.lastVersion === null) {
          newEntry.lastVersion = ver;
          return;
        }
        if (ver !== newEntry.lastVersion) {
          newEntry.lastVersion = ver;
          notifyListeners({ version: ver });
        }
      } catch {
        // ignore transient network failure; next interval will retry
      } finally {
        newEntry.inFlight = false;
      }
    };

    const onVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (opts.scope === 'dashboard' && !sseSource) {
          connectSse();
        }
        void checkVersion(true);
      }
    };

    newEntry.timer = window.setInterval(() => {
      void checkVersion(false);
    }, intervalMs);
    window.addEventListener('focus', onVisibilityOrFocus);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityOrFocus);
    }

    newEntry.cleanup = () => {
      newEntry.stopped = true;
      closeSse();
      if (newEntry.timer !== null) {
        window.clearInterval(newEntry.timer);
        newEntry.timer = null;
      }
      window.removeEventListener('focus', onVisibilityOrFocus);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      }
      activeRealtimeChannels.delete(channelKey);
    };

    activeRealtimeChannels.set(channelKey, newEntry);
    entry = newEntry;
    connectSse();
    void checkVersion(true);
  }

  entry.listeners.add(opts.onUpdate);

  return () => {
    const current = activeRealtimeChannels.get(channelKey);
    if (!current) return;
    current.listeners.delete(opts.onUpdate);
    if (current.listeners.size === 0) {
      current.cleanup();
    }
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_STORAGE_KEY && e.newValue) {
      try {
        memoryDb = JSON.parse(e.newValue);
        dbRevision += 1;
        window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
      } catch {
        // ignore parse error
      }
    }
  });
}

if (syncChannel) {
  syncChannel.onmessage = (ev: MessageEvent) => {
    const msg = ev?.data as { type?: string; put?: Record<string, unknown>; del?: string[] } | undefined;
    if (!msg || msg.type !== 'diff') return;
    const store = loadStore();
    let changed = false;
    if (msg.put && typeof msg.put === 'object') {
      for (const [k, v] of Object.entries(msg.put)) {
        store[k] = v;
        changed = true;
      }
    }
    if (Array.isArray(msg.del)) {
      for (const k of msg.del) {
        if (k in store) {
          delete store[k];
          changed = true;
        }
      }
    }
    if (changed) {
      saveStore(store);
      if (msg.put && 'settings/theme' in msg.put && typeof document !== 'undefined') {
        applyScopedTheme();
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
      }
    }
  };
}

export function getItem<T>(path: string): T | undefined {
  const store = loadStore();
  return store[path] as T;
}

export function putItem<T>(path: string, val: T): T {
  const store = loadStore();
  let finalVal = val;
  if (
    path.startsWith('restaurants/') &&
    !path.slice('restaurants/'.length).includes('/') &&
    val &&
    typeof val === 'object'
  ) {
    finalVal = ensureRestaurantDefaults(val as unknown as Restaurant) as unknown as T;
  }
  store[path] = finalVal;
  saveStore(store);
  broadcastLocalDiff({ [path]: finalVal });
  if (path === 'settings/theme' && typeof document !== 'undefined') {
    applyScopedTheme();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
  void pushDbDiff({ put: { [path]: finalVal } }).catch((err) => {
    if (typeof console !== 'undefined') console.warn('[DB Sync Error]', path, err);
  });
  return finalVal;
}

export async function putItemAndSync<T>(path: string, val: T): Promise<T> {
  let finalVal = val;
  if (
    path.startsWith('restaurants/') &&
    !path.slice('restaurants/'.length).includes('/') &&
    val &&
    typeof val === 'object'
  ) {
    finalVal = ensureRestaurantDefaults(val as unknown as Restaurant) as unknown as T;
  }
  const syncRes = await pushDbDiff({ put: { [path]: finalVal } });
  const store = loadStore();
  if (
    path.startsWith('orders/') &&
    finalVal &&
    typeof finalVal === 'object'
  ) {
    const orderId = path.slice('orders/'.length);
    const assignedSeq = syncRes?.assignedOrderSeqs?.[orderId];
    const assignedOrderNumber = syncRes?.assignedOrderNumbers?.[orderId];
    if ((assignedSeq && assignedSeq > 0) || assignedOrderNumber) {
      finalVal = {
        ...(finalVal as Record<string, unknown>),
        ...(assignedSeq && assignedSeq > 0 ? { seq: assignedSeq, orderSeq: assignedSeq } : {}),
        ...(assignedOrderNumber ? { orderNumber: assignedOrderNumber } : {}),
      } as unknown as T;
      const rid = String((finalVal as Record<string, unknown>).rid || '').trim();
      if (rid && store[`restaurants/${rid}`] && typeof store[`restaurants/${rid}`] === 'object' && assignedSeq && assignedSeq > 0) {
        const rObj = store[`restaurants/${rid}`] as Record<string, unknown>;
        store[`restaurants/${rid}`] = {
          ...rObj,
          o: Math.max(Number(rObj.o || 0) || 0, assignedSeq),
        };
      }
    }
  }
  store[path] = finalVal;
  saveStore(store);
  broadcastLocalDiff({ [path]: finalVal });
  if (path === 'settings/theme' && typeof document !== 'undefined') {
    applyScopedTheme();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
  return finalVal;
}

export async function putManyAndSync(entries: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(entries);
  if (keys.length === 0) return;
  const normalizedPut: Record<string, unknown> = {};
  let hasThemeUpdate = false;

  for (const path of keys) {
    let finalVal = entries[path];
    if (
      path.startsWith('restaurants/') &&
      !path.slice('restaurants/'.length).includes('/') &&
      finalVal &&
      typeof finalVal === 'object'
    ) {
      finalVal = ensureRestaurantDefaults(finalVal as unknown as Restaurant);
    }
    normalizedPut[path] = finalVal;
    if (path === 'settings/theme') hasThemeUpdate = true;
  }

  const syncRes = await pushDbDiff({ put: normalizedPut });
  const store = loadStore();
  for (const path of keys) {
    let val = normalizedPut[path];
    if (path.startsWith('orders/') && val && typeof val === 'object') {
      const orderId = path.slice('orders/'.length);
      const assignedSeq = syncRes?.assignedOrderSeqs?.[orderId];
      const assignedOrderNumber = syncRes?.assignedOrderNumbers?.[orderId];
      if ((assignedSeq && assignedSeq > 0) || assignedOrderNumber) {
        val = {
          ...(val as Record<string, unknown>),
          ...(assignedSeq && assignedSeq > 0 ? { seq: assignedSeq, orderSeq: assignedSeq } : {}),
          ...(assignedOrderNumber ? { orderNumber: assignedOrderNumber } : {}),
        };
      }
    }
    store[path] = val;
  }

  saveStore(store);
  broadcastLocalDiff(normalizedPut);
  if (hasThemeUpdate && typeof document !== 'undefined') {
    applyScopedTheme();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
}

export function deleteItem(path: string) {
  const store = loadStore();
  delete store[path];
  saveStore(store);
  broadcastLocalDiff(undefined, [path]);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
  void pushDbDiff({ del: [path] }).catch((err) => {
    if (typeof console !== 'undefined') console.warn('[DB Delete Sync Error]', path, err);
  });
}

export async function deleteItemAndSync(path: string): Promise<void> {
  await pushDbDiff({ del: [path] });
  const store = loadStore();
  delete store[path];
  saveStore(store);
  broadcastLocalDiff(undefined, [path]);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
}

export async function deleteManyAndSync(paths: string[]): Promise<void> {
  const uniquePaths = Array.from(new Set(paths.map((p) => String(p || '').trim()).filter(Boolean)));
  if (uniquePaths.length === 0) return;
  await pushDbDiff({ del: uniquePaths });
  const store = loadStore();
  for (const path of uniquePaths) {
    delete store[path];
  }
  saveStore(store);
  broadcastLocalDiff(undefined, uniquePaths);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
}

let collectionCacheRev = -1;
const collectionCache = new Map<string, Array<Record<string, unknown> & { id: string }>>();

export function getCollection<T>(collection: string): (T & { id: string })[] {
  const store = loadStore();
  if (collectionCacheRev !== dbRevision) {
    collectionCache.clear();
    collectionCacheRev = dbRevision;
  }
  const cached = collectionCache.get(collection);
  if (cached) {
    return [...cached] as (T & { id: string })[];
  }
  const prefix = collection + '/';
  const result: (T & { id: string })[] = [];
  for (const k of Object.keys(store)) {
    if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
      const item = store[k] as T;
      if (item && typeof item === 'object') {
        result.push({
          ...item,
          id: k.slice(prefix.length),
        });
      }
    }
  }
  collectionCache.set(collection, result as unknown as Array<Record<string, unknown> & { id: string }>);
  return [...result];
}

let restaurantLookupCacheRev = -1;
const restaurantBySubdomainCache = new Map<string, Restaurant & { id: string }>();
const restaurantBySlugCache = new Map<string, Restaurant & { id: string }>();

function ensureRestaurantLookupIndex(): void {
  loadStore();
  if (restaurantLookupCacheRev === dbRevision) return;
  restaurantBySubdomainCache.clear();
  restaurantBySlugCache.clear();
  const bootRid =
    typeof window !== 'undefined' ? String(window.__MENUPLUS_INITIAL_MENU__?.rid || '').trim() : '';
  const all = getCollection<Restaurant>('restaurants').sort((a, b) => {
    if (bootRid) {
      if (a.id === bootRid && b.id !== bootRid) return -1;
      if (b.id === bootRid && a.id !== bootRid) return 1;
    }
    const aActive = a.a !== 0 ? 1 : 0;
    const bActive = b.a !== 0 ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    const aDone = a.done === 1 ? 1 : 0;
    const bDone = b.done === 1 ? 1 : 0;
    if (aDone !== bDone) return bDone - aDone;
    return Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0);
  });
  for (const r of all) {
    if ((r as { deleted?: boolean }).deleted) continue;
    if (r.subdomain) {
      const sub = sanitizeSlug(r.subdomain);
      if (sub && !restaurantBySubdomainCache.has(sub)) {
        restaurantBySubdomainCache.set(sub, r);
      }
    }
    if (r.slug) {
      const sl = sanitizeSlug(r.slug);
      if (sl && !restaurantBySlugCache.has(sl)) {
        restaurantBySlugCache.set(sl, r);
      }
    }
  }
  restaurantLookupCacheRev = dbRevision;
}

export function resolveRestaurantByIdOrSlug(idOrSlug: string): (Restaurant & { id: string }) | undefined {
  const target = String(idOrSlug || '').trim();
  if (!target) return undefined;
  const normalized = sanitizeSlug(target);
  const direct = getItem<Restaurant>(`restaurants/${target}`);
  if (direct && !(direct as { deleted?: boolean }).deleted) return { ...direct, id: target };
  if (!normalized) return undefined;
  ensureRestaurantLookupIndex();
  const matched =
    restaurantBySubdomainCache.get(normalized) ||
    restaurantBySlugCache.get(normalized);
  if (matched) return { ...matched };

  if (normalized === 'cap' || normalized === 'cap-burger' || normalized === 'demo' || normalized === 'capburger') {
    let demo = getItem<Restaurant>('restaurants/demo');
    if (!demo) {
      ensureDemoRestaurant();
      demo = getItem<Restaurant>('restaurants/demo');
    }
    if (demo) {
      return { ...demo, id: 'demo', slug: !demo.slug || demo.slug === 'cap-burger' ? 'cap' : demo.slug };
    }
  }
  return undefined;
}

export function getSlugForRestaurantId(rid?: string): string | undefined {
  const cleanRid = String(rid || '').trim();
  if (!cleanRid) return undefined;
  const r = getItem<Restaurant>(`restaurants/${cleanRid}`);
  const s = sanitizeSlug(String(r?.slug || r?.subdomain || ''));
  if (s) return cleanRid === 'demo' && s === 'cap-burger' ? 'cap' : s;
  if (cleanRid === 'demo') return 'cap';
  return undefined;
}

export function isSlugAvailable(slug: string, excludeRid?: string): boolean {
  const normalized = sanitizeSlug(slug);
  if (!normalized || normalized.length < 3 || isReservedSlug(normalized)) return false;
  const all = getCollection<Restaurant>('restaurants');
  return !all.some(
    (r) =>
      r.id !== excludeRid &&
      ((r.slug && sanitizeSlug(r.slug) === normalized) ||
        (r.subdomain && sanitizeSlug(r.subdomain) === normalized))
  );
}

export function getTheme(): ThemeSettings {
  const saved = getItem<ThemeSettings>('settings/theme');
  return { ...DEFAULT_THEME, ...(saved || {}) };
}

export function getSite(): SiteSettings {
  const saved = getItem<SiteSettings>('settings/site');
  return { ...DEFAULT_SITE, ...(saved || {}) };
}

export function getPlans(): PricingPlan[] {
  const saved = getItem<{ list: PricingPlan[]; planSchemaV2?: boolean }>('settings/plans');
  if (saved && saved.planSchemaV2 && Array.isArray(saved.list) && saved.list.length > 0) {
    return saved.list;
  }
  return DEFAULT_PLANS_V2;
}

export function getHome(): HomeSettings {
  const saved = getItem<Partial<HomeSettings>>('settings/home');
  const savedFaq = saved?.faq;
  const defaultFaq = DEFAULT_HOME.faq!;
  return {
    ...DEFAULT_HOME,
    ...(saved || {}),
    sections: {
      ...DEFAULT_HOME.sections,
      ...(saved?.sections || {}),
    },
    nav: { ...DEFAULT_HOME.nav, ...(saved?.nav || {}) },
    hero: { ...DEFAULT_HOME.hero, ...(saved?.hero || {}) },
    services: {
      ...DEFAULT_HOME.services,
      ...(saved?.services || {}),
      list:
        Array.isArray(saved?.services?.list) && saved.services.list.length > 0
          ? saved.services.list
          : DEFAULT_HOME.services.list,
    },
    steps: { ...DEFAULT_HOME.steps, ...(saved?.steps || {}) },
    demo: { ...DEFAULT_HOME.demo, ...(saved?.demo || {}) },
    pricing: { ...DEFAULT_HOME.pricing, ...(saved?.pricing || {}) },
    footerConfig: { ...(saved?.footerConfig || {}) },
    faq: {
      enabled: savedFaq?.enabled !== undefined ? savedFaq.enabled : defaultFaq.enabled,
      title: savedFaq?.title || defaultFaq.title,
      sub: savedFaq?.sub || defaultFaq.sub,
      items: Array.isArray(savedFaq?.items) ? savedFaq.items : defaultFaq.items,
    },
  };
}

function getStoredSessionId(): string {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_ID_KEY) || '' : '';
  } catch {
    return '';
  }
}

function setStoredSessionId(sid: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (sid) {
      localStorage.setItem(SESSION_ID_KEY, sid);
    } else {
      localStorage.removeItem(SESSION_ID_KEY);
    }
  } catch {
    // ignore
  }
}

async function syncSessionToServer(s: Session | null): Promise<void> {
  if (typeof fetch === 'undefined') return;
  const sid = getStoredSessionId();
  try {
    if (s) {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: getAuthHeaders({
          'Content-Type': 'application/json',
          ...(sid ? { 'X-Session-Id': sid } : {}),
        }),
        credentials: 'include',
        cache: 'no-store',
        body: JSON.stringify({ session: s }),
      });
      if (res.ok) {
        const data = (await res.json()) as { sessionId?: string };
        if (data?.sessionId) {
          setStoredSessionId(data.sessionId);
        }
      }
    } else {
      await fetch('/api/session', {
        method: 'DELETE',
        headers: getAuthHeaders(sid ? { 'X-Session-Id': sid } : {}),
        credentials: 'include',
        cache: 'no-store',
      });
      setStoredSessionId(null);
    }
  } catch {
    // offline standalone fallback
  }
}

export async function syncSessionFromServer(): Promise<Session | null> {
  const localSes = getSession();
  if (typeof fetch === 'undefined') return localSes;
  const sid = getStoredSessionId();

  try {
    const res = await fetch('/api/session', {
      method: 'GET',
      headers: getAuthHeaders(sid ? { 'X-Session-Id': sid } : {}),
      credentials: 'include',
      cache: 'no-store',
    });
    if (res.ok) {
      const data = (await res.json()) as { sessionId?: string; session?: Session | null };
      if (data?.sessionId) {
        setStoredSessionId(data.sessionId);
      }
      if (data?.session && typeof data.session === 'object') {
        const normalizedRemote = normalizeSessionRecord(data.session);
        cachedSessionState = normalizedRemote;
        try {
          localStorage.setItem(SESSION_KEY, JSON.stringify(normalizedRemote));
        } catch {
          // ignore
        }
        return normalizedRemote;
      }
      if (localSes) {
        await syncSessionToServer(localSes);
      }
    }
  } catch {
    // standalone offline fallback
  }
  return localSes;
}

function normalizeSessionRecord(s: Session | null): Session | null {
  if (!s || typeof s !== 'object') return null;
  if (s.admin) {
    if (s.menuLoggedOut && !s.impersonating) {
      return {
        ...s,
        menuLoggedOut: true,
        rid: undefined,
        personalRid: undefined,
        impersonating: false,
      };
    }
    const personalRid = s.personalRid || undefined;
    return {
      ...s,
      personalRid,
      rid: s.rid || personalRid,
    };
  }
  return s;
}

function attachSessionStorageSyncListener(): void {
  if (sessionStorageListenerAttached || typeof window === 'undefined') return;
  sessionStorageListenerAttached = true;
  window.addEventListener('storage', (ev) => {
    if (ev.key === SESSION_KEY || ev.key === null) {
      cachedSessionState = undefined;
      cachedAuthMeAt = 0;
      cachedOwnedMenus = null;
    }
  });
}

export function getSession(): Session | null {
  attachSessionStorageSyncListener();
  if (cachedSessionState !== undefined) {
    return cachedSessionState;
  }
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as Session) : null;
    cachedSessionState = normalizeSessionRecord(parsed);
    return cachedSessionState;
  } catch {
    cachedSessionState = null;
    return null;
  }
}

function setLocalSessionOnly(s: Session | null): Session | null {
  const normalized = normalizeSessionRecord(s);
  cachedSessionState = normalized;
  cachedAuthMeAt = Date.now();
  cachedAuthMeVal = normalized;
  cachedOwnedMenus = null;
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(normalized));
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    }
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_session_changed', { detail: normalized }));
  }
  return normalized;
}

export async function fetchAuthMe(opts?: { force?: boolean }): Promise<Session | null> {
  if (typeof fetch === 'undefined') return getSession();
  if (!opts?.force && cachedAuthMeAt > 0 && Date.now() - cachedAuthMeAt < AUTH_ME_CACHE_TTL_MS) {
    return cachedAuthMeVal;
  }
  if (!opts?.force && inFlightAuthMe) {
    return inFlightAuthMe;
  }
  const runAuthMe = (async (): Promise<Session | null> => {
    try {
      const res = await fetch('/api/auth/me', {
        method: 'GET',
        headers: getAuthHeaders(),
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as { authenticated?: boolean; token?: string; session?: Session | null };
        if (data.authenticated && data.session) {
          if (data.token) setAuthToken(data.token);
          const next = setLocalSessionOnly(data.session);
          cachedAuthMeVal = next;
          cachedAuthMeAt = Date.now();
          return next;
        }
        if (data.authenticated === false) {
          setAuthToken(null);
          setLocalSessionOnly(null);
          cachedAuthMeVal = null;
          cachedAuthMeAt = Date.now();
          return null;
        }
      }
    } catch {
      // offline fallback
    }
    return getSession();
  })().finally(() => {
    if (inFlightAuthMe === runAuthMe) {
      inFlightAuthMe = null;
    }
  });
  inFlightAuthMe = runAuthMe;
  return runAuthMe;
}

export interface OwnedMenuSummary {
  id: string;
  name: string;
  slug: string;
  branchName: string;
  isBranch: boolean;
  parentRid: string;
  logo: string;
  done: number;
  projectType: string;
  planId: string;
}

export async function getOwnedMenusForSession(opts?: { force?: boolean }): Promise<OwnedMenuSummary[]> {
  const ses = getSession();
  const cacheKey = `${ses?.accountId || ''}|${ses?.rid || ''}|${ses?.personalRid || ''}|${Boolean(ses?.admin)}`;
  if (
    !opts?.force &&
    cachedOwnedMenus &&
    cachedOwnedMenus.key === cacheKey &&
    Date.now() - cachedOwnedMenus.fetchedAt < OWNED_MENUS_CACHE_TTL_MS
  ) {
    return cachedOwnedMenus.menus;
  }
  if (!opts?.force && inFlightOwnedMenus) {
    return inFlightOwnedMenus;
  }

  const runOwned = (async (): Promise<OwnedMenuSummary[]> => {
    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch('/api/auth/owned-menus', {
          method: 'GET',
          headers: getAuthHeaders(),
          credentials: 'include',
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; menus?: OwnedMenuSummary[] };
          if (Array.isArray(data.menus)) {
            cachedOwnedMenus = { key: cacheKey, menus: data.menus, fetchedAt: Date.now() };
            return data.menus;
          }
        }
      } catch {
        // fall back to local cache
      }
    }
    const mainRid = ses?.personalRid || ses?.rid;
    if (!mainRid) return [];
    const all = getCollection<Restaurant>('restaurants');
    return all
      .filter((r) => r.id === mainRid || r.parentRid === mainRid)
      .map((r) => ({
        id: r.id,
        name: r.n || 'متجر',
        slug: (() => {
          const s = sanitizeSlug(r.slug || r.subdomain || '');
          if (r.id === 'demo' && (!s || s === 'cap-burger')) return 'cap';
          return s || (r.id === 'demo' ? 'cap' : r.id);
        })(),
        branchName: r.branchName || '',
        isBranch: Boolean(r.isBranch || r.parentRid),
        parentRid: r.parentRid || '',
        logo: r.logo || '',
        done: Number(r.done || 0),
        projectType: r.projectType || 'restaurant',
        planId: r.planId || 'pro',
      }));
  })().finally(() => {
    if (inFlightOwnedMenus === runOwned) {
      inFlightOwnedMenus = null;
    }
  });
  inFlightOwnedMenus = runOwned;
  return runOwned;
}

export async function switchMenuWithServer(target: {
  rid?: string;
  slug?: string;
}): Promise<{ ok: boolean; session?: Session; restaurant?: Restaurant | null; error?: string }> {
  if (typeof fetch === 'undefined') {
    return { ok: false, error: 'الاتصال غير متوفر.' };
  }
  const res = await fetch('/api/auth/switch-menu', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(target),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    session?: Session;
    restaurant?: Restaurant | null;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.session) {
    return { ok: false, error: data.error || 'تعذر الانتقال إلى المنيو.' };
  }
  if (data.token) setAuthToken(data.token);
  const normalized = setLocalSessionOnly(data.session)!;
  if (data.restaurant && data.restaurant.id) {
    const store = loadStore();
    store[`restaurants/${data.restaurant.id}`] = ensureRestaurantDefaults(data.restaurant);
    saveStore(store);
    applyScopedTheme();
  }
  return { ok: true, session: normalized, restaurant: data.restaurant || null };
}

export async function loginWithServer(payload: {
  identifier: string;
  fullPhone?: string;
  password: string;
  targetSlug?: string;
  targetRid?: string;
}): Promise<{ ok: boolean; session?: Session; restaurant?: Restaurant | null; error?: string }> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    session?: Session;
    restaurant?: Restaurant | null;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.session) {
    return { ok: false, error: data.error || 'بيانات الدخول غير صحيحة.' };
  }
  if (data.token) setAuthToken(data.token);
  const normalized = setLocalSessionOnly(data.session)!;
  if (data.restaurant && data.restaurant.id) {
    const store = loadStore();
    store[`restaurants/${data.restaurant.id}`] = ensureRestaurantDefaults(data.restaurant);
    saveStore(store);
  }
  if (normalized.admin) {
    void syncFromServer(true).catch(() => false);
  } else {
    await fetchDashboardBootstrapFast({ rid: normalized.rid, force: true }).catch(() => false);
  }
  return { ok: true, session: normalized, restaurant: data.restaurant || null };
}

export async function registerWithServer(payload: {
  name: string;
  projectName?: string;
  phone: string;
  fullPhone?: string;
  email?: string;
  password: string;
  projectType?: 'restaurant' | 'store';
}): Promise<{
  ok: boolean;
  session?: Session;
  restaurant?: Restaurant | null;
  persisted?: boolean;
  error?: string;
}> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    persisted?: boolean;
    token?: string;
    session?: Session;
    restaurant?: Restaurant | null;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.session) {
    return { ok: false, error: data.error || 'تعذر إنشاء الحساب.' };
  }
  if (data.token) setAuthToken(data.token);
  const normalized = setLocalSessionOnly(data.session)!;
  if (data.restaurant && data.restaurant.id) {
    const store = loadStore();
    store[`restaurants/${data.restaurant.id}`] = ensureRestaurantDefaults(data.restaurant);
    saveStore(store);
  }
  await fetchDashboardBootstrapFast({ rid: normalized.rid, force: true }).catch(() => false);
  return {
    ok: true,
    session: normalized,
    restaurant: data.restaurant || null,
    persisted: data.persisted,
  };
}

export async function saveOnboardProfileToServer(payload: {
  rid: string;
  n?: string;
  ph?: string;
  projectType?: 'restaurant' | 'store';
  logo?: string;
  coverImages?: string[];
  slug?: string;
  tagline?: string;
  aboutText?: string;
  themeMode?: 'light' | 'dark';
  themePreset?: string;
  themeShape?: MenuThemeShape;
  color?: string;
  lay?: MenuLayout;
  h?: Restaurant['h'];
  done?: number;
  on?: number;
}): Promise<{ ok: boolean; restaurant?: Restaurant; error?: string }> {
  const res = await fetch('/api/onboard/profile', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    restaurant?: Restaurant;
    error?: string;
  };
  if (res.ok && data.ok && data.restaurant && payload.rid) {
    const store = loadStore();
    store[`restaurants/${payload.rid}`] = ensureRestaurantDefaults(data.restaurant);
    saveStore(store);
    invalidateClientCaches([`restaurants/${payload.rid}`]);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
    }
    return { ok: true, restaurant: data.restaurant };
  }
  return { ok: false, error: data.error || 'تعذر حفظ بيانات المشروع.' };
}

export async function impersonateWithServer(targetRid: string | null): Promise<{
  ok: boolean;
  session?: Session;
  error?: string;
}> {
  const res = await fetch('/api/auth/impersonate', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid: targetRid }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    session?: Session;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.session) {
    return { ok: false, error: data.error || 'غير مصرح بفتح لوحة التحكم.' };
  }
  if (data.token) setAuthToken(data.token);
  const normalized = setLocalSessionOnly(data.session)!;
  const store = loadStore();
  const hasCachedTarget = Boolean(targetRid && store[`restaurants/${targetRid}`]);
  if (hasCachedTarget) {
    void syncFromServer(true).catch(() => false);
  } else {
    await syncFromServer(true).catch(() => false);
  }
  return { ok: true, session: normalized };
}

export async function logoutFromServer(
  scope: 'menu' | 'all' = 'all'
): Promise<{ partial: boolean; session: Session | null }> {
  const headers = getAuthHeaders({ 'Content-Type': 'application/json' });
  const currentLocal = getSession();

  if (scope === 'menu' && currentLocal?.admin && !currentLocal.menuLoggedOut) {
    let nextSes: Session = {
      ...currentLocal,
      menuLoggedOut: true,
      rid: undefined,
      personalRid: undefined,
      impersonating: false,
    };
    if (typeof fetch !== 'undefined') {
      try {
        const res = await fetch('/api/auth/logout', {
          method: 'POST',
          headers,
          credentials: 'include',
          cache: 'no-store',
          body: JSON.stringify({ scope: 'menu' }),
        });
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            partial?: boolean;
            token?: string;
            session?: Session | null;
          };
          if (data.token) setAuthToken(data.token);
          if (data.session) nextSes = data.session;
        }
      } catch {
        // fallback to local menu logout
      }
    }
    const saved = setLocalSessionOnly(nextSes);
    return { partial: true, session: saved };
  }

  setAuthToken(null);
  setLocalSessionOnly(null);
  setStoredSessionId(null);
  if (typeof fetch !== 'undefined') {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers,
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify({ scope: 'all' }),
    }).catch(() => {});
  }
  return { partial: false, session: null };
}

export async function submitReviewToServer(
  rid: string,
  review: { name: string; rate: number; comment: string }
): Promise<{ ok: boolean; reviews?: any[]; error?: string }> {
  const res = await fetch('/api/reviews', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    cache: 'no-store',
    body: JSON.stringify({ rid, ...review }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; reviews?: any[]; error?: string };
  return { ok: Boolean(res.ok && data.ok), reviews: data.reviews, error: data.error };
}

export function setSession(s: Session | null) {
  const normalized = setLocalSessionOnly(s);
  void syncSessionToServer(normalized);
}

// Activity Logging
export function logActivity(
  actor: string,
  action: string,
  details?: string,
  type: ActivityLog['type'] = 'system'
) {
  const logId = uid();
  const log: ActivityLog = {
    id: logId,
    at: Date.now(),
    actor: actor || 'مدير المنصة',
    action,
    details,
    type,
  };
  putItem(`logs/${logId}`, log);
}

// Notes & Ideas Management (Store-backed via DatabaseAdapter)
export interface NotesDocumentPayload {
  notes: AdminNote[];
  filePath: string;
  jsonPath?: string;
  documentText: string;
  plainCopyText: string;
}

function syncNotesIntoMemory(notes: AdminNote[]) {
  const store = loadStore();
  for (const k of Object.keys(store)) {
    if (k.startsWith('notes/')) {
      delete store[k];
    }
  }
  for (const n of notes) {
    store[`notes/${n.id}`] = n;
  }
  memoryDb = store;
  saveStore(store);
}

export function getAdminNotes(): AdminNote[] {
  const notes = getCollection<AdminNote>('notes');
  return notes.sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });
}

export async function fetchNotesDocument(): Promise<NotesDocumentPayload | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch('/api/notes', {
      cache: 'no-store',
      credentials: 'include',
      headers: getAuthHeaders(),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as NotesDocumentPayload;
    if (Array.isArray(data.notes)) {
      syncNotesIntoMemory(data.notes);
    }
    return data;
  } catch {
    return null;
  }
}

export async function saveNoteToDocument(note: AdminNote): Promise<NotesDocumentPayload | null> {
  const store = loadStore();
  store[`notes/${note.id}`] = note;
  memoryDb = store;
  saveStore(store);

  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
      cache: 'no-store',
      body: JSON.stringify({ action: 'save', note }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as NotesDocumentPayload;
    if (Array.isArray(data.notes)) {
      syncNotesIntoMemory(data.notes);
    }
    return data;
  } catch {
    return null;
  }
}

export async function copyTextReliable(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // ignore
  }
  return false;
}

export function replaceCollectionCache<T extends { id: string }>(collection: string, items: T[]) {
  const store = loadStore();
  const prefix = `${collection}/`;
  for (const k of Object.keys(store)) {
    if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
      delete store[k];
    }
  }
  for (const item of items) {
    if (item && item.id) {
      store[`${prefix}${item.id}`] = item;
    }
  }
  saveStore(store);
  invalidateClientCaches([`${collection}/`]);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('menuplus_db_updated'));
  }
}

// Dedicated Demo Restaurant Seeding (Cap Burger Full Menu Showcase — Menux Template)
export function ensureDemoRestaurant() {
  const store = loadStore();
  const demoRest = store['restaurants/demo'] as Restaurant | undefined;

  if (!demoRest || demoRest.demoVersion !== 'cap_burger_menux_v15' || !store['migrations/demo_menux_v15']) {
    // Clean legacy demo categories & items ONLY for demo/orphaned records (never touch real stores)
    for (const key of Object.keys(store)) {
      if (key.startsWith('cats/')) {
        const c = store[key] as Category | undefined;
        const cRid = String(c?.rid || '').trim();
        if (cRid === 'demo' || (!cRid && (key.startsWith('cats/cb_') || key.startsWith('cats/cat_')))) {
          delete store[key];
        }
      } else if (key.startsWith('items/')) {
        const it = store[key] as MenuItem | undefined;
        const itRid = String(it?.rid || '').trim();
        if (itRid === 'demo' || (!itRid && (key.startsWith('items/cb_') || key.startsWith('items/it_')))) {
          delete store[key];
        }
      }
    }

    store['migrations/demo_menux_v15'] = { appliedAt: Date.now(), version: 15 };
    store['restaurants/demo'] = {
      id: 'demo',
      slug: 'cap',
      demoVersion: 'cap_burger_menux_v15',
      n: 'كاب برجر',
      tagline: 'اللي جرّب، فهم',
      p: 'باقة الاعمال الشاملة',
      planId: 'vip',
      e: '2030-01-01',
      projectType: 'restaurant',
      a: 1,
      o: 48,
      v: 840,
      done: 1,
      lay: 'list',
      themeShape: 'menux',
      themePreset: 'menux-orange',
      themeMode: 'light',
      h: { m: 'c', f: '09:00', t: '23:59' },
      ph: '07724799679',
      isPaid: true,
      verifiedPartner: true,
      color: '#FF4E00',
      currency: 'د.ع',
      country: 'العراق',
      region: 'بغداد',
      address: 'كاب برجر — اطلب الآن',
      language: 'ar',
      logo: '/uploads/cap-burger/logo.jpg',
      coverImages: [
        '/uploads/cap-burger/cover_1.png',
        '/uploads/cap-burger/cover_2.png',
      ],
      taxNote: 'الأسعار شاملة الضريبة',
      aboutText:
        'اللي جرّب، فهم — نُحضر يومياً أشهى وجبات البرجر المشوي، الدجاج الذهبي المقرمش، المقبلات الساخنة، المشروبات المنعشة والحلويات الفاخرة في كاب برجر.',
      aboutImage: '/uploads/cap-burger/cover_1.png',
      mapUrl: 'https://maps.app.goo.gl/9V6PoRmdn4wCPxpU8',
      googleReviewUrl: 'https://maps.app.goo.gl/9V6PoRmdn4wCPxpU8',
      acceptOrdersWhenClosed: true,
      weeklyHours: {
        sun: { open: true, from: '09:00', to: '23:59' },
        mon: { open: true, from: '09:00', to: '23:59' },
        tue: { open: true, from: '00:00', to: '23:59' },
        wed: { open: true, from: '09:00', to: '23:59' },
        thu: { open: true, from: '09:00', to: '23:59' },
        fri: { open: false, from: '', to: '' },
        sat: { open: true, from: '09:00', to: '23:59' },
      },
      enabledOrderTypes: { delivery: true, pickup: true },
      freeDeliveryMin: 0,
      deliveryZones: [
        {
          area: 'بغداد',
          cities: [
            { name: 'المنصور', fee: 3000, eta: '25 - 35 دقيقة' },
            { name: 'الكرادة', fee: 4000, eta: '30 - 45 دقيقة' },
          ],
        },
      ],
      offerPopup: {
        enabled: false,
        mode: 'ad',
        title: 'توصيل مجاني لفترة محدودة',
        subtitle: 'استمتع بأشهى وجبات كاب برجر — اللي جرّب، فهم',
        image: '/uploads/cap-burger/cover_1.png',
        buttonText: 'إغلاق',
      },
      addons: {
        offerPopup: {
          enabled: false,
          mode: 'ad',
          title: 'عرض خاص ومميز لا يفوتك!',
          subtitle: 'اطلب الآن عبر كاب برجر واستمتع بأفضل تجربة برجر',
          image: '/uploads/cap-burger/cover_1.png',
          buttonText: 'إغلاق',
        },
        announcementBar: {
          enabled: false,
          text: 'اللي جرّب، فهم — اطلب الآن من كاب برجر!',
          bgColor: '#FF4E00',
          textColor: '#ffffff',
        },
        countdownTimer: {
          enabled: false,
          title: 'عرض الساعة الذهبية',
          discountText: 'خصم 15% لفترة محدودة',
          endHour: 23,
        },
        customerReviews: {
          enabled: false,
          showOnMenu: false,
          allowSubmit: false,
        },
        minOrder: {
          enabled: false,
          amount: 10000,
          message: 'الحد الأدنى للطلب هو',
        },
        audioBell: {
          enabled: true,
          tone: 'bell',
        },
      },
      social: {
        facebook: 'https://facebook.com/',
        x: 'https://x.com/',
        instagram: 'https://instagram.com/',
        whatsapp: '9647724799679',
      },
      reviews: [
        {
          id: 'rev_1',
          name: 'فهد العتيبي',
          rate: 5,
          comment: 'سلطان النار وملك الجبنة طعم خرافي والبطاطا مقرمشة جداً!',
          at: Date.now() - 86400000 * 2,
        },
        {
          id: 'rev_2',
          name: 'سارة القحطاني',
          rate: 5,
          comment: 'التصميم الجديد وسهولة الطلب روعة، موهيتو الباشن فروت وبركان الشوكولاتة خيال.',
          at: Date.now() - 86400000,
        },
      ],
    } as Restaurant;

    const demoCats: Category[] = [
      {
        id: 'cat_burger',
        rid: 'demo',
        n: 'البرجر',
        emoji: '🍔',
        img: '/uploads/cap-burger/asset_4.png',
        o: 0,
        date: 'منشور',
        published: true,
      },
      {
        id: 'cat_appetizers',
        rid: 'demo',
        n: 'المقبلات',
        emoji: '🍟',
        img: '/uploads/cap-burger/asset_10.png',
        o: 1,
        date: 'منشور',
        published: true,
      },
      {
        id: 'cat_drinks',
        rid: 'demo',
        n: 'مشروبات منعشة',
        emoji: '🍹',
        img: '/uploads/cap-burger/asset_14.png',
        o: 2,
        date: 'منشور',
        published: true,
      },
      {
        id: 'cat_desserts',
        rid: 'demo',
        n: 'الحلويات',
        emoji: '🍰',
        img: '/uploads/cap-burger/asset_19.png',
        o: 3,
        date: 'منشور',
        published: true,
      },
    ];
    demoCats.forEach((c) => {
      store[`cats/${c.id}`] = c;
    });

    const demoItems: MenuItem[] = [
      // 1. البرجر
      {
        id: 'cb_1',
        rid: 'demo',
        cat: 'cat_burger',
        n: 'سلطان النار',
        pr: 8000,
        d: 'قطعة لحم بقري مشوية بعناية مع جبنة الشيدر الذائبة وشرائح الهالبينو الحارة، يرافقها الخس والطماطم وصوص سبايسي داخل خبز البريوش الطري. برجر يبدأ بنكهة متوازنة وينتهي بجرأة لا تُنسى.',
        img: '/uploads/cap-burger/asset_5.png',
        o: 0,
        published: true,
        available: true,
        calories: '450 سعرة',
        badges: [
          { type: 'accent', text: 'الأكثر مبيعاً' },
          { type: 'red', text: 'حار' },
          { type: 'brand', text: 'يمنح ختم' },
        ],
        sizes: [
          { n: 'صغير', p: 8000, cal: '450 سعرة / 100 جم' },
          { n: 'كبير', p: 11000, cal: '450 سعرة / 100 جم' },
        ],
        choices: ['مع بطاطس', 'بدون بطاطس'],
        extras: [
          { n: 'جبنة إضافية', p: 1000 },
          { n: 'صلصة حارة', p: 0 },
          { n: 'صلصة ثوم', p: 1000 },
        ],
        allergens: 'يحتوي على الجلوتين، الحليب ومشتقاته، وقد يحتوي على البيض والسمسم.',
      },
      {
        id: 'cb_2',
        rid: 'demo',
        cat: 'cat_burger',
        n: 'ملك الجبنة',
        pr: 11000,
        d: 'لحم بقري طازج يلتقي بطبقتين من الشيدر والجبنة الأمريكية مع المخلل والصوص الخاص ليمنحك تجربة غنية لعشاق الجبن الحقيقيين.',
        img: '/uploads/cap-burger/asset_6.png',
        o: 1,
        published: true,
        available: true,
        calories: '400 سعرة',
        badges: [{ type: 'brand', text: 'يمنح ختم' }],
        choices: ['مع بطاطس', 'بدون بطاطس'],
        extras: [
          { n: 'جبنة إضافية', p: 1000 },
          { n: 'صلصة حارة', p: 0 },
          { n: 'صلصة ثوم', p: 1000 },
        ],
        allergens: 'يحتوي على الجلوتين، الحليب ومشتقاته، وقد يحتوي على البيض والسمسم.',
      },
      {
        id: 'cb_3',
        rid: 'demo',
        cat: 'cat_burger',
        n: 'دخان الغرب',
        pr: 8000,
        d: 'لحم بقري مشوي مع جبنة الشيدر والبصل المقرمش وصوص الباربكيو المدخن داخل خبز طازج يمنح كل قضمة طابع الشواء الأصيل.',
        img: '/uploads/cap-burger/asset_7.png',
        o: 2,
        published: true,
        available: true,
        calories: '450 سعرة',
        badges: [{ type: 'brand', text: 'يمنح ختم' }],
        sizes: [
          { n: 'سنقل', p: 8000, cal: '450 سعرة / 100 جم' },
          { n: 'دبل', p: 11000, cal: '450 سعرة / 100 جم' },
        ],
        choices: ['مع بطاطس', 'بدون بطاطس'],
        extras: [
          { n: 'جبنة إضافية', p: 1000 },
          { n: 'صلصة حارة', p: 0 },
          { n: 'صلصة ثوم', p: 1000 },
        ],
        allergens: 'يحتوي على الجلوتين، الحليب ومشتقاته، وقد يحتوي على البيض والسمسم.',
      },
      {
        id: 'cb_4',
        rid: 'demo',
        cat: 'cat_burger',
        n: 'الدجاج الذهبي',
        pr: 6500,
        d: 'صدر دجاج مقرمش مع الجبنة والخس والمايونيز الخاص والمخلل، يجمع بين القرمشة والطراوة في لقمة واحدة.',
        img: '/uploads/cap-burger/asset_8.png',
        o: 3,
        published: true,
        available: true,
        calories: '400 سعرة',
        badges: [
          { type: 'gold', text: 'جديد' },
          { type: 'brand', text: 'يمنح ختم' },
        ],
        choices: ['مع بطاطس', 'بدون بطاطس'],
        extras: [
          { n: 'جبنة إضافية', p: 1000 },
          { n: 'صلصة حارة', p: 0 },
        ],
      },
      {
        id: 'cb_5',
        rid: 'demo',
        cat: 'cat_burger',
        n: 'العاشق المكسيكي',
        pr: 8000,
        d: 'لحم بقري مشوي مع الجواكامولي الطازج والهالبينو والشيدر وصوص مكسيكي غني بالنكهات الجريئة والمنعشة.',
        img: '/uploads/cap-burger/asset_9.png',
        o: 4,
        published: true,
        available: true,
        calories: '450 سعرة',
        badges: [
          { type: 'accent', text: 'الأكثر مبيعاً' },
          { type: 'brand', text: 'يمنح ختم' },
        ],
        sizes: [
          { n: 'صغير', p: 8000, cal: '450 سعرة / 100 جم' },
          { n: 'كبير', p: 11000, cal: '450 سعرة / 100 جم' },
        ],
        extras: [
          { n: 'جبنة إضافية', p: 1000 },
          { n: 'صلصة حارة', p: 1000 },
        ],
        allergens: 'يحتوي على الجلوتين، الحليب ومشتقاته، وقد يحتوي على البيض والسمسم.',
      },

      // 2. المقبلات
      {
        id: 'cb_6',
        rid: 'demo',
        cat: 'cat_appetizers',
        n: 'بطاطا البركان',
        pr: 3500,
        d: 'بطاطا مقلية ذهبية مغطاة بالجبنة الذائبة والصوص الحار لتمنحك مزيجًا من القرمشة والنكهة النارية.',
        img: '/uploads/cap-burger/asset_11.png',
        o: 5,
        published: true,
        available: true,
      },
      {
        id: 'cb_7',
        rid: 'demo',
        cat: 'cat_appetizers',
        n: 'حلقات الذهب',
        pr: 2500,
        d: 'حلقات بصل مقرمشة تقدم مع صوص الرانش الكريمي، مثالية للمشاركة أو للاستمتاع بها منفردًا.',
        img: '/uploads/cap-burger/asset_12.png',
        o: 6,
        published: true,
        available: true,
        badges: [{ type: 'accent', text: 'الأكثر مبيعاً' }],
      },
      {
        id: 'cb_8',
        rid: 'demo',
        cat: 'cat_appetizers',
        n: 'أصابع الموتزاريلا',
        pr: 3500,
        d: 'جبنة موتزاريلا غنية محاطة بطبقة ذهبية مقرمشة، تقدم ساخنة مع صوص الغمس.',
        img: '/uploads/cap-burger/asset_13.png',
        o: 7,
        published: true,
        available: true,
        calories: '240 – 400 سعرة',
        badges: [
          { type: 'accent', text: 'الأكثر مبيعاً' },
          { type: 'gold', text: 'توصية الشيف' },
        ],
        sizes: [
          { n: 'صغير', p: 3500, cal: '240–300 سعرة' },
          { n: 'كبير', p: 4500, cal: '320–400 سعرة' },
          { n: 'مقلي', p: 5500, cal: '400–500 سعرة' },
        ],
      },

      // 3. مشروبات منعشة
      {
        id: 'cb_9',
        rid: 'demo',
        cat: 'cat_drinks',
        n: 'موهيتو الباشن فروت',
        pr: 3500,
        d: 'مزيج منعش من الباشن فروت الاستوائية مع الليمون الطازج وأوراق النعناع والصودا الفوارة، يمنحك انتعاشًا متوازنًا ونكهة صيفية مليئة بالحيوية.',
        img: '/uploads/cap-burger/asset_15.png',
        o: 8,
        published: true,
        available: true,
        calories: '120 سعرة',
      },
      {
        id: 'cb_10',
        rid: 'demo',
        cat: 'cat_drinks',
        n: 'ليمون السعادة',
        pr: 3500,
        d: 'عصير ليمون طازج مع النعناع والثلج يمنحك انتعاشًا مثاليًا في أي وقت من اليوم.',
        img: '/uploads/cap-burger/asset_16.png',
        o: 9,
        published: true,
        available: true,
      },
      {
        id: 'cb_11',
        rid: 'demo',
        cat: 'cat_drinks',
        n: 'شغف المانجو',
        pr: 3500,
        d: 'مانجو طبيعية بطعمها الغني وقوامها المنعش لتجربة استوائية لا تُقاوم.',
        img: '/uploads/cap-burger/asset_17.png',
        o: 10,
        published: true,
        available: true,
      },
      {
        id: 'cb_12',
        rid: 'demo',
        cat: 'cat_drinks',
        n: 'موهيتو الفراولة',
        pr: 3500,
        d: 'فراولة طازجة مع الليمون والنعناع والصودا في مشروب مليء بالحيوية والانتعاش.',
        img: '/uploads/cap-burger/asset_18.png',
        o: 11,
        published: true,
        available: true,
        calories: '120 سعرة',
      },

      // 4. الحلويات
      {
        id: 'cb_13',
        rid: 'demo',
        cat: 'cat_desserts',
        n: 'بركان الشوكولاتة',
        pr: 7000,
        d: 'كيك شوكولاتة دافئ بقلب سائل من الشوكولاتة الغنية يفيض مع أول ملعقة.',
        img: '/uploads/cap-burger/asset_20.png',
        o: 12,
        published: true,
        available: true,
        calories: '780 سعرة',
        sizes: [
          { n: 'صغير', p: 7000 },
          { n: 'كبير', p: 9000 },
        ],
      },
      {
        id: 'cb_14',
        rid: 'demo',
        cat: 'cat_desserts',
        n: 'تشيز كيك التوت',
        pr: 6000,
        d: 'طبقات كريمية ناعمة من التشيز كيك مع صوص التوت المنعش لمذاق متوازن وأنيق.',
        img: '/uploads/cap-burger/asset_21.png',
        o: 13,
        published: true,
        available: true,
        calories: '650 سعرة',
      },
      {
        id: 'cb_15',
        rid: 'demo',
        cat: 'cat_desserts',
        n: 'براوني منتصف الليل',
        pr: 4000,
        d: 'براوني شوكولاتة كثيف يقدم مع آيس كريم الفانيلا وصوص الشوكولاتة الدافئ لتجربة لا تقاوم.',
        img: '/uploads/cap-burger/asset_22.png',
        o: 14,
        published: true,
        available: true,
        calories: '650 سعرة',
        badges: [{ type: 'accent', text: 'الأكثر مبيعاً' }],
      },
    ];

    demoItems.forEach((it) => {
      store[`items/${it.id}`] = it;
    });

    saveStore(store);
  }
}

// Initial Data Seeding
export async function seedInitialData(opts?: { skipSession?: boolean }) {
  if (opts?.skipSession) {
    await syncFromServer();
  } else {
    await Promise.all([syncFromServer(), syncSessionFromServer()]);
  }
  const store = loadStore();
  ensureDemoRestaurant();
  migrateBrandInStore(store, false);

  if (store['initialized_v6']) return;

  // Site Settings
  store['settings/site'] = DEFAULT_SITE;
  store['settings/home'] = DEFAULT_HOME;
  store['settings/plans'] = {
    list: DEFAULT_PLANS_V2,
    planSchemaV2: true,
    planPriceV2: true,
    planCardV3: true,
    planAnnual11V4: true,
    planMultiBranchV5: true,
    planNamesV6: true,
    planThemesV7: true,
    planNoFreeV8: true,
  };
  store['settings/theme'] = DEFAULT_THEME;

  // Seed initial notes
  const noteId1 = uid();
  store[`notes/${noteId1}`] = {
    id: noteId1,
    title: 'توفير تكامل مباشر مع بوابات الدفع زين كاش وسوبركي',
    content: 'طلب من شركاء مطاعم الكرادّة لتفعيل الدفع الإلكتروني المباشر داخل سلة الطلبات.',
    author: 'المدير العام',
    category: 'idea',
    priority: 'high',
    status: 'in_progress',
    createdAt: Date.now() - 3600000 * 24,
  };

  const noteId2 = uid();
  store[`notes/${noteId2}`] = {
    id: noteId2,
    title: 'طباعة كروت ستاند QR ثلاثية الأبعاد لطاولات المطاعم',
    content: 'توفير قوالب PDF مجانية جاهزة للمطابع بالأبعاد القياسية A5 و A6.',
    author: 'علي الكرخي (مشرف)',
    category: 'task',
    priority: 'med',
    status: 'pending',
    createdAt: Date.now() - 3600000 * 12,
  };

  // Seed initial activity logs
  const now = Date.now();
  store['logs/l1'] = {
    id: 'l1',
    at: now - 3600000 * 5,
    actor: 'مدير المنصة الرئيسي',
    action: 'تهيئة هوية آبل ليكويد غلاس الافتراضية وخماسي الألوان',
    details: 'تفعيل باليت الألوان المعتمد مع خلفية مريحة جداً',
    type: 'theme',
  };
  store['logs/l2'] = {
    id: 'l2',
    at: now - 3600000 * 3,
    actor: 'مدير المنصة الرئيسي',
    action: 'إضافة موظف جديد: علي الكرخي',
    details: 'صلاحيات: إدارة الشركاء وتعديل المنيو التجريبي والتحليلات',
    type: 'staff',
  };

  store['initialized_v6'] = true;
  store['migrations/purged_sample_partners_v8'] = true;
  saveStore(store);
  await flushRemoteSync();
}
