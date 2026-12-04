/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'node:crypto';
import {
  FULL_OWNER_PERMISSIONS,
  clearAuthSessionsByTarget,
  hashPasswordScrypt,
  matchesPhoneCandidates,
} from './auth.ts';
import {
  applyChanges,
  deleteRecordPhysicallyFromStore,
  getDatabaseAdapter,
  getInternalStoreItem,
  readPrefixFromStore,
  recordChangeLog,
  upsertRecordInStore,
} from './db/store.ts';

export const PRIMARY_PLATFORM_OWNER_PHONE = '07711448594';
export const PRIMARY_PLATFORM_OWNER_TITLE = 'مالك المنصة والمدير العام';
export const PRIMARY_PLATFORM_OWNER_DISPLAY_NAME = 'مدير المنصة';

export const CAP_BURGER_ACCOUNT_ID = 'acc_menu_demo';
export const CAP_BURGER_ACCOUNT_PHONE = '07724799679';
export const CAP_BURGER_ADMIN_TITLE = 'مدير المنصة - كاب برجر';

function resolveCapBurgerBootstrapPasswordHash(): string {
  const fromHashEnv = String(process.env.CAP_BURGER_INITIAL_PASSWORD_HASH || '').trim();
  if (fromHashEnv.startsWith('$scrypt$')) return fromHashEnv;
  const fromPlainEnv = String(process.env.CAP_BURGER_INITIAL_PASSWORD || '').trim();
  if (fromPlainEnv) return hashPasswordScrypt(fromPlainEnv);
  return hashPasswordScrypt(crypto.randomBytes(24).toString('hex'));
}

export const DEMO_TOTERS_RESTAURANT_SEED: Record<string, unknown> = {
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
  social: {
    facebook: 'https://facebook.com/',
    x: 'https://x.com/',
    instagram: 'https://instagram.com/',
    whatsapp: '9647724799679',
  },
};

export const DEMO_MENUX_CATS_SEED: Array<Record<string, unknown>> = [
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

export const DEMO_MENUX_ITEMS_SEED: Array<Record<string, unknown>> = [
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

export function isPrimaryPlatformOwnerPhone(val: unknown): boolean {
  if (typeof val !== 'string' || !val.trim()) return false;
  return matchesPhoneCandidates(val, PRIMARY_PLATFORM_OWNER_PHONE);
}

export function isCapBurgerAdminPhone(val: unknown): boolean {
  if (typeof val !== 'string' || !val.trim()) return false;
  return matchesPhoneCandidates(val, CAP_BURGER_ACCOUNT_PHONE);
}

export function isProtectedAdminPhone(val: unknown): boolean {
  return isPrimaryPlatformOwnerPhone(val) || isCapBurgerAdminPhone(val);
}

export function accountMatchesPrimaryOwnerPhone(acc: Record<string, unknown> | null | undefined): boolean {
  if (!acc || typeof acc !== 'object') return false;
  return [
    acc.phone,
    acc.ph,
    acc.projectPhone,
    acc.em,
    acc.e,
    acc.u,
    acc.username,
  ].some((cand) => isPrimaryPlatformOwnerPhone(cand));
}

export function accountMatchesCapBurgerPhone(acc: Record<string, unknown> | null | undefined): boolean {
  if (!acc || typeof acc !== 'object') return false;
  return [
    acc.phone,
    acc.ph,
    acc.projectPhone,
    acc.em,
    acc.e,
    acc.u,
    acc.username,
  ].some((cand) => isCapBurgerAdminPhone(cand));
}

function hasFullOwnerPermissions(perms: unknown): boolean {
  if (!perms || typeof perms !== 'object' || Array.isArray(perms)) return false;
  const p = perms as Record<string, unknown>;
  return Object.keys(FULL_OWNER_PERMISSIONS).every((k) => p[k] === true);
}

function isPlaceholderOwnerName(name: unknown): boolean {
  const s = String(name || '').trim();
  if (!s) return true;
  return /^1{5,}$/.test(s) || /^0?7\d{7,}$/.test(s.replace(/\D/g, ''));
}

async function deleteRestaurantFamilyByIds(ridsToRemove: Set<string>): Promise<number> {
  const cleanIds = Array.from(ridsToRemove).filter((rid) => rid && rid !== 'demo');
  if (cleanIds.length === 0) return 0;

  const [restsRes, catsRes, itemsRes, ordersRes, reportsRes, loyaltyRes] = await Promise.all([
    readPrefixFromStore<Record<string, unknown>>('restaurants/', { force: false }).catch(() => ({ items: [] })),
    readPrefixFromStore<Record<string, unknown>>('cats/', { force: false }).catch(() => ({ items: [] })),
    readPrefixFromStore<Record<string, unknown>>('items/', { force: false }).catch(() => ({ items: [] })),
    readPrefixFromStore<Record<string, unknown>>('orders/', { force: false }).catch(() => ({ items: [] })),
    readPrefixFromStore<Record<string, unknown>>('reports/', { force: false }).catch(() => ({ items: [] })),
    readPrefixFromStore<Record<string, unknown>>('loyalty/', { force: false }).catch(() => ({ items: [] })),
  ]);

  const targetRids = new Set<string>(cleanIds);
  for (const r of restsRes.items) {
    const rid = String(r.id || '').trim();
    const parentRid = String(r.parentRid || '').trim();
    if (rid && rid !== 'demo' && parentRid && targetRids.has(parentRid)) {
      targetRids.add(rid);
    }
  }

  const keysToDelete: string[] = [];
  for (const rid of targetRids) {
    if (rid && rid !== 'demo') keysToDelete.push(`restaurants/${rid}`);
  }
  for (const c of catsRes.items) {
    if (c.id && c.rid && targetRids.has(String(c.rid))) keysToDelete.push(`cats/${String(c.id)}`);
  }
  for (const it of itemsRes.items) {
    if (it.id && it.rid && targetRids.has(String(it.rid))) keysToDelete.push(`items/${String(it.id)}`);
  }
  for (const o of ordersRes.items) {
    if (o.id && o.rid && targetRids.has(String(o.rid))) keysToDelete.push(`orders/${String(o.id)}`);
  }
  for (const rep of reportsRes.items) {
    if (rep.id && rep.rid && targetRids.has(String(rep.rid))) keysToDelete.push(`reports/${String(rep.id)}`);
  }
  for (const loy of loyaltyRes.items) {
    if (loy.id && loy.rid && targetRids.has(String(loy.rid))) keysToDelete.push(`loyalty/${String(loy.id)}`);
  }

  await Promise.all([
    ...keysToDelete.map((k) => deleteRecordPhysicallyFromStore(k).catch(() => null)),
    ...Array.from(targetRids).map((rid) => clearAuthSessionsByTarget(rid).catch(() => {})),
  ]);

  return keysToDelete.length;
}

let inFlightPromote: Promise<{ promotedCount: number; matchedIds: string[] }> | null = null;

export async function ensurePrimaryPlatformOwnerAccount(options?: {
  forceRead?: boolean;
}): Promise<{ promotedCount: number; matchedIds: string[] }> {
  if (inFlightPromote) return inFlightPromote;

  inFlightPromote = (async () => {
    try {
      const [accountsRes, restsRes, staffRes] = await Promise.all([
        readPrefixFromStore<Record<string, unknown>>('accounts/', {
          force: options?.forceRead !== false,
        }),
        readPrefixFromStore<Record<string, unknown>>('restaurants/', {
          force: options?.forceRead !== false,
        }),
        readPrefixFromStore<Record<string, unknown>>('staff/', {
          force: options?.forceRead !== false,
        }).catch(() => ({ items: [] as Array<Record<string, unknown>> })),
      ]);

      const matched = accountsRes.items.filter(
        (acc) => acc.id === 'acc_admin_owner' || accountMatchesPrimaryOwnerPhone(acc)
      );
      if (matched.length === 0) {
        return { promotedCount: 0, matchedIds: [] };
      }

      // Rids owned by non-owner accounts must never be touched
      const ridsOwnedByOthers = new Set<string>();
      for (const acc of accountsRes.items) {
        const isPrimaryAcc = acc.id === 'acc_admin_owner' || accountMatchesPrimaryOwnerPhone(acc);
        if (isPrimaryAcc) continue;
        if (acc.rid) ridsOwnedByOthers.add(String(acc.rid).trim());
        if (Array.isArray(acc.extraRids)) {
          for (const er of acc.extraRids) {
            if (er) ridsOwnedByOthers.add(String(er).trim());
          }
        }
      }

      const ownerRidsToRemove = new Set<string>();
      const matchedIds: string[] = [];

      for (const acc of matched) {
        const accId = String(acc.id || '').trim();
        if (accId) matchedIds.push(accId);

        const accRid = String(acc.rid || '').trim();
        if (accRid && accRid !== 'demo' && !ridsOwnedByOthers.has(accRid)) {
          ownerRidsToRemove.add(accRid);
        }
        if (Array.isArray(acc.extraRids)) {
          for (const er of acc.extraRids) {
            const cleanEr = String(er || '').trim();
            if (cleanEr && cleanEr !== 'demo' && !ridsOwnedByOthers.has(cleanEr)) {
              ownerRidsToRemove.add(cleanEr);
            }
          }
        }
      }

      for (const r of restsRes.items) {
        const rid = String(r.id || '').trim();
        if (!rid || rid === 'demo' || ridsOwnedByOthers.has(rid)) continue;
        if (isPrimaryPlatformOwnerPhone(r.ph) || isPrimaryPlatformOwnerPhone(r.ow)) {
          ownerRidsToRemove.add(rid);
        }
      }

      const duplicatePrimaryStaff = staffRes.items.filter(
        (s) => s.id && accountMatchesPrimaryOwnerPhone(s)
      );

      const canonicalId = 'acc_admin_owner';
      const canonicalExisting = matched.find((a) => a.id === canonicalId);
      const duplicateAccs = matched.filter((a) => a.id && String(a.id) !== canonicalId);

      const hasStrayMenuOnCanonical = Boolean(
        !canonicalExisting ||
          canonicalExisting.rid ||
          (Array.isArray(canonicalExisting.extraRids) && canonicalExisting.extraRids.length > 0) ||
          canonicalExisting.projectType ||
          isPlaceholderOwnerName(canonicalExisting.n) ||
          String(canonicalExisting.n || '').trim() === 'مدير منصة تجريبي' ||
          isPlaceholderOwnerName(canonicalExisting.projectName)
      );

      const alreadySingleCleanOwner =
        matched.length === 1 &&
        Boolean(canonicalExisting) &&
        duplicateAccs.length === 0 &&
        duplicatePrimaryStaff.length === 0 &&
        ownerRidsToRemove.size === 0 &&
        !hasStrayMenuOnCanonical &&
        canonicalExisting!.admin === true &&
        canonicalExisting!.isProtected === true &&
        String(canonicalExisting!.r || '').trim().toLowerCase() === 'admin' &&
        String(canonicalExisting!.role || '').trim().toLowerCase() === 'owner' &&
        canonicalExisting!.active !== false &&
        canonicalExisting!.roleTitle === PRIMARY_PLATFORM_OWNER_TITLE &&
        canonicalExisting!.projectName === 'إدارة المنصة' &&
        String(canonicalExisting!.phone || '').trim() === PRIMARY_PLATFORM_OWNER_PHONE &&
        hasFullOwnerPermissions(canonicalExisting!.permissions);

      if (alreadySingleCleanOwner) {
        return { promotedCount: 0, matchedIds };
      }

      const getRecencyScore = (rec: Record<string, unknown>): string =>
        String(rec.updatedAt || rec.createdAt || rec.created || rec.at || '');

      const sortedNewestFirst = [...matched].sort((a, b) => {
        const tsDiff = getRecencyScore(b).localeCompare(getRecencyScore(a));
        if (tsDiff !== 0) return tsDiff;
        if (a.id === canonicalId) return -1;
        if (b.id === canonicalId) return 1;
        return 0;
      });

      const bestScryptAcc = sortedNewestFirst.find((a) => {
        const pwStr = String(a.pw || a.passwordHash || '').trim();
        return pwStr.startsWith('$scrypt$');
      });
      const bestAnyPwAcc = bestScryptAcc || sortedNewestFirst.find((a) => a.pw || a.passwordHash);
      const bestTgAcc = sortedNewestFirst.find((a) => a.telegramChatId || a.telegramVerified);
      const bestNamedAcc = sortedNewestFirst.find((a) => {
        const nameStr = String(a.n || '').trim();
        return nameStr && !isPlaceholderOwnerName(nameStr) && nameStr !== 'مدير منصة تجريبي';
      });
      const earliestDate = matched
        .map((a) => String(a.at || a.created || a.createdAt || '').trim().slice(0, 10))
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort()[0];

      const mergedBase = canonicalExisting || sortedNewestFirst[0] || {};
      const resolvedPw = bestAnyPwAcc?.pw || bestAnyPwAcc?.passwordHash;
      const promotedPayload: Record<string, unknown> = {
        ...mergedBase,
        id: canonicalId,
        u: PRIMARY_PLATFORM_OWNER_PHONE,
        username: PRIMARY_PLATFORM_OWNER_PHONE,
        phone: PRIMARY_PLATFORM_OWNER_PHONE,
        ph: PRIMARY_PLATFORM_OWNER_PHONE,
        em: PRIMARY_PLATFORM_OWNER_PHONE,
        e: PRIMARY_PLATFORM_OWNER_PHONE,
        n: bestNamedAcc ? String(bestNamedAcc.n).trim() : PRIMARY_PLATFORM_OWNER_DISPLAY_NAME,
        projectName: 'إدارة المنصة',
        r: 'admin',
        role: 'owner',
        admin: true,
        active: true,
        isActive: true,
        isProtected: true,
        roleTitle: PRIMARY_PLATFORM_OWNER_TITLE,
        permissions: { ...FULL_OWNER_PERMISSIONS },
        at: earliestDate || mergedBase.at || new Date().toISOString().slice(0, 10),
        created: earliestDate || mergedBase.created || new Date().toISOString().slice(0, 10),
        updatedAt: new Date().toISOString(),
        ...(resolvedPw ? { pw: resolvedPw, passwordHash: resolvedPw } : {}),
        ...(bestTgAcc?.telegramChatId ? { telegramChatId: bestTgAcc.telegramChatId } : {}),
        ...(bestTgAcc?.telegramUsername ? { telegramUsername: bestTgAcc.telegramUsername } : {}),
        ...(bestTgAcc?.telegramPhone ? { telegramPhone: bestTgAcc.telegramPhone } : {}),
        ...(bestTgAcc?.telegramVerified ? { telegramVerified: true } : {}),
        ...(bestTgAcc?.telegramLinkedAt ? { telegramLinkedAt: bestTgAcc.telegramLinkedAt } : {}),
      };
      delete promotedPayload.rid;
      delete promotedPayload.extraRids;
      delete promotedPayload.projectType;
      delete promotedPayload.projectPhone;

      let promotedCount = 0;
      const saveRes = await upsertRecordInStore(`accounts/${canonicalId}`, promotedPayload);
      if (saveRes.ok) {
        promotedCount += 1;
        console.log(
          `[PlatformOwner] Consolidated single owner account accounts/${canonicalId} (${PRIMARY_PLATFORM_OWNER_PHONE}) (source=${saveRes.source}, persisted=${saveRes.persisted}).`
        );
      } else {
        console.warn(
          `[PlatformOwner] Failed to persist canonical owner account/${canonicalId}:`,
          saveRes.error || 'unknown error'
        );
      }

      if (duplicateAccs.length > 0 || duplicatePrimaryStaff.length > 0) {
        const deletedAccountIds = new Set(duplicateAccs.map((a) => String(a.id)));
        // Keep active owner sessions valid by migrating their accountId to canonicalId before deleting dupes
        const sessionsRes = await readPrefixFromStore<Record<string, unknown>>('user_sessions/', {
          force: false,
        }).catch(() => ({ items: [] as Array<Record<string, unknown>> }));
        for (const sesRec of sessionsRes.items) {
          const sesObj = (sesRec.session && typeof sesRec.session === 'object'
            ? sesRec.session
            : null) as Record<string, unknown> | null;
          if (!sesObj || !sesRec.id) continue;
          if (deletedAccountIds.has(String(sesObj.accountId || ''))) {
            await upsertRecordInStore(`user_sessions/${String(sesRec.id)}`, {
              ...sesRec,
              session: {
                ...sesObj,
                accountId: canonicalId,
                rid: sesObj.impersonating ? sesObj.rid : undefined,
                personalRid: undefined,
                role: 'owner',
                admin: true,
              },
            }).catch(() => null);
          }
        }

        await Promise.all([
          ...duplicateAccs.map((dup) =>
            deleteRecordPhysicallyFromStore(`accounts/${String(dup.id)}`).catch(() => null)
          ),
          ...duplicatePrimaryStaff.map((stf) =>
            deleteRecordPhysicallyFromStore(`staff/${String(stf.id)}`).catch(() => null)
          ),
        ]);

        console.log(
          `[PlatformOwner] Physically deleted ${duplicateAccs.length} duplicate owner account(s) and ${duplicatePrimaryStaff.length} staff duplicate(s) for ${PRIMARY_PLATFORM_OWNER_PHONE}.`
        );
      }

      if (ownerRidsToRemove.size > 0) {
        const deletedKeys = await deleteRestaurantFamilyByIds(ownerRidsToRemove);
        console.log(
          `[PlatformOwner] Removed ${ownerRidsToRemove.size} menu(s) (${deletedKeys} records) previously linked to ${PRIMARY_PLATFORM_OWNER_PHONE}.`
        );
      }

      if (promotedCount > 0 || duplicateAccs.length > 0) {
        await recordChangeLog({
          action: 'توحيد حساب مالك المنصة وحذف التكرارات',
          entityType: 'accounts',
          entityId: canonicalId,
          actor: PRIMARY_PLATFORM_OWNER_PHONE,
          details: `الاحتفاظ بحساب واحد فقط (${canonicalId}) للمالك ${PRIMARY_PLATFORM_OWNER_PHONE} وحذف ${duplicateAccs.length} حساباً مكرراً من قاعدة البيانات`,
          type: 'auth',
        }).catch(() => {});
      }

      return { promotedCount, matchedIds };
    } catch (err) {
      console.warn('[PlatformOwner] ensurePrimaryPlatformOwnerAccount error:', err);
      return { promotedCount: 0, matchedIds: [] };
    } finally {
      inFlightPromote = null;
    }
  })();

  return inFlightPromote;
}

let inFlightCapBurgerSync: Promise<boolean> | null = null;

export async function ensureCapBurgerAdminAccount(options?: {
  forceRead?: boolean;
}): Promise<boolean> {
  if (inFlightCapBurgerSync) return inFlightCapBurgerSync;

  inFlightCapBurgerSync = (async () => {
    try {
      const accountsRes = await readPrefixFromStore<Record<string, unknown>>('accounts/', {
        force: options?.forceRead !== false,
      });

      const existingCanonical = accountsRes.items.find((a) => a.id === CAP_BURGER_ACCOUNT_ID);
      const duplicateMatches = accountsRes.items.filter(
        (a) =>
          a.id !== CAP_BURGER_ACCOUNT_ID &&
          a.id !== 'acc_admin_owner' &&
          !accountMatchesPrimaryOwnerPhone(a) &&
          accountMatchesCapBurgerPhone(a)
      );
      const donor = duplicateMatches[0];
      const existing = existingCanonical || donor;
      const existingName = String(existing?.n || '').trim();
      const preservedName =
        existingName && !isPlaceholderOwnerName(existingName) ? existingName : 'كاب برجر';

      const alreadySynced =
        Boolean(existingCanonical) &&
        duplicateMatches.length === 0 &&
        accountMatchesCapBurgerPhone(existingCanonical) &&
        existingCanonical!.rid === 'demo' &&
        existingCanonical!.admin === true &&
        existingCanonical!.isProtected === true &&
        existingCanonical!.active !== false &&
        existingCanonical!.isActive !== false &&
        String(existingCanonical!.r || '').trim().toLowerCase() === 'admin' &&
        String(existingCanonical!.role || '').trim().toLowerCase() === 'owner' &&
        existingCanonical!.roleTitle === CAP_BURGER_ADMIN_TITLE &&
        Boolean(existingCanonical!.pw || existingCanonical!.passwordHash) &&
        hasFullOwnerPermissions(existingCanonical!.permissions);

      if (alreadySynced) return false;

      const nowIso = new Date().toISOString();
      const todayStr = nowIso.slice(0, 10);
      const existingPw =
        existingCanonical?.pw ||
        existingCanonical?.passwordHash ||
        donor?.pw ||
        donor?.passwordHash;

      const capPayload: Record<string, unknown> = {
        ...(existing || {}),
        id: CAP_BURGER_ACCOUNT_ID,
        u: CAP_BURGER_ACCOUNT_PHONE,
        username: CAP_BURGER_ACCOUNT_PHONE,
        phone: CAP_BURGER_ACCOUNT_PHONE,
        ph: CAP_BURGER_ACCOUNT_PHONE,
        projectPhone: CAP_BURGER_ACCOUNT_PHONE,
        em: CAP_BURGER_ACCOUNT_PHONE,
        e: CAP_BURGER_ACCOUNT_PHONE,
        n: preservedName,
        projectName: 'كاب برجر',
        projectType: 'restaurant',
        rid: 'demo',
        r: 'admin',
        role: 'owner',
        admin: true,
        active: true,
        isActive: true,
        isProtected: true,
        roleTitle: CAP_BURGER_ADMIN_TITLE,
        permissions: { ...FULL_OWNER_PERMISSIONS },
        authMethod: String(existing?.authMethod || 'admin'),
        at: existing?.at || todayStr,
        created: existing?.created || todayStr,
        updatedAt: nowIso,
      };

      const effectivePwHash = existingPw || resolveCapBurgerBootstrapPasswordHash();
      capPayload.pw = effectivePwHash;
      capPayload.passwordHash = effectivePwHash;

      const saveRes = await upsertRecordInStore(`accounts/${CAP_BURGER_ACCOUNT_ID}`, capPayload);
      for (const dup of duplicateMatches) {
        if (dup.id) {
          await deleteRecordPhysicallyFromStore(`accounts/${String(dup.id)}`).catch(() => null);
        }
      }

      if (saveRes.ok) {
        console.log(
          `[CapBurgerAdmin] Synced protected admin account accounts/${CAP_BURGER_ACCOUNT_ID} (${CAP_BURGER_ACCOUNT_PHONE}) -> restaurants/demo (source=${saveRes.source}, persisted=${saveRes.persisted}).`
        );
      }
      return saveRes.ok;
    } catch (err) {
      console.warn('[CapBurgerAdmin] ensureCapBurgerAdminAccount error:', err);
      return false;
    } finally {
      inFlightCapBurgerSync = null;
    }
  })();

  return inFlightCapBurgerSync;
}

const DEMO_MENUX_MIGRATION_KEY = 'migrations/demo_menux_v15';

export async function ensureDemoTotersDefaultInStore(): Promise<boolean> {
  try {
    const isDbDriver = getDatabaseAdapter().driver === 'database';
    const existingDemo = await getInternalStoreItem<Record<string, unknown>>('restaurants/demo', {
      force: isDbDriver,
    });
    const migrationFlag = await getInternalStoreItem(DEMO_MENUX_MIGRATION_KEY, {
      force: isDbDriver,
    });

    const existingSlug = String(existingDemo?.slug || '').trim().toLowerCase();
    const needsMigration =
      !existingDemo ||
      existingDemo.demoVersion !== 'cap_burger_menux_v15' ||
      existingSlug === 'cap-burger' ||
      !existingSlug ||
      !migrationFlag;

    if (!needsMigration) {
      return false;
    }

    const [catsRes, itemsRes] = await Promise.all([
      readPrefixFromStore<Record<string, unknown>>('cats/', { force: isDbDriver }).catch(() => ({ items: [] })),
      readPrefixFromStore<Record<string, unknown>>('items/', { force: isDbDriver }).catch(() => ({ items: [] })),
    ]);

    const delKeys: string[] = [];
    for (const c of catsRes.items) {
      const id = String(c.id || '').trim();
      const rid = String(c.rid || '').trim();
      if (id && (rid === 'demo' || (!rid && (id.startsWith('cb_') || id.startsWith('cat_'))))) {
        delKeys.push(`cats/${id}`);
      }
    }
    for (const it of itemsRes.items) {
      const id = String(it.id || '').trim();
      const rid = String(it.rid || '').trim();
      if (id && (rid === 'demo' || (!rid && (id.startsWith('cb_') || id.startsWith('it_'))))) {
        delKeys.push(`items/${id}`);
      }
    }

    const existingAddons =
      existingDemo?.addons && typeof existingDemo.addons === 'object'
        ? (existingDemo.addons as Record<string, unknown>)
        : undefined;
    const existingMinOrder =
      existingAddons?.minOrder && typeof existingAddons.minOrder === 'object'
        ? (existingAddons.minOrder as Record<string, unknown>)
        : undefined;
    const updatedAddons = existingAddons
      ? {
          ...existingAddons,
          ...(existingMinOrder && Number(existingMinOrder.amount) <= 100
            ? {
                minOrder: {
                  ...existingMinOrder,
                  amount: 10000,
                },
              }
            : {}),
        }
      : undefined;

    const existingHome = await getInternalStoreItem<Record<string, unknown>>('settings/home', {
      force: isDbDriver,
    }).catch(() => undefined);
    const existingHero =
      existingHome?.hero && typeof existingHome.hero === 'object'
        ? (existingHome.hero as Record<string, unknown>)
        : undefined;
    const rawCta1Link = String(existingHero?.cta1Link || '').trim();
    const shouldNormalizeHomeCta =
      Boolean(existingHome && existingHero) &&
      (rawCta1Link === '/cap-burger' ||
        rawCta1Link === 'cap-burger' ||
        /^https?:\/\/(www\.)?menuplus\.io\/cap-burger\/?$/i.test(rawCta1Link));

    const putPayload: Record<string, unknown> = {
      [DEMO_MENUX_MIGRATION_KEY]: { appliedAt: Date.now(), version: 15 },
      'restaurants/demo': {
        ...(existingDemo || {}),
        ...DEMO_TOTERS_RESTAURANT_SEED,
        ...(updatedAddons ? { addons: updatedAddons } : {}),
        id: 'demo',
        slug: 'cap',
      },
      ...(shouldNormalizeHomeCta && existingHome && existingHero
        ? {
            'settings/home': {
              ...existingHome,
              hero: {
                ...existingHero,
                cta1Link: '/cap',
              },
            },
          }
        : {}),
    };

    for (const cat of DEMO_MENUX_CATS_SEED) {
      putPayload[`cats/${String(cat.id)}`] = cat;
    }
    for (const item of DEMO_MENUX_ITEMS_SEED) {
      putPayload[`items/${String(item.id)}`] = item;
    }

    const finalDel = delKeys.filter((k) => !Object.prototype.hasOwnProperty.call(putPayload, k));
    const res = await applyChanges({ put: putPayload, del: finalDel }, true);
    return !isDbDriver || res.persisted;
  } catch (err) {
    console.warn('[Bootstrap] ensureDemoTotersDefaultInStore error:', err);
    return false;
  }
}

const HMO_IMAGES_MIGRATION_KEY = 'migrations/hmo_images_v2';

const HMO_ITEM_IMAGE_OVERRIDES: Record<string, string> = {
  itm_hmom_019: '/uploads/hmo/item_018.jpg',
  itm_hmom_022: '/uploads/hmo/item_021.jpg',
  itm_hmom_028: '/uploads/hmo/item_027.jpg',
  itm_hmom_030: '/uploads/hmo/item_029.jpg',
  itm_hmom_032: '/uploads/hmo/item_031.jpg',
  itm_hmom_049: '/uploads/hmo/item_047.jpg',
  itm_hmom_052: '/uploads/hmo/item_050.png',
  itm_hmom_054: '/uploads/hmo/item_056.png',
  itm_hmom_055: '/uploads/hmo/item_056.png',
  itm_hmom_056: '/uploads/hmo/item_056.png',
  itm_hmom_057: '/uploads/hmo/item_056.png',
  itm_hmom_058: '/uploads/hmo/item_056.png',
  itm_hmom_059: '/uploads/hmo/item_056.png',
  itm_hmom_060: '/uploads/hmo/item_056.png',
  itm_hmom_061: '/uploads/hmo/item_056.png',
  itm_hmom_062: '/uploads/hmo/item_056.png',
  itm_hmom_063: '/uploads/hmo/item_063.png',
  itm_hmom_072: '/uploads/hmo/item_067.jpg',
  itm_hmom_076: '/uploads/hmo/item_076.jpg',
  itm_hmom_077: '/uploads/hmo/item_076.jpg',
  itm_hmom_078: '/uploads/hmo/item_076.jpg',
  itm_hmom_081: '/uploads/hmo/item_079.jpg',
  itm_hmom_092: '/uploads/hmo/item_092.webp',
  itm_hmom_093: '/uploads/hmo/item_092.webp',
  itm_hmom_094: '/uploads/hmo/item_092.webp',
  itm_hmom_095: '/uploads/hmo/item_092.webp',
  itm_hmom_096: '/uploads/hmo/item_092.webp',
  itm_hmom_097: '/uploads/hmo/item_092.webp',
  itm_hmom_098: '/uploads/hmo/item_092.webp',
  itm_hmom_099: '/uploads/hmo/item_092.webp',
  itm_hmom_100: '/uploads/hmo/item_092.webp',
  itm_hmom_101: '/uploads/hmo/item_092.webp',
  itm_hmom_102: '/uploads/hmo/item_092.webp',
  itm_hmom_103: '/uploads/hmo/item_092.webp',
  itm_hmom_104: '/uploads/hmo/item_092.webp',
  itm_hmom_105: '/uploads/hmo/item_092.webp',
  itm_hmom_106: '/uploads/hmo/item_092.webp',
  itm_hmom_107: '/uploads/hmo/item_092.webp',
  itm_hmom_108: '/uploads/hmo/item_092.webp',
  itm_hmob2_010: '/uploads/hmo/item_063.png',
  itm_hmob2_022: '/uploads/hmo/item_076.jpg',
  itm_hmob2_023: '/uploads/hmo/item_076.jpg',
};

export async function ensureHmoImagesSyncedInStore(): Promise<number> {
  try {
    const isDbDriver = getDatabaseAdapter().driver === 'database';
    const migrationFlag = await getInternalStoreItem(HMO_IMAGES_MIGRATION_KEY, {
      force: isDbDriver,
    });
    if (migrationFlag) {
      return 0;
    }

    const [hmoMain, hmoBranch2, itemsRes] = await Promise.all([
      getInternalStoreItem<Record<string, unknown>>('restaurants/r_hmo_menux', { force: isDbDriver }),
      getInternalStoreItem<Record<string, unknown>>('restaurants/r_hmo_branch2', { force: isDbDriver }),
      readPrefixFromStore<Record<string, unknown>>('items/', { force: isDbDriver }).catch(() => ({ items: [] })),
    ]);

    if (!hmoMain && !hmoBranch2) {
      return 0;
    }

    const hmoRids = new Set(['r_hmo_menux', 'r_hmo_branch2']);
    const putPayload: Record<string, unknown> = {
      [HMO_IMAGES_MIGRATION_KEY]: { appliedAt: Date.now(), version: 2 },
    };

    const hmoItems = itemsRes.items
      .filter((it) => hmoRids.has(String(it.rid || '').trim()))
      .sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));

    const mediaByUrl = new Map<string, { id: string; name: string; url: string; createdAt: number }>();
    const now = Date.now();
    let updatedCount = 0;

    for (const it of hmoItems) {
      const id = String(it.id || '').trim();
      if (!id) continue;
      const curImg = String(it.img || '').trim();
      const targetImg = HMO_ITEM_IMAGE_OVERRIDES[id] || curImg;
      if (targetImg && targetImg !== curImg) {
        putPayload[`items/${id}`] = { ...it, img: targetImg };
        updatedCount += 1;
      }
      if (targetImg && !mediaByUrl.has(targetImg)) {
        mediaByUrl.set(targetImg, {
          id: `media_hmo_${mediaByUrl.size + 1}`,
          name: String(it.n || 'صورة صنف').trim() || 'صورة صنف',
          url: targetImg,
          createdAt: now - mediaByUrl.size,
        });
      }
    }

    const cleanMediaLibrary = Array.from(mediaByUrl.values());
    if (hmoMain) {
      putPayload['restaurants/r_hmo_menux'] = {
        ...hmoMain,
        mediaLibrary: cleanMediaLibrary,
      };
    }
    if (hmoBranch2) {
      putPayload['restaurants/r_hmo_branch2'] = {
        ...hmoBranch2,
        mediaLibrary: [],
      };
    }

    const res = await applyChanges({ put: putPayload, del: [] }, true);
    if (!isDbDriver || res.persisted) {
      console.log(
        `[Bootstrap] Synced Hmo menu images (updatedItems=${updatedCount}, mediaLibrary=${cleanMediaLibrary.length}).`
      );
    }
    return updatedCount;
  } catch (err) {
    console.warn('[Bootstrap] ensureHmoImagesSyncedInStore error:', err);
    return 0;
  }
}

export async function ensurePlatformDataPersistedToMysql(options?: {
  forceRead?: boolean;
}): Promise<{
  owner: { promotedCount: number; matchedIds: string[] };
  demoUpdated: boolean;
  capBurgerAdminSynced: boolean;
  hmoSeededCount: number;
}> {
  const demoUpdated = await ensureDemoTotersDefaultInStore();
  const owner = await ensurePrimaryPlatformOwnerAccount({ forceRead: options?.forceRead });
  const capBurgerAdminSynced = await ensureCapBurgerAdminAccount({ forceRead: options?.forceRead });
  const hmoSeededCount = await ensureHmoImagesSyncedInStore();
  return { owner, demoUpdated, capBurgerAdminSynced, hmoSeededCount };
}
