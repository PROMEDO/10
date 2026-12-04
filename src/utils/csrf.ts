/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const CSRF_COOKIE_NAME = 'mp_csrf';
export const CSRF_HEADER_NAME = 'X-CSRF-Token';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let interceptorInstalled = false;
let inFlightCsrfFetch: Promise<string> | null = null;

export function getCsrfTokenFromCookie(): string {
  if (typeof document === 'undefined') return '';
  try {
    const raw = document.cookie || '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      if (k !== CSRF_COOKIE_NAME) continue;
      const v = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  } catch {
    // ignore cookie parse error
  }
  return '';
}

function isSameOriginApiTarget(input: RequestInfo | URL): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    if (!rawUrl) return false;
    if (rawUrl.startsWith('/api/')) return true;
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

async function ensureCsrfTokenReady(origFetch: typeof window.fetch): Promise<string> {
  const existing = getCsrfTokenFromCookie();
  if (existing) return existing;
  if (!inFlightCsrfFetch) {
    inFlightCsrfFetch = origFetch('/api/auth/csrf', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
    })
      .then(() => getCsrfTokenFromCookie())
      .catch(() => '')
      .finally(() => {
        inFlightCsrfFetch = null;
      });
  }
  return inFlightCsrfFetch;
}

export function installCsrfFetchInterceptor(): void {
  if (interceptorInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  interceptorInstalled = true;
  const origFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!isSameOriginApiTarget(input)) {
      return origFetch(input, init);
    }

    const reqMethod = String(
      init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET') || 'GET'
    ).toUpperCase();

    const nextInit: RequestInit = {
      ...init,
      credentials: init?.credentials ?? 'include',
    };

    if (MUTATING_METHODS.has(reqMethod)) {
      const headers = new Headers(
        init?.headers || (typeof input !== 'string' && !(input instanceof URL) ? input.headers : undefined)
      );
      let csrfToken = getCsrfTokenFromCookie();
      if (!csrfToken) {
        csrfToken = await ensureCsrfTokenReady(origFetch);
      }
      if (csrfToken && !headers.has(CSRF_HEADER_NAME)) {
        headers.set(CSRF_HEADER_NAME, csrfToken);
      }
      nextInit.headers = headers;
    }

    return origFetch(input, nextInit);
  };
}
