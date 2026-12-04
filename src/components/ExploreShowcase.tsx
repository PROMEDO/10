/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'motion/react';
import {
  BarChart3,
  Check,
  Clock,
  Compass,
  Copy,
  Edit,
  Eye,
  GitBranch,
  Home,
  LayoutGrid,
  List,
  MessageCircle,
  Moon,
  Palette,
  Plus,
  QrCode,
  Settings,
  Share2,
  ShoppingBag,
  Store,
  Sun,
  Tags,
  Trash2,
  TrendingUp,
  Truck,
  UtensilsCrossed,
  Wallet,
  Wifi,
  X,
} from 'lucide-react';
import { SupportedLanguage } from '../types';
import { trByLang } from '../utils/i18n';
import { Ml7Text } from './Ml7Text';

type ScreenId = 'categories' | 'items' | 'stats' | 'orders' | 'appearance' | 'qr';

interface ScreenTab {
  id: ScreenId;
  label: { ar: string; ku: string; en: string };
  dockLabel: { ar: string; ku: string; en: string };
  topTitle: { ar: string; ku: string; en: string };
  icon: React.FC<{ size?: number; strokeWidth?: number }>;
}

const SCREEN_TABS: ScreenTab[] = [
  {
    id: 'categories',
    label: { ar: 'الأقسام', ku: 'بەشەکان', en: 'Categories' },
    dockLabel: { ar: 'الأقسام', ku: 'بەشەکان', en: 'Cats' },
    topTitle: { ar: 'الأقسام', ku: 'بەشەکان', en: 'Categories' },
    icon: Tags,
  },
  {
    id: 'items',
    label: { ar: 'العناصر', ku: 'کاڵاکان', en: 'Items' },
    dockLabel: { ar: 'العناصر', ku: 'کاڵا', en: 'Items' },
    topTitle: { ar: 'العناصر', ku: 'کاڵاکان', en: 'Items' },
    icon: UtensilsCrossed,
  },
  {
    id: 'stats',
    label: { ar: 'الإحصائيات', ku: 'ئامار', en: 'Stats' },
    dockLabel: { ar: 'الإحصائيات', ku: 'ئامار', en: 'Stats' },
    topTitle: { ar: 'احصائيات احترافية', ku: 'ئاماری پڕۆفیشناڵ', en: 'Pro Analytics' },
    icon: BarChart3,
  },
  {
    id: 'orders',
    label: { ar: 'الطلبات', ku: 'داواکارییەکان', en: 'Orders' },
    dockLabel: { ar: 'الطلبات', ku: 'داواکاری', en: 'Orders' },
    topTitle: { ar: 'الطلبات', ku: 'داواکارییەکان', en: 'Orders' },
    icon: ShoppingBag,
  },
  {
    id: 'appearance',
    label: { ar: 'المظهر', ku: 'ڕووکار', en: 'Theme' },
    dockLabel: { ar: 'المظهر', ku: 'ڕووکار', en: 'Theme' },
    topTitle: { ar: 'المظهر', ku: 'ڕووکار', en: 'Appearance' },
    icon: Palette,
  },
  {
    id: 'qr',
    label: { ar: 'QR والإعدادات', ku: 'QR و ڕێکخستن', en: 'QR & Setup' },
    dockLabel: { ar: 'المزيد', ku: 'زیاتر', en: 'More' },
    topTitle: { ar: 'كود QR والإعدادات', ku: 'کۆدی QR و ڕێکخستن', en: 'QR & Settings' },
    icon: QrCode,
  },
];

type OrderStage = 'new' | 'preparing' | 'ready';
type OrderKind = 'delivery' | 'table' | 'pickup';

interface DemoCategory {
  id: string;
  name: { ar: string; ku: string; en: string };
  count: number;
  img: string;
  visible: boolean;
}

interface DemoDish {
  id: string;
  cat: 'burgers' | 'sides' | 'drinks';
  name: { ar: string; ku: string; en: string };
  price: string;
  hasSizes?: boolean;
  img: string;
  visible: boolean;
}

interface DemoOrder {
  id: string;
  customer: { ar: string; ku: string; en: string };
  itemsSummary: { ar: string; ku: string; en: string };
  kind: OrderKind;
  time: { ar: string; ku: string; en: string };
  total: string;
  stage: OrderStage;
}

const INITIAL_CATEGORIES: DemoCategory[] = [
  {
    id: 'cat_burger',
    name: { ar: 'البرجر', ku: 'بەرگر', en: 'Burgers' },
    count: 5,
    img: '/uploads/cap-burger/asset_4.png',
    visible: true,
  },
  {
    id: 'cat_appetizers',
    name: { ar: 'المقبلات', ku: 'پێشەکی', en: 'Appetizers' },
    count: 3,
    img: '/uploads/cap-burger/asset_10.png',
    visible: true,
  },
  {
    id: 'cat_drinks',
    name: { ar: 'مشروبات منعشة', ku: 'خواردنەوەکان', en: 'Fresh Drinks' },
    count: 4,
    img: '/uploads/cap-burger/asset_14.png',
    visible: true,
  },
  {
    id: 'cat_desserts',
    name: { ar: 'الحلويات', ku: 'شیرینی', en: 'Desserts' },
    count: 3,
    img: '/uploads/cap-burger/asset_19.png',
    visible: false,
  },
];

const INITIAL_DISHES: DemoDish[] = [
  {
    id: 'cb_1',
    cat: 'burgers',
    name: { ar: 'سلطان النار', ku: 'سوڵتانی ئاگر', en: 'Fire Sultan' },
    price: '8,000',
    hasSizes: true,
    img: '/uploads/cap-burger/asset_5.png',
    visible: true,
  },
  {
    id: 'cb_2',
    cat: 'burgers',
    name: { ar: 'ملك الجبنة', ku: 'پاشای پەنیر', en: 'Cheese King' },
    price: '11,000',
    img: '/uploads/cap-burger/asset_6.png',
    visible: true,
  },
  {
    id: 'cb_3',
    cat: 'burgers',
    name: { ar: 'دخان الغرب', ku: 'دووکەڵی ڕۆژئاوا', en: 'West Smoke' },
    price: '8,000',
    hasSizes: true,
    img: '/uploads/cap-burger/asset_7.png',
    visible: true,
  },
  {
    id: 'cb_4',
    cat: 'sides',
    name: { ar: 'بطاطا البركان', ku: 'پەتاتەی بورکان', en: 'Volcano Fries' },
    price: '3,500',
    img: '/uploads/cap-burger/asset_10.png',
    visible: true,
  },
];

const INITIAL_ORDERS: DemoOrder[] = [
  {
    id: '#1042',
    customer: { ar: 'أحمد كريم', ku: 'ئەحمەد کەریم', en: 'Ahmed Kareem' },
    itemsSummary: { ar: '2× سلطان النار · 1× بطاطا البركان', ku: '٢× سوڵتانی ئاگر · ١× پەتاتە', en: '2× Fire Sultan · 1× Fries' },
    kind: 'delivery',
    time: { ar: 'منذ دقيقتين', ku: '٢ خولەک پێش', en: '2m ago' },
    total: '19,500',
    stage: 'new',
  },
  {
    id: '#1041',
    customer: { ar: 'طاولة رقم 4', ku: 'مێزی ژمارە ٤', en: 'Table 4' },
    itemsSummary: { ar: '2× ملك الجبنة · 2× مشروب منعش', ku: '٢× پاشای پەنیر · ٢× خواردنەوە', en: '2× Cheese King · 2× Drinks' },
    kind: 'table',
    time: { ar: 'منذ 6 دقائق', ku: '٦ خولەک پێش', en: '6m ago' },
    total: '27,000',
    stage: 'preparing',
  },
  {
    id: '#1040',
    customer: { ar: 'سارة علي', ku: 'سارا عەلی', en: 'Sara Ali' },
    itemsSummary: { ar: '1× دخان الغرب · صوص خاص', ku: '١× دووکەڵی ڕۆژئاوا · سۆس', en: '1× West Smoke · Sauce' },
    kind: 'pickup',
    time: { ar: 'منذ 12 دقيقة', ku: '١٢ خولەک پێش', en: '12m ago' },
    total: '8,000',
    stage: 'ready',
  },
];

const THEME_SWATCHES = [
  { id: 'emerald', label: { ar: 'زمردي', ku: 'زەمەردی', en: 'Emerald' }, color: '#0F766E' },
  { id: 'cobalt', label: { ar: 'أزرق', ku: 'شین', en: 'Cobalt' }, color: '#2563EB' },
  { id: 'amber', label: { ar: 'عنبر', ku: 'عەمبەر', en: 'Amber' }, color: '#D97706' },
  { id: 'burgundy', label: { ar: 'برغندي', ku: 'بۆرگەندی', en: 'Burgundy' }, color: '#881337' },
];

const QR_MATRIX: number[] = [
  1, 1, 1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1,
  1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1,
  1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
  1, 0, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 1,
  1, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1,
  0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0,
  1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1,
  0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0,
  1, 1, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1,
  1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1,
  1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0,
  1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1,
  1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 1, 1, 1,
];

const MiniSixDotHandle: React.FC = () => (
  <svg width="10" height="15" viewBox="0 0 14 20" fill="none" aria-hidden="true" style={{ opacity: 0.55, flexShrink: 0 }}>
    <circle cx="4" cy="4" r="1.8" fill="currentColor" />
    <circle cx="10" cy="4" r="1.8" fill="currentColor" />
    <circle cx="4" cy="10" r="1.8" fill="currentColor" />
    <circle cx="10" cy="10" r="1.8" fill="currentColor" />
    <circle cx="4" cy="16" r="1.8" fill="currentColor" />
    <circle cx="10" cy="16" r="1.8" fill="currentColor" />
  </svg>
);

interface ExploreShowcaseProps {
  lang: SupportedLanguage;
  homeTheme: 'light' | 'dark';
}

export const ExploreShowcase: React.FC<ExploreShowcaseProps> = React.memo(({ lang, homeTheme }) => {
  const isRtl = lang === 'ar' || lang === 'ku';
  const prefersReducedMotion = useReducedMotion();
  const [activeIndex, setActiveIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [isStagePaused, setIsStagePaused] = useState(false);
  const [interactionSeq, setInteractionSeq] = useState(0);
  const spinCountRef = useRef(0);
  const isSpinningRef = useRef(false);

  // Real Dashboard State Inside Phone
  const [phoneDrawerOpen, setPhoneDrawerOpen] = useState(false);
  const [categories, setCategories] = useState<DemoCategory[]>(INITIAL_CATEGORIES);
  const [dishes, setDishes] = useState<DemoDish[]>(INITIAL_DISHES);
  const [itemCatFilter, setItemCatFilter] = useState<'all' | 'burgers' | 'sides' | 'drinks'>('all');
  const [statsPeriod, setStatsPeriod] = useState<'day' | 'week' | 'month' | 'all'>('week');
  const [statsMetric, setStatsMetric] = useState<'orders' | 'sales'>('orders');
  const [orderFilter, setOrderFilter] = useState<'all' | OrderStage>('all');
  const [orders, setOrders] = useState<DemoOrder[]>(INITIAL_ORDERS);
  const [previewDarkMode, setPreviewDarkMode] = useState(homeTheme === 'dark');
  const [previewSwatchIdx, setPreviewSwatchIdx] = useState(0);
  const [previewLayout, setPreviewLayout] = useState<'grid' | 'list'>('grid');
  const [qrCopied, setQrCopied] = useState(false);
  const [storeOpen, setStoreOpen] = useState(true);
  const [waChannelOn, setWaChannelOn] = useState(true);

  // 3D pointer tilt & swipe-to-flip physics
  const stageRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ x: number; y: number; rot: number } | null>(null);
  const isSwipingRef = useRef(false);
  const suppressNextClickRef = useRef(false);

  const tiltX = useMotionValue(0);
  const tiltY = useMotionValue(0);
  const dragSpinY = useMotionValue(0);

  const smoothTiltX = useSpring(tiltX, { stiffness: 180, damping: 24, mass: 0.7 });
  const smoothTiltY = useSpring(tiltY, { stiffness: 180, damping: 24, mass: 0.7 });
  const smoothDragY = useSpring(dragSpinY, { stiffness: 135, damping: 21, mass: 0.9 });

  const combinedRotateY = useTransform([smoothTiltY, smoothDragY], ([ty, dy]: number[]) => ty + dy);

  // Realistic 3D lighting & floor-shadow physics synced to flip angle
  const shadowScaleX = useTransform(combinedRotateY, (deg) => {
    const rad = (deg * Math.PI) / 180;
    return 0.36 + 0.64 * Math.abs(Math.cos(rad));
  });
  const shadowOpacity = useTransform(combinedRotateY, (deg) => {
    const rad = (deg * Math.PI) / 180;
    return 0.24 + 0.22 * Math.abs(Math.cos(rad));
  });
  const backSheenX = useTransform(combinedRotateY, (deg) => {
    const norm = ((deg % 360) + 360) % 360;
    const offset = ((norm - 180) / 90) * 65;
    return `${Math.max(-90, Math.min(90, offset))}%`;
  });
  const backSheenOpacity = useTransform(combinedRotateY, (deg) => {
    const norm = ((deg % 360) + 360) % 360;
    const dist = Math.abs(norm - 180);
    return dist < 95 ? Math.max(0.12, (1 - dist / 95) * 0.55) : 0.12;
  });

  const tr = useCallback(
    (ar: string, ku: string, en: string) => trByLang(lang, ar, ku, en),
    [lang]
  );

  useEffect(() => {
    setPreviewDarkMode(homeTheme === 'dark');
  }, [homeTheme]);

  const activeTab = SCREEN_TABS[activeIndex];
  const isDarkSection = homeTheme === 'dark';

  const selectScreen = useCallback(
    (nextIdx: number, dirOverride?: number) => {
      const wrapped = (nextIdx + SCREEN_TABS.length) % SCREEN_TABS.length;
      setPhoneDrawerOpen(false);
      if (wrapped === activeIndex) return;
      setDirection(dirOverride ?? (wrapped > activeIndex ? 1 : -1));
      setActiveIndex(wrapped);
    },
    [activeIndex]
  );

  const noteInteraction = useCallback(() => {
    setInteractionSeq((n) => n + 1);
  }, []);

  // Automatic 360° spin + cycling through dashboard pages when idle
  useEffect(() => {
    if (phoneDrawerOpen || isStagePaused) return;
    const timeouts: number[] = [];

    const timer = window.setInterval(
      () => {
        if (prefersReducedMotion) {
          setDirection(1);
          setActiveIndex((prev) => (prev + 1) % SCREEN_TABS.length);
          return;
        }
        const nextSpin = spinCountRef.current + 1;
        spinCountRef.current = nextSpin;
        isSpinningRef.current = true;
        dragSpinY.set(nextSpin * 360);

        timeouts.push(
          window.setTimeout(() => {
            setDirection(1);
            setActiveIndex((prev) => (prev + 1) % SCREEN_TABS.length);
          }, 340)
        );
        timeouts.push(
          window.setTimeout(() => {
            isSpinningRef.current = false;
          }, 840)
        );
      },
      prefersReducedMotion ? 5200 : 4600
    );

    return () => {
      window.clearInterval(timer);
      timeouts.forEach((id) => window.clearTimeout(id));
      isSpinningRef.current = false;
    };
  }, [prefersReducedMotion, phoneDrawerOpen, isStagePaused, interactionSeq, dragSpinY]);

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (prefersReducedMotion || dragStartRef.current !== null || isSpinningRef.current) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    tiltY.set(nx * 14);
    tiltX.set(-ny * 8);
  };

  const handleStageMouseLeave = () => {
    tiltX.set(0);
    tiltY.set(0);
    setIsStagePaused(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      rot: dragSpinY.get(),
    };
    isSwipingRef.current = false;
    setIsStagePaused(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;

    if (!isSwipingRef.current) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        isSwipingRef.current = true;
      } else if (Math.abs(dy) > 16) {
        // User is scrolling vertically inside the phone viewport
        dragStartRef.current = null;
        return;
      }
    }

    if (isSwipingRef.current && !prefersReducedMotion) {
      dragSpinY.set(start.rot + dx * 0.55);
    }
  };

  const finishSwipe = (clientX: number, clientY: number) => {
    const start = dragStartRef.current;
    if (!start) return;
    dragStartRef.current = null;

    const dx = clientX - start.x;
    const dy = clientY - start.y;
    const swipedHorizontally = isSwipingRef.current || (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy));
    isSwipingRef.current = false;

    if (swipedHorizontally && Math.abs(dx) >= 36) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 220);

      // Swipe right vs left flips forward or backward cleanly
      const step = isRtl ? (dx > 0 ? 1 : -1) : dx < 0 ? 1 : -1;
      if (!prefersReducedMotion) {
        const spinDir = dx >= 0 ? 1 : -1;
        const nextSpin = spinCountRef.current + spinDir;
        spinCountRef.current = nextSpin;
        isSpinningRef.current = true;
        dragSpinY.set(nextSpin * 360);
        window.setTimeout(() => {
          isSpinningRef.current = false;
        }, 560);
      }
      selectScreen(activeIndex + step, step);
      noteInteraction();
    } else {
      dragSpinY.set(spinCountRef.current * 360);
    }

    setIsStagePaused(false);
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      e.stopPropagation();
      e.preventDefault();
      suppressNextClickRef.current = false;
    }
  };

  const toggleCategoryVisible = (catId: string) => {
    noteInteraction();
    setCategories((prev) =>
      prev.map((c) => (c.id === catId ? { ...c, visible: !c.visible } : c))
    );
  };

  const toggleDishVisible = (dishId: string) => {
    noteInteraction();
    setDishes((prev) =>
      prev.map((d) => (d.id === dishId ? { ...d, visible: !d.visible } : d))
    );
  };

  const cycleOrderStage = (orderId: string) => {
    noteInteraction();
    setOrders((prev) =>
      prev.map((o) => {
        if (o.id !== orderId) return o;
        const nextStage: OrderStage =
          o.stage === 'new' ? 'preparing' : o.stage === 'preparing' ? 'ready' : 'new';
        return { ...o, stage: nextStage };
      })
    );
  };

  const handleCopyQrLink = () => {
    noteInteraction();
    setQrCopied(true);
    window.setTimeout(() => setQrCopied(false), 1800);
  };

  const stageLabel = (stage: OrderStage) => {
    if (stage === 'new') return tr('جديد', 'نوێ', 'New');
    if (stage === 'preparing') return tr('قيد التجهيز', 'ئامادەکردن', 'Preparing');
    return tr('جاهز', 'ئامادە', 'Ready');
  };

  const stageColor = (stage: OrderStage) => {
    if (stage === 'new') return '#EA580C';
    if (stage === 'preparing') return '#D97706';
    return '#10B981';
  };

  const kindMeta = (kind: OrderKind) => {
    if (kind === 'delivery') return { label: tr('توصيل', 'گەیاندن', 'Delivery'), Icon: Truck };
    if (kind === 'table') return { label: tr('طاولة ٤', 'مێزی ٤', 'Table 4'), Icon: UtensilsCrossed };
    return { label: tr('استلام', 'وەرگرتن', 'Pickup'), Icon: Store };
  };

  const newOrdersCount = orders.filter((o) => o.stage === 'new').length;
  const visibleOrders =
    orderFilter === 'all' ? orders : orders.filter((o) => o.stage === orderFilter);
  const visibleDishes =
    itemCatFilter === 'all' ? dishes : dishes.filter((d) => d.cat === itemCatFilter);

  const activeSwatch = THEME_SWATCHES[previewSwatchIdx];
  const currencyLabel = tr('د.ع', 'د.ع', 'IQD');

  const screenVariants = useMemo(
    () => ({
      enter: (dir: number) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: (isRtl ? -1 : 1) * dir * 24, scale: 0.985 },
      center: { opacity: 1, x: 0, scale: 1 },
      exit: (dir: number) =>
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, x: (isRtl ? 1 : -1) * dir * 24, scale: 0.985 },
    }),
    [isRtl, prefersReducedMotion]
  );

  // Authentic Menu Plus Mobile Dashboard Tokens
  const shellBg = isDarkSection ? '#0B1217' : '#F4F7FA';
  const shellCardBg = isDarkSection ? '#131C24' : '#FFFFFF';
  const shellSoftBg = isDarkSection ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)';
  const shellBorder = isDarkSection ? 'rgba(255,255,255,0.085)' : 'rgba(15,23,42,0.08)';
  const shellCardShadow = isDarkSection
    ? '0 2px 8px rgba(0,0,0,0.22)'
    : '0 2px 8px rgba(15,23,42,0.04)';
  const shellInk = isDarkSection ? '#F8FAFC' : '#0F172A';
  const shellMuted = isDarkSection ? '#94A3B8' : '#64748B';
  const shellBrand = '#0F766E';
  const shellBrandInk = isDarkSection ? '#34D399' : '#0F766E';

  const renderDashboardScreen = () => {
    // 1. REAL CATEGORIES PAGE (الأقسام)
    if (activeTab.id === 'categories') {
      return (
        <div className="mp-ex3d-dash-page">
          <div className="mp-ex3d-real-toolbar">
            <span className="mp-ex3d-real-primary-btn" style={{ background: shellBrand }}>
              <Plus size={12} />
              <span>{tr('إضافة قسم', 'بەشی نوێ', 'Add Category')}</span>
            </span>

            <div className="mp-ex3d-real-tool-end">
              <span
                className="mp-ex3d-real-circle-ico"
                style={{ background: shellCardBg, borderColor: shellBorder, color: shellMuted }}
                aria-hidden="true"
              >
                <Compass size={13} />
              </span>
              <div
                className="mp-ex3d-real-count-pill"
                style={{ background: shellCardBg, borderColor: shellBorder, color: shellInk }}
              >
                <span>{tr('الأقسام', 'بەشەکان', 'Cats')}</span>
                <strong className="tabular-nums" dir="ltr">
                  {categories.length}/∞
                </strong>
              </div>
            </div>
          </div>

          <div className="mp-ex3d-dash-list">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="mp-ex3d-real-row"
                style={{
                  background: shellCardBg,
                  borderColor: shellBorder,
                  boxShadow: shellCardShadow,
                  opacity: cat.visible ? 1 : 0.58,
                }}
              >
                <div className="mp-ex3d-real-row-main">
                  <span style={{ color: shellMuted, display: 'inline-flex' }}>
                    <MiniSixDotHandle />
                  </span>
                  <img
                    src={cat.img}
                    alt={cat.name[lang]}
                    className="mp-ex3d-real-thumb"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  <div className="mp-ex3d-real-row-text">
                    <strong style={{ color: shellInk }}>{cat.name[lang]}</strong>
                    <small style={{ color: shellMuted }}>
                      {cat.count} {tr('أصناف', 'کاڵا', 'items')}
                      {!cat.visible ? ` · ${tr('مخفي', 'شاراوە', 'Hidden')}` : ''}
                    </small>
                  </div>
                </div>

                <div className="mp-ex3d-real-row-controls">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cat.visible}
                    aria-label={cat.name[lang]}
                    onClick={() => toggleCategoryVisible(cat.id)}
                    className="mp-ex3d-toggle"
                    style={{
                      background: cat.visible
                        ? '#059669'
                        : isDarkSection
                        ? 'rgba(255,255,255,0.16)'
                        : 'rgba(15,23,42,0.16)',
                    }}
                  >
                    <motion.span
                      className="mp-ex3d-toggle-thumb"
                      animate={{ x: cat.visible ? (isRtl ? -14 : 14) : 0 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { type: 'spring', stiffness: 460, damping: 32 }
                      }
                    />
                  </button>

                  <div className="mp-ex3d-row-mini-icons">
                    <span
                      style={{ background: shellSoftBg, color: shellMuted }}
                      aria-hidden="true"
                    >
                      <Clock size={10} />
                    </span>
                    <span
                      style={{ background: shellSoftBg, color: shellMuted }}
                      aria-hidden="true"
                    >
                      <Edit size={10} />
                    </span>
                    <span
                      style={{
                        background: 'rgba(239,68,68,0.12)',
                        color: '#EF4444',
                      }}
                      aria-hidden="true"
                    >
                      <Trash2 size={10} />
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    // 2. REAL ITEMS PAGE (العناصر — matching the real Dashboard Items list)
    if (activeTab.id === 'items') {
      return (
        <div className="mp-ex3d-dash-page">
          <div className="mp-ex3d-real-toolbar">
            <span className="mp-ex3d-real-primary-btn" style={{ background: shellBrand }}>
              <Plus size={12} />
              <span>{tr('إضافة عنصر', 'کاڵای نوێ', 'Add Item')}</span>
            </span>

            <div className="mp-ex3d-real-tool-end">
              <span
                className="mp-ex3d-real-circle-ico"
                style={{ background: shellCardBg, borderColor: shellBorder, color: shellMuted }}
                aria-hidden="true"
              >
                <Compass size={13} />
              </span>
              <div
                className="mp-ex3d-real-count-pill"
                style={{ background: shellCardBg, borderColor: shellBorder, color: shellInk }}
              >
                <span>{tr('العناصر', 'کاڵاکان', 'Items')}</span>
                <strong className="tabular-nums" dir="ltr">
                  15/∞
                </strong>
              </div>
            </div>
          </div>

          {/* Real Horizontal Category Tabs */}
          <div className="mp-ex3d-filter-strip">
            {(
              [
                { id: 'all', label: tr('الكل (15)', 'هەموو (١٥)', 'All (15)') },
                { id: 'burgers', label: tr('البرجر (5)', 'بەرگر (٥)', 'Burgers (5)') },
                { id: 'sides', label: tr('المقبلات (3)', 'پێشەکی (٣)', 'Sides (3)') },
                { id: 'drinks', label: tr('مشروبات (4)', 'خواردنەوە (٤)', 'Drinks (4)') },
              ] as const
            ).map((c) => {
              const active = itemCatFilter === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setItemCatFilter(c.id);
                  }}
                  style={{
                    background: active ? shellBrand : shellCardBg,
                    borderColor: active ? shellBrand : shellBorder,
                    color: active ? '#FFFFFF' : shellMuted,
                  }}
                >
                  {c.label}
                </button>
              );
            })}
          </div>

          <div className="mp-ex3d-dash-list">
            {visibleDishes.map((dish) => (
              <div
                key={dish.id}
                className="mp-ex3d-real-row"
                style={{
                  background: shellCardBg,
                  borderColor: shellBorder,
                  boxShadow: shellCardShadow,
                  opacity: dish.visible ? 1 : 0.58,
                }}
              >
                <div className="mp-ex3d-real-row-main">
                  <span style={{ color: shellMuted, display: 'inline-flex' }}>
                    <MiniSixDotHandle />
                  </span>
                  <img
                    src={dish.img}
                    alt={dish.name[lang]}
                    className="mp-ex3d-real-thumb"
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  <div className="mp-ex3d-real-row-text">
                    <span className="mp-ex3d-inline-edit-chip" style={{ color: shellInk }}>
                      <strong>{dish.name[lang]}</strong>
                      <Edit size={9} style={{ opacity: 0.65 }} />
                    </span>
                    <span
                      className="mp-ex3d-inline-price-pill tabular-nums"
                      style={{
                        background: shellSoftBg,
                        borderColor: shellBorder,
                        color: shellBrandInk,
                      }}
                    >
                      <span>
                        {dish.hasSizes
                          ? `${tr('من', 'لە', 'From')} ${dish.price} ${currencyLabel}`
                          : `${dish.price} ${currencyLabel}`}
                      </span>
                      <Edit size={9} style={{ opacity: 0.8 }} />
                    </span>
                  </div>
                </div>

                <div className="mp-ex3d-real-row-controls">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={dish.visible}
                    aria-label={dish.name[lang]}
                    onClick={() => toggleDishVisible(dish.id)}
                    className="mp-ex3d-toggle"
                    style={{
                      background: dish.visible
                        ? '#059669'
                        : isDarkSection
                        ? 'rgba(255,255,255,0.16)'
                        : 'rgba(15,23,42,0.16)',
                    }}
                  >
                    <motion.span
                      className="mp-ex3d-toggle-thumb"
                      animate={{ x: dish.visible ? (isRtl ? -14 : 14) : 0 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { type: 'spring', stiffness: 460, damping: 32 }
                      }
                    />
                  </button>

                  <div className="mp-ex3d-row-mini-icons">
                    <span style={{ background: shellSoftBg, color: shellMuted }} aria-hidden="true">
                      <Edit size={10} />
                    </span>
                    <span
                      style={{ background: 'rgba(239,68,68,0.12)', color: '#EF4444' }}
                      aria-hidden="true"
                    >
                      <Trash2 size={10} />
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    // 3. REAL STATS PAGE (احصائيات احترافية)
    if (activeTab.id === 'stats') {
      const kpisByPeriod = {
        day: { sales: '148,000', orders: '14', avg: '10,570', visits: '240', delta: '+14%' },
        week: { sales: '642,500', orders: '86', avg: '19,200', visits: '1,480', delta: '+24%' },
        month: { sales: '2,890,000', orders: '362', avg: '18,900', visits: '6,210', delta: '+31%' },
        all: { sales: '14,420,000', orders: '1,840', avg: '18,400', visits: '28,900', delta: '+42%' },
      }[statsPeriod];

      const bars =
        statsMetric === 'orders'
          ? [
              { d: tr('س', 'ش', 'S'), v: 46 },
              { d: tr('ح', '١', 'S'), v: 64 },
              { d: tr('ن', '٢', 'M'), v: 55 },
              { d: tr('ث', '٣', 'T'), v: 82 },
              { d: tr('ر', '٤', 'W'), v: 70 },
              { d: tr('خ', '٥', 'T'), v: 94 },
              { d: tr('ج', 'هـ', 'F'), v: 100 },
            ]
          : [
              { d: tr('س', 'ش', 'S'), v: 52 },
              { d: tr('ح', '١', 'S'), v: 58 },
              { d: tr('ن', '٢', 'M'), v: 72 },
              { d: tr('ث', '٣', 'T'), v: 78 },
              { d: tr('ر', '٤', 'W'), v: 86 },
              { d: tr('خ', '٥', 'T'), v: 91 },
              { d: tr('ج', 'هـ', 'F'), v: 100 },
            ];

      return (
        <div className="mp-ex3d-dash-page">
          {/* Period Switcher */}
          <div className="mp-ex3d-filter-strip">
            {(
              [
                { id: 'day', label: tr('اليوم', 'ئەمڕۆ', 'Today') },
                { id: 'week', label: tr('أسبوعي', 'هەفتانە', 'Weekly') },
                { id: 'month', label: tr('شهري', 'مانگانە', 'Monthly') },
                { id: 'all', label: tr('الكل', 'هەموو', 'All Time') },
              ] as const
            ).map((p) => {
              const active = statsPeriod === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setStatsPeriod(p.id);
                  }}
                  style={{
                    background: active ? shellBrand : shellCardBg,
                    borderColor: active ? shellBrand : shellBorder,
                    color: active ? '#FFFFFF' : shellMuted,
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {/* 2x2 KPI Grid */}
          <div className="mp-ex3d-kpi-grid">
            <div
              className="mp-ex3d-dash-kpi"
              style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
            >
              <div className="mp-ex3d-dash-kpi-top">
                <span
                  className="mp-ex3d-kpi-badge"
                  style={{ background: 'rgba(16,185,129,0.14)', color: '#10B981' }}
                >
                  <Wallet size={12} />
                </span>
                <span className="mp-ex3d-kpi-delta tabular-nums">
                  <TrendingUp size={10} /> {kpisByPeriod.delta}
                </span>
              </div>
              <div className="mp-ex3d-dash-kpi-val tabular-nums" style={{ color: shellInk }}>
                {kpisByPeriod.sales} <small style={{ color: shellMuted }}>{currencyLabel}</small>
              </div>
              <div className="mp-ex3d-dash-kpi-lbl" style={{ color: shellMuted }}>
                {tr('إجمالي المبيعات', 'کۆی فرۆش', 'Total Sales')}
              </div>
            </div>

            <div
              className="mp-ex3d-dash-kpi"
              style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
            >
              <div className="mp-ex3d-dash-kpi-top">
                <span
                  className="mp-ex3d-kpi-badge"
                  style={{ background: 'rgba(14,165,233,0.14)', color: '#0EA5E9' }}
                >
                  <ShoppingBag size={12} />
                </span>
                <span className="mp-ex3d-kpi-delta tabular-nums">
                  <TrendingUp size={10} /> +12%
                </span>
              </div>
              <div className="mp-ex3d-dash-kpi-val tabular-nums" style={{ color: shellInk }}>
                {kpisByPeriod.orders}
              </div>
              <div className="mp-ex3d-dash-kpi-lbl" style={{ color: shellMuted }}>
                {tr('عدد الطلبات', 'ژمارەی داواکاری', 'Total Orders')}
              </div>
            </div>
          </div>

          {/* Chart Card */}
          <div
            className="mp-ex3d-chart-card"
            style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
          >
            <div className="mp-ex3d-chart-top">
              <div>
                <strong style={{ color: shellInk }}>
                  {statsMetric === 'orders'
                    ? tr('حركة الطلبات', 'جوڵەی داواکاری', 'Orders Trend')
                    : tr('نمو المبيعات', 'گەشەی فرۆش', 'Revenue Trend')}
                </strong>
                <span style={{ color: shellMuted }}>
                  {tr('زيارات المنيو:', 'سەردانی مینیۆ:', 'Visits:')} {kpisByPeriod.visits}
                </span>
              </div>
              <div
                className="mp-ex3d-range-pills"
                style={{ background: shellSoftBg, borderColor: shellBorder }}
              >
                <button
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setStatsMetric('orders');
                  }}
                  style={{
                    background: statsMetric === 'orders' ? shellBrand : 'transparent',
                    color: statsMetric === 'orders' ? '#FFFFFF' : shellMuted,
                  }}
                >
                  {tr('الطلبات', 'داواکاری', 'Orders')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setStatsMetric('sales');
                  }}
                  style={{
                    background: statsMetric === 'sales' ? shellBrand : 'transparent',
                    color: statsMetric === 'sales' ? '#FFFFFF' : shellMuted,
                  }}
                >
                  {tr('المبيعات', 'فرۆش', 'Sales')}
                </button>
              </div>
            </div>

            <div className="mp-ex3d-chart-bars">
              {bars.map((b, i) => (
                <div key={i} className="mp-ex3d-chart-col">
                  <div className="mp-ex3d-chart-bar-wrap">
                    <motion.span
                      className="mp-ex3d-chart-bar"
                      initial={prefersReducedMotion ? false : { scaleY: 0.15, opacity: 0.4 }}
                      animate={{ scaleY: 1, opacity: i === bars.length - 1 ? 1 : 0.6 }}
                      transition={{
                        duration: 0.4,
                        delay: prefersReducedMotion ? 0 : i * 0.035,
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      style={{
                        height: `${b.v}%`,
                        transformOrigin: 'bottom',
                        background: i === bars.length - 1 ? shellBrandInk : shellMuted,
                      }}
                    />
                  </div>
                  <span className="mp-ex3d-chart-day" style={{ color: shellMuted }}>
                    {b.d}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Top Selling Item Row */}
          <div
            className="mp-ex3d-top-dish-card"
            style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
          >
            <img
              src="/uploads/cap-burger/asset_5.png"
              alt={tr('سلطان النار', 'سوڵتانی ئاگر', 'Fire Sultan')}
              className="mp-ex3d-real-thumb"
              loading="lazy"
              referrerPolicy="no-referrer"
            />
            <div className="mp-ex3d-real-row-text">
              <strong style={{ color: shellInk }}>
                {tr('الأكثر طلباً: سلطان النار', 'پڕفرۆشترین: سوڵتانی ئاگر', 'Top Dish: Fire Sultan')}
              </strong>
              <small style={{ color: shellMuted }}>
                {tr('متوسط الفاتورة', 'تێکڕای وەسڵ', 'Avg. Ticket')}: {kpisByPeriod.avg} {currencyLabel}
              </small>
            </div>
            <span className="mp-ex3d-kpi-delta tabular-nums">38×</span>
          </div>
        </div>
      );
    }

    // 4. REAL ORDERS PAGE (الطلبات)
    if (activeTab.id === 'orders') {
      return (
        <div className="mp-ex3d-dash-page">
          <div className="mp-ex3d-filter-strip">
            {(
              [
                { id: 'all', label: tr(`الكل (${orders.length})`, `هەموو (${orders.length})`, `All (${orders.length})`) },
                { id: 'new', label: tr('جديد', 'نوێ', 'New') },
                { id: 'preparing', label: tr('تجهيز', 'ئامادەکردن', 'Prep') },
                { id: 'ready', label: tr('جاهز', 'ئامادە', 'Ready') },
              ] as const
            ).map((f) => {
              const active = orderFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setOrderFilter(f.id);
                  }}
                  style={{
                    background: active ? shellBrand : shellCardBg,
                    borderColor: active ? shellBrand : shellBorder,
                    color: active ? '#FFFFFF' : shellMuted,
                  }}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          <div className="mp-ex3d-dash-list">
            {visibleOrders.map((order) => {
              const sColor = stageColor(order.stage);
              const km = kindMeta(order.kind);
              const TypeIcon = km.Icon;
              return (
                <div
                  key={order.id}
                  className="mp-ex3d-real-order"
                  style={{
                    background: shellCardBg,
                    borderColor: shellBorder,
                    boxShadow: shellCardShadow,
                  }}
                >
                  <div className="mp-ex3d-real-order-top">
                    <div className="mp-ex3d-real-order-meta">
                      <span
                        className="mp-ex3d-real-order-num tabular-nums"
                        style={{ color: shellInk }}
                      >
                        {order.id}
                      </span>
                      <span
                        className="mp-ex3d-type-chip"
                        style={{ background: shellSoftBg, color: shellInk }}
                      >
                        <TypeIcon size={10} style={{ color: shellBrandInk }} />
                        <span>{km.label}</span>
                      </span>
                    </div>
                    <span
                      className="mp-ex3d-real-order-price tabular-nums"
                      style={{ color: shellInk }}
                    >
                      {order.total} {currencyLabel}
                    </span>
                  </div>

                  <div className="mp-ex3d-real-order-customer">
                    <div>
                      <strong style={{ color: shellInk }}>{order.customer[lang]}</strong>
                      <div className="mp-ex3d-order-items-txt" style={{ color: shellMuted }}>
                        {order.itemsSummary[lang]}
                      </div>
                    </div>
                    <span style={{ color: shellMuted, fontSize: '9.5px', whiteSpace: 'nowrap' }}>
                      {order.time[lang]}
                    </span>
                  </div>

                  <div className="mp-ex3d-real-order-actions">
                    <button
                      type="button"
                      onClick={() => cycleOrderStage(order.id)}
                      className="mp-ex3d-status-pill-btn"
                      style={{
                        background: `${sColor}1C`,
                        color: sColor,
                        borderColor: `${sColor}44`,
                      }}
                    >
                      {stageLabel(order.stage)}
                    </button>

                    <span className="mp-ex3d-order-ico-wa" title="WhatsApp">
                      <MessageCircle size={12} />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // 5. REAL APPEARANCE PAGE (المظهر)
    if (activeTab.id === 'appearance') {
      const previewBg = previewDarkMode ? '#0F1419' : '#FFFFFF';
      const previewCard = previewDarkMode ? '#18212A' : '#F8FAFC';
      const previewInk = previewDarkMode ? '#F8FAFC' : '#0F172A';

      return (
        <div className="mp-ex3d-dash-page">
          <div className="mp-ex3d-appear-controls">
            <div
              className="mp-ex3d-mode-switch"
              style={{ background: shellCardBg, borderColor: shellBorder }}
            >
              <button
                type="button"
                onClick={() => {
                  noteInteraction();
                  setPreviewDarkMode(false);
                }}
                style={{
                  background: !previewDarkMode ? shellBrand : 'transparent',
                  color: !previewDarkMode ? '#FFFFFF' : shellMuted,
                }}
              >
                <Sun size={11} />
                <span>{tr('فاتح', 'ڕووناک', 'Light')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  noteInteraction();
                  setPreviewDarkMode(true);
                }}
                style={{
                  background: previewDarkMode ? shellBrand : 'transparent',
                  color: previewDarkMode ? '#FFFFFF' : shellMuted,
                }}
              >
                <Moon size={11} />
                <span>{tr('داكن', 'تاریک', 'Dark')}</span>
              </button>
            </div>

            <div
              className="mp-ex3d-layout-switch"
              style={{ background: shellCardBg, borderColor: shellBorder }}
            >
              <button
                type="button"
                aria-label={tr('عرض شبكة', 'تۆڕ', 'Grid')}
                onClick={() => {
                  noteInteraction();
                  setPreviewLayout('grid');
                }}
                style={{
                  background: previewLayout === 'grid' ? shellBrand : 'transparent',
                  color: previewLayout === 'grid' ? '#FFFFFF' : shellMuted,
                }}
              >
                <LayoutGrid size={12} />
              </button>
              <button
                type="button"
                aria-label={tr('عرض قائمة', 'لیست', 'List')}
                onClick={() => {
                  noteInteraction();
                  setPreviewLayout('list');
                }}
                style={{
                  background: previewLayout === 'list' ? shellBrand : 'transparent',
                  color: previewLayout === 'list' ? '#FFFFFF' : shellMuted,
                }}
              >
                <List size={12} />
              </button>
            </div>
          </div>

          <div className="mp-ex3d-swatches">
            {THEME_SWATCHES.map((sw, i) => {
              const selected = i === previewSwatchIdx;
              return (
                <button
                  key={sw.id}
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    setPreviewSwatchIdx(i);
                  }}
                  className="mp-ex3d-swatch-btn"
                  style={{
                    borderColor: selected ? sw.color : shellBorder,
                    background: shellCardBg,
                    color: shellInk,
                    boxShadow: shellCardShadow,
                  }}
                >
                  <span className="mp-ex3d-swatch-dot" style={{ background: sw.color }} />
                  <span>{sw.label[lang]}</span>
                </button>
              );
            })}
          </div>

          <div
            className="mp-ex3d-estore-frame"
            style={{
              background: previewBg,
              borderColor: previewDarkMode ? 'rgba(255,255,255,0.1)' : shellBorder,
              boxShadow: shellCardShadow,
            }}
          >
            <div className="mp-ex3d-estore-cover" style={{ background: activeSwatch.color }}>
              <div className="mp-ex3d-estore-brand">
                <img
                  src="/uploads/cap-burger/logo.jpg"
                  alt="Cap Burger"
                  className="mp-ex3d-estore-avatar-img"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                />
                <div>
                  <strong>{tr('كاب برغر', 'کاپ بەرگر', 'Cap Burger')}</strong>
                  <small>{tr('مفتوح · توصيل 25 د', 'کراوەیە · ٢٥ خولەک', 'Open · 25m delivery')}</small>
                </div>
              </div>
            </div>

            <div
              className={`mp-ex3d-theme-items ${
                previewLayout === 'grid' ? 'is-grid' : 'is-list'
              }`}
            >
              {[
                { n: tr('سلطان النار', 'سوڵتانی ئاگر', 'Fire Sultan'), p: '8,000' },
                { n: tr('ملك الجبنة', 'پاشای پەنیر', 'Cheese King'), p: '11,000' },
              ].map((item, idx) => (
                <div
                  key={idx}
                  className="mp-ex3d-theme-item"
                  style={{
                    background: previewCard,
                    borderColor: previewDarkMode
                      ? 'rgba(255,255,255,0.08)'
                      : 'rgba(15,23,42,0.07)',
                  }}
                >
                  <span className="mp-ex3d-theme-item-name" style={{ color: previewInk }}>
                    {item.n}
                  </span>
                  <div className="mp-ex3d-theme-item-row">
                    <span
                      className="mp-ex3d-theme-item-price tabular-nums"
                      style={{ color: activeSwatch.color }}
                    >
                      {item.p} {currencyLabel}
                    </span>
                    <span className="mp-ex3d-theme-add" style={{ background: activeSwatch.color }}>
                      +
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }

    // 6. REAL QR & SETTINGS PAGE (كود QR والإعدادات)
    return (
      <div className="mp-ex3d-dash-page">
        <div
          className="mp-ex3d-qr-card"
          style={{
            background: shellCardBg,
            borderColor: shellBorder,
            boxShadow: shellCardShadow,
          }}
        >
          <div className="mp-ex3d-qr-grid" aria-hidden="true">
            {QR_MATRIX.map((cell, idx) => (
              <span
                key={idx}
                style={{
                  background: cell ? '#0F172A' : 'transparent',
                }}
              />
            ))}
          </div>
          <div className="mp-ex3d-qr-meta">
            <strong style={{ color: shellInk }}>menuplus.io/cap</strong>
            <button
              type="button"
              onClick={handleCopyQrLink}
              className="mp-ex3d-copy-btn"
              style={{
                background: qrCopied ? '#059669' : shellBrand,
                color: '#FFFFFF',
              }}
            >
              {qrCopied ? <Check size={12} /> : <Copy size={12} />}
              <span>
                {qrCopied
                  ? tr('تم النسخ بنجاح', 'کۆپی کرا', 'Copied!')
                  : tr('نسخ رابط المنيو', 'کۆپیکردنی لینک', 'Copy Menu Link')}
              </span>
            </button>
          </div>
        </div>

        {/* Real Quick Settings Rows */}
        <div
          className="mp-ex3d-real-row"
          style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
        >
          <div className="mp-ex3d-real-row-text">
            <strong style={{ color: shellInk }}>
              {tr('حالة استقبال الطلبات', 'دۆخی وەرگرتنی داواکاری', 'Accepting Orders')}
            </strong>
            <small style={{ color: shellMuted }}>
              {storeOpen ? tr('مفتوح الآن', 'کراوەیە', 'Open now') : tr('مغلق مؤقتاً', 'داخراوە', 'Paused')}
            </small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={storeOpen}
            aria-label={tr('حالة استقبال الطلبات', 'دۆخی وەرگرتنی داواکاری', 'Accepting Orders')}
            onClick={() => {
              noteInteraction();
              setStoreOpen((v) => !v);
            }}
            className="mp-ex3d-toggle"
            style={{
              background: storeOpen
                ? '#059669'
                : isDarkSection
                ? 'rgba(255,255,255,0.16)'
                : 'rgba(15,23,42,0.16)',
            }}
          >
            <motion.span
              className="mp-ex3d-toggle-thumb"
              animate={{ x: storeOpen ? (isRtl ? -14 : 14) : 0 }}
              transition={prefersReducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 460, damping: 32 }}
            />
          </button>
        </div>

        <div
          className="mp-ex3d-real-row"
          style={{ background: shellCardBg, borderColor: shellBorder, boxShadow: shellCardShadow }}
        >
          <div className="mp-ex3d-real-row-text">
            <strong style={{ color: shellInk }}>
              {tr('استلام الطلبات عبر واتساب', 'داواکاری لە ڕێگەی واتسئاپ', 'WhatsApp Orders')}
            </strong>
            <small style={{ color: shellMuted }}>
              {tr('تحويل فوري لرسالة الطلب', 'ناردنی ڕاستەوخۆ', 'Instant WhatsApp checkout')}
            </small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={waChannelOn}
            aria-label={tr('واتساب', 'واتسئاپ', 'WhatsApp')}
            onClick={() => {
              noteInteraction();
              setWaChannelOn((v) => !v);
            }}
            className="mp-ex3d-toggle"
            style={{
              background: waChannelOn
                ? '#059669'
                : isDarkSection
                ? 'rgba(255,255,255,0.16)'
                : 'rgba(15,23,42,0.16)',
            }}
          >
            <motion.span
              className="mp-ex3d-toggle-thumb"
              animate={{ x: waChannelOn ? (isRtl ? -14 : 14) : 0 }}
              transition={prefersReducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 460, damping: 32 }}
            />
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      className="s mp-ex3d-section"
      id="explore"
      aria-labelledby="explore-section-heading"
    >
      <div className="w">
        {/* Clean Section Title */}
        <div className="mp-ex3d-head">
          <h2 id="explore-section-heading" className="mp-ex3d-title">
            <Ml7Text
              text={tr(
                'استكشف لوحة التحكم',
                'پەڕەی کۆنترۆڵ ببینە',
                'Explore the Dashboard'
              )}
              mode="inView"
              delay={0.05}
              stagger={0.08}
              isRtl={isRtl}
            />
          </h2>
        </div>

        {/* 3D Interactive Minimal Matte Black Smartphone Stage (Swipe Left/Right to Flip Views) */}
        <div
          ref={stageRef}
          className="mp-ex3d-stage"
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') setIsStagePaused(true);
          }}
          onMouseMove={handleStageMouseMove}
          onMouseLeave={handleStageMouseLeave}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishSwipe(e.clientX, e.clientY)}
          onPointerCancel={(e) => finishSwipe(e.clientX, e.clientY)}
          onClickCapture={handleClickCapture}
        >
          <div className="mp-ex3d-aura" aria-hidden="true" />

          <motion.div
            className="mp-ex3d-float"
            animate={prefersReducedMotion ? undefined : { y: [0, -6, 0] }}
            transition={
              prefersReducedMotion
                ? undefined
                : { duration: 5.5, repeat: Infinity, ease: 'easeInOut' }
            }
          >
            <motion.div
              className="mp-ex3d-phone"
              style={
                prefersReducedMotion
                  ? undefined
                  : {
                      rotateX: smoothTiltX,
                      rotateY: combinedRotateY,
                      transformStyle: 'preserve-3d',
                    }
              }
            >
              {/* Solid 3D Sculpted Titanium Midframe Spine Stack (fills curved corners seamlessly) */}
              {[-9.5, -8, -6.5, -5, -3.5, -2, -0.5, 0.5, 2, 3.5, 5, 6.5, 8, 9.5].map((z, idx) => (
                <span
                  key={z}
                  className={`mp-ex3d-spine${idx === 0 || idx === 13 ? ' is-chamfer' : idx === 6 || idx === 7 ? ' is-core' : ''}`}
                  style={{ transform: `translateZ(${z}px)` }}
                  aria-hidden="true"
                />
              ))}

              {/* True Perpendicular 3D Side Rails & Physical Hardware Buttons */}
              <div className="mp-ex3d-rail mp-ex3d-rail-left" aria-hidden="true">
                <span className="mp-ex3d-antenna mp-ex3d-antenna-top" />
                <span className="mp-ex3d-btn mp-ex3d-btn-action" />
                <span className="mp-ex3d-btn mp-ex3d-btn-vol-up" />
                <span className="mp-ex3d-btn mp-ex3d-btn-vol-down" />
                <span className="mp-ex3d-antenna mp-ex3d-antenna-bottom" />
              </div>

              <div className="mp-ex3d-rail mp-ex3d-rail-right" aria-hidden="true">
                <span className="mp-ex3d-antenna mp-ex3d-antenna-top" />
                <span className="mp-ex3d-btn mp-ex3d-btn-power" />
                <span className="mp-ex3d-btn mp-ex3d-btn-camera" />
                <span className="mp-ex3d-antenna mp-ex3d-antenna-bottom" />
              </div>

              <div className="mp-ex3d-rail mp-ex3d-rail-top" aria-hidden="true">
                <span className="mp-ex3d-antenna-h" />
              </div>

              <div className="mp-ex3d-rail mp-ex3d-rail-bottom" aria-hidden="true">
                <span className="mp-ex3d-speaker-grille" />
                <span className="mp-ex3d-usbc-port" />
                <span className="mp-ex3d-speaker-grille" />
              </div>

              {/* FRONT FACE: Real iPhone 18 Pro Burgundy Bezel + Live Dashboard UI */}
              <div className="mp-ex3d-face mp-ex3d-front">
                <div className="mp-ex3d-front-backing" aria-hidden="true" />
                <div
                  className="mp-ex3d-screen"
                  style={{
                    backgroundColor: shellBg,
                  }}
                >
                  {/* Clean Status Bar Flanking Real Dynamic Island */}
                  <div className="mp-ex3d-statusbar" style={{ color: shellInk }}>
                    <span className="tabular-nums mp-ex3d-time">9:41</span>
                    <div className="mp-ex3d-status-icons" aria-hidden="true">
                      <Wifi size={11} />
                      <span className="mp-ex3d-battery">
                        <span style={{ background: shellInk }} />
                      </span>
                    </div>
                  </div>

                  {/* Authentic Menu Plus Mobile Dashboard Topbar */}
                  <div
                    className="mp-ex3d-dash-topbar"
                    dir={isRtl ? 'rtl' : 'ltr'}
                    style={{
                      background: isDarkSection
                        ? 'rgba(11, 18, 23, 0.88)'
                        : 'rgba(255, 255, 255, 0.9)',
                      borderBottomColor: shellBorder,
                    }}
                  >
                    <div className="mp-ex3d-topbar-start">
                      <button
                        type="button"
                        onClick={() => {
                          noteInteraction();
                          setPhoneDrawerOpen((o) => !o);
                        }}
                        aria-label={tr('قائمة لوحة التحكم', 'لیستی کۆنترۆڵ', 'Dashboard menu')}
                        className="mp-ex3d-hamburger"
                        style={{
                          background: shellCardBg,
                          borderColor: shellBorder,
                          color: shellInk,
                        }}
                      >
                        <span />
                        <span />
                        <span />
                      </button>
                      <span className="mp-ex3d-topbar-title" style={{ color: shellInk }}>
                        {activeTab.topTitle[lang]}
                      </span>
                    </div>

                    <div className="mp-ex3d-topbar-end">
                      <button
                        type="button"
                        onClick={() => {
                          noteInteraction();
                          selectScreen(5);
                        }}
                        aria-label={tr('مشاركة المنيو', 'هاوبەشکردنی مینیۆ', 'Share menu')}
                        className="mp-ex3d-topbar-ico"
                        style={{
                          background: shellCardBg,
                          borderColor: shellBorder,
                          color: shellInk,
                        }}
                      >
                        <Share2 size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          noteInteraction();
                          selectScreen(4);
                        }}
                        className="mp-ex3d-topbar-eye"
                        style={{ background: shellBrand }}
                      >
                        <Eye size={12} />
                        <span>{tr('معاينة', 'پێشبینین', 'View')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Authentic Slide-Over Navigation Drawer Inside Phone */}
                  <AnimatePresence>
                    {phoneDrawerOpen && (
                      <motion.div
                        className="mp-ex3d-drawer-overlay"
                        dir={isRtl ? 'rtl' : 'ltr'}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.16 }}
                        onClick={() => setPhoneDrawerOpen(false)}
                      >
                        <motion.div
                          className="mp-ex3d-drawer-panel"
                          initial={{ x: isRtl ? '100%' : '-100%' }}
                          animate={{ x: 0 }}
                          exit={{ x: isRtl ? '100%' : '-100%' }}
                          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            background: isDarkSection ? '#131C24' : '#FFFFFF',
                            borderInlineEndColor: shellBorder,
                          }}
                        >
                          <div
                            className="mp-ex3d-drawer-head"
                            style={{ borderBottomColor: shellBorder }}
                          >
                            <strong style={{ color: shellBrandInk }}>Menu+</strong>
                            <button
                              type="button"
                              onClick={() => setPhoneDrawerOpen(false)}
                              aria-label={tr('إغلاق', 'داخستن', 'Close')}
                              style={{ color: shellMuted }}
                            >
                              <X size={14} />
                            </button>
                          </div>

                          <div
                            className="mp-ex3d-drawer-store"
                            style={{ background: shellSoftBg, borderColor: shellBorder }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '6px',
                                color: shellInk,
                              }}
                            >
                              <Store size={12} style={{ color: shellBrandInk }} />
                              <strong>{tr('كاب برغر', 'کاپ بەرگر', 'Cap Burger')}</strong>
                            </div>
                            <span style={{ color: shellBrandInk }}>
                              {tr('الباقة الاحترافية', 'پاکێجی پڕۆفیشناڵ', 'Pro Plan')}
                            </span>
                          </div>

                          <div className="mp-ex3d-drawer-nav">
                            {SCREEN_TABS.map((tab, i) => {
                              const active = i === activeIndex;
                              const NavIco = tab.icon;
                              return (
                                <button
                                  key={tab.id}
                                  type="button"
                                  onClick={() => selectScreen(i)}
                                  className={`mp-ex3d-drawer-link${active ? ' is-on' : ''}`}
                                  style={{
                                    background: active ? `${shellBrand}1A` : 'transparent',
                                    color: active ? shellBrandInk : shellInk,
                                  }}
                                >
                                  <NavIco size={13} />
                                  <span style={{ flex: 1 }}>{tab.topTitle[lang]}</span>
                                  {tab.id === 'orders' && newOrdersCount > 0 ? (
                                    <span
                                      className="mp-ex3d-tile-count tabular-nums"
                                      style={{ background: shellBrand }}
                                    >
                                      {newOrdersCount}
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                            <div className="mp-ex3d-drawer-static" style={{ color: shellMuted }}>
                              <Home size={13} />
                              <span>{tr('الصفحة الرئيسية', 'سەرەکی', 'Home')}</span>
                            </div>
                            <div className="mp-ex3d-drawer-static" style={{ color: shellMuted }}>
                              <GitBranch size={13} />
                              <span>{tr('عدة أفرع', 'چەندین لق', 'Branches')}</span>
                            </div>
                            <div className="mp-ex3d-drawer-static" style={{ color: shellMuted }}>
                              <Settings size={13} />
                              <span>{tr('الإعدادات', 'ڕێکخستنەکان', 'Settings')}</span>
                            </div>
                          </div>
                        </motion.div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Animated Active Real Dashboard Screen */}
                  <div className="mp-ex3d-viewport" dir={isRtl ? 'rtl' : 'ltr'}>
                    <AnimatePresence mode="wait" custom={direction} initial={false}>
                      <motion.div
                        key={activeTab.id}
                        custom={direction}
                        variants={screenVariants}
                        initial="enter"
                        animate="center"
                        exit="exit"
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.08 }
                            : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }
                        }
                        className="mp-ex3d-screen-pane"
                      >
                        {renderDashboardScreen()}
                      </motion.div>
                    </AnimatePresence>
                  </div>

                  {/* Labeled Screen Switcher Dock inside Phone */}
                  <div
                    className="mp-ex3d-dock mp-ex3d-dock-6"
                    style={{
                      background: isDarkSection
                        ? 'rgba(11, 18, 23, 0.96)'
                        : 'rgba(255, 255, 255, 0.96)',
                      borderTopColor: shellBorder,
                    }}
                  >
                    {SCREEN_TABS.map((tab, idx) => {
                      const active = idx === activeIndex;
                      const Icon = tab.icon;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            noteInteraction();
                            selectScreen(idx);
                          }}
                          aria-label={tab.label[lang]}
                          aria-current={active ? 'page' : undefined}
                          className={`mp-ex3d-dock-btn${active ? ' is-active' : ''}`}
                          style={{
                            color: active ? shellBrandInk : shellMuted,
                            background: active ? `${shellBrand}14` : 'transparent',
                          }}
                        >
                          <span className="mp-ex3d-dock-ico-wrap">
                            <Icon size={13} strokeWidth={active ? 2.3 : 1.8} />
                            {tab.id === 'orders' && newOrdersCount > 0 && (
                              <span
                                className="mp-ex3d-dock-dot"
                                style={{ background: shellBrandInk }}
                                aria-hidden="true"
                              />
                            )}
                          </span>
                          <span className="mp-ex3d-dock-lbl">{tab.dockLabel[lang]}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Home Indicator */}
                  <div
                    className="mp-ex3d-home-bar"
                    style={{
                      background: isDarkSection
                        ? 'rgba(11, 18, 23, 0.96)'
                        : 'rgba(255, 255, 255, 0.96)',
                    }}
                    aria-hidden="true"
                  >
                    <span
                      style={{
                        background: isDarkSection
                          ? 'rgba(248, 250, 252, 0.28)'
                          : 'rgba(15, 23, 42, 0.22)',
                      }}
                    />
                  </div>
                </div>

                {/* Real iPhone 18 Pro Front Bezel & Dynamic Island Overlay (transparent screen cutout) */}
                <img
                  src="/assets/aistudio/iphone_18_pro_front_bezel.webp"
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="mp-ex3d-front-frame"
                />
              </div>

              {/* BACK FACE: Integrated Burgundy Unibody Backplate with Dynamic 3D Sheen */}
              <div className="mp-ex3d-face mp-ex3d-back" aria-hidden="true">
                <div className="mp-ex3d-back-body" />
                <img
                  src="/assets/aistudio/Layer_2_ed4beeee.png"
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="mp-ex3d-back-frame"
                />
                <div className="mp-ex3d-back-sheen-clip">
                  <motion.div
                    className="mp-ex3d-back-sheen"
                    style={
                      prefersReducedMotion
                        ? undefined
                        : {
                            x: backSheenX,
                            opacity: backSheenOpacity,
                          }
                    }
                  />
                </div>
                <div className="mp-ex3d-back-rim" />
              </div>
            </motion.div>
          </motion.div>

          {/* Ground Contact Shadow (kept outside preserve-3d so 3D depth never flattens) */}
          <motion.div
            className="mp-ex3d-ground-shadow"
            aria-hidden="true"
            style={
              prefersReducedMotion
                ? undefined
                : {
                    scaleX: shadowScaleX,
                    opacity: shadowOpacity,
                  }
            }
          />
        </div>

        {/* Clean Page Indicator Dots Under Phone */}
        <div className="mp-ex3d-controls">
          <div
            className="mp-ex3d-step-dots"
            role="group"
            aria-label={tr('مؤشر الصفحات', 'ئاماژەدەری پەڕەکان', 'Page indicator')}
          >
            {SCREEN_TABS.map((tab, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    noteInteraction();
                    selectScreen(idx);
                  }}
                  aria-label={tab.label[lang]}
                  title={tab.label[lang]}
                  className={`mp-ex3d-step-dot${active ? ' is-active' : ''}`}
                />
              );
            })}
            <span className="mp-ex3d-step-counter tabular-nums">
              {activeIndex + 1}/{SCREEN_TABS.length}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
});
