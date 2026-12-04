/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  Image as ImageIcon,
  Images,
  Link2,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AdminNote, MediaLibraryItem } from '../../types';
import {
  copyTextReliable,
  fetchNotesDocument,
  getAdminNotes,
  getAuthHeaders,
  isValidUploadImageFile,
  putItem,
  saveNoteToDocument,
  uid,
  uploadCompressedImageToUrl,
} from '../../utils/storage';

interface OpenNotesScratchpadProps {
  authorName: string;
  pageTitle?: string;
  showToast: (msg: string) => void;
}

const SCRATCHPAD_ID = 'admin_scratchpad';

function resolveAbsoluteImageUrl(url: string): string {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (/^(https?:|data:|blob:)/i.test(clean)) return clean;
  if (typeof window !== 'undefined' && clean.startsWith('/')) {
    return `${window.location.origin}${clean}`;
  }
  return clean;
}

async function renderImageUrlToPngBlob(src: string): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  try {
    const res = await fetch(src, { credentials: 'include' });
    if (res.ok) {
      const rawBlob = await res.blob();
      if (rawBlob.type === 'image/png') {
        return rawBlob;
      }
      const objectUrl = URL.createObjectURL(rawBlob);
      try {
        const pngBlob = await new Promise<Blob | null>((resolve) => {
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth || img.width || 1;
              canvas.height = img.naturalHeight || img.height || 1;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                resolve(null);
                return;
              }
              ctx.drawImage(img, 0, 0);
              canvas.toBlob((b) => resolve(b), 'image/png');
            } catch {
              resolve(null);
            }
          };
          img.onerror = () => resolve(null);
          img.src = objectUrl;
        });
        if (pngBlob) return pngBlob;
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }
  } catch {
    // Fallback below
  }
  return null;
}

export const OpenNotesScratchpad: React.FC<OpenNotesScratchpadProps> = ({
  authorName,
  pageTitle,
  showToast,
}) => {
  const initialPrimary = useMemo(() => {
    const existing = getAdminNotes();
    const primary = existing.find((n) => n.id === SCRATCHPAD_ID);
    if (primary) {
      return {
        text: primary.content || '',
        media: Array.isArray(primary.media) ? primary.media : ([] as MediaLibraryItem[]),
      };
    }
    if (existing.length > 0) {
      const mergedText = existing
        .map((n) =>
          [n.title && n.title !== 'ملاحظة جديدة' ? n.title : '', n.content || '']
            .filter(Boolean)
            .join('\n')
        )
        .filter(Boolean)
        .join('\n\n──────────\n\n');
      return { text: mergedText, media: [] as MediaLibraryItem[] };
    }
    return { text: '', media: [] as MediaLibraryItem[] };
  }, []);

  const [content, setContent] = useState<string>(initialPrimary.text);
  const [mediaItems, setMediaItems] = useState<MediaLibraryItem[]>(initialPrimary.media);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [uploading, setUploading] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioSelectedId, setStudioSelectedId] = useState<string>('');
  const [previewItem, setPreviewItem] = useState<MediaLibraryItem | null>(null);
  const [copiedId, setCopiedId] = useState<string>('');
  const [editorHeightPx, setEditorHeightPx] = useState<number>(() => {
    if (typeof window === 'undefined') return 360;
    const vh = window.visualViewport?.height || window.innerHeight;
    return Math.max(200, Math.min(440, Math.round(vh * 0.44)));
  });

  const latestContentRef = useRef<string>(content);
  const latestMediaRef = useRef<MediaLibraryItem[]>(mediaItems);
  const lastPersistedSnapshotRef = useRef<string>(
    JSON.stringify({ content: initialPrimary.text, media: initialPrimary.media })
  );
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const sortedMedia = useMemo(
    () => [...mediaItems].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)),
    [mediaItems]
  );

  const buildNotePayload = useCallback(
    (text: string, media: MediaLibraryItem[]): AdminNote => ({
      id: SCRATCHPAD_ID,
      title: 'مسودة الملاحظات',
      content: text,
      author: authorName || 'الإدارة',
      category: 'general',
      priority: 'med',
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pinned: false,
      media,
    }),
    [authorName]
  );

  // Smooth viewport sizing on resize / mobile keyboard
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let rafId = 0;
    const recalc = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const vv = window.visualViewport;
        const visibleH = vv ? vv.height : window.innerHeight;
        const available = Math.max(190, Math.min(440, Math.round(visibleH * 0.44)));
        setEditorHeightPx((prev) => (prev === available ? prev : available));
      });
    };

    recalc();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', recalc, { passive: true });
    window.addEventListener('resize', recalc, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      vv?.removeEventListener('resize', recalc);
      window.removeEventListener('resize', recalc);
    };
  }, []);

  // Load latest saved scratchpad & gallery from server on mount
  useEffect(() => {
    let active = true;
    void fetchNotesDocument().then((doc) => {
      if (!active || !doc || !Array.isArray(doc.notes)) return;
      const primary = doc.notes.find((n) => n.id === SCRATCHPAD_ID);
      if (primary) {
        const serverText = primary.content || '';
        const serverMedia = Array.isArray(primary.media) ? primary.media : [];
        const currentSnapshot = JSON.stringify({
          content: latestContentRef.current,
          media: latestMediaRef.current,
        });
        if (currentSnapshot === lastPersistedSnapshotRef.current) {
          setContent(serverText);
          setMediaItems(serverMedia);
          latestContentRef.current = serverText;
          latestMediaRef.current = serverMedia;
          lastPersistedSnapshotRef.current = JSON.stringify({
            content: serverText,
            media: serverMedia,
          });
          setSaveState('saved');
        }
      } else if (doc.notes.length > 0 && !latestContentRef.current.trim()) {
        const merged = doc.notes
          .map((n) =>
            [n.title && n.title !== 'ملاحظة جديدة' ? n.title : '', n.content || '']
              .filter(Boolean)
              .join('\n')
          )
          .filter(Boolean)
          .join('\n\n──────────\n\n');
        setContent(merged);
        latestContentRef.current = merged;
        lastPersistedSnapshotRef.current = JSON.stringify({
          content: merged,
          media: latestMediaRef.current,
        });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const persistNow = useCallback(
    async (textToSave: string, mediaToSave: MediaLibraryItem[]) => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      setSaveState('saving');
      const note = buildNotePayload(textToSave, mediaToSave);
      putItem(`notes/${SCRATCHPAD_ID}`, note);
      await saveNoteToDocument(note);
      lastPersistedSnapshotRef.current = JSON.stringify({
        content: textToSave,
        media: mediaToSave,
      });
      setSaveState('saved');
    },
    [buildNotePayload]
  );

  // Flush dirty content with keepalive on tab close / page hide / unmount
  useEffect(() => {
    const flushKeepAlive = () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const text = latestContentRef.current;
      const media = latestMediaRef.current;
      const snap = JSON.stringify({ content: text, media });
      if (snap === lastPersistedSnapshotRef.current) return;
      const note = buildNotePayload(text, media);
      try {
        putItem(`notes/${SCRATCHPAD_ID}`, note);
        if (typeof fetch !== 'undefined') {
          void fetch('/api/notes', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            credentials: 'include',
            body: JSON.stringify({ action: 'save', note }),
            keepalive: true,
          }).catch(() => {});
        }
        lastPersistedSnapshotRef.current = snap;
      } catch {
        // Ignore keepalive failures
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushKeepAlive();
      }
    };

    const onFlush = () => {
      const snap = JSON.stringify({
        content: latestContentRef.current,
        media: latestMediaRef.current,
      });
      if (autoSaveTimerRef.current || snap !== lastPersistedSnapshotRef.current) {
        void persistNow(latestContentRef.current, latestMediaRef.current);
      }
    };

    window.addEventListener('beforeunload', flushKeepAlive);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('menuplus_admin_flush_save', onFlush);

    return () => {
      window.removeEventListener('beforeunload', flushKeepAlive);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('menuplus_admin_flush_save', onFlush);
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
      flushKeepAlive();
    };
  }, [buildNotePayload, persistNow]);

  const keepCaretVisible = () => {
    const el = textareaRef.current;
    if (!el) return;
    const nearEnd = (el.selectionStart ?? el.value.length) >= el.value.length - 80;
    if (nearEnd) {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    setContent(nextVal);
    latestContentRef.current = nextVal;
    setSaveState('saving');
    keepCaretVisible();

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      void persistNow(latestContentRef.current, latestMediaRef.current);
    }, 250);
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const candidates = Array.from(files || []);
    if (candidates.length === 0) return;

    const validFiles: File[] = [];
    for (const file of candidates) {
      if (await isValidUploadImageFile(file)) {
        validFiles.push(file);
      }
    }
    if (validFiles.length === 0) return;

    setUploading(true);
    try {
      const added: MediaLibraryItem[] = [];
      let prevTs = Date.now();
      for (const file of validFiles) {
        try {
          const uploadedUrl = await uploadCompressedImageToUrl(file, 'banner');
          const ts = Math.max(Date.now(), prevTs + 1);
          prevTs = ts;
          added.push({
            id: `note_img_${uid()}`,
            name: file.name || 'image.jpg',
            url: uploadedUrl,
            createdAt: ts,
          });
        } catch {
          // Silently skip unreadable/rejected image
        }
      }

      if (added.length > 0) {
        const merged = [...added, ...latestMediaRef.current];
        const deduped: MediaLibraryItem[] = [];
        const seen = new Set<string>();
        for (const item of merged) {
          if (!item?.url || seen.has(item.url)) continue;
          seen.add(item.url);
          deduped.push(item);
        }
        latestMediaRef.current = deduped;
        setMediaItems(deduped);
        setStudioSelectedId(added[0].id);
        await persistNow(latestContentRef.current, deduped);
      }
    } finally {
      setUploading(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      void handleUploadFiles(files);
    }
    e.target.value = '';
  };

  const handlePermanentDeleteImage = async (item: MediaLibraryItem) => {
    const targetUrl = String(item.url || '').trim();
    const nextMedia = latestMediaRef.current.filter(
      (m) => m.id !== item.id && (!targetUrl || m.url !== targetUrl)
    );
    latestMediaRef.current = nextMedia;
    setMediaItems(nextMedia);
    if (studioSelectedId === item.id) {
      setStudioSelectedId('');
    }
    if (previewItem?.id === item.id) {
      setPreviewItem(null);
    }

    // Persist removal from notes first so backend reference checks no longer block file deletion
    await persistNow(latestContentRef.current, nextMedia);

    if (targetUrl) {
      await fetch('/api/dashboard/media/delete-file', {
        method: 'POST',
        credentials: 'include',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: targetUrl }),
      }).catch(() => {});
    }
    showToast('تم حذف الصورة نهائياً');
  };

  const markCopied = (id: string) => {
    setCopiedId(id);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedId('');
    }, 1800);
  };

  const handleCopyImage = async (item: MediaLibraryItem) => {
    const absUrl = resolveAbsoluteImageUrl(item.url);
    let copiedBitmap = false;

    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      const pngBlob = await renderImageUrlToPngBlob(absUrl);
      if (pngBlob) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
          copiedBitmap = true;
        } catch {
          copiedBitmap = false;
        }
      }
    }

    if (copiedBitmap) {
      markCopied(item.id);
      showToast('تم نسخ الصورة');
      return;
    }

    const copiedUrl = await copyTextReliable(absUrl);
    if (copiedUrl) {
      markCopied(item.id);
      showToast('تم نسخ رابط الصورة');
    } else {
      showToast('تعذر نسخ الصورة');
    }
  };

  const handleCopyImageLink = async (item: MediaLibraryItem) => {
    const absUrl = resolveAbsoluteImageUrl(item.url);
    const ok = await copyTextReliable(absUrl);
    if (ok) {
      markCopied(item.id);
      showToast('تم نسخ رابط الصورة');
    }
  };

  const selectedStudioItem = sortedMedia.find((m) => m.id === studioSelectedId) || null;

  const studioModal =
    studioOpen &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        onClick={() => setStudioOpen(false)}
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
          background: 'rgba(0, 0, 0, 0.62)',
          backdropFilter: 'blur(2px)',
          WebkitBackdropFilter: 'blur(2px)',
          zIndex: 100150,
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="استوديو الصور"
          dir="rtl"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 'min(820px, 100%)',
            maxHeight: 'calc(100dvh - 32px)',
            display: 'flex',
            flexDirection: 'column',
            background: 'var(--mp-glass-bg-elevated)',
            backdropFilter: 'blur(13px) saturate(1.45)',
            WebkitBackdropFilter: 'blur(13px) saturate(1.45)',
            border: '1px solid var(--mp-glass-border)',
            borderRadius: '28px',
            color: 'var(--ink)',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.5)',
            overflow: 'hidden',
          }}
        >
          {/* Studio Header */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              padding: '16px 20px',
              borderBottom: '1px solid var(--mp-glass-divider)',
              flexWrap: 'wrap',
            }}
          >
            <h3 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: 'var(--ink)' }}>
              استوديو الصور
            </h3>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <label
                className="btn s"
                style={{
                  height: '40px',
                  borderRadius: '999px',
                  padding: '0 14px',
                  fontSize: '14px',
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: uploading ? 'wait' : 'pointer',
                }}
              >
                <Upload size={16} />
                <span>{uploading ? 'جاري الرفع...' : 'رفع صورة'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  multiple
                  hidden
                  disabled={uploading}
                  onChange={handleFileInputChange}
                />
              </label>

              <button
                type="button"
                disabled={!selectedStudioItem}
                onClick={() => {
                  if (selectedStudioItem) {
                    void handleCopyImage(selectedStudioItem);
                  }
                }}
                className={selectedStudioItem ? 'btn p' : 'btn s'}
                style={{
                  height: '40px',
                  borderRadius: '999px',
                  padding: '0 18px',
                  fontSize: '14.5px',
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  opacity: selectedStudioItem ? 1 : 0.45,
                  cursor: selectedStudioItem ? 'pointer' : 'not-allowed',
                }}
              >
                <Copy size={15} />
                <span>نسخ المحددة</span>
              </button>

              <button
                type="button"
                onClick={() => setStudioOpen(false)}
                aria-label="إغلاق"
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '999px',
                  background: 'var(--mp-glass-control)',
                  border: '1px solid var(--mp-glass-border)',
                  color: 'var(--muted)',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                }}
              >
                <X size={20} />
              </button>
            </div>
          </div>

          {/* Studio Body */}
          <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1 }}>
            {sortedMedia.length === 0 ? (
              <label
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '10px',
                  padding: '44px 20px',
                  borderRadius: '20px',
                  border: '1.5px dashed var(--mp-glass-border)',
                  background: 'var(--mp-glass-control)',
                  textAlign: 'center',
                  cursor: uploading ? 'wait' : 'pointer',
                }}
              >
                <ImageIcon size={32} style={{ color: 'var(--brand-ink, #34D399)' }} />
                <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--ink)' }}>
                  {uploading ? 'جاري الرفع...' : 'اضغط لرفع صورة'}
                </div>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  multiple
                  hidden
                  disabled={uploading}
                  onChange={handleFileInputChange}
                />
              </label>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
                  gap: '12px',
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    minHeight: '168px',
                    padding: '12px',
                    borderRadius: '18px',
                    border: '1.5px dashed var(--mp-glass-border)',
                    background: 'var(--mp-glass-control)',
                    color: 'var(--muted)',
                    cursor: uploading ? 'wait' : 'pointer',
                    textAlign: 'center',
                  }}
                >
                  <Plus size={24} style={{ color: 'var(--brand-ink, #34D399)' }} />
                  <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--ink)' }}>
                    {uploading ? 'جاري الرفع...' : 'إضافة صورة'}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    multiple
                    hidden
                    disabled={uploading}
                    onChange={handleFileInputChange}
                  />
                </label>

                {sortedMedia.map((item) => {
                  const isSelected = studioSelectedId === item.id;
                  const isCopied = copiedId === item.id;
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setStudioSelectedId(item.id)}
                      onDoubleClick={() => void handleCopyImage(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setStudioSelectedId(item.id);
                        }
                      }}
                      style={{
                        background: 'var(--mp-glass-control)',
                        border: isSelected
                          ? '2px solid var(--brand)'
                          : '1px solid var(--mp-glass-border)',
                        borderRadius: '18px',
                        padding: '6px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                        cursor: 'pointer',
                        position: 'relative',
                        transition: 'border-color 0.15s ease, transform 0.15s ease',
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          width: '100%',
                          aspectRatio: '4 / 3',
                          borderRadius: '14px',
                          overflow: 'hidden',
                          background: 'transparent',
                        }}
                      >
                        <img
                          src={item.url}
                          alt={item.name}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />

                        <button
                          type="button"
                          aria-label={`حذف ${item.name} نهائياً`}
                          title="حذف نهائي"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePermanentDeleteImage(item);
                          }}
                          style={{
                            position: 'absolute',
                            top: '6px',
                            insetInlineStart: '6px',
                            width: '24px',
                            height: '24px',
                            borderRadius: '50%',
                            background: '#ef4444',
                            color: '#ffffff',
                            border: '1.5px solid rgba(255,255,255,0.85)',
                            display: 'grid',
                            placeItems: 'center',
                            cursor: 'pointer',
                            padding: 0,
                            boxShadow: '0 2px 6px rgba(0,0,0,0.35)',
                          }}
                        >
                          <X size={13} strokeWidth={2.6} />
                        </button>

                        {isSelected && (
                          <span
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              top: '6px',
                              insetInlineEnd: '6px',
                              width: '22px',
                              height: '22px',
                              borderRadius: '50%',
                              background: 'var(--brand)',
                              color: 'var(--on-brand, #fff)',
                              display: 'grid',
                              placeItems: 'center',
                              boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
                            }}
                          >
                            <Check size={13} strokeWidth={2.8} />
                          </span>
                        )}
                      </div>

                      <div
                        dir="auto"
                        title={item.name}
                        style={{
                          fontSize: '12px',
                          fontWeight: 700,
                          color: isSelected ? 'var(--brand-ink, #34D399)' : 'var(--muted)',
                          textAlign: 'center',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          padding: '0 4px',
                        }}
                      >
                        {item.name}
                      </div>

                      <div style={{ display: 'flex', gap: '5px', padding: '0 2px 2px' }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyImage(item);
                          }}
                          className="btn s"
                          style={{
                            flex: 1,
                            height: '30px',
                            borderRadius: '10px',
                            padding: '0 8px',
                            fontSize: '12px',
                            fontWeight: 800,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '5px',
                          }}
                        >
                          {isCopied ? <Check size={13} /> : <Copy size={13} />}
                          <span>{isCopied ? 'تم النسخ' : 'نسخ'}</span>
                        </button>
                        <button
                          type="button"
                          aria-label="نسخ الرابط"
                          title="نسخ الرابط"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyImageLink(item);
                          }}
                          className="btn s"
                          style={{
                            width: '30px',
                            height: '30px',
                            borderRadius: '10px',
                            padding: 0,
                            display: 'grid',
                            placeItems: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Link2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body
    );

  const previewModal =
    previewItem &&
    typeof document !== 'undefined' &&
    createPortal(
      <div
        onClick={() => setPreviewItem(null)}
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
          background: 'rgba(0, 0, 0, 0.72)',
          backdropFilter: 'blur(4px)',
          WebkitBackdropFilter: 'blur(4px)',
          zIndex: 100180,
        }}
      >
        <div
          dir="rtl"
          onClick={(e) => e.stopPropagation()}
          style={{
            width: 'min(640px, 100%)',
            maxHeight: 'calc(100dvh - 32px)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            background: 'var(--mp-glass-bg-elevated)',
            border: '1px solid var(--mp-glass-border)',
            borderRadius: '24px',
            padding: '14px',
            boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div
              dir="auto"
              style={{
                fontSize: '14px',
                fontWeight: 800,
                color: 'var(--ink)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {previewItem.name}
            </div>
            <button
              type="button"
              onClick={() => setPreviewItem(null)}
              aria-label="إغلاق المعاينة"
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '999px',
                background: 'var(--mp-glass-control)',
                border: '1px solid var(--mp-glass-border)',
                color: 'var(--muted)',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={18} />
            </button>
          </div>

          <div
            style={{
              borderRadius: '16px',
              overflow: 'hidden',
              background: 'rgba(0,0,0,0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              maxHeight: '62dvh',
            }}
          >
            <img
              src={previewItem.url}
              alt={previewItem.name}
              style={{
                maxWidth: '100%',
                maxHeight: '62dvh',
                objectFit: 'contain',
                display: 'block',
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn p"
              onClick={() => void handleCopyImage(previewItem)}
              style={{
                height: '38px',
                borderRadius: '999px',
                padding: '0 16px',
                fontSize: '13.5px',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {copiedId === previewItem.id ? <Check size={15} /> : <Copy size={15} />}
              <span>{copiedId === previewItem.id ? 'تم النسخ' : 'نسخ الصورة'}</span>
            </button>
            <button
              type="button"
              className="btn s"
              onClick={() => void handlePermanentDeleteImage(previewItem)}
              style={{
                height: '38px',
                borderRadius: '999px',
                padding: '0 14px',
                fontSize: '13.5px',
                fontWeight: 800,
                color: '#ef4444',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Trash2 size={15} />
              <span>حذف نهائي</span>
            </button>
          </div>
        </div>
      </div>,
      document.body
    );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      {/* Top Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          flexWrap: 'wrap',
          paddingBottom: '2px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 'clamp(18px, 3vw, 22px)' }}>
            {pageTitle || 'الملاحظات'}
          </h1>
          <span className="muted" style={{ fontSize: '12px', fontWeight: 600 }}>
            {saveState === 'saving'
              ? 'جاري الحفظ تلقائياً...'
              : saveState === 'saved'
              ? 'تم الحفظ تلقائياً ✓'
              : 'حفظ تلقائي نشط'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <label
            className="btn s"
            style={{
              height: '38px',
              borderRadius: '999px',
              padding: '0 14px',
              fontSize: '13.5px',
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              cursor: uploading ? 'wait' : 'pointer',
            }}
          >
            <Upload size={15} />
            <span>{uploading ? 'جاري الرفع...' : 'رفع صور'}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              disabled={uploading}
              onChange={handleFileInputChange}
            />
          </label>

          <button
            type="button"
            className="btn s"
            onClick={() => setStudioOpen(true)}
            style={{
              height: '38px',
              borderRadius: '999px',
              padding: '0 14px',
              fontSize: '13.5px',
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Images size={15} />
            <span>استوديو الصور</span>
            {sortedMedia.length > 0 && (
              <span
                style={{
                  minWidth: '20px',
                  height: '20px',
                  borderRadius: '999px',
                  padding: '0 6px',
                  background: 'var(--brand)',
                  color: 'var(--on-brand, #fff)',
                  fontSize: '11px',
                  fontWeight: 900,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {sortedMedia.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Auto-Saving Scratchpad */}
      <textarea
        ref={textareaRef}
        value={content}
        onChange={handleChange}
        onFocus={() => {
          setTimeout(() => {
            const vv = window.visualViewport;
            if (vv) {
              setEditorHeightPx(Math.max(180, Math.min(420, Math.round(vv.height * 0.42))));
            }
          }, 120);
        }}
        placeholder="اكتب ملاحظاتك وأفكارك هنا بحرية بأسطر لا نهائية... يتم الحفظ تلقائياً."
        style={{
          width: '100%',
          height: `${editorHeightPx}px`,
          minHeight: '190px',
          padding: '18px 20px',
          paddingBottom: '36px',
          borderRadius: '22px',
          border: '1px solid var(--mp-glass-border)',
          background: 'var(--mp-glass-bg)',
          boxShadow: 'var(--mp-glass-shadow)',
          color: 'var(--ink)',
          fontSize: '15.5px',
          lineHeight: 1.85,
          resize: 'vertical',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          outline: 'none',
          boxSizing: 'border-box',
          scrollPaddingBottom: '36px',
        }}
      />

      {/* Inline Photo Gallery for Notes */}
      <section
        aria-label="معرض صور الملاحظات"
        style={{
          borderRadius: '22px',
          border: '1px solid var(--mp-glass-border)',
          background: 'var(--mp-glass-bg)',
          boxShadow: 'var(--mp-glass-shadow)',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Images size={18} style={{ color: 'var(--brand-ink, #34D399)' }} />
            <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: 'var(--ink)' }}>
              معرض الصور
            </h2>
            {sortedMedia.length > 0 && (
              <span className="muted" style={{ fontSize: '12.5px', fontWeight: 700 }}>
                ({sortedMedia.length})
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <label
              className="btn s"
              style={{
                height: '34px',
                borderRadius: '999px',
                padding: '0 12px',
                fontSize: '13px',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                cursor: uploading ? 'wait' : 'pointer',
              }}
            >
              <Plus size={14} />
              <span>{uploading ? 'جاري الرفع...' : 'إضافة صور'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                hidden
                disabled={uploading}
                onChange={handleFileInputChange}
              />
            </label>

            <button
              type="button"
              className="btn s"
              onClick={() => setStudioOpen(true)}
              style={{
                height: '34px',
                borderRadius: '999px',
                padding: '0 12px',
                fontSize: '13px',
                fontWeight: 800,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Images size={14} />
              <span>فتح الاستوديو</span>
            </button>
          </div>
        </div>

        {sortedMedia.length === 0 ? (
          <label
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              padding: '32px 16px',
              borderRadius: '18px',
              border: '1.5px dashed var(--mp-glass-border)',
              background: 'var(--mp-glass-control)',
              textAlign: 'center',
              cursor: uploading ? 'wait' : 'pointer',
            }}
          >
            <ImageIcon size={28} style={{ color: 'var(--brand-ink, #34D399)' }} />
            <div style={{ fontSize: '14.5px', fontWeight: 800, color: 'var(--ink)' }}>
              {uploading ? 'جاري الرفع...' : 'اضغط لرفع صور للملاحظات'}
            </div>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              disabled={uploading}
              onChange={handleFileInputChange}
            />
          </label>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
              gap: '12px',
            }}
          >
            {/* Quick Upload Card */}
            <label
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                minHeight: '168px',
                padding: '12px',
                borderRadius: '18px',
                border: '1.5px dashed var(--mp-glass-border)',
                background: 'var(--mp-glass-control)',
                color: 'var(--muted)',
                cursor: uploading ? 'wait' : 'pointer',
                textAlign: 'center',
              }}
            >
              <Plus size={24} style={{ color: 'var(--brand-ink, #34D399)' }} />
              <span style={{ fontSize: '13.5px', fontWeight: 800, color: 'var(--ink)' }}>
                {uploading ? 'جاري الرفع...' : 'إضافة صورة'}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                hidden
                disabled={uploading}
                onChange={handleFileInputChange}
              />
            </label>

            {sortedMedia.map((item) => {
              const isCopied = copiedId === item.id;
              return (
                <div
                  key={item.id}
                  style={{
                    background: 'var(--mp-glass-control)',
                    border: '1px solid var(--mp-glass-border)',
                    borderRadius: '18px',
                    padding: '6px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                    position: 'relative',
                  }}
                >
                  <div
                    onClick={() => setPreviewItem(item)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setPreviewItem(item);
                      }
                    }}
                    title="معاينة الصورة"
                    style={{
                      position: 'relative',
                      width: '100%',
                      aspectRatio: '4 / 3',
                      borderRadius: '14px',
                      overflow: 'hidden',
                      cursor: 'pointer',
                      background: 'transparent',
                    }}
                  >
                    <img
                      src={item.url}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        display: 'block',
                      }}
                    />

                    <button
                      type="button"
                      aria-label={`حذف ${item.name} نهائياً`}
                      title="حذف نهائي"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePermanentDeleteImage(item);
                      }}
                      style={{
                        position: 'absolute',
                        top: '6px',
                        insetInlineStart: '6px',
                        width: '24px',
                        height: '24px',
                        borderRadius: '50%',
                        background: '#ef4444',
                        color: '#ffffff',
                        border: '1.5px solid rgba(255,255,255,0.85)',
                        display: 'grid',
                        placeItems: 'center',
                        cursor: 'pointer',
                        padding: 0,
                        boxShadow: '0 2px 6px rgba(0,0,0,0.35)',
                      }}
                    >
                      <X size={13} strokeWidth={2.6} />
                    </button>
                  </div>

                  <div
                    dir="auto"
                    title={item.name}
                    style={{
                      fontSize: '12px',
                      fontWeight: 700,
                      color: 'var(--muted)',
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      padding: '0 4px',
                    }}
                  >
                    {item.name}
                  </div>

                  <div style={{ display: 'flex', gap: '5px', padding: '0 2px 2px' }}>
                    <button
                      type="button"
                      onClick={() => void handleCopyImage(item)}
                      className="btn s"
                      style={{
                        flex: 1,
                        height: '30px',
                        borderRadius: '10px',
                        padding: '0 8px',
                        fontSize: '12px',
                        fontWeight: 800,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                      }}
                    >
                      {isCopied ? <Check size={13} /> : <Copy size={13} />}
                      <span>{isCopied ? 'تم النسخ' : 'نسخ'}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="نسخ الرابط"
                      title="نسخ الرابط"
                      onClick={() => void handleCopyImageLink(item)}
                      className="btn s"
                      style={{
                        width: '30px',
                        height: '30px',
                        borderRadius: '10px',
                        padding: 0,
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Link2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {studioModal}
      {previewModal}
    </div>
  );
};
