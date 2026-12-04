/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const CSRF_COOKIE_NAME = 'mp_csrf';
export const CSRF_HEADER_NAME = 'X-CSRF-Token';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let interceptorInstalled = false;
let inFlightCsrfFetch: Promise<string> | null = null;

let cachedCsrfToken = '';

export function getCsrfTokenFromCookie(): string {
  if (typeof document === 'undefined') return cachedCsrfToken;
  try {
    const raw = document.cookie || '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      if (k !== CSRF_COOKIE_NAME) continue;
      const v = part.slice(idx + 1).trim();
      try {
        const decoded = decodeURIComponent(v);
        if (decoded) cachedCsrfToken = decoded;
        return decoded;
      } catch {
        if (v) cachedCsrfToken = v;
        return v;
      }
    }
  } catch {
    // ignore cookie parse error
  }
  return cachedCsrfToken;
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
      .then(async (res) => {
        const fromCookie = getCsrfTokenFromCookie();
        if (fromCookie) return fromCookie;
        try {
          const data = (await res.json()) as { csrfToken?: string } | null;
          const tok = String(data?.csrfToken || '').trim();
          if (tok) cachedCsrfToken = tok;
          return tok;
        } catch {
          return '';
        }
      })
      .catch(() => getCsrfTokenFromCookie())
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

  const wrappedFetch: typeof window.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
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

  try {
    const desc =
      Object.getOwnPropertyDescriptor(window, 'fetch') ||
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window), 'fetch');
    if (!desc || desc.configurable) {
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        enumerable: desc ? Boolean(desc.enumerable) : true,
        writable: true,
        value: wrappedFetch,
      });
    } else if (desc.writable && !desc.get) {
      window.fetch = wrappedFetch;
    }
  } catch {
    // Environment prevents patching window.fetch; explicit header helpers remain active
  }
}
