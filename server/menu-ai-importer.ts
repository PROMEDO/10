/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ThinkingLevel, Type } from '@google/genai';
import {
  executeWithGeminiRotation,
  GeminiMissingKeyError,
} from './gemini-client.ts';

export interface InputMenuImage {
  dataBase64: string;
  mimeType: string;
  name?: string;
}

export interface NormalizedImageRegion {
  imageIndex: number;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface ExtractedMenuSize {
  name: string;
  price: number;
  calories?: string;
}

export interface ExtractedMenuExtra {
  name: string;
  price: number;
}

export interface ExtractedMenuItem {
  name: string;
  description?: string;
  price: number;
  beforePrice?: number;
  calories?: string;
  sizes?: ExtractedMenuSize[];
  extras?: ExtractedMenuExtra[];
  choices?: string[];
  imageRegion?: NormalizedImageRegion;
  imageSearchQuery?: string;
}

export interface ExtractedMenuCategory {
  name: string;
  emoji?: string;
  subtitle?: string;
  items: ExtractedMenuItem[];
}

export interface ExtractedMenuSocial {
  instagram?: string;
  facebook?: string;
  tiktok?: string;
  whatsapp?: string;
}

export interface ExtractedMenuResult {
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
  social: ExtractedMenuSocial;
  logoRegion?: NormalizedImageRegion;
  coverRegion?: NormalizedImageRegion;
  categories: ExtractedMenuCategory[];
}

export class MenuImporterError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'MenuImporterError';
    this.statusCode = statusCode;
  }
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_PROJECT_TYPES = new Set([
  'restaurant',
  'cafe',
  'sweets',
  'store',
  'market',
  'other',
]);



function parseDataUrlOrBase64(img: InputMenuImage): { data: string; mimeType: string } {
  const raw = String(img.dataBase64 || '').trim();
  const dataUrlMatch = /^data:([a-zA-Z0-9/+.-]+);base64,(.+)$/s.exec(raw);
  const rawMime = String(dataUrlMatch ? dataUrlMatch[1] : img.mimeType || 'image/jpeg')
    .trim()
    .toLowerCase();
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new MenuImporterError(
      `صيغة الصورة غير مدعومة (${mimeType}). يرجى استخدام صور JPG أو PNG أو WebP.`,
      400
    );
  }
  const base64Data = (dataUrlMatch ? dataUrlMatch[2] : raw).replace(/\s+/g, '');
  if (!base64Data) {
    throw new MenuImporterError('إحدى الصور المرفقة فارغة أو غير صالحة.', 400);
  }
  if (base64Data.length > 11_000_000) {
    throw new MenuImporterError('حجم إحدى الصور كبير جداً (الحد الأقصى 8 ميجابايت لكل صورة).', 400);
  }
  return { data: base64Data, mimeType };
}

function toSafeNumber(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100) / 100;
}

function sanitizeRegion(raw: unknown, imageCount: number): NormalizedImageRegion | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const imageIndex = Math.trunc(Number(r.imageIndex));
  const ymin = Math.round(Number(r.ymin));
  const xmin = Math.round(Number(r.xmin));
  const ymax = Math.round(Number(r.ymax));
  const xmax = Math.round(Number(r.xmax));

  if (!Number.isFinite(imageIndex) || imageIndex < 0 || imageIndex >= imageCount) return undefined;
  if (![ymin, xmin, ymax, xmax].every((n) => Number.isFinite(n))) return undefined;

  const cymin = Math.max(0, Math.min(990, ymin));
  const cxmin = Math.max(0, Math.min(990, xmin));
  const cymax = Math.max(cymin + 20, Math.min(1000, ymax));
  const cxmax = Math.max(cxmin + 20, Math.min(1000, xmax));

  if (cymax - cymin < 20 || cxmax - cxmin < 20) return undefined;
  // Ignore degenerate full-page box if almost 100% of image was marked as small region
  return {
    imageIndex,
    ymin: cymin,
    xmin: cxmin,
    ymax: cymax,
    xmax: cxmax,
  };
}

function sanitizeHexColor(raw: unknown): string {
  const s = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return '#059669';
}

function sanitizeExtractedMenu(
  raw: unknown,
  fallbackCurrency: string,
  fallbackName: string,
  fallbackProjectType: string,
  imageCount: number,
  allowRegions: boolean
): ExtractedMenuResult {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const restaurantName = String(obj.restaurantName || fallbackName || '').trim();
  const tagline = String(obj.tagline || '').trim();
  const aboutText = String(obj.aboutText || '').trim();
  const currency = String(obj.currency || fallbackCurrency || 'د.ع').trim() || 'د.ع';
  const rawType = String(obj.projectType || fallbackProjectType || 'restaurant')
    .trim()
    .toLowerCase();
  const projectType = ALLOWED_PROJECT_TYPES.has(rawType) ? rawType : 'restaurant';
  const brandColor = sanitizeHexColor(obj.brandColor);
  const cuisineTags = Array.isArray(obj.cuisineTags)
    ? obj.cuisineTags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 8)
    : [];
  const phoneDetected = String(obj.phoneDetected || '').trim();
  const prepTime = String(obj.prepTime || '').trim();
  const deliveryTime = String(obj.deliveryTime || '').trim();
  const taxNote = String(obj.taxNote || '').trim();

  const rawSocial = obj.social && typeof obj.social === 'object' ? (obj.social as Record<string, unknown>) : {};
  const social: ExtractedMenuSocial = {
    ...(rawSocial.instagram ? { instagram: String(rawSocial.instagram).trim() } : {}),
    ...(rawSocial.facebook ? { facebook: String(rawSocial.facebook).trim() } : {}),
    ...(rawSocial.tiktok ? { tiktok: String(rawSocial.tiktok).trim() } : {}),
    ...(rawSocial.whatsapp ? { whatsapp: String(rawSocial.whatsapp).trim() } : {}),
  };

  const logoRegion = allowRegions ? sanitizeRegion(obj.logoRegion, imageCount) : undefined;
  const coverRegion = allowRegions ? sanitizeRegion(obj.coverRegion, imageCount) : undefined;

  const rawCats = Array.isArray(obj.categories) ? obj.categories : [];
  const categories: ExtractedMenuCategory[] = [];

  for (const catRaw of rawCats) {
    if (!catRaw || typeof catRaw !== 'object') continue;
    const c = catRaw as Record<string, unknown>;
    const catName = String(c.name || '').trim();
    if (!catName) continue;

    const rawItems = Array.isArray(c.items) ? c.items : [];
    const items: ExtractedMenuItem[] = [];

    for (const itemRaw of rawItems) {
      if (!itemRaw || typeof itemRaw !== 'object') continue;
      const it = itemRaw as Record<string, unknown>;
      const itemName = String(it.name || '').trim();
      if (!itemName) continue;

      const sizes: ExtractedMenuSize[] = Array.isArray(it.sizes)
        ? it.sizes
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
            .map((s) => ({
              name: String(s.name || '').trim(),
              price: toSafeNumber(s.price),
              ...(s.calories ? { calories: String(s.calories).trim() } : {}),
            }))
            .filter((s) => s.name.length > 0)
        : [];

      const extras: ExtractedMenuExtra[] = Array.isArray(it.extras)
        ? it.extras
            .filter((ex): ex is Record<string, unknown> => Boolean(ex && typeof ex === 'object'))
            .map((ex) => ({
              name: String(ex.name || '').trim(),
              price: toSafeNumber(ex.price),
            }))
            .filter((ex) => ex.name.length > 0)
        : [];

      const choices: string[] = Array.isArray(it.choices)
        ? it.choices.map((ch) => String(ch || '').trim()).filter(Boolean)
        : [];

      let price = toSafeNumber(it.price);
      if (price === 0 && sizes.length > 0) {
        const minSizePrice = Math.min(...sizes.map((s) => s.price).filter((p) => p > 0));
        if (Number.isFinite(minSizePrice) && minSizePrice > 0) {
          price = minSizePrice;
        }
      }

      const beforePrice = toSafeNumber(it.beforePrice);
      const description = String(it.description || '').trim();
      const calories = String(it.calories || '').trim();
      const imageRegion = allowRegions ? sanitizeRegion(it.imageRegion, imageCount) : undefined;
      const imageSearchQuery = String(it.imageSearchQuery || '').trim().slice(0, 80);

      items.push({
        name: itemName,
        ...(description ? { description } : {}),
        price,
        ...(beforePrice > price && price > 0 ? { beforePrice } : {}),
        ...(calories ? { calories } : {}),
        ...(sizes.length > 0 ? { sizes } : {}),
        ...(extras.length > 0 ? { extras } : {}),
        ...(choices.length > 0 ? { choices } : {}),
        ...(imageRegion ? { imageRegion } : {}),
        ...(imageSearchQuery ? { imageSearchQuery } : {}),
      });
    }

    if (items.length > 0) {
      const emoji = String(c.emoji || '🍽️').trim() || '🍽️';
      const subtitle = String(c.subtitle || '').trim();
      categories.push({
        name: catName,
        emoji,
        ...(subtitle ? { subtitle } : {}),
        items,
      });
    }
  }

  return {
    restaurantName,
    tagline,
    aboutText,
    currency,
    projectType,
    brandColor,
    cuisineTags,
    phoneDetected,
    prepTime,
    deliveryTime,
    taxNote,
    social,
    ...(logoRegion ? { logoRegion } : {}),
    ...(coverRegion ? { coverRegion } : {}),
    categories,
  };
}

function classifyGeminiError(err: unknown): MenuImporterError {
  if (err instanceof MenuImporterError) return err;
  if (err instanceof GeminiMissingKeyError) {
    return new MenuImporterError(
      'مفاتيح الذكاء الاصطناعي (GEMINI_API_KEYS1 / GEMINI_API_KEYS2 / GEMINI_API_KEYS3) غير مضافة حالياً على الخادم.',
      400
    );
  }
  const msg = err instanceof Error ? err.message : String(err || 'Unknown Gemini API error');
  const lower = msg.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return new MenuImporterError(
      'جميع مفاتيح الذكاء الاصطناعي المضافة حالياً غير صالحة أو لا تملك الصلاحية المطلوبة.',
      403
    );
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return new MenuImporterError(
      'تم تجاوز حد الاستخدام المؤقت لجميع المفاتيح المتاحة. يرجى المحاولة بعد قليل.',
      429
    );
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return new MenuImporterError('تعذر الوصول إلى نموذج التحليل المطلوب حالياً.', 502);
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return new MenuImporterError(
      'خادم الذكاء الاصطناعي يواجه ضغطاً مؤقتاً حالياً، يرجى المحاولة مرة أخرى بعد قليل.',
      503
    );
  }
  return new MenuImporterError(`فشل تحليل صور المنيو: ${msg}`, 500);
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isTransient =
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('unavailable') ||
        msg.includes('timeout') ||
        msg.includes('econnreset');
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 800 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export async function extractMenuFromImagesWithGemini(params: {
  images: InputMenuImage[];
  restaurantNameHint?: string;
  currencyHint?: string;
  projectTypeHint?: string;
  extraNotes?: string;
  generateMissingDescriptions?: boolean;
  detectImages?: boolean;
}): Promise<ExtractedMenuResult> {
  const images = Array.isArray(params.images) ? params.images : [];
  if (images.length === 0) {
    throw new MenuImporterError('يرجى إرفاق صورة واحدة على الأقل للمنيو.', 400);
  }
  if (images.length > 12) {
    throw new MenuImporterError('الحد الأقصى للتحليل في الدفعة الواحدة هو 12 صورة.', 400);
  }

  const imageParts = images.map((img) => {
    const parsed = parseDataUrlOrBase64(img);
    return {
      inlineData: {
        mimeType: parsed.mimeType,
        data: parsed.data,
      },
    };
  });

  const nameHint = String(params.restaurantNameHint || '').trim();
  const currencyHint = String(params.currencyHint || 'د.ع').trim() || 'د.ع';
  const projectTypeHint = String(params.projectTypeHint || 'restaurant').trim() || 'restaurant';
  const extraNotes = String(params.extraNotes || '').trim();
  const generateMissingDescriptions = params.generateMissingDescriptions !== false;
  const detectImages = params.detectImages !== false;

  const systemInstruction = `You are a precision menu digitization expert for restaurants, cafes, bakeries, and stores.
Analyze ALL attached menu images (indexed 0 to ${images.length - 1} in order) carefully and extract a complete, well-organized digital menu + brand identity as structured JSON.
Rules:
1. Extract EVERY category and EVERY item visible across all uploaded pages/photos. Merge items into the same category if a category spans across multiple images.
2. Preserve item names, sizes, extras, and choices accurately in the language shown on the menu (Arabic, Kurdish, English, or bilingual if printed).
3. ${
    generateMissingDescriptions
      ? 'If a dish has an explicit description/ingredients on the menu, copy it accurately. If an item has NO printed description, write a brief, appetizing 4-10 word description in Arabic matching the dish.'
      : 'Copy item descriptions only if printed on the menu; leave empty otherwise.'
  }
4. Assign a fitting single food/beverage/product emoji for each category.
5. Prices must be numeric. Keep printed numbers as shown (e.g. "12,000" -> 12000, "12.50" -> 12.5, "12" -> 12) unless extra notes say otherwise.
6. If an item has multiple sizes/variants with different prices (e.g. صغير/وسط/كبير, سنجل/دبل, S/M/L), populate "sizes" and set base "price" to the lowest/first size price.
7. Put paid add-ons in "extras" and free choices in "choices". Put old crossed-out prices in "beforePrice".
8. Brand & Profile extraction:
   - Detect "restaurantName", "tagline", "aboutText" (short welcoming 1-sentence bio for the venue), "currency", "projectType" (restaurant | cafe | sweets | store | market | other), "brandColor" (primary hex color #RRGGBB matching the menu theme/logo), "cuisineTags" (up to 6 short tags), "phoneDetected", "prepTime", "deliveryTime", "taxNote", and any printed "social" handles/URLs.
9. ${
    detectImages
      ? `Visual region cropping (coordinates on 0-1000 normalized scale per imageIndex):
   - "logoRegion": If a visible brand logo/emblem appears on any image, provide { imageIndex, ymin, xmin, ymax, xmax } tightly bounding the logo.
   - "coverRegion": Pick the most visually appealing food banner, header photo, or dish photo across the images for a wide storefront cover banner { imageIndex, ymin, xmin, ymax, xmax }.
   - Item "imageRegion": If an item has a distinct food photograph printed next to/above it on the menu page, provide { imageIndex, ymin, xmin, ymax, xmax } tightly framing ONLY that dish photo (do NOT include text/prices inside imageRegion). Omit imageRegion for text-only items.`
      : 'Omit logoRegion, coverRegion, and item imageRegion.'
  }
10. For every item, also provide a concise 2-4 word English visual search phrase in "imageSearchQuery" describing the dish/drink/product (e.g. "double smash cheeseburger", "chicken shawarma wrap", "iced spanish latte") so missing photos can be looked up accurately.
11. Never invent fake dishes or prices that are not present in the images.`;

  const userPrompt = [
    `حلل صور المنيو المرفقة (${images.length} صورة، مفهرسة من 0 إلى ${images.length - 1}) واستخرج الهوية الكاملة للمشروع والمنيو الإلكتروني المنظم بالكامل.`,
    nameHint ? `اسم المشروع المتوقع: ${nameHint}` : '',
    `العملة الافتراضية: ${currencyHint}`,
    `نوع النشاط المقترح: ${projectTypeHint}`,
    extraNotes ? `ملاحظات إضافية من الإدارة: ${extraNotes}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const regionSchema = {
    type: Type.OBJECT,
    properties: {
      imageIndex: { type: Type.INTEGER, description: '0-based index of the uploaded image.' },
      ymin: { type: Type.INTEGER, description: 'Top coordinate 0..1000.' },
      xmin: { type: Type.INTEGER, description: 'Left coordinate 0..1000.' },
      ymax: { type: Type.INTEGER, description: 'Bottom coordinate 0..1000.' },
      xmax: { type: Type.INTEGER, description: 'Right coordinate 0..1000.' },
    },
    required: ['imageIndex', 'ymin', 'xmin', 'ymax', 'xmax'],
  };

  try {
    return await executeWithGeminiRotation(
      async (ai) => {
        const response = await withRetry(() =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [...imageParts, { text: userPrompt }],
            },
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  restaurantName: { type: Type.STRING },
                  tagline: { type: Type.STRING },
                  aboutText: { type: Type.STRING },
                  currency: { type: Type.STRING },
                  projectType: { type: Type.STRING },
                  brandColor: { type: Type.STRING },
                  cuisineTags: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  phoneDetected: { type: Type.STRING },
                  prepTime: { type: Type.STRING },
                  deliveryTime: { type: Type.STRING },
                  taxNote: { type: Type.STRING },
                  social: {
                    type: Type.OBJECT,
                    properties: {
                      instagram: { type: Type.STRING },
                      facebook: { type: Type.STRING },
                      tiktok: { type: Type.STRING },
                      whatsapp: { type: Type.STRING },
                    },
                  },
                  ...(detectImages ? { logoRegion: regionSchema, coverRegion: regionSchema } : {}),
                  categories: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        emoji: { type: Type.STRING },
                        subtitle: { type: Type.STRING },
                        items: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              name: { type: Type.STRING },
                              description: { type: Type.STRING },
                              price: { type: Type.NUMBER },
                              beforePrice: { type: Type.NUMBER },
                              calories: { type: Type.STRING },
                              imageSearchQuery: { type: Type.STRING },
                              ...(detectImages ? { imageRegion: regionSchema } : {}),
                              sizes: {
                                type: Type.ARRAY,
                                items: {
                                  type: Type.OBJECT,
                                  properties: {
                                    name: { type: Type.STRING },
                                    price: { type: Type.NUMBER },
                                    calories: { type: Type.STRING },
                                  },
                                  required: ['name', 'price'],
                                },
                              },
                              extras: {
                                type: Type.ARRAY,
                                items: {
                                  type: Type.OBJECT,
                                  properties: {
                                    name: { type: Type.STRING },
                                    price: { type: Type.NUMBER },
                                  },
                                  required: ['name', 'price'],
                                },
                              },
                              choices: {
                                type: Type.ARRAY,
                                items: { type: Type.STRING },
                              },
                            },
                            required: ['name', 'price'],
                          },
                        },
                      },
                      required: ['name', 'items'],
                    },
                  },
                },
                required: ['categories'],
              },
            },
          })
        );

        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          throw new MenuImporterError(
            'لم يُرجع الذكاء الاصطناعي بيانات للمنيو. تأكد من وضوح الصور وحاول مرة أخرى.',
            502
          );
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
          if (!jsonMatch) {
            throw new MenuImporterError('تعذر قراءة استجابة الذكاء الاصطناعي بصيغة JSON صالحة.', 502);
          }
          parsed = JSON.parse(jsonMatch[0]);
        }

        const sanitized = sanitizeExtractedMenu(
          parsed,
          currencyHint,
          nameHint,
          projectTypeHint,
          images.length,
          detectImages
        );
        if (sanitized.categories.length === 0) {
          throw new MenuImporterError(
            'لم يتم العثور على أقسام أو أصناف واضحة داخل الصور المرفقة. يرجى التأكد من وضوح النص والأسعار.',
            422
          );
        }
        return sanitized;
      },
      {
        shouldAbortOnError: (err) =>
          err instanceof MenuImporterError && (err.statusCode === 400 || err.statusCode === 422),
        onKeyFailure: (err, meta) => {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(
            `[MenuImporter] Key slot ${meta.slot} (${meta.attempt}/${meta.total}) failed, trying fallback if available:`,
            msg.slice(0, 160)
          );
        },
      }
    );
  } catch (err: unknown) {
    throw classifyGeminiError(err);
  }
}
