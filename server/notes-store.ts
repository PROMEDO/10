/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface StoredNoteMediaItem {
  id: string;
  name: string;
  url: string;
  createdAt?: number;
}

export interface StoredNote {
  id: string;
  title: string;
  content: string;
  author?: string;
  category?: string;
  priority?: string;
  status?: string;
  createdAt?: number;
  updatedAt?: number;
  pinned?: boolean;
  media?: StoredNoteMediaItem[];
}

let memoryNotes: StoredNote[] = [];

function sanitizeMediaList(rawMedia: unknown): StoredNoteMediaItem[] | undefined {
  if (!Array.isArray(rawMedia)) return undefined;
  const cleaned: StoredNoteMediaItem[] = [];
  const seenUrls = new Set<string>();
  for (const entry of rawMedia) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<StoredNoteMediaItem>;
    const id = String(item.id || '').trim().slice(0, 64);
    const url = String(item.url || '').trim();
    if (!id || !url) continue;
    if (
      !url.startsWith('/uploads/') &&
      !url.startsWith('/api/media/file/') &&
      !url.startsWith('https://') &&
      !url.startsWith('http://') &&
      !url.startsWith('data:image/')
    ) {
      continue;
    }
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    cleaned.push({
      id,
      name: String(item.name || 'image.jpg').slice(0, 180),
      url: url.slice(0, 500000),
      createdAt: Number(item.createdAt) || Date.now(),
    });
    if (cleaned.length >= 200) break;
  }
  return cleaned;
}

function sanitizeNote(raw: StoredNote): StoredNote {
  const sanitizedMedia = sanitizeMediaList(raw.media);
  return {
    id: String(raw.id).slice(0, 64),
    title: String(raw.title || 'ملاحظة جديدة').slice(0, 300),
    content: String(raw.content || '').slice(0, 50000),
    author: raw.author ? String(raw.author).slice(0, 120) : undefined,
    category: raw.category ? String(raw.category).slice(0, 40) : undefined,
    priority: raw.priority ? String(raw.priority).slice(0, 40) : undefined,
    status: raw.status ? String(raw.status).slice(0, 40) : undefined,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    pinned: Boolean(raw.pinned),
    ...(sanitizedMedia !== undefined ? { media: sanitizedMedia } : {}),
  };
}

function buildMarkdownDocument(notes: StoredNote[]): string {
  const nowArabic = new Date().toLocaleString('ar-IQ');
  let md = `# ملاحظات وأفكار Menu Plus (${notes.length} ملاحظة)\nآخر تحديث: ${nowArabic}\n\n---\n\n`;
  notes.forEach((n, idx) => {
    md += `${idx + 1}. ${n.title}\n`;
    if (n.createdAt) {
      md += `التاريخ: ${new Date(n.createdAt).toLocaleString('ar-IQ')}\n`;
    }
    if (n.content) {
      md += `${n.content}\n`;
    }
    md += `\n---\n\n`;
  });
  return md;
}

export function readNotesDocument(seedNotes: StoredNote[] = []): {
  notes: StoredNote[];
  documentText: string;
} {
  if (!memoryNotes.length && seedNotes.length) {
    memoryNotes = seedNotes.map(sanitizeNote);
  }
  return {
    notes: memoryNotes,
    documentText: buildMarkdownDocument(memoryNotes),
  };
}

export function saveNoteToStore(
  note: StoredNote,
  seedNotes: StoredNote[] = []
): { notes: StoredNote[]; savedNote: StoredNote; documentText: string } {
  if (!memoryNotes.length && seedNotes.length) {
    memoryNotes = seedNotes.map(sanitizeNote);
  }
  const toSave = sanitizeNote(note);
  const existingIdx = memoryNotes.findIndex((n) => n.id === toSave.id);

  if (existingIdx >= 0) {
    toSave.createdAt = memoryNotes[existingIdx].createdAt || toSave.createdAt;
    memoryNotes[existingIdx] = toSave;
  } else {
    memoryNotes.unshift(toSave);
  }

  return {
    notes: memoryNotes,
    savedNote: toSave,
    documentText: buildMarkdownDocument(memoryNotes),
  };
}

export function deleteNoteFromStore(
  id: string,
  seedNotes: StoredNote[] = []
): { notes: StoredNote[]; documentText: string } {
  if (!memoryNotes.length && seedNotes.length) {
    memoryNotes = seedNotes.map(sanitizeNote);
  }
  memoryNotes = memoryNotes.filter((n) => n.id !== id);
  return {
    notes: memoryNotes,
    documentText: buildMarkdownDocument(memoryNotes),
  };
}

export function replaceAllNotesInStore(notes: StoredNote[]): { notes: StoredNote[]; documentText: string } {
  memoryNotes = notes.filter((n) => n && typeof n === 'object' && n.id).map(sanitizeNote);
  return {
    notes: memoryNotes,
    documentText: buildMarkdownDocument(memoryNotes),
  };
}
