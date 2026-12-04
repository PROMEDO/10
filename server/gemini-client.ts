/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { GoogleGenAI } from '@google/genai';

export const GEMINI_API_KEY_SLOTS = [
  'GEMINI_API_KEYS1',
  'GEMINI_API_KEYS2',
  'GEMINI_API_KEYS3',
] as const;

export type GeminiApiKeySlot = (typeof GEMINI_API_KEY_SLOTS)[number];

export interface ResolvedGeminiKey {
  slot: GeminiApiKeySlot | 'GEMINI_API_KEY';
  apiKey: string;
}

export class GeminiMissingKeyError extends Error {
  constructor(
    message = 'Missing Gemini API key configuration. Set at least one key in GEMINI_API_KEYS1, GEMINI_API_KEYS2, or GEMINI_API_KEYS3.'
  ) {
    super(message);
    this.name = 'GeminiMissingKeyError';
  }
}

const PLACEHOLDER_KEY_VALUES = new Set([
  'MY_GEMINI_API_KEY',
  'MY_GEMINI_API_KEYS1',
  'MY_GEMINI_API_KEYS2',
  'MY_GEMINI_API_KEYS3',
]);

const RATE_LIMIT_COOLDOWN_MS = 60_000;
const INVALID_KEY_COOLDOWN_MS = 5 * 60_000;

const keyCooldownUntil = new Map<string, number>();
let rotationCursor = 0;

function parseKeySlotValues(raw: unknown): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/[\s,;]+/)
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .filter((clean) => clean.length > 0 && !PLACEHOLDER_KEY_VALUES.has(clean));
}

export function resolveGeminiApiKeyPool(): ResolvedGeminiKey[] {
  const pool: ResolvedGeminiKey[] = [];
  const seen = new Set<string>();

  for (const slot of GEMINI_API_KEY_SLOTS) {
    for (const apiKey of parseKeySlotValues(process.env[slot])) {
      if (seen.has(apiKey)) continue;
      seen.add(apiKey);
      pool.push({ slot, apiKey });
    }
  }

  // Safe silent fallback if runtime injects standard GEMINI_API_KEY when slots 1-3 are unset
  for (const apiKey of parseKeySlotValues(process.env.GEMINI_API_KEY)) {
    if (seen.has(apiKey)) continue;
    seen.add(apiKey);
    pool.push({ slot: 'GEMINI_API_KEY', apiKey });
  }

  return pool;
}

export function getGeminiKeyPoolStatus(): {
  configured: boolean;
  totalKeys: number;
  slots: Record<GeminiApiKeySlot, boolean>;
} {
  const slots = {
    GEMINI_API_KEYS1: parseKeySlotValues(process.env.GEMINI_API_KEYS1).length > 0,
    GEMINI_API_KEYS2: parseKeySlotValues(process.env.GEMINI_API_KEYS2).length > 0,
    GEMINI_API_KEYS3: parseKeySlotValues(process.env.GEMINI_API_KEYS3).length > 0,
  };
  const totalKeys = resolveGeminiApiKeyPool().length;
  return {
    configured: totalKeys > 0,
    totalKeys,
    slots,
  };
}

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getCooldownMsForError(err: unknown): number {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  if (
    msg.includes('resource_exhausted') ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit')
  ) {
    return RATE_LIMIT_COOLDOWN_MS;
  }
  if (
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('permission_denied') ||
    msg.includes('403')
  ) {
    return INVALID_KEY_COOLDOWN_MS;
  }
  return 0;
}

function orderKeysForAttempt(pool: ResolvedGeminiKey[]): ResolvedGeminiKey[] {
  if (pool.length <= 1) return pool;
  const start = rotationCursor % pool.length;
  rotationCursor = (rotationCursor + 1) % pool.length;

  const rotated = [...pool.slice(start), ...pool.slice(0, start)];
  const now = Date.now();
  const ready: ResolvedGeminiKey[] = [];
  const cooling: ResolvedGeminiKey[] = [];

  for (const entry of rotated) {
    const until = keyCooldownUntil.get(entry.apiKey) || 0;
    if (until > now) {
      cooling.push(entry);
    } else {
      ready.push(entry);
    }
  }

  return [...ready, ...cooling];
}

export async function executeWithGeminiRotation<T>(
  runner: (client: GoogleGenAI, meta: { slot: string; attempt: number; total: number }) => Promise<T>,
  options?: {
    shouldAbortOnError?: (err: unknown) => boolean;
    onKeyFailure?: (err: unknown, meta: { slot: string; attempt: number; total: number }) => void;
  }
): Promise<T> {
  const pool = resolveGeminiApiKeyPool();
  if (pool.length === 0) {
    throw new GeminiMissingKeyError();
  }

  const ordered = orderKeysForAttempt(pool);
  let lastError: unknown = null;

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const entry = ordered[idx];
    const client = createGeminiClient(entry.apiKey);
    const meta = { slot: entry.slot, attempt: idx + 1, total: ordered.length };
    try {
      const result = await runner(client, meta);
      keyCooldownUntil.delete(entry.apiKey);
      return result;
    } catch (err: unknown) {
      if (options?.shouldAbortOnError?.(err)) {
        throw err;
      }
      const cooldownMs = getCooldownMsForError(err);
      if (cooldownMs > 0) {
        keyCooldownUntil.set(entry.apiKey, Date.now() + cooldownMs);
      }
      lastError = err;
      options?.onKeyFailure?.(err, meta);
    }
  }

  throw lastError;
}
