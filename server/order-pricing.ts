/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  applyMenuPriceDiscount,
  buildDefaultAddons,
  computeOrderLevelDiscount,
  getActiveMenuDiscount,
} from '../src/data/addonsCatalog';
import type { MenuItem, Restaurant } from '../src/types';

export interface OrderPricingResult {
  ok: true;
  order: Record<string, unknown>;
  subtotal: number;
  origSubtotal: number;
  deliveryFee: number;
  finalTotal: number;
  earnedLoyaltyPoints: number;
}

export interface OrderPricingError {
  ok: false;
  status: number;
  error: string;
}

function normalizeTextKey(v: unknown): string {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizePhoneDigits(raw: unknown): string {
  const digits = String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[\s\-()+]/g, '')
    .replace(/[^\d]/g, '');
  if (digits.startsWith('964') && digits.length >= 12) {
    return `0${digits.slice(3)}`;
  }
  return digits;
}

function getOptPrice(opt: unknown): number {
  if (!opt || typeof opt !== 'object') return 0;
  const o = opt as Record<string, unknown>;
  const val = Number(o.p ?? o.pr ?? o.price ?? 0);
  return Number.isFinite(val) && val >= 0 ? val : 0;
}

function getSizeLabel(sz: unknown): string {
  if (typeof sz === 'string') return sz.trim();
  if (!sz || typeof sz !== 'object') return '';
  const s = sz as Record<string, unknown>;
  return String(s.n || s.label || s.name || '').trim();
}

function getExtraLabel(ex: unknown): string {
  if (typeof ex === 'string') return ex.trim();
  if (!ex || typeof ex !== 'object') return '';
  const x = ex as Record<string, unknown>;
  return String(x.n || x.label || x.name || '').trim();
}

function hasCustomerOrderedBefore(
  allData: Record<string, unknown>,
  rid: string,
  normalizedPhone: string
): boolean {
  if (!normalizedPhone || normalizedPhone.length < 7) return false;
  const loyaltyRec = allData[`loyalty/${rid}__${normalizedPhone}`] as Record<string, unknown> | undefined;
  if (loyaltyRec && Number(loyaltyRec.totalOrders || 0) > 0) {
    return true;
  }
  for (const [k, val] of Object.entries(allData)) {
    if (!k.startsWith('orders/') || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const ord = val as Record<string, unknown>;
    if (String(ord.rid || '').trim() !== rid) continue;
    if (ord.st === 'cancelled' || ord.status === 'cancelled') continue;
    const cu = ord.cu && typeof ord.cu === 'object' ? (ord.cu as Record<string, unknown>) : {};
    const ordPhone = normalizePhoneDigits(ord.phone ?? ord.cp ?? cu.ph ?? cu.p ?? '');
    if (ordPhone && ordPhone === normalizedPhone) {
      return true;
    }
  }
  return false;
}

function resolveSpinRewardFromConfig(
  addons: ReturnType<typeof buildDefaultAddons>,
  requestedLabel: string
): { label: string; percent: number; freeDelivery: boolean } | null {
  if (!addons.spinWheelPromo?.enabled) return null;
  const cleanReq = requestedLabel.trim();
  if (!cleanReq) return null;
  const defaultPrizes = 'خصم 5%\nخصم 10%\nخصم 15%\nتوصيل مجاني';
  const prizes = (addons.spinWheelPromo.prizesText || defaultPrizes)
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const matchedLabel = prizes.find((p) => p === cleanReq);
  if (!matchedLabel) return null;

  const isFreeDel = /توصيل|گەیاندن|free\s*delivery|delivery/i.test(matchedLabel);
  const pctMatch = matchedLabel.match(/(\d+)/);
  const pct = isFreeDel ? 0 : pctMatch ? Math.min(50, Math.max(0, Number(pctMatch[1]) || 0)) : 10;
  return { label: matchedLabel, percent: pct, freeDelivery: isFreeDel };
}

export function recalculateOrderPricing(params: {
  order: Record<string, unknown>;
  restaurant: Record<string, unknown>;
  allData: Record<string, unknown>;
  isNewOrder?: boolean;
  allowManagerCustomItems?: boolean;
  nowMs?: number;
}): OrderPricingResult | OrderPricingError {
  const {
    order,
    restaurant,
    allData,
    isNewOrder = true,
    allowManagerCustomItems = false,
    nowMs = Date.now(),
  } = params;

  const rid = String(restaurant.id || order.rid || '').trim();
  if (!rid) {
    return { ok: false, status: 400, error: 'معرّف المتجر (rid) مطلوب.' };
  }

  const rawItems = Array.isArray(order.items) ? order.items : [];
  if (rawItems.length === 0 || rawItems.length > 150) {
    return { ok: false, status: 400, error: 'يجب أن يحتوي الطلب على عدد صالح من الأصناف.' };
  }

  const restTyped = restaurant as unknown as Restaurant;
  const addons = buildDefaultAddons(restTyped);
  const activeMenuDiscount = getActiveMenuDiscount(addons, nowMs);

  const cuRaw =
    order.cu && typeof order.cu === 'object' && !Array.isArray(order.cu)
      ? ({ ...(order.cu as Record<string, unknown>) })
      : {};

  const rawOrderType = String(order.type ?? cuRaw.orderType ?? cuRaw.t ?? 'delivery')
    .trim()
    .toLowerCase();
  const orderType: 'delivery' | 'pickup' | 'table' =
    rawOrderType === 'pickup' || rawOrderType === 'table' ? rawOrderType : 'delivery';

  // Index restaurant menu items and categories
  const catById = new Map<string, Record<string, unknown>>();
  const menuById = new Map<string, MenuItem>();
  const menuByName = new Map<string, MenuItem>();
  for (const [k, val] of Object.entries(allData)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    if (k.startsWith('cats/')) {
      const c = val as Record<string, unknown>;
      if (String(c.rid || '').trim() === rid) {
        catById.set(String(c.id || k.slice('cats/'.length)), c);
      }
    } else if (k.startsWith('items/')) {
      const it = val as MenuItem;
      if (String(it.rid || '').trim() !== rid) continue;
      const itemId = String(it.id || k.slice('items/'.length));
      const normalizedItem = { ...it, id: itemId };
      menuById.set(itemId, normalizedItem);
      const nameKey = normalizeTextKey(it.n);
      if (nameKey && !menuByName.has(nameKey)) {
        menuByName.set(nameKey, normalizedItem);
      }
    }
  }

  // Offer popup dish config (if active)
  const offerPopupCfg = addons.offerPopup;
  const offerPopupActiveDish =
    Boolean(offerPopupCfg?.enabled) &&
    offerPopupCfg?.mode === 'dish' &&
    offerPopupCfg.specialPrice !== undefined &&
    offerPopupCfg.specialPrice !== null &&
    String(offerPopupCfg.specialPrice).trim() !== '' &&
    Number.isFinite(Number(offerPopupCfg.specialPrice));
  const offerPopupSpecialPrice = offerPopupActiveDish
    ? Math.max(0, Number(offerPopupCfg!.specialPrice))
    : undefined;
  const offerPopupLinkedItemId = offerPopupActiveDish ? String(offerPopupCfg?.itemId || '').trim() : '';
  const offerPopupTitleKey = offerPopupActiveDish ? normalizeTextKey(offerPopupCfg?.title) : '';

  const normalizedLines: Array<Record<string, unknown>> = [];
  let subtotal = 0;
  let origSubtotal = 0;

  for (const rawLine of rawItems) {
    if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) {
      return { ok: false, status: 400, error: 'تنسيق أحد أصناف الطلب غير صالح.' };
    }
    const line = rawLine as Record<string, unknown>;
    const rawQty = Number(line.q ?? line.qty ?? 1);
    if (!Number.isFinite(rawQty) || rawQty < 1 || rawQty > 999) {
      return { ok: false, status: 400, error: 'كمية الصنف غير صالحة.' };
    }
    const qty = Math.floor(rawQty);

    const lineId = String(line.id ?? line.itemId ?? '').trim();
    const lineName = String(line.n ?? line.name ?? '').trim();
    const lineNameKey = normalizeTextKey(lineName);

    const isOfferPopupSpecialLine =
      offerPopupActiveDish &&
      offerPopupSpecialPrice !== undefined &&
      ((offerPopupLinkedItemId && lineId === `offer_${offerPopupLinkedItemId}`) ||
        lineId === 'offer_popup_dish' ||
        (!lineId && offerPopupTitleKey && lineNameKey === offerPopupTitleKey));

    if (isOfferPopupSpecialLine && offerPopupSpecialPrice !== undefined) {
      const linked = offerPopupLinkedItemId ? menuById.get(offerPopupLinkedItemId) : undefined;
      const displayName = String(offerPopupCfg?.title || linked?.n || lineName || 'عرض خاص').slice(0, 140);
      const rawLinkedPrice = linked ? Math.max(0, Number(linked.pr) || 0) : offerPopupSpecialPrice;
      const origUnitPrice = rawLinkedPrice > offerPopupSpecialPrice ? rawLinkedPrice : offerPopupSpecialPrice;
      const hasDisc = origUnitPrice > offerPopupSpecialPrice && origUnitPrice > 0;
      const discPct = hasDisc ? Math.max(1, Math.round(((origUnitPrice - offerPopupSpecialPrice) / origUnitPrice) * 100)) : 0;
      const discAmt = hasDisc ? (origUnitPrice - offerPopupSpecialPrice) * qty : 0;

      subtotal += offerPopupSpecialPrice * qty;
      origSubtotal += origUnitPrice * qty;

      normalizedLines.push({
        ...(lineId ? { id: lineId } : {}),
        n: displayName,
        q: qty,
        p: offerPopupSpecialPrice,
        ...(hasDisc ? { origPrice: origUnitPrice, discountPct: discPct, discountAmt: discAmt } : {}),
        ...(typeof line.notes === 'string' && line.notes.trim() ? { notes: line.notes.trim().slice(0, 300) } : {}),
      });
      continue;
    }

    const matched = (lineId ? menuById.get(lineId) : undefined) || (lineNameKey ? menuByName.get(lineNameKey) : undefined);
    if (!matched) {
      if (allowManagerCustomItems) {
        const manualUnit = Math.max(0, Number(line.p ?? line.pr ?? 0) || 0);
        if (!Number.isFinite(manualUnit) || manualUnit > 100_000_000) {
          return { ok: false, status: 400, error: 'سعر الصنف غير صالح.' };
        }
        subtotal += manualUnit * qty;
        origSubtotal += manualUnit * qty;
        normalizedLines.push({
          ...line,
          n: lineName.slice(0, 140) || 'صنف',
          q: qty,
          p: manualUnit,
        });
        continue;
      }
      return { ok: false, status: 400, error: 'أحد الأصناف المطلوبة غير موجود في قائمة المتجر.' };
    }

    if (!allowManagerCustomItems) {
      if (matched.published === false || matched.available === false) {
        return { ok: false, status: 400, error: `الصنف "${matched.n}" غير متوفر حالياً.` };
      }
      if (matched.dineInOnly && orderType !== 'table') {
        return { ok: false, status: 400, error: `الصنف "${matched.n}" متاح لطلبات الصالة فقط.` };
      }
      if (orderType === 'delivery' && matched.noDelivery) {
        return { ok: false, status: 400, error: `الصنف "${matched.n}" غير متاح للتوصيل.` };
      }
      if (orderType === 'pickup' && matched.noPickup) {
        return { ok: false, status: 400, error: `الصنف "${matched.n}" غير متاح للاستلام.` };
      }
    }

    // Resolve size price from catalog
    const validSizes = (matched.sizes || []).filter((s) => Boolean(getSizeLabel(s)));
    const reqSizeName = typeof line.size === 'string' ? line.size.trim() : '';
    let baseRaw = Math.max(0, Number(matched.pr) || 0);
    let matchedSizeOpt: unknown = null;

    if (validSizes.length > 0) {
      if (reqSizeName) {
        matchedSizeOpt =
          validSizes.find((s) => normalizeTextKey(getSizeLabel(s)) === normalizeTextKey(reqSizeName)) || null;
        if (!matchedSizeOpt && !allowManagerCustomItems) {
          return { ok: false, status: 400, error: `الحجم المختار للصنف "${matched.n}" غير صالح.` };
        }
      } else {
        matchedSizeOpt = validSizes[0];
      }
      if (matchedSizeOpt) {
        baseRaw = getOptPrice(matchedSizeOpt);
      }
    }

    const baseDiscounted = applyMenuPriceDiscount(baseRaw, activeMenuDiscount);

    // Resolve extras from catalog
    const catalogExtras = Array.isArray(matched.extras) ? matched.extras : [];
    const reqExtrasRaw = Array.isArray(line.extras) ? line.extras : [];
    const validExtrasOut: string[] = [];
    let extrasSum = 0;

    for (const rawEx of reqExtrasRaw) {
      const exLabel = typeof rawEx === 'string' ? rawEx.trim() : getExtraLabel(rawEx);
      if (!exLabel) continue;
      const foundEx = catalogExtras.find((ce) => normalizeTextKey(getExtraLabel(ce)) === normalizeTextKey(exLabel));
      if (foundEx) {
        validExtrasOut.push(getExtraLabel(foundEx));
        extrasSum += getOptPrice(foundEx);
      } else if (!allowManagerCustomItems) {
        return { ok: false, status: 400, error: `الإضافة "${exLabel}" غير متوفرة للصنف "${matched.n}".` };
      }
    }

    // Filter choices against catalog if configured
    const reqChoicesRaw = Array.isArray(line.choices) ? line.choices : [];
    const cleanChoices = reqChoicesRaw
      .map((ch) => (typeof ch === 'string' ? ch.trim() : getExtraLabel(ch)))
      .filter(Boolean)
      .slice(0, 20);

    const unitPrice = Math.max(0, baseDiscounted + extrasSum);
    const catalogBeforeBase =
      !matchedSizeOpt && matched.beforePrice && Number(matched.beforePrice) > Number(matched.pr || 0)
        ? Number(matched.beforePrice)
        : baseRaw;
    const origUnitPrice = Math.max(unitPrice, catalogBeforeBase + extrasSum);

    const hasDisc = origUnitPrice > unitPrice && origUnitPrice > 0;
    const discPct = hasDisc ? Math.max(1, Math.round(((origUnitPrice - unitPrice) / origUnitPrice) * 100)) : 0;
    const discAmt = hasDisc ? (origUnitPrice - unitPrice) * qty : 0;

    subtotal += unitPrice * qty;
    origSubtotal += origUnitPrice * qty;

    const catRec = matched.cat ? catById.get(matched.cat) : undefined;
    const resolvedSizeName = matchedSizeOpt ? getSizeLabel(matchedSizeOpt) : undefined;

    normalizedLines.push({
      id: matched.id,
      n: matched.n,
      q: qty,
      p: unitPrice,
      ...(hasDisc ? { origPrice: origUnitPrice, discountPct: discPct, discountAmt: discAmt } : {}),
      ...(catRec && typeof catRec.n === 'string' ? { c: catRec.n } : typeof line.c === 'string' ? { c: line.c } : {}),
      ...(resolvedSizeName ? { size: resolvedSizeName } : {}),
      ...(cleanChoices.length > 0 ? { choices: cleanChoices } : {}),
      ...(validExtrasOut.length > 0 ? { extras: validExtrasOut } : {}),
      ...(typeof line.notes === 'string' && line.notes.trim() ? { notes: line.notes.trim().slice(0, 300) } : {}),
    });
  }

  // Min / Max order validation (customers)
  if (!allowManagerCustomItems && addons.minOrder?.enabled) {
    const minAmount = Math.max(0, Number(addons.minOrder.amount || 0));
    const maxAmount = Math.max(0, Number(addons.minOrder.maxAmount || 0));
    if (minAmount > 0 && subtotal < minAmount) {
      return {
        ok: false,
        status: 400,
        error: `${addons.minOrder.message || 'الحد الأدنى للطلب هو'} ${minAmount}`,
      };
    }
    if (maxAmount > 0 && subtotal > maxAmount) {
      return {
        ok: false,
        status: 400,
        error: `الحد الأعلى للطلب هو ${maxAmount}`,
      };
    }
  }

  // 1. Order-level menu discount
  const isOrderLevelMenuDiscount =
    activeMenuDiscount.active &&
    (activeMenuDiscount.minOrderAmount > 0 || activeMenuDiscount.maxDiscountAmount > 0);
  const menuOrderDiscountAmt = isOrderLevelMenuDiscount
    ? computeOrderLevelDiscount(
        subtotal,
        activeMenuDiscount.type,
        activeMenuDiscount.value,
        activeMenuDiscount.minOrderAmount,
        activeMenuDiscount.maxDiscountAmount
      )
    : 0;

  // 2. First-order discount (verified strictly from server order history!)
  const customerPhone = normalizePhoneDigits(order.phone ?? order.cp ?? cuRaw.ph ?? cuRaw.p ?? '');
  const orderedBefore =
    isNewOrder && addons.firstOrderDiscount?.enabled
      ? hasCustomerOrderedBefore(allData, rid, customerPhone)
      : false;
  const firstOrderPct =
    addons.firstOrderDiscount?.enabled && customerPhone.length >= 7 && !orderedBefore
      ? Math.max(0, Math.min(90, Number(addons.firstOrderDiscount.discountPercent) || 0))
      : 0;
  const firstOrderDiscountAmt =
    firstOrderPct > 0
      ? computeOrderLevelDiscount(
          Math.max(0, subtotal - menuOrderDiscountAmt),
          'percent',
          firstOrderPct,
          Math.max(0, Number(addons.firstOrderDiscount?.minOrderAmount ?? 0) || 0),
          Math.max(0, Number(addons.firstOrderDiscount?.maxDiscountAmount ?? 0) || 0)
        )
      : 0;

  // 3. Spin wheel reward (validated strictly against store's configured spinWheelPromo prizes)
  const verifiedSpin = resolveSpinRewardFromConfig(addons, String(order.spinRewardLabel || ''));
  const spinPct = verifiedSpin && verifiedSpin.percent > 0 ? verifiedSpin.percent : 0;
  const spinDiscountAmt =
    spinPct > 0
      ? Math.round((Math.max(0, subtotal - menuOrderDiscountAmt - firstOrderDiscountAmt) * spinPct) / 100)
      : 0;
  const spinFreeDelivery = Boolean(verifiedSpin?.freeDelivery);

  // 4. Pickup instant discount
  const pickupPct =
    addons.pickupInstantDiscount?.enabled && orderType === 'pickup'
      ? Math.max(0, Math.min(60, Number(addons.pickupInstantDiscount.discountPercent) || 10))
      : 0;
  const pickupDiscountAmt =
    pickupPct > 0
      ? computeOrderLevelDiscount(
          Math.max(0, subtotal - menuOrderDiscountAmt - firstOrderDiscountAmt - spinDiscountAmt),
          'percent',
          pickupPct,
          Math.max(0, Number(addons.pickupInstantDiscount?.minOrderAmount ?? 0) || 0),
          Math.max(0, Number(addons.pickupInstantDiscount?.maxDiscountAmount ?? 0) || 0)
        )
      : 0;

  // 5. Dine-in table discount
  const dineInPct =
    addons.dineInDiscount?.enabled && orderType === 'table'
      ? Math.max(0, Math.min(90, Number(addons.dineInDiscount.discountPercent ?? 10) || 10))
      : 0;
  const dineInDiscountAmt =
    dineInPct > 0
      ? computeOrderLevelDiscount(
          Math.max(
            0,
            subtotal - menuOrderDiscountAmt - firstOrderDiscountAmt - spinDiscountAmt - pickupDiscountAmt
          ),
          'percent',
          dineInPct,
          Math.max(0, Number(addons.dineInDiscount?.minOrderAmount ?? 0) || 0),
          Math.max(0, Number(addons.dineInDiscount?.maxDiscountAmount ?? 0) || 0)
        )
      : 0;

  // 6. Delivery zone & free delivery fee calculation
  const deliveryZones = Array.isArray(restTyped.deliveryZones) ? restTyped.deliveryZones : [];
  const requestedAreaRaw = String(cuRaw.area ?? cuRaw.zone ?? order.area ?? '').trim();
  const requestedCityRaw = String(cuRaw.city ?? order.city ?? '').trim();
  const isUnlistedDeliveryArea =
    orderType === 'delivery' &&
    (cuRaw.unlistedArea === true || requestedAreaRaw.startsWith('منطقة غير مدرجة'));

  let rawDeliveryFee = 0;
  let resolvedArea = requestedAreaRaw ? requestedAreaRaw.slice(0, 120) : undefined;
  let resolvedCity = requestedCityRaw ? requestedCityRaw.slice(0, 120) : undefined;

  if (orderType === 'delivery' && !isUnlistedDeliveryArea && deliveryZones.length > 0) {
    const areaKey = normalizeTextKey(requestedAreaRaw);
    const matchedZone = areaKey
      ? deliveryZones.find(
          (z) => normalizeTextKey(z.area || z.name) === areaKey
        )
      : undefined;

    if (!matchedZone) {
      if (!allowManagerCustomItems) {
        return { ok: false, status: 400, error: 'يرجى اختيار منطقة توصيل صالحة من القائمة.' };
      }
      rawDeliveryFee = Math.max(0, Number(cuRaw.deliveryFee || 0) || 0);
    } else {
      resolvedArea = String(matchedZone.area || matchedZone.name || requestedAreaRaw).trim().slice(0, 120);
      const cities = Array.isArray(matchedZone.cities) ? matchedZone.cities : [];
      if (cities.length > 0) {
        const cityKey = normalizeTextKey(requestedCityRaw);
        const matchedCity =
          (cityKey ? cities.find((c) => normalizeTextKey(c.name) === cityKey) : undefined) || cities[0];
        resolvedCity = String(matchedCity.name || '').trim().slice(0, 120) || undefined;
        rawDeliveryFee = Math.max(0, Number(matchedCity.fee ?? matchedZone.fee ?? 0) || 0);
      } else {
        rawDeliveryFee = Math.max(0, Number(matchedZone.fee ?? 0) || 0);
      }
    }
  }

  const freeDeliveryEnabled = Boolean(addons.freeDeliveryProgress?.enabled);
  const freeDeliveryMin = freeDeliveryEnabled
    ? Math.max(0, Number(addons.freeDeliveryProgress?.minAmount ?? 0) || 0)
    : 0;
  const freeDeliveryMaxDiscount = freeDeliveryEnabled
    ? Math.max(0, Number(addons.freeDeliveryProgress?.maxDiscountAmount ?? 0) || 0)
    : 0;

  const qualifiesFreeDelivery =
    orderType === 'delivery' &&
    !isUnlistedDeliveryArea &&
    ((freeDeliveryEnabled && (freeDeliveryMin === 0 || subtotal >= freeDeliveryMin)) || spinFreeDelivery);

  const effectiveDeliveryFee =
    orderType !== 'delivery' || isUnlistedDeliveryArea
      ? 0
      : qualifiesFreeDelivery
      ? freeDeliveryMaxDiscount > 0 && !spinFreeDelivery
        ? Math.max(0, rawDeliveryFee - freeDeliveryMaxDiscount)
        : 0
      : rawDeliveryFee;

  const itemsDiscountTotal = Math.max(0, origSubtotal - subtotal);
  const orderLevelDiscountTotal =
    menuOrderDiscountAmt +
    firstOrderDiscountAmt +
    spinDiscountAmt +
    pickupDiscountAmt +
    dineInDiscountAmt;
  const totalDiscount = itemsDiscountTotal + orderLevelDiscountTotal;

  const finalTotal = Math.max(0, subtotal - orderLevelDiscountTotal) + effectiveDeliveryFee;

  const earnedLoyaltyPoints = addons.loyaltyPoints?.enabled
    ? Math.floor(Math.max(0, finalTotal) / 1000) * Math.max(1, Number(addons.loyaltyPoints.pointsPerThousand) || 1)
    : 0;

  const qualifiesFreeGift =
    Boolean(addons.freeGiftThreshold?.enabled && addons.freeGiftThreshold.giftName) &&
    subtotal >= Number(addons.freeGiftThreshold?.minAmount || 0);

  const pickupLabelText = addons.pickupInstantDiscount?.title || 'خصم الاستلام الفوري';
  const rawDineInTitle = (addons.dineInDiscount?.title || '').trim();
  const dineInLabelText =
    !rawDineInTitle || rawDineInTitle === 'خصم طلبات الصالة' || rawDineInTitle === 'خصم خاص لطلبات الصالة'
      ? 'خصم على طلبات الصالة'
      : rawDineInTitle;
  const menuDiscountLabelText =
    itemsDiscountTotal > 0 || menuOrderDiscountAmt > 0
      ? activeMenuDiscount.sourceLabel || 'خصم على الأطباق'
      : undefined;

  const updatedCu: Record<string, unknown> = {
    ...cuRaw,
    orderType,
    t: orderType,
    deliveryFee: effectiveDeliveryFee,
    ...(resolvedArea ? { area: resolvedArea } : {}),
    ...(resolvedCity ? { city: resolvedCity } : {}),
  };
  if (orderType !== 'delivery') {
    delete updatedCu.area;
    delete updatedCu.city;
    updatedCu.deliveryFee = 0;
  }

  const nextOrder: Record<string, unknown> = {
    ...order,
    rid,
    type: orderType,
    items: normalizedLines,
    cu: updatedCu,
    tot: finalTotal,
    total: finalTotal,
    totalAmount: finalTotal,
  };

  if (origSubtotal > subtotal) nextOrder.origSubtotal = origSubtotal;
  else delete nextOrder.origSubtotal;

  if (itemsDiscountTotal > 0) nextOrder.itemsDiscountTotal = itemsDiscountTotal;
  else delete nextOrder.itemsDiscountTotal;

  if (menuDiscountLabelText) nextOrder.menuDiscountLabel = menuDiscountLabelText;
  else delete nextOrder.menuDiscountLabel;

  if (menuOrderDiscountAmt > 0) nextOrder.menuOrderDiscount = menuOrderDiscountAmt;
  else delete nextOrder.menuOrderDiscount;

  if (firstOrderDiscountAmt > 0) {
    nextOrder.firstOrderDiscount = firstOrderDiscountAmt;
    nextOrder.firstOrderDiscountPct = firstOrderPct;
  } else {
    delete nextOrder.firstOrderDiscount;
    delete nextOrder.firstOrderDiscountPct;
  }

  if (spinDiscountAmt > 0 && verifiedSpin) {
    nextOrder.spinDiscount = spinDiscountAmt;
    nextOrder.spinRewardLabel = verifiedSpin.label;
  } else if (verifiedSpin?.freeDelivery) {
    delete nextOrder.spinDiscount;
    nextOrder.spinRewardLabel = verifiedSpin.label;
  } else {
    delete nextOrder.spinDiscount;
    delete nextOrder.spinRewardLabel;
  }

  if (pickupDiscountAmt > 0) {
    nextOrder.pickupDiscount = pickupDiscountAmt;
    nextOrder.pickupDiscountLabel = pickupLabelText;
  } else {
    delete nextOrder.pickupDiscount;
    delete nextOrder.pickupDiscountLabel;
  }

  if (dineInDiscountAmt > 0) {
    nextOrder.dineInDiscount = dineInDiscountAmt;
    nextOrder.dineInDiscountLabel = dineInLabelText;
  } else {
    delete nextOrder.dineInDiscount;
    delete nextOrder.dineInDiscountLabel;
  }

  if (totalDiscount > 0) nextOrder.totalDiscount = totalDiscount;
  else delete nextOrder.totalDiscount;

  if (qualifiesFreeGift && addons.freeGiftThreshold?.giftName) {
    nextOrder.freeGiftName = addons.freeGiftThreshold.giftName;
  } else {
    delete nextOrder.freeGiftName;
  }

  return {
    ok: true,
    order: nextOrder,
    subtotal,
    origSubtotal,
    deliveryFee: effectiveDeliveryFee,
    finalTotal,
    earnedLoyaltyPoints,
  };
}
