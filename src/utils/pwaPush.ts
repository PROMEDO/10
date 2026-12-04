/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import { getAuthHeaders } from './storage';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export type PushPermissionState = NotificationPermission | 'unsupported';

export function getDashboardNotificationPermission(): PushPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function isWebPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export async function requestDashboardNotificationPermission(): Promise<PushPermissionState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return Notification.permission;
  }
}

export interface OrderOsNotificationPayload {
  orderId: string;
  rid: string;
  title: string;
  body: string;
  url?: string;
}

export async function showOrderOsNotification(payload: OrderOsNotificationPayload): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const cleanOrderId = String(payload.orderId || '').trim();
  const tag = cleanOrderId ? `menuplus-order-${cleanOrderId}` : `menuplus-new-order-${Date.now()}`;
  const targetUrl = payload.url || '/dashboard/orders';

  const cleanRid = String(payload.rid || '').trim();
  const isStandalonePwa =
    typeof window !== 'undefined' &&
    ((typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches)) ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const menuIconUrl =
    !isStandalonePwa && cleanRid
      ? `/api/pwa/dashboard-icon?rid=${encodeURIComponent(cleanRid)}`
      : undefined;

  const swOptions = {
    body: payload.body,
    ...(menuIconUrl ? { icon: menuIconUrl } : {}),
    tag,
    renotify: false,
    requireInteraction: true,
    vibrate: [220, 100, 220],
    dir: 'rtl' as const,
    lang: 'ar',
    data: {
      url: targetUrl,
      rid: payload.rid,
      orderId: cleanOrderId,
    },
  } as NotificationOptions;

  try {
    if ('serviceWorker' in navigator) {
      let reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
      if (!reg) {
        reg = await Promise.race<ServiceWorkerRegistration | undefined>([
          navigator.serviceWorker.ready,
          new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), 1500)),
        ]);
      }
      if (reg && typeof reg.showNotification === 'function') {
        if (cleanOrderId && typeof reg.getNotifications === 'function') {
          const existing = await reg.getNotifications({ tag }).catch(() => []);
          if (existing && existing.length > 0) {
            return true;
          }
        }
        await reg.showNotification(payload.title, swOptions);
        return true;
      }
    }
  } catch {
    // Fall back to window.Notification on desktop browsers without active SW
  }

  try {
    const notif = new Notification(payload.title, {
      body: payload.body,
      ...(menuIconUrl ? { icon: menuIconUrl } : {}),
      tag,
      dir: 'rtl',
      lang: 'ar',
      requireInteraction: true,
    });
    notif.onclick = () => {
      try {
        window.focus();
        window.dispatchEvent(
          new CustomEvent('menuplus_open_orders', {
            detail: { rid: payload.rid, url: targetUrl },
          })
        );
      } finally {
        notif.close();
      }
    };
    return true;
  } catch {
    return false;
  }
}

export async function syncDashboardPushSubscription(options?: {
  requestPermission?: boolean;
}): Promise<{
  ok: boolean;
  permission: PushPermissionState;
  subscribed: boolean;
}> {
  const currentPerm = getDashboardNotificationPermission();
  if (!isWebPushSupported()) {
    return { ok: false, permission: currentPerm, subscribed: false };
  }

  let permission = currentPerm;
  if (options?.requestPermission && permission === 'default') {
    permission = await requestDashboardNotificationPermission();
  }

  if (permission !== 'granted') {
    return { ok: false, permission, subscribed: false };
  }

  try {
    const reg = await Promise.race<ServiceWorkerRegistration | undefined>([
      navigator.serviceWorker.ready,
      new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), 4000)),
    ]);
    if (!reg || !reg.pushManager) {
      return { ok: false, permission, subscribed: false };
    }

    const keyRes = await fetch('/api/pwa/push-public-key', {
      credentials: 'include',
      headers: getAuthHeaders(),
      cache: 'no-store',
    });
    if (!keyRes.ok) {
      return { ok: false, permission, subscribed: false };
    }
    const keyData = (await keyRes.json()) as { publicKey?: string };
    const publicKey = String(keyData.publicKey || '').trim();
    if (!publicKey) {
      return { ok: false, permission, subscribed: false };
    }

    const expectedKeyBytes = urlBase64ToUint8Array(publicKey);
    let subscription = await reg.pushManager.getSubscription();
    if (subscription) {
      const existingKeyBuf = subscription.options?.applicationServerKey;
      if (existingKeyBuf) {
        const existingBytes = new Uint8Array(existingKeyBuf);
        const mismatch =
          existingBytes.length !== expectedKeyBytes.length ||
          existingBytes.some((b, idx) => b !== expectedKeyBytes[idx]);
        if (mismatch) {
          await subscription.unsubscribe().catch(() => false);
          subscription = null;
        }
      }
    }

    if (!subscription) {
      try {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKeyBytes as unknown as BufferSource,
        });
      } catch {
        const stale = await reg.pushManager.getSubscription().catch(() => null);
        if (stale) {
          await stale.unsubscribe().catch(() => false);
          subscription = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: expectedKeyBytes as unknown as BufferSource,
          });
        }
      }
    }

    if (!subscription) {
      return { ok: false, permission, subscribed: false };
    }

    const res = await fetch('/api/pwa/push-subscribe', {
      method: 'POST',
      credentials: 'include',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    });

    return { ok: res.ok, permission, subscribed: res.ok };
  } catch {
    return { ok: false, permission, subscribed: false };
  }
}
