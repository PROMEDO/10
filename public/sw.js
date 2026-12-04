/* @license SPDX-License-Identifier: Apache-2.0 */
const CACHE_NAME = 'menuplus-shell-v9';
const SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/assets/aistudio/icon_f95f5a07.png',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
];

const dashboardClientState = new Map();

function isDashboardClientUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname.startsWith('/dashboard') || parsed.pathname.startsWith('/dash');
  } catch {
    return false;
  }
}

function extractRidFromClientUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return String(
      parsed.searchParams.get('branchId') || parsed.searchParams.get('rid') || ''
    ).trim();
  } catch {
    return '';
  }
}

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || typeof data !== 'object') return;
  const clientId = event.source && event.source.id ? String(event.source.id) : '';
  if (!clientId) return;

  if (data.type === 'MENUPLUS_DASHBOARD_ACTIVE_BRANCH') {
    const activeRid = String(data.rid || '').trim();
    if (activeRid) {
      dashboardClientState.set(clientId, {
        rid: activeRid,
        visible: data.visible !== false,
        updatedAt: Date.now(),
      });
    }
  } else if (data.type === 'MENUPLUS_DASHBOARD_CLOSED') {
    dashboardClientState.delete(clientId);
  }
});

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.mode === 'navigate') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/@')) return;

  // Never serve stale cached HTML or hashed CSS/JS from SW:
  // only serve cached static icons/manifest when cached in SHELL_ASSETS.
  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {
    title: '🔔 طلب جديد',
    body: 'وصلك طلب جديد في لوحة التحكم',
    url: '/dashboard/orders',
    tag: 'menuplus-new-order',
    rid: '',
    orderId: '',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = { ...data, ...parsed };
      }
    } catch {
      const text = event.data.text();
      if (text) {
        data.body = text;
      }
    }
  }

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      const liveIds = new Set(clientsList.map((c) => c.id));
      for (const id of dashboardClientState.keys()) {
        if (!liveIds.has(id)) {
          dashboardClientState.delete(id);
        }
      }

      const targetRid = String(data.rid || '').trim();
      const visibleDashboardClients = clientsList.filter((c) => {
        if (!dashboardClientState.has(c.id) && !isDashboardClientUrl(c.url)) return false;
        const st = dashboardClientState.get(c.id);
        return Boolean(st && st.visible === true);
      });

      if (visibleDashboardClients.length > 0 && targetRid) {
        let hasMatchingBranchClient = false;
        let hasUnknownBranchClient = false;

        for (const client of visibleDashboardClients) {
          const state = dashboardClientState.get(client.id);
          const clientRid = (state && state.rid) || extractRidFromClientUrl(client.url);
          if (!clientRid) {
            hasUnknownBranchClient = true;
          } else if (clientRid === targetRid) {
            hasMatchingBranchClient = true;
          }
        }

        // Only suppress when a VISIBLE dashboard window is actively open in a different branch.
        // When the PWA/browser is minimized or screen is locked, always show the mobile notification.
        if (!hasMatchingBranchClient && !hasUnknownBranchClient) {
          return;
        }
      }

      const notifTag = data.tag || 'menuplus-new-order';
      const existingNotifs = notifTag.startsWith('menuplus-order-')
        ? await self.registration.getNotifications({ tag: notifTag }).catch(() => [])
        : [];

      if (!existingNotifs || existingNotifs.length === 0) {
        await self.registration.showNotification(data.title, {
          body: data.body,
          tag: notifTag,
          renotify: true,
          requireInteraction: true,
          vibrate: [220, 100, 220],
          dir: 'rtl',
          lang: 'ar',
          data: {
            url: data.url || '/dashboard/orders',
            rid: targetRid,
            orderId: data.orderId || '',
          },
        });
      }

      for (const client of clientsList) {
        const state = dashboardClientState.get(client.id);
        const clientRid = (state && state.rid) || extractRidFromClientUrl(client.url);
        if (targetRid && clientRid && clientRid !== targetRid) continue;
        client.postMessage({
          type: 'MENUPLUS_NEW_ORDER_PUSH',
          rid: targetRid,
          orderId: data.orderId || '',
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = (event.notification && event.notification.data) || {};
  const targetUrl = notifData.url || '/dashboard/orders';
  const targetRid = String(notifData.rid || '').trim();

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      const preferredClient =
        (targetRid &&
          clientsList.find((c) => {
            const st = dashboardClientState.get(c.id);
            const cRid = (st && st.rid) || extractRidFromClientUrl(c.url);
            return cRid === targetRid;
          })) ||
        clientsList.find((c) => dashboardClientState.has(c.id) || isDashboardClientUrl(c.url)) ||
        clientsList[0];

      if (preferredClient && 'focus' in preferredClient) {
        await preferredClient.focus();
        try {
          preferredClient.postMessage({
            type: 'MENUPLUS_NAVIGATE_ORDERS',
            url: targetUrl,
            rid: targetRid,
          });
        } catch {
          // ignore postMessage errors
        }
        return;
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
