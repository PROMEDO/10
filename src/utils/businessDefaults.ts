/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import type { Restaurant, SiteSettings } from '../types';
import type { ResolvedPlanInfo } from './plans';
import { isStoreProject } from './terminology';

const restLogoUrl = '/assets/defaults/rest-logo.svg';
const storeLogoUrl = '/assets/defaults/store-logo.svg';
const storeBannerUrl = '/assets/defaults/store-hero.svg';

export const DEFAULT_MEDIA_ASSETS = {
  restaurant: {
    logo: restLogoUrl,
    banner: '',
  },
  store: {
    logo: storeLogoUrl,
    banner: storeBannerUrl,
  },
};

export const DEFAULT_RESTAURANT_TAGLINE = 'أشهى الأطباق المحضرة يومياً طازجة بجودة عالية';

export const MAX_PUBLIC_CUISINE_TAGS = 3;

export const RESTAURANT_CUISINE_TAGS: string[] = [
  'عربي',
  'شرقي',
  'غربي',
  'سويت',
  'برجر',
  'شاورما',
  'بيتزا',
  'مشويات',
  'وجبات سريعة',
  'حلويات',
  'قهوة ومشروبات',
  'معجنات',
  'فطور',
  'مأكولات بحرية',
  'صحي',
  'عراقي',
  'إيطالي',
  'آسيوي',
  'عصائر',
  'آيس كريم',
];

export const STORE_ACTIVITY_TAGS: string[] = [
  'إلكترونيات',
  'أزياء',
  'عطور وتجميل',
  'سوبرماركت',
  'هدايا',
  'إكسسوارات',
  'منزلية',
  'أطفال',
  'رياضة',
  'حلويات',
  'قهوة',
  'عربي',
];

export function normalizeCuisineTags(tags: unknown, max = MAX_PUBLIC_CUISINE_TAGS): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

export function sanitizeProjectTagline(
  tagline?: string | null,
  projectType?: string | null
): string {
  const clean = typeof tagline === 'string' ? tagline.trim() : '';
  if (!clean) return '';
  if (isStoreProject(projectType || undefined) && clean === DEFAULT_RESTAURANT_TAGLINE) {
    return '';
  }
  return clean;
}

export function getDefaultBusinessMedia(projectType?: string): {
  logo: string;
  banner: string;
  tagline: string;
  aboutText: string;
} {
  const isStore = isStoreProject(projectType);
  const media = isStore ? DEFAULT_MEDIA_ASSETS.store : DEFAULT_MEDIA_ASSETS.restaurant;

  return isStore
    ? {
        logo: media.logo,
        banner: media.banner,
        tagline: '',
        aboutText:
          'أهلاً بكم في متجرنا! نوفر لكم تشكيلة مختارة من المنتجات والخدمات والعروض المميزة لتتصفحوها وتطلبوها بكل سهولة وسرعة.',
      }
    : {
        logo: media.logo,
        banner: media.banner,
        tagline: DEFAULT_RESTAURANT_TAGLINE,
        aboutText:
          'أهلاً بكم في مطعمنا. نحضّر لكم أشهى الأطباق والمشروبات يومياً من أجود المكونات الطازجة لتصلكم بأسرع وقت.',
      };
}

export function ensureRestaurantDefaults<T extends Partial<Restaurant>>(r: T): T {
  if (!r) return r;
  const isStore = isStoreProject(r.projectType);
  const def = getDefaultBusinessMedia(r.projectType);
  const cleanedTagline = sanitizeProjectTagline(r.tagline, r.projectType);
  const existingCovers = Array.isArray(r.coverImages)
    ? r.coverImages.filter((u) => typeof u === 'string' && u.trim().length > 0)
    : [];
  const resolvedMode: 'dark' | 'light' | 'auto' = isStore
    ? 'light'
    : r.themeMode === 'dark'
    ? 'dark'
    : r.themeMode === 'auto'
    ? 'auto'
    : 'light';
  const resolvedPreset = isStore
    ? 'estore'
    : r.themePreset && r.themePreset !== 'estore'
    ? r.themePreset
    : resolvedMode === 'dark'
    ? 'emerald-dark'
    : 'clean-light';
  const resolvedShape = isStore
    ? 'estore'
    : r.themeShape && r.themeShape !== ('estore' as any)
    ? r.themeShape
    : 'modern';

  return {
    ...r,
    themeMode: resolvedMode,
    themePreset: resolvedPreset,
    themeShape: resolvedShape,
    ...(isStore ? { color: '#222222', bgColor: undefined } : {}),
    logo: r.logo && String(r.logo).trim() ? r.logo : def.logo,
    coverImages: isStore ? (existingCovers.length > 0 ? existingCovers : [def.banner]) : existingCovers,
    tagline: isStore ? cleanedTagline : cleanedTagline || def.tagline,
    aboutText: r.aboutText && String(r.aboutText).trim() ? r.aboutText : def.aboutText,
  };
}

export const RESERVED_SUBDOMAINS = new Set([
  'www',
  'admin',
  'api',
  'app',
  'mail',
  'smtp',
  'ftp',
  'cpanel',
  'webmail',
  'ns1',
  'ns2',
  'cdn',
  'static',
  'assets',
  'public',
  'dashboard',
  'login',
  'signup',
  'forgot',
  'onboard',
  'billing',
  'support',
  'help',
  'status',
  'menu',
  'home',
  'services',
  'steps',
  'demo',
  'pricing',
  'faq',
  'about',
  'explore',
  'root',
  'staff',
  'localhost',
]);

const RESERVED_SLUGS = new Set([
  'home',
  'services',
  'steps',
  'demo',
  'pricing',
  'faq',
  'about',
  'login',
  'signup',
  'forgot',
  'onboard',
  'dashboard',
  'admin',
  'menu',
  'api',
  'assets',
  'public',
]);

const MENU_CODE_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function sanitizeSlug(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
}

export function sanitizeSubdomainInput(raw: string, trimEdges = false): string {
  let out = String(raw || '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-');
  if (trimEdges) {
    out = out.replace(/^-+|-+$/g, '');
  }
  return out;
}

export function isReservedSubdomain(sub: string): boolean {
  const clean = sanitizeSubdomainInput(sub, true);
  return !clean || RESERVED_SUBDOMAINS.has(clean) || RESERVED_SLUGS.has(clean);
}

export function isReservedSlug(slug: string): boolean {
  const clean = sanitizeSlug(slug);
  return !clean || RESERVED_SLUGS.has(clean) || clean.startsWith('menu-');
}

export function isValidSixCharCode(slug: string): boolean {
  return /^[a-z0-9]{6}$/.test(String(slug || '').trim().toLowerCase());
}

export function generateRandomMenuCode(takenSlugs?: Set<string>): string {
  for (let attempt = 0; attempt < 120; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += MENU_CODE_CHARS.charAt(Math.floor(Math.random() * MENU_CODE_CHARS.length));
    }
    if (!isReservedSlug(code) && (!takenSlugs || !takenSlugs.has(code))) {
      takenSlugs?.add(code);
      return code;
    }
  }
  return `m${Date.now().toString(36).slice(-5)}`.toLowerCase();
}

export function getSubdomainBaseDomain(site?: Partial<SiteSettings> | null): string {
  const raw = String(site?.subdomainRules?.baseDomain || 'menuplus.io')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return raw || 'menuplus.io';
}

export function getFullSubdomainUrl(
  rest: Partial<Restaurant> | undefined | null,
  site?: Partial<SiteSettings> | null,
  resolvedPlan?: ResolvedPlanInfo | null
): string | null {
  if (!rest?.id) return null;
  const explicitSub = sanitizeSubdomainInput(rest.subdomain || '', true);
  if (explicitSub && !isReservedSubdomain(explicitSub)) {
    return `https://${explicitSub}.${getSubdomainBaseDomain(site)}`;
  }
  if (site?.subdomainRules?.enabled !== true) return null;
  const slug = sanitizeSlug(rest.slug || '');
  const canCustomSlug = resolvedPlan ? resolvedPlan.perms.customSlug : Boolean(slug);
  if (!slug || !canCustomSlug || isReservedSlug(slug)) return null;
  return `https://${slug}.${getSubdomainBaseDomain(site)}`;
}

export function detectClientSubdomain(site?: Partial<SiteSettings> | null): string | null {
  if (typeof window === 'undefined') return null;
  const host = window.location.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || host === 'localhost' || host === '127.0.0.1') return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes('[')) return null;
  if (host.endsWith('.run.app') || host.endsWith('.googleusercontent.com') || host.endsWith('.web.app')) {
    return null;
  }
  if (host.endsWith('.localhost')) {
    const sub = host.slice(0, -'.localhost'.length).replace(/^www\./, '');
    return sub && !sub.includes('.') && !isReservedSubdomain(sub) ? sub : null;
  }
  const candidateBases = Array.from(
    new Set([getSubdomainBaseDomain(site).replace(/^www\./, ''), 'menuplus.io'].filter(Boolean))
  );
  for (const base of candidateBases) {
    if (host === base || host === `www.${base}`) return null;
    const suffix = `.${base}`;
    if (host.endsWith(suffix)) {
      let sub = host.slice(0, -suffix.length);
      if (sub.startsWith('www.')) sub = sub.slice(4);
      return sub && !sub.includes('.') && !isReservedSubdomain(sub) ? sub : null;
    }
  }
  return null;
}

export function getMainSiteOrigin(site?: Partial<SiteSettings> | null): string {
  const baseDomain = getSubdomainBaseDomain(site).replace(/^www\./, '') || 'menuplus.io';
  if (typeof window === 'undefined') {
    return `https://${baseDomain}`;
  }
  const host = window.location.hostname.toLowerCase().replace(/\.+$/, '');
  const port = window.location.port ? `:${window.location.port}` : '';
  const protocol = window.location.protocol || 'https:';
  if (host.endsWith('.localhost')) {
    return `${protocol}//localhost${port}`;
  }
  const hasBootSub = Boolean((window as { __MENUPLUS_SUBDOMAIN__?: { subdomain?: string } }).__MENUPLUS_SUBDOMAIN__?.subdomain);
  if (hasBootSub || detectClientSubdomain(site)) {
    return `https://${baseDomain}`;
  }
  return window.location.origin;
}

export function getMainSiteUrl(path = '/', site?: Partial<SiteSettings> | null): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined') {
    const hasBootSub = Boolean((window as { __MENUPLUS_SUBDOMAIN__?: { subdomain?: string } }).__MENUPLUS_SUBDOMAIN__?.subdomain);
    if (hasBootSub || detectClientSubdomain(site)) {
      return `${getMainSiteOrigin(site)}${cleanPath}`;
    }
  }
  return cleanPath;
}

export function navigateToMainSite(
  path: string,
  onNavigate: (target: string) => void,
  site?: Partial<SiteSettings> | null
): void {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined') {
    const hasBootSub = Boolean((window as { __MENUPLUS_SUBDOMAIN__?: { subdomain?: string } }).__MENUPLUS_SUBDOMAIN__?.subdomain);
    if (hasBootSub || detectClientSubdomain(site)) {
      window.location.assign(`${getMainSiteOrigin(site)}${cleanPath}`);
      return;
    }
  }
  onNavigate(cleanPath);
}

export function getPublicMenuUrlPath(
  rest: Partial<Restaurant> | undefined | null,
  _resolvedPlan?: ResolvedPlanInfo | null
): string {
  if (!rest?.id) return '/cap';
  const slug = sanitizeSlug(rest.slug || rest.subdomain || '');
  if (typeof window !== 'undefined') {
    const bootSub = (window as { __MENUPLUS_SUBDOMAIN__?: { subdomain?: string; restaurantId?: string } }).__MENUPLUS_SUBDOMAIN__;
    const activeHostSub = sanitizeSlug(bootSub?.subdomain || detectClientSubdomain() || '');
    const restSub = sanitizeSlug(rest.subdomain || '');
    if (
      (bootSub?.restaurantId && bootSub.restaurantId === rest.id) ||
      (activeHostSub &&
        ((restSub && restSub === activeHostSub) ||
          (slug && slug === activeHostSub) ||
          (rest.id === 'demo' && (activeHostSub === 'cap' || activeHostSub === 'cap-burger'))))
    ) {
      return '/';
    }
  }
  if (slug && !isReservedSlug(slug)) {
    return rest.id === 'demo' && slug === 'cap-burger' ? '/cap' : `/${slug}`;
  }
  if (rest.id === 'demo') return '/cap';
  const fallbackId = sanitizeSlug(rest.id);
  return fallbackId && !isReservedSlug(fallbackId) ? `/${fallbackId}` : '/cap';
}

export function getSupportWhatsapp(site?: Partial<SiteSettings> | null): string {
  return String(site?.supportWhatsapp || site?.wa || '07724799679').trim();
}
