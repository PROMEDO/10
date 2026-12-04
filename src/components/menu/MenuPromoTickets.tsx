/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import type { LoyaltyCustomer, OrderType, RestaurantAddons } from '../../types';
import type { ActiveMenuDiscount } from '../../data/addonsCatalog';
import { formatNumber, sanitizeSafeHref } from '../../utils/storage';

export interface MenuPromoTicketItem {
  id: string;
  kind: 'discount' | 'free_delivery' | 'loyalty' | 'location';
  eyebrow: string;
  title: string;
  footer: string;
  isUnlocked?: boolean;
  modalTitle: string;
  minOrderText?: string;
  maxDiscountText?: string;
  rewardNote?: string;
  pointsPerThousand?: number;
  loyaltyBalance?: number;
  loyaltyCustomerName?: string;
  loyaltyCustomerPhone?: string;
  restaurantName?: string;
  currency?: string;
  canSwitchToTable?: boolean;
  isTableSelected?: boolean;
  googleMapsUrl?: string;
  wazeUrl?: string;
}

export interface BuildMenuPromoTicketsInput {
  addons: RestaurantAddons;
  activeMenuDiscount: ActiveMenuDiscount;
  orderType: OrderType;
  currency: string;
  formatMoney: (amt: number) => string;
  firstOrderPct?: number;
  pickupPct?: number;
  canSelectTable?: boolean;
  freeDeliveryEnabled?: boolean;
  freeDeliveryMin?: number;
  qualifiesFreeDelivery?: boolean;
  spinFreeDelivery?: boolean;
  minOrderEnabled?: boolean;
  minOrderAmount?: number;
  loyaltyBalance?: number;
  loyaltyCustomerName?: string;
  loyaltyCustomerPhone?: string;
  restaurantName?: string;
  googleMapsUrl?: string;
  wazeUrl?: string;
}

function normalizeSafeMapUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^(javascript|data|vbscript):/i.test(trimmed)) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function buildMenuPromoTickets({
  addons,
  activeMenuDiscount,
  orderType,
  currency,
  formatMoney,
  firstOrderPct = 0,
  pickupPct = 0,
  canSelectTable = false,
  freeDeliveryEnabled = false,
  freeDeliveryMin = 0,
  qualifiesFreeDelivery = false,
  spinFreeDelivery = false,
  minOrderEnabled = false,
  minOrderAmount = 0,
  loyaltyBalance = 0,
  loyaltyCustomerName = '',
  loyaltyCustomerPhone = '',
  restaurantName = '',
  googleMapsUrl = '',
  wazeUrl = '',
}: BuildMenuPromoTicketsInput): MenuPromoTicketItem[] {
  const tickets: MenuPromoTicketItem[] = [];
  const resolveMinOrderText = (addonMin = 0) => {
    const effectiveMin = addonMin > 0 ? addonMin : minOrderEnabled && minOrderAmount > 0 ? minOrderAmount : 0;
    return effectiveMin > 0 ? formatMoney(effectiveMin) : 'لا يوجد حد أدنى';
  };

  if (addons.loyaltyPoints?.enabled) {
    const pts = Math.max(1, Number(addons.loyaltyPoints.pointsPerThousand) || 1);
    const customNote = (addons.loyaltyPoints.rewardNote || '').trim();
    const cleanName = loyaltyCustomerName.trim();
    const cleanPhone = loyaltyCustomerPhone.trim();
    const hasRegistered = Boolean(cleanPhone);

    tickets.push({
      id: 'promo-loyalty',
      kind: 'loyalty',
      eyebrow: cleanName || `${formatNumber(pts)} نقطة / 1,000 ${currency}`,
      title: hasRegistered ? `${formatNumber(loyaltyBalance)} نقطة` : 'بطاقة النقاط',
      footer: hasRegistered ? 'بطاقتك مفعّلة ✓' : 'سجّل واجمع نقاط',
      isUnlocked: hasRegistered,
      modalTitle: hasRegistered ? `بطاقة نقاط ${cleanName || 'الزبون'}` : 'بطاقة النقاط والمكافآت',
      rewardNote: customNote || 'اجمع نقاط مع كل طلب واستبدلها بمكافآت مجانية',
      pointsPerThousand: pts,
      loyaltyBalance,
      loyaltyCustomerName: cleanName,
      loyaltyCustomerPhone: cleanPhone,
      restaurantName,
      currency,
    });
  }

  if (activeMenuDiscount.active && activeMenuDiscount.value > 0) {
    const isFixed = activeMenuDiscount.type === 'fixed';
    const discountLabel = isFixed
      ? `خصم ${formatMoney(activeMenuDiscount.value)}`
      : `خصم ${formatNumber(activeMenuDiscount.value)}٪`;
    const isLimitedTakeaway = activeMenuDiscount.sourceType === 'limitedTime';
    const eyebrow =
      activeMenuDiscount.sourceType === 'happyHour'
        ? 'ساعة السعادة'
        : isLimitedTakeaway
        ? 'خصم على طلبات السفري'
        : activeMenuDiscount.sourceType === 'countdown'
        ? addons.countdownTimer?.title?.trim() || 'على طلبك القادم'
        : 'على طلبك القادم';
    const maxCap = Math.max(0, Number(activeMenuDiscount.maxDiscountAmount || 0));
    const minReq = Math.max(0, Number(activeMenuDiscount.minOrderAmount || 0));

    tickets.push({
      id: 'promo-active-discount',
      kind: 'discount',
      eyebrow,
      title: discountLabel,
      footer: 'يُطبق تلقائياً',
      modalTitle: isLimitedTakeaway
        ? maxCap > 0 && !isFixed
          ? `خصم ${formatNumber(activeMenuDiscount.value)}٪ على طلبات السفري لغاية ${formatMoney(maxCap)}`
          : `خصم ${formatNumber(activeMenuDiscount.value)}٪ على طلبات السفري`
        : maxCap > 0 && !isFixed
        ? `خصم ${formatNumber(activeMenuDiscount.value)}٪ لغاية ${formatMoney(maxCap)}`
        : isFixed
        ? `خصم ${formatMoney(activeMenuDiscount.value)} على طلبك`
        : `خصم ${formatNumber(activeMenuDiscount.value)}٪ على طلبك`,
      minOrderText: resolveMinOrderText(minReq),
      maxDiscountText: maxCap > 0 ? formatMoney(maxCap) : 'لا يوجد حد أقصى',
    });
  }

  if (firstOrderPct > 0 && addons.firstOrderDiscount?.enabled) {
    const minReq = Math.max(0, Number(addons.firstOrderDiscount.minOrderAmount || 0));
    const maxCap = Math.max(0, Number(addons.firstOrderDiscount.maxDiscountAmount || 0));
    tickets.push({
      id: 'promo-first-order',
      kind: 'discount',
      eyebrow: 'على طلبك الأول',
      title: `خصم ${formatNumber(firstOrderPct)}٪`,
      footer: 'يُطبق تلقائياً',
      modalTitle:
        maxCap > 0
          ? `خصم ${formatNumber(firstOrderPct)}٪ لغاية ${formatMoney(maxCap)}`
          : `خصم ${formatNumber(firstOrderPct)}٪ على طلبك الأول`,
      minOrderText: resolveMinOrderText(minReq),
      maxDiscountText: maxCap > 0 ? formatMoney(maxCap) : 'لا يوجد حد أقصى',
    });
  }

  if (pickupPct > 0 && addons.pickupInstantDiscount?.enabled && orderType === 'pickup') {
    const minReq = Math.max(0, Number(addons.pickupInstantDiscount.minOrderAmount || 0));
    const maxCap = Math.max(0, Number(addons.pickupInstantDiscount.maxDiscountAmount || 0));
    tickets.push({
      id: 'promo-pickup-discount',
      kind: 'discount',
      eyebrow: 'عند الاستلام الذاتي',
      title: `خصم ${formatNumber(pickupPct)}٪`,
      footer: 'يُطبق تلقائياً',
      modalTitle:
        maxCap > 0
          ? `خصم ${formatNumber(pickupPct)}٪ لغاية ${formatMoney(maxCap)}`
          : `خصم ${formatNumber(pickupPct)}٪ عند الاستلام الذاتي`,
      minOrderText: resolveMinOrderText(minReq),
      maxDiscountText: maxCap > 0 ? formatMoney(maxCap) : 'لا يوجد حد أقصى',
    });
  }

  if (addons.dineInDiscount?.enabled) {
    const dineInPct = Math.max(0, Math.min(90, Number(addons.dineInDiscount.discountPercent ?? 10) || 10));
    if (dineInPct > 0) {
      const minReq = Math.max(0, Number(addons.dineInDiscount.minOrderAmount || 0));
      const maxCap = Math.max(0, Number(addons.dineInDiscount.maxDiscountAmount || 0));
      const rawTitle = (addons.dineInDiscount.title || '').trim();
      const eyebrowTitle =
        !rawTitle || rawTitle === 'خصم خاص لطلبات الصالة' || rawTitle === 'خصم طلبات الصالة'
          ? 'خصم على طلبات الصالة'
          : rawTitle;
      const isTableSelected = orderType === 'table';
      const safeGoogleMapsUrl = normalizeSafeMapUrl(googleMapsUrl);
      const safeWazeUrl = normalizeSafeMapUrl(wazeUrl);
      tickets.push({
        id: 'promo-dinein-discount',
        kind: 'discount',
        eyebrow: eyebrowTitle,
        title: `خصم ${formatNumber(dineInPct)}٪`,
        footer: isTableSelected ? 'مُفعّل لطلبك ✓' : 'عند الطلب داخل الصالة',
        isUnlocked: isTableSelected,
        modalTitle:
          maxCap > 0
            ? `خصم ${formatNumber(dineInPct)}٪ على طلبات الصالة لغاية ${formatMoney(maxCap)}`
            : `خصم ${formatNumber(dineInPct)}٪ على طلبات الصالة`,
        minOrderText: resolveMinOrderText(minReq),
        maxDiscountText: maxCap > 0 ? formatMoney(maxCap) : 'لا يوجد حد أقصى',
        canSwitchToTable: canSelectTable && !isTableSelected,
        isTableSelected,
        googleMapsUrl: safeGoogleMapsUrl || undefined,
        wazeUrl: safeWazeUrl || undefined,
        restaurantName,
      });
    }
  }

  if ((freeDeliveryEnabled || spinFreeDelivery) && orderType === 'delivery') {
    const hasMin = freeDeliveryMin > 0 && !spinFreeDelivery;
    const maxCap = Math.max(0, Number(addons.freeDeliveryProgress?.maxDiscountAmount || 0));
    tickets.push({
      id: 'promo-free-delivery',
      kind: 'free_delivery',
      eyebrow: hasMin ? `عند الطلب بـ ${formatMoney(freeDeliveryMin)}` : 'على طلبك القادم',
      title: 'توصيل مجاني',
      footer: qualifiesFreeDelivery ? 'مُفعّل لطلبك ✓' : 'يُطبق تلقائياً',
      isUnlocked: qualifiesFreeDelivery,
      modalTitle:
        maxCap > 0 ? `توصيل مجاني لغاية ${formatMoney(maxCap)}` : 'توصيل مجاني',
      minOrderText: hasMin ? formatMoney(freeDeliveryMin) : 'لا يوجد حد أدنى',
      maxDiscountText: maxCap > 0 ? formatMoney(maxCap) : 'لا يوجد حد أقصى',
    });
  }

  return tickets;
}

const SCALLOP_SEAL_PATH =
  'M14 1.2L16.7 3.1L19.9 2.4L21.3 5.4L24.5 6.3L24.4 9.6L26.8 11.9L25.2 14.8L26.2 18L23.4 19.7L22.8 23L19.5 23.3L17.4 25.9L14.3 24.6L11.2 26L9.1 23.4L5.8 23.1L5.2 19.8L2.4 18.1L3.4 14.9L1.8 12L4.2 9.7L4.1 6.4L7.3 5.5L8.7 2.5L11.9 3.2L14 1.2Z';

function PromoDiscountPngBadge() {
  return (
    <img
      src="/assets/promo-discount-badge.png"
      alt=""
      aria-hidden="true"
      className="mp-promo-discount-png"
      decoding="async"
    />
  );
}

function PromoDeliveryPngBadge() {
  return (
    <img
      src="/assets/promo-delivery-badge.png"
      alt=""
      aria-hidden="true"
      className="mp-promo-delivery-png"
      decoding="async"
    />
  );
}

function MintPlusSealBadge() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path
        d="M5.4 6.2C7.4 4.1 10.5 3 14 3C20.1 3 25 7.9 25 14C25 20.1 20.1 25 14 25C7.9 25 3 20.1 3 14C3 11.4 3.9 9 5.4 7.1L4.6 5.2L6.8 5.6Z"
        fill="var(--pm-brand, #00B67A)"
      />
      <path
        d="M14 9.7V18.3M9.7 14H18.3"
        stroke="var(--pm-on-brand, #FFFFFF)"
        strokeWidth="2.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LocationPinSealBadge() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path d={SCALLOP_SEAL_PATH} fill="var(--pm-brand, #0284C7)" />
      <path
        d="M14 8.2C11.4 8.2 9.4 10.2 9.4 12.7C9.4 16 14 20.2 14 20.2C14 20.2 18.6 16 18.6 12.7C18.6 10.2 16.6 8.2 14 8.2Z"
        fill="var(--pm-on-brand, #FFFFFF)"
      />
      <circle cx="14" cy="12.6" r="1.8" fill="var(--pm-brand, #0284C7)" />
    </svg>
  );
}

function GoogleMapsMiniIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 2C8.13 2 5 5.13 5 9C5 14.25 12 22 12 22C12 22 19 14.25 19 9C19 5.13 15.87 2 12 2Z"
        fill="currentColor"
      />
      <circle cx="12" cy="9" r="2.6" fill="#FFFFFF" />
    </svg>
  );
}

function WazeMiniIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12.4 4C7.9 4 4.5 7.1 4.5 11.2C4.5 12.8 5 14.2 5.9 15.4C5.4 16.2 4.4 16.6 4.4 16.6C4.4 16.6 5.6 18.2 8.2 18.2H8.4C8.6 19.2 9.5 20 10.5 20C11.6 20 12.5 19.1 12.6 18H14.4C14.5 19.1 15.4 20 16.5 20C17.6 20 18.5 19.1 18.5 18C19.8 16.7 20.5 14.6 20.5 11.9C20.5 7.4 17 4 12.4 4Z"
        fill="currentColor"
      />
      <circle cx="10.2" cy="10.5" r="1.2" fill="#FFFFFF" />
      <circle cx="15.2" cy="10.5" r="1.2" fill="#FFFFFF" />
      <path d="M10.2 13.7C11 14.7 13.8 14.7 14.8 13.7" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function LoyaltyMedal3DIllustration() {
  return (
    <svg width="96" height="92" viewBox="0 0 96 92" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="mpCoinGold" x1="50" y1="22" x2="78" y2="74" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FDE68A" />
          <stop offset="55%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#B45309" />
        </linearGradient>
        <linearGradient id="mpMedalFace" x1="20" y1="26" x2="54" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E2E8F0" />
        </linearGradient>
      </defs>
      <ellipse cx="48" cy="80" rx="28" ry="5" fill="#0F172A" fillOpacity="0.08" />
      <path d="M41 18L44 10" stroke="var(--pm-brand, #00B67A)" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M49 20L55 13" stroke="color-mix(in srgb, var(--pm-brand, #10B981) 80%, #FFFFFF)" strokeWidth="2.4" strokeLinecap="round" />
      <ellipse cx="62" cy="68" rx="14" ry="5.5" fill="#B45309" />
      <ellipse cx="62" cy="64.5" rx="14" ry="5.5" fill="url(#mpCoinGold)" />
      <ellipse cx="62" cy="59.5" rx="14" ry="5.5" fill="#B45309" />
      <ellipse cx="62" cy="56" rx="14" ry="5.5" fill="url(#mpCoinGold)" />
      <ellipse cx="62" cy="51" rx="14" ry="5.5" fill="#D97706" />
      <ellipse cx="62" cy="48" rx="14" ry="5.5" fill="#FDE68A" />
      <circle cx="63" cy="36" r="14.5" fill="url(#mpCoinGold)" stroke="#FEF3C7" strokeWidth="1.5" />
      <circle cx="63" cy="36" r="10.5" stroke="#D97706" strokeOpacity="0.45" strokeWidth="1.2" />
      <path d="M29 53L25 75L35 69L41 75L42 54" fill="var(--pm-brand, #00B67A)" />
      <path d="M43 53L44 74L51 68L57 73L52 52" fill="color-mix(in srgb, var(--pm-brand, #059669) 78%, #000000)" />
      <circle cx="38" cy="43" r="18.5" fill="url(#mpMedalFace)" stroke="#E2E8F0" strokeWidth="1.6" />
      <circle cx="38" cy="43" r="14.5" stroke="#CBD5E1" strokeWidth="1.1" />
      <path
        d="M38 32.5L40.9 38.4L47.4 39.3L42.7 43.9L43.8 50.4L38 47.3L32.2 50.4L33.3 43.9L28.6 39.3L35.1 38.4L38 32.5Z"
        fill="var(--pm-brand, #00B67A)"
      />
    </svg>
  );
}

function LoyaltyCardCornerOrnament() {
  return (
    <svg
      className="mp-promo-loyalty-ornament"
      width="58"
      height="54"
      viewBox="0 0 58 54"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="36" cy="24" r="11" fill="#FDE68A" stroke="#F59E0B" strokeWidth="1.2" />
      <ellipse cx="36" cy="41" rx="10" ry="4" fill="#F59E0B" />
      <ellipse cx="36" cy="37" rx="10" ry="4" fill="#FDE68A" />
      <path d="M16 33L14 48L20 44L25 48L24 33" fill="var(--pm-brand, #00B67A)" />
      <circle cx="20" cy="27" r="12" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.2" />
      <path
        d="M20 20.5L21.9 24.3L26.1 24.9L23 27.9L23.8 32.1L20 30.1L16.2 32.1L17 27.9L13.9 24.9L18.1 24.3L20 20.5Z"
        fill="var(--pm-brand, #00B67A)"
      />
    </svg>
  );
}

function LocationMap3DIllustration() {
  return (
    <svg width="98" height="92" viewBox="0 0 98 92" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="mpMapTile" x1="16" y1="36" x2="82" y2="78" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#E0F2FE" />
          <stop offset="100%" stopColor="#BAE6FD" />
        </linearGradient>
        <linearGradient id="mpPinGrad" x1="36" y1="12" x2="62" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#0284C7" />
        </linearGradient>
      </defs>
      <ellipse cx="49" cy="81" rx="30" ry="5" fill="#0F172A" fillOpacity="0.1" />
      <rect x="17" y="40" width="64" height="36" rx="10" fill="url(#mpMapTile)" stroke="#FFFFFF" strokeWidth="2.2" />
      <path d="M22 58L41 50L57 62L76 47" stroke="#FFFFFF" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M49 14C39.6 14 32 21.4 32 30.6C32 42.4 49 58 49 58C49 58 66 42.4 66 30.6C66 21.4 58.4 14 49 14Z" fill="url(#mpPinGrad)" stroke="#FFFFFF" strokeWidth="2" />
      <circle cx="49" cy="30" r="6.5" fill="#FFFFFF" />
    </svg>
  );
}

interface MenuPromoTicketsProps {
  tickets: MenuPromoTicketItem[];
  isLightSurface?: boolean;
  className?: string;
  onRegisterLoyalty?: (
    name: string,
    phone: string
  ) => Promise<{ ok: boolean; customer?: LoyaltyCustomer; error?: string }>;
  onSwitchToTable?: () => void;
}

export const MenuPromoTickets: React.FC<MenuPromoTicketsProps> = ({
  tickets,
  isLightSurface = true,
  className = '',
  onRegisterLoyalty,
  onSwitchToTable,
}) => {
  const [activeTicket, setActiveTicket] = useState<MenuPromoTicketItem | null>(null);
  const [loyaltyNameDraft, setLoyaltyNameDraft] = useState('');
  const [loyaltyPhoneDraft, setLoyaltyPhoneDraft] = useState('');
  const [loyaltySaving, setLoyaltySaving] = useState(false);
  const [loyaltyFeedback, setLoyaltyFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [editingLoyaltyInfo, setEditingLoyaltyInfo] = useState(false);

  const liveActiveTicket = activeTicket
    ? tickets.find((tk) => tk.id === activeTicket.id) || activeTicket
    : null;

  useEffect(() => {
    if (!activeTicket) return;
    if (activeTicket.kind === 'loyalty') {
      setLoyaltyNameDraft(activeTicket.loyaltyCustomerName || '');
      setLoyaltyPhoneDraft(activeTicket.loyaltyCustomerPhone || '');
      setEditingLoyaltyInfo(!activeTicket.loyaltyCustomerPhone);
      setLoyaltyFeedback(null);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTicket(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTicket]);

  if (!tickets || tickets.length === 0) return null;

  const modeClass = isLightSurface ? 'is-light' : 'is-dark';

  const handleLoyaltySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRegisterLoyalty) return;
    const cleanName = loyaltyNameDraft.trim();
    const cleanPhone = loyaltyPhoneDraft.trim();
    if (!cleanName || cleanPhone.length < 7) {
      setLoyaltyFeedback({ type: 'err', text: 'يرجى كتابة الاسم ورقم الهاتف الصحيح.' });
      return;
    }
    setLoyaltySaving(true);
    setLoyaltyFeedback(null);
    try {
      const res = await onRegisterLoyalty(cleanName, cleanPhone);
      if (res.ok && res.customer) {
        setLoyaltyNameDraft(res.customer.name);
        setLoyaltyPhoneDraft(res.customer.phone);
        setEditingLoyaltyInfo(false);
        setLoyaltyFeedback({
          type: 'ok',
          text: `تم تفعيل بطاقتك بنجاح · رصيدك الحالي: ${formatNumber(res.customer.points)} نقطة`,
        });
      } else {
        setLoyaltyFeedback({ type: 'err', text: res.error || 'تعذر حفظ البطاقة حالياً.' });
      }
    } finally {
      setLoyaltySaving(false);
    }
  };

  return (
    <>
      <div
        className={`mp-promo-strip ${modeClass} ${className}`.trim()}
        aria-label="العروض والمكافآت"
      >
        {tickets.map((tk) => {
          const isLoyalty = tk.kind === 'loyalty';
          const isLocation = tk.kind === 'location';

          if (isLocation) {
            return (
              <div key={tk.id} className={`mp-promo-ticket-wrap ${modeClass}`}>
                <div
                  role="button"
                  tabIndex={0}
                  className={`mp-promo-ticket ${modeClass} is-location`}
                  onClick={() => setActiveTicket(tk)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveTicket(tk);
                    }
                  }}
                >
                  <span className="mp-promo-ticket-badge">
                    <LocationPinSealBadge />
                  </span>

                  <span className="mp-promo-ticket-eyebrow">{tk.eyebrow}</span>
                  <strong className="mp-promo-ticket-title">{tk.title}</strong>

                  <span className="mp-promo-ticket-divider" aria-hidden="true" />

                  <div className="mp-promo-location-actions" onClick={(e) => e.stopPropagation()}>
                    {sanitizeSafeHref(tk.googleMapsUrl) && (
                      <a
                        href={sanitizeSafeHref(tk.googleMapsUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mp-promo-loc-btn is-google"
                        title="فتح في خرائط كوكل"
                      >
                        <GoogleMapsMiniIcon />
                        <span>كوكل</span>
                      </a>
                    )}
                    {sanitizeSafeHref(tk.wazeUrl) && (
                      <a
                        href={sanitizeSafeHref(tk.wazeUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mp-promo-loc-btn is-waze"
                        title="فتح في ويز"
                      >
                        <WazeMiniIcon />
                        <span>ويز</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          }

          const isCompactPromo = tk.kind === 'discount' || tk.kind === 'free_delivery';
          return (
            <div key={tk.id} className={`mp-promo-ticket-wrap ${modeClass}`}>
              <button
                type="button"
                className={`mp-promo-ticket ${modeClass} ${isLoyalty ? 'is-loyalty' : 'is-coupon'} ${isCompactPromo ? 'is-compact-promo' : ''}`}
                onClick={() => setActiveTicket(tk)}
              >
                {isLoyalty && (
                  <>
                    <svg
                      className="mp-promo-loyalty-wave"
                      viewBox="0 0 180 42"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <path d="M0 16C45 4 95 28 180 10V42H0V16Z" fill="currentColor" />
                    </svg>
                    <LoyaltyCardCornerOrnament />
                  </>
                )}

                <span className={`mp-promo-ticket-badge ${isCompactPromo ? 'is-png' : ''}`}>
                  {tk.kind === 'loyalty' ? (
                    <MintPlusSealBadge />
                  ) : tk.kind === 'free_delivery' ? (
                    <PromoDeliveryPngBadge />
                  ) : (
                    <PromoDiscountPngBadge />
                  )}
                </span>

                {!isCompactPromo && <span className="mp-promo-ticket-eyebrow">{tk.eyebrow}</span>}
                <strong className="mp-promo-ticket-title tabular-nums">{tk.title}</strong>

                <span className="mp-promo-ticket-divider" aria-hidden="true" />
                <span className={`mp-promo-ticket-footer ${tk.isUnlocked ? 'is-unlocked' : ''}`}>
                  {isCompactPromo ? tk.eyebrow : tk.footer}
                </span>
              </button>
            </div>
          );
        })}
      </div>

      {liveActiveTicket && (
        <div
          className={`mp-promo-sheet-backdrop ${modeClass}`}
          onClick={() => setActiveTicket(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="mp-promo-sheet-title"
        >
          <div
            className={`mp-promo-sheet ${modeClass}`}
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mp-promo-sheet-handle" aria-hidden="true" />

            <div className="mp-promo-sheet-hero">
              {liveActiveTicket.kind === 'loyalty' ? (
                <LoyaltyMedal3DIllustration />
              ) : liveActiveTicket.kind === 'free_delivery' ? (
                <img
                  src="/assets/promo-delivery-badge.png"
                  alt=""
                  aria-hidden="true"
                  className="mp-promo-sheet-hero-png"
                  decoding="async"
                />
              ) : liveActiveTicket.kind === 'location' ? (
                <LocationMap3DIllustration />
              ) : (
                <img
                  src="/assets/promo-discount-badge.png"
                  alt=""
                  aria-hidden="true"
                  className="mp-promo-sheet-hero-png"
                  decoding="async"
                />
              )}
            </div>

            <h2 id="mp-promo-sheet-title" className="mp-promo-sheet-title tabular-nums">
              {liveActiveTicket.modalTitle}
            </h2>

            {liveActiveTicket.kind === 'location' ? (
              <div className={`mp-promo-sheet-ticket-box is-plain ${modeClass}`}>
                <p className="mp-promo-sheet-loyalty-note" style={{ marginBottom: '14px' }}>
                  اختر تطبيق الخرائط المفضل للوصول إلى {liveActiveTicket.restaurantName || 'الموقع'} مباشرة
                </p>
                <div className="mp-promo-sheet-loc-grid">
                  {sanitizeSafeHref(liveActiveTicket.googleMapsUrl) && (
                    <a
                      href={sanitizeSafeHref(liveActiveTicket.googleMapsUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mp-promo-sheet-loc-btn is-google"
                    >
                      <GoogleMapsMiniIcon />
                      <span>فتح في خرائط كوكل</span>
                    </a>
                  )}
                  {sanitizeSafeHref(liveActiveTicket.wazeUrl) && (
                    <a
                      href={sanitizeSafeHref(liveActiveTicket.wazeUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mp-promo-sheet-loc-btn is-waze"
                    >
                      <WazeMiniIcon />
                      <span>فتح في ويز (Waze)</span>
                    </a>
                  )}
                </div>
              </div>
            ) : liveActiveTicket.kind === 'loyalty' ? (
              <div className="mp-promo-loyalty-sheet-body">
                {/* Digital Loyalty Card Preview */}
                <div className={`mp-promo-loyalty-digital-card ${modeClass}`}>
                  <div className="mp-promo-loyalty-digital-top">
                    <div className="mp-promo-loyalty-digital-identity">
                      <span className="mp-promo-loyalty-digital-label">
                        {liveActiveTicket.restaurantName || 'بطاقة الولاء'}
                      </span>
                      <strong className="mp-promo-loyalty-digital-name">
                        {liveActiveTicket.loyaltyCustomerName || 'زائر جديد'}
                      </strong>
                      {liveActiveTicket.loyaltyCustomerPhone && (
                        <span className="mp-promo-loyalty-digital-phone tabular-nums" dir="ltr">
                          {liveActiveTicket.loyaltyCustomerPhone}
                        </span>
                      )}
                    </div>
                    <div className="mp-promo-loyalty-digital-pts">
                      <strong className="tabular-nums">
                        {formatNumber(liveActiveTicket.loyaltyBalance || 0)}
                      </strong>
                      <span>نقطة</span>
                    </div>
                  </div>
                  <div className="mp-promo-loyalty-digital-rule tabular-nums">
                    <span>
                      كل 1,000 {liveActiveTicket.currency || 'د.ع'} ={' '}
                      {formatNumber(liveActiveTicket.pointsPerThousand || 1)} نقطة
                    </span>
                    {onRegisterLoyalty && liveActiveTicket.loyaltyCustomerPhone && !editingLoyaltyInfo && (
                      <button
                        type="button"
                        className="mp-promo-loyalty-edit-btn"
                        onClick={() => setEditingLoyaltyInfo(true)}
                      >
                        تغيير الرقم
                      </button>
                    )}
                  </div>
                </div>

                {liveActiveTicket.rewardNote && (
                  <p className="mp-promo-sheet-loyalty-note" style={{ marginBottom: '12px' }}>
                    {liveActiveTicket.rewardNote}
                  </p>
                )}

                {onRegisterLoyalty && editingLoyaltyInfo && (
                  <form className={`mp-promo-loyalty-form ${modeClass}`} onSubmit={handleLoyaltySubmit}>
                    <div className="mp-promo-loyalty-form-title">
                      سجّل اسمك ورقم هاتفك لحساب نقاطك على كل طلب
                    </div>
                    <input
                      type="text"
                      value={loyaltyNameDraft}
                      onChange={(e) => setLoyaltyNameDraft(e.target.value)}
                      placeholder="الاسم الكامل"
                      required
                      className="mp-promo-loyalty-input"
                    />
                    <input
                      type="tel"
                      dir="ltr"
                      value={loyaltyPhoneDraft}
                      onChange={(e) => setLoyaltyPhoneDraft(e.target.value)}
                      placeholder="07XXXXXXXXX"
                      required
                      className="mp-promo-loyalty-input"
                      style={{ textAlign: 'left' }}
                    />
                    <button
                      type="submit"
                      disabled={loyaltySaving}
                      className="mp-promo-loyalty-submit"
                    >
                      {loyaltySaving ? 'جاري الحفظ...' : 'حفظ البطاقة وعرض النقاط'}
                    </button>
                  </form>
                )}

                {loyaltyFeedback && (
                  <div
                    className={`mp-promo-loyalty-feedback ${
                      loyaltyFeedback.type === 'ok' ? 'is-ok' : 'is-err'
                    }`}
                  >
                    {loyaltyFeedback.text}
                  </div>
                )}
              </div>
            ) : (
              <div className={`mp-promo-sheet-ticket-wrap ${modeClass}`}>
                <div className={`mp-promo-sheet-ticket-box ${modeClass}`}>
                  <div className="mp-promo-sheet-ticket-grid">
                  <div className="mp-promo-sheet-ticket-cell">
                    <span className="mp-promo-sheet-cell-label">
                      {liveActiveTicket.kind === 'free_delivery' ? 'الحد الأدنى للطلب' : 'الحد الأدنى لتفعيل الخصم'}
                    </span>
                    <strong className="mp-promo-sheet-cell-val tabular-nums">
                      {liveActiveTicket.minOrderText || 'لا يوجد حد أدنى'}
                    </strong>
                  </div>
                  <div className="mp-promo-sheet-ticket-cell">
                    <span className="mp-promo-sheet-cell-label">الحد الأعلى للتوفير</span>
                    <strong className="mp-promo-sheet-cell-val tabular-nums">
                      {liveActiveTicket.maxDiscountText || 'لا يوجد حد أقصى'}
                    </strong>
                  </div>
                </div>
                {(liveActiveTicket.googleMapsUrl || liveActiveTicket.wazeUrl) && (
                  <>
                    <span className="mp-promo-sheet-ticket-divider" aria-hidden="true" />
                    <div
                      style={{
                        fontSize: '12px',
                        fontWeight: 700,
                        color: 'var(--mp-sheet-muted)',
                        marginBottom: '8px',
                      }}
                    >
                      موقع {liveActiveTicket.restaurantName || 'المطعم'} للوصول إلى الصالة
                    </div>
                    <div className="mp-promo-sheet-loc-grid">
                      {sanitizeSafeHref(liveActiveTicket.googleMapsUrl) && (
                        <a
                          href={sanitizeSafeHref(liveActiveTicket.googleMapsUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mp-promo-sheet-loc-btn is-google"
                        >
                          <GoogleMapsMiniIcon />
                          <span>فتح في خرائط كوكل</span>
                        </a>
                      )}
                      {sanitizeSafeHref(liveActiveTicket.wazeUrl) && (
                        <a
                          href={sanitizeSafeHref(liveActiveTicket.wazeUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mp-promo-sheet-loc-btn is-waze"
                        >
                          <WazeMiniIcon />
                          <span>فتح في ويز (Waze)</span>
                        </a>
                      )}
                    </div>
                  </>
                )}
                <span className="mp-promo-sheet-ticket-divider" aria-hidden="true" />
                <div
                  className={`mp-promo-sheet-ticket-footer ${
                    liveActiveTicket.isUnlocked ? 'is-unlocked' : ''
                  }`}
                >
                  {liveActiveTicket.footer}
                </div>
                </div>
              </div>
            )}

            {liveActiveTicket.canSwitchToTable && onSwitchToTable ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <button
                  type="button"
                  className="mp-promo-sheet-cta"
                  onClick={() => {
                    onSwitchToTable();
                    setActiveTicket(null);
                  }}
                >
                  اختيار الطلب داخل الصالة وتفعيل الخصم
                </button>
                <button
                  type="button"
                  className={`mp-promo-sheet-secondary-cta ${modeClass}`}
                  onClick={() => setActiveTicket(null)}
                >
                  إغلاق
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="mp-promo-sheet-cta"
                onClick={() => setActiveTicket(null)}
              >
                حسناً
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};

