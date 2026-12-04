/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Edit3,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Table2,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  type AdminDbOverviewResponse,
  type AdminDbTableName,
  type AdminDbTableRowItem,
  deleteAdminDatabaseTableRowApi,
  fetchAdminDatabaseOverviewApi,
  fetchAdminDatabaseTableRowsApi,
  reconnectAdminDatabaseApi,
  updateAdminDatabaseTableRowApi,
} from '../../utils/adminApi';
import { dashModalMotion, dashSectionMotion } from '../../utils/dashboardMotion';

interface AdminDatabaseSectionProps {
  pageTitle?: string;
  showToast: (msg: string) => void;
}

type DatabaseSubView = 'overview' | 'editor';

const DB_TABLES_META: Array<{ id: AdminDbTableName; label: string }> = [
  { id: 'restaurants', label: 'المتاجر والمطاعم' },
  { id: 'accounts', label: 'الحسابات والموظفون' },
  { id: 'menu_categories', label: 'أقسام المنيو' },
  { id: 'menu_items', label: 'أصناف المنيو' },
  { id: 'orders', label: 'الطلبات' },
  { id: 'change_logs', label: 'سجل التغييرات' },
  { id: 'telegram_links', label: 'ربط تيليجرام' },
  { id: 'app_kv', label: 'الإعدادات التكميلية' },
];

function formatBytes(bytes: number): string {
  const b = Number(bytes || 0);
  if (!b || b <= 0) return '0 B';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTs(ts?: number): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('ar-IQ-u-nu-latn', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export const AdminDatabaseSection: React.FC<AdminDatabaseSectionProps> = ({
  showToast,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [subView, setSubView] = useState<DatabaseSubView>('overview');

  // Overview state
  const [overview, setOverview] = useState<AdminDbOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);

  // Table editor state
  const [selectedTable, setSelectedTable] = useState<AdminDbTableName>('restaurants');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<AdminDbTableRowItem[]>([]);
  const [totalRows, setTotalRows] = useState(0);
  const [rowsSource, setRowsSource] = useState<'database' | 'memory'>('memory');
  const [loadingRows, setLoadingRows] = useState(false);
  const limit = 20;

  // Edit modal state
  const [editingRow, setEditingRow] = useState<AdminDbTableRowItem | null>(null);
  const [editJsonText, setEditJsonText] = useState('');
  const [editNewPassword, setEditNewPassword] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  // Delete confirmation modal state
  const [deletingRow, setDeletingRow] = useState<AdminDbTableRowItem | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingBusy, setDeletingBusy] = useState(false);

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setLoadingOverview(true);
    try {
      const data = await fetchAdminDatabaseOverviewApi();
      setOverview(data);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'تعذر جلب حالة قاعدة البيانات';
      showToast(msg);
    } finally {
      setLoadingOverview(false);
    }
  }, [showToast]);

  const loadTableRows = useCallback(async (tbl: AdminDbTableName, pg: number, search: string) => {
    setLoadingRows(true);
    try {
      const res = await fetchAdminDatabaseTableRowsApi(tbl, { page: pg, limit, search });
      setRows(res.rows || []);
      setTotalRows(Number(res.total || 0));
      setRowsSource(res.source || 'memory');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'تعذر تحميل سجلات الجدول';
      showToast(msg);
      setRows([]);
      setTotalRows(0);
    } finally {
      setLoadingRows(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  useEffect(() => {
    if (subView === 'editor') {
      void loadTableRows(selectedTable, page, appliedSearch);
    }
  }, [subView, selectedTable, page, appliedSearch, loadTableRows]);

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      const res = await reconnectAdminDatabaseApi();
      if (res.overview) setOverview(res.overview);
      const isConnected = Boolean((res.checkResult as { connected?: boolean })?.connected);
      if (isConnected) {
        showToast('تم الاتصال بقاعدة بيانات MySQL ومزامنة البيانات بنجاح.');
      } else {
        const msg = String((res.checkResult as { message?: string })?.message || 'تعذر الاتصال بقاعدة البيانات');
        showToast(msg);
      }
      if (subView === 'editor') {
        void loadTableRows(selectedTable, page, appliedSearch);
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'فشل إعادة الاتصال بقاعدة البيانات');
    } finally {
      setReconnecting(false);
    }
  };

  const openEditModal = (row: AdminDbTableRowItem) => {
    setEditingRow(row);
    setEditJsonText(JSON.stringify(row.raw, null, 2));
    setEditNewPassword('');
    setEditError('');
  };

  const handleSaveEdit = async () => {
    if (!editingRow) return;
    setEditError('');
    let parsed: Record<string, unknown>;
    try {
      const rawParsed = JSON.parse(editJsonText);
      if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
        setEditError('يجب أن تكون البيانات بصيغة JSON Object صالحة.');
        return;
      }
      parsed = rawParsed as Record<string, unknown>;
    } catch {
      setEditError('صيغة JSON غير صحيحة — يرجى مراجعة الأقواس والفواصل.');
      return;
    }

    if (selectedTable === 'accounts' && editNewPassword.trim()) {
      if (editNewPassword.trim().length < 6) {
        setEditError('كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
        return;
      }
      parsed.newPassword = editNewPassword.trim();
    }

    setSavingEdit(true);
    try {
      await updateAdminDatabaseTableRowApi(selectedTable, editingRow.id, parsed);
      showToast('تم حفظ التعديلات في قاعدة البيانات بنجاح.');
      setEditingRow(null);
      await loadTableRows(selectedTable, page, appliedSearch);
      void loadOverview(true);
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : 'تعذر حفظ التعديلات');
    } finally {
      setSavingEdit(false);
    }
  };

  const requiresTypedDeleteConfirm = selectedTable === 'accounts' || selectedTable === 'restaurants';

  const handleConfirmDelete = async () => {
    if (!deletingRow) return;
    if (requiresTypedDeleteConfirm && deleteConfirmText.trim() !== 'حذف') {
      showToast('اكتب كلمة "حذف" لتأكيد العملية.');
      return;
    }
    setDeletingBusy(true);
    try {
      await deleteAdminDatabaseTableRowApi(selectedTable, deletingRow.id);
      showToast('تم حذف السجل نهائياً من قاعدة البيانات.');
      setDeletingRow(null);
      setDeleteConfirmText('');
      await loadTableRows(selectedTable, page, appliedSearch);
      void loadOverview(true);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'تعذر حذف السجل');
    } finally {
      setDeletingBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalRows / limit));
  const summaryKeys = useMemo(() => {
    if (rows.length === 0) return [];
    const keys = Object.keys(rows[0].summary);
    return keys.slice(0, 6);
  }, [rows]);

  const pressureBadge = useMemo(() => {
    const lvl = overview?.metrics.pressureLevel || 'low';
    if (lvl === 'high') return { text: 'ضغط مرتفع', color: '#ef4444', bg: 'rgba(239,68,68,0.12)' };
    if (lvl === 'moderate') return { text: 'ضغط متوسط', color: '#f59e0b', bg: 'rgba(245,158,11,0.12)' };
    return { text: 'أداء مستقر (ضغط منخفض)', color: '#10b981', bg: 'rgba(16,185,129,0.12)' };
  }, [overview]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* Sub-navigation bar: قاعدة البيانات | التعديل على قواعد البيانات */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div
          className="mp-seg-group"
          role="tablist"
          aria-label="أقسام قاعدة البيانات"
          style={{
            display: 'inline-grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            width: 'min(100%, 420px)',
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'overview'}
            className={`mp-seg-btn${subView === 'overview' ? ' is-active' : ''}`}
            style={{ justifyContent: 'center', gap: '6px' }}
            onClick={() => setSubView('overview')}
          >
            <Activity size={14} />
            <span>قاعدة البيانات</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'editor'}
            className={`mp-seg-btn${subView === 'editor' ? ' is-active' : ''}`}
            style={{ justifyContent: 'center', gap: '6px' }}
            onClick={() => setSubView('editor')}
          >
            <Table2 size={14} />
            <span>التعديل على قواعد البيانات</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn s"
            onClick={() => {
              void loadOverview(false);
              if (subView === 'editor') void loadTableRows(selectedTable, page, appliedSearch);
            }}
            disabled={loadingOverview || reconnecting}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <RefreshCw size={14} className={loadingOverview ? 'animate-spin' : ''} />
            <span>تحديث الحالة</span>
          </button>
          <button
            type="button"
            className="btn s p"
            onClick={handleReconnect}
            disabled={reconnecting}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            {reconnecting ? <Loader2 size={14} className="animate-spin" /> : <Server size={14} />}
            <span>{reconnecting ? 'جارٍ الفحص والمزامنة...' : 'فحص وإعادة ربط MySQL'}</span>
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* SUB-VIEW 1: DATABASE HEALTH, POOL STATS & TABLE METRICS           */}
      {/* ================================================================= */}
      {subView === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Connection Status Frame */}
          <motion.div className="mp-framed-wrap" {...dashSectionMotion(prefersReducedMotion, 0, true)}>
            <div className="mp-framed-title">
              <span>حالة الاتصال بقاعدة البيانات</span>
            </div>
            <div className="mp-framed-box" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {loadingOverview && !overview ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 0', color: 'var(--muted)' }}>
                  <Loader2 size={16} className="animate-spin" />
                  <span>جارٍ قراءة مؤشرات قاعدة البيانات...</span>
                </div>
              ) : overview ? (
                <>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      padding: '12px 14px',
                      borderRadius: '12px',
                      border: `1px solid ${overview.connected ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.35)'}`,
                      background: overview.connected ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      {overview.connected ? (
                        <CheckCircle2 size={20} style={{ color: '#10b981', flexShrink: 0 }} />
                      ) : (
                        <XCircle size={20} style={{ color: '#ef4444', flexShrink: 0 }} />
                      )}
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '14px' }}>
                          {overview.connected
                            ? 'متصل بقاعدة بيانات MySQL الحية'
                            : 'يعمل حالياً على الذاكرة الاحتياطية (MySQL غير متصل)'}
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }} dir="ltr">
                          {overview.user || '—'}@{overview.host || '—'} / {overview.database || '—'} ({overview.strategy})
                        </div>
                      </div>
                    </div>

                    <span
                      style={{
                        padding: '4px 10px',
                        borderRadius: '8px',
                        fontSize: '12px',
                        fontWeight: 700,
                        color: pressureBadge.color,
                        background: pressureBadge.bg,
                      }}
                    >
                      {pressureBadge.text}
                    </span>
                  </div>

                  {!overview.connected && (overview.lastMysqlError || overview.hostingerFixHint) && (
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: '10px',
                        border: '1px solid rgba(245,158,11,0.35)',
                        background: 'rgba(245,158,11,0.08)',
                        fontSize: '12.5px',
                        lineHeight: 1.7,
                      }}
                    >
                      <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px', color: '#d97706' }}>
                        <AlertTriangle size={15} />
                        <span>سبب عدم الاتصال بـ MySQL الخارجي:</span>
                      </div>
                      {overview.lastMysqlError && (
                        <div dir="ltr" style={{ fontFamily: 'monospace', fontSize: '11.5px', opacity: 0.9, marginBottom: '6px' }}>
                          {overview.lastMysqlError}
                        </div>
                      )}
                      {overview.hostingerFixHint && (
                        <div style={{ fontSize: '12px', color: 'var(--ink)' }}>
                          {overview.hostingerFixHint}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </motion.div>

          {/* Pool & Load Metrics Frame */}
          {overview && (
            <motion.div className="mp-framed-wrap" {...dashSectionMotion(prefersReducedMotion, 1, true)}>
              <div className="mp-framed-title">
                <span>أداء مجمع الاتصالات وضغط الاستعلامات (Pool & Load)</span>
              </div>
              <div className="mp-framed-box">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: '10px',
                  }}
                >
                  <div className="stat-card" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>الاستعلامات / الدقيقة</div>
                    <div className="tabular-nums" style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px' }}>
                      {overview.metrics.queriesLastMinute}
                    </div>
                  </div>
                  <div className="stat-card" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>متوسط زمن الاستعلام</div>
                    <div className="tabular-nums" style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px' }}>
                      {overview.metrics.avgQueryMs} ms
                    </div>
                  </div>
                  <div className="stat-card" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>الاتصالات النشطة / الحد</div>
                    <div className="tabular-nums" style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px' }}>
                      {overview.pool.activeConnections} / {overview.pool.connectionLimit}
                    </div>
                  </div>
                  <div className="stat-card" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>إجمالي الاستعلامات</div>
                    <div className="tabular-nums" style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px' }}>
                      {overview.metrics.totalQueries}
                    </div>
                  </div>
                  <div className="stat-card" style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '11.5px', color: 'var(--muted)' }}>استعلامات بطيئة / أخطاء</div>
                    <div className="tabular-nums" style={{ fontSize: '20px', fontWeight: 800, marginTop: '4px' }}>
                      {overview.metrics.slowQueries} / {overview.metrics.failedQueries}
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          )}

          {/* Tables Row Counts & Sizes Frame */}
          {overview && (
            <motion.div className="mp-framed-wrap" {...dashSectionMotion(prefersReducedMotion, 2, true)}>
              <div className="mp-framed-title">
                <span>الجداول، عدد السجلات، الأحجام والفهارس</span>
              </div>
              <div className="mp-framed-box" style={{ overflowX: 'auto' }}>
                <table className="tbl" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--line)', textAlign: 'right', color: 'var(--muted)' }}>
                      <th style={{ padding: '10px 8px' }}>القسم</th>
                      <th style={{ padding: '10px 8px' }}>اسم الجدول</th>
                      <th style={{ padding: '10px 8px' }}>عدد السجلات</th>
                      <th style={{ padding: '10px 8px' }}>حجم البيانات</th>
                      <th style={{ padding: '10px 8px' }}>الفهارس</th>
                      <th style={{ padding: '10px 8px' }}>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.tables.map((tbl) => (
                      <tr key={tbl.tableName} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '10px 8px', fontWeight: 700 }}>{tbl.labelAr}</td>
                        <td style={{ padding: '10px 8px', fontFamily: 'monospace', fontSize: '12px', color: 'var(--muted)' }} dir="ltr">
                          {tbl.tableName}
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 8px', fontWeight: 800 }}>
                          {tbl.rowCount}
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 8px' }}>
                          {formatBytes(tbl.totalBytes)}
                        </td>
                        <td className="tabular-nums" style={{ padding: '10px 8px' }}>
                          {tbl.indexCount}
                        </td>
                        <td style={{ padding: '10px 8px' }}>
                          <button
                            type="button"
                            className="btn s"
                            onClick={() => {
                              setSelectedTable(tbl.tableName);
                              setPage(1);
                              setAppliedSearch('');
                              setSearchInput('');
                              setSubView('editor');
                            }}
                          >
                            عرض وتعديل
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </motion.div>
          )}

          {/* Recent Errors Log Frame */}
          {overview && (
            <motion.div className="mp-framed-wrap" {...dashSectionMotion(prefersReducedMotion, 3, true)}>
              <div className="mp-framed-title">
                <span>أحدث أخطاء قاعدة البيانات والخادم</span>
              </div>
              <div className="mp-framed-box">
                {overview.recentErrors.length === 0 ? (
                  <div style={{ fontSize: '13px', color: 'var(--muted)', padding: '6px 0' }}>
                    لا توجد أخطاء مسجلة مؤخراً.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {overview.recentErrors.slice(0, 12).map((ev, idx) => (
                      <div
                        key={`${ev.at}_${idx}`}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: '1px solid rgba(239,68,68,0.25)',
                          background: 'rgba(239,68,68,0.05)',
                          fontSize: '12px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginBottom: '2px' }}>
                          <strong style={{ color: '#ef4444' }}>{ev.context}</strong>
                          <span style={{ color: 'var(--muted)' }}>{formatTs(ev.at)}</span>
                        </div>
                        <div dir="ltr" style={{ fontFamily: 'monospace', fontSize: '11.5px', wordBreak: 'break-word' }}>
                          {ev.message}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 2: EDIT DATABASES (التعديل على قواعد البيانات)           */}
      {/* ================================================================= */}
      {subView === 'editor' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Table selector + search */}
          <div className="mp-framed-wrap">
            <div className="mp-framed-title">
              <span>اختيار الجدول والبحث</span>
            </div>
            <div className="mp-framed-box" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {DB_TABLES_META.map((t) => {
                  const active = selectedTable === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`btn s${active ? ' p' : ''}`}
                      onClick={() => {
                        setSelectedTable(t.id);
                        setPage(1);
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setPage(1);
                  setAppliedSearch(searchInput.trim());
                }}
                style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}
              >
                <div style={{ position: 'relative', flex: '1 1 240px' }}>
                  <Search
                    size={14}
                    style={{
                      position: 'absolute',
                      right: '11px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: 'var(--muted)',
                      pointerEvents: 'none',
                    }}
                  />
                  <input
                    type="text"
                    className="inp"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder={`بحث داخل ${DB_TABLES_META.find((t) => t.id === selectedTable)?.label || selectedTable}...`}
                    style={{ paddingRight: '34px', width: '100%' }}
                  />
                </div>
                <button type="submit" className="btn s p">
                  بحث
                </button>
                {appliedSearch && (
                  <button
                    type="button"
                    className="btn s"
                    onClick={() => {
                      setSearchInput('');
                      setAppliedSearch('');
                      setPage(1);
                    }}
                  >
                    مسح البحث
                  </button>
                )}
              </form>
            </div>
          </div>

          {/* Rows table */}
          <div className="mp-framed-wrap">
            <div className="mp-framed-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>
                سجلات {DB_TABLES_META.find((t) => t.id === selectedTable)?.label} ({totalRows}) — المصدر:{' '}
                {rowsSource === 'database' ? 'MySQL' : 'الذاكرة المؤقتة'}
              </span>
            </div>
            <div className="mp-framed-box" style={{ overflowX: 'auto' }}>
              {loadingRows ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '18px 0', color: 'var(--muted)' }}>
                  <Loader2 size={16} className="animate-spin" />
                  <span>جارٍ تحميل السجلات...</span>
                </div>
              ) : rows.length === 0 ? (
                <div style={{ padding: '18px 0', textAlign: 'center', color: 'var(--muted)', fontSize: '13px' }}>
                  لا توجد سجلات مطابقة في هذا الجدول.
                </div>
              ) : (
                <>
                  <table className="tbl" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--line)', textAlign: 'right', color: 'var(--muted)' }}>
                        {summaryKeys.map((k) => (
                          <th key={k} style={{ padding: '8px' }}>
                            {k}
                          </th>
                        ))}
                        <th style={{ padding: '8px', textAlign: 'left' }}>إجراءات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} style={{ borderBottom: '1px solid var(--line)' }}>
                          {summaryKeys.map((k) => {
                            const val = row.summary[k];
                            const display =
                              typeof val === 'boolean'
                                ? val
                                  ? 'نعم'
                                  : 'لا'
                                : val === null || val === undefined || val === ''
                                ? '—'
                                : String(val);
                            return (
                              <td
                                key={k}
                                style={{
                                  padding: '8px',
                                  maxWidth: '180px',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={display}
                              >
                                {display}
                              </td>
                            );
                          })}
                          <td style={{ padding: '8px', textAlign: 'left', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: '6px' }}>
                              <button
                                type="button"
                                className="btn s"
                                onClick={() => openEditModal(row)}
                                title="تعديل السجل"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                <Edit3 size={13} />
                                <span>تعديل</span>
                              </button>
                              <button
                                type="button"
                                className="btn s d"
                                onClick={() => {
                                  setDeletingRow(row);
                                  setDeleteConfirmText('');
                                }}
                                title="حذف السجل"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              >
                                <Trash2 size={13} />
                                <span>حذف</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Pagination */}
                  {totalPages > 1 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginTop: '12px',
                        paddingTop: '10px',
                        borderTop: '1px solid var(--line)',
                      }}
                    >
                      <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                        صفحة {page} من {totalPages}
                      </span>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          type="button"
                          className="btn s"
                          disabled={page <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                        >
                          <ChevronRight size={14} />
                          <span>السابق</span>
                        </button>
                        <button
                          type="button"
                          className="btn s"
                          disabled={page >= totalPages}
                          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        >
                          <span>التالي</span>
                          <ChevronLeft size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* EDIT ROW MODAL                                                    */}
      {/* ================================================================= */}
      {editingRow &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="modal-backdrop" onClick={() => !savingEdit && setEditingRow(null)} style={{ zIndex: 99999 }}>
            <motion.div
              className="modal-card"
              onClick={(e) => e.stopPropagation()}
              dir="rtl"
              style={{ maxWidth: '640px', width: '95%', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
              {...dashModalMotion(prefersReducedMotion)}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: '10px', borderBottom: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                  <Database size={16} />
                  <span>تعديل سجل: {editingRow.id}</span>
                </div>
                <button type="button" className="btn s" onClick={() => !savingEdit && setEditingRow(null)}>
                  <X size={15} />
                </button>
              </div>

              <div style={{ overflowY: 'auto', padding: '12px 0', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {selectedTable === 'accounts' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <label style={{ fontSize: '12px', fontWeight: 700 }}>
                      تعيين كلمة مرور جديدة (اختياري — اتركه فارغاً للإبقاء على الحالية)
                    </label>
                    <input
                      type="password"
                      className="inp"
                      value={editNewPassword}
                      onChange={(e) => setEditNewPassword(e.target.value)}
                      placeholder="6 أحرف على الأقل..."
                      autoComplete="new-password"
                    />
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label style={{ fontSize: '12px', fontWeight: 700 }}>بيانات السجل (JSON)</label>
                  <textarea
                    className="inp"
                    dir="ltr"
                    rows={14}
                    value={editJsonText}
                    onChange={(e) => setEditJsonText(e.target.value)}
                    style={{
                      fontFamily: 'monospace',
                      fontSize: '12px',
                      lineHeight: 1.5,
                      width: '100%',
                      resize: 'vertical',
                    }}
                  />
                </div>

                {editError && (
                  <div style={{ color: '#ef4444', fontSize: '12.5px', fontWeight: 700 }}>{editError}</div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', paddingTop: '10px', borderTop: '1px solid var(--line)' }}>
                <button type="button" className="btn s" onClick={() => setEditingRow(null)} disabled={savingEdit}>
                  إلغاء
                </button>
                <button type="button" className="btn s p" onClick={handleSaveEdit} disabled={savingEdit}>
                  {savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديلات في قاعدة البيانات'}
                </button>
              </div>
            </motion.div>
          </div>,
          document.body
        )}

      {/* ================================================================= */}
      {/* DELETE CONFIRMATION MODAL                                         */}
      {/* ================================================================= */}
      {deletingRow &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="modal-backdrop" onClick={() => !deletingBusy && setDeletingRow(null)} style={{ zIndex: 99999 }}>
            <motion.div
              className="modal-card"
              onClick={(e) => e.stopPropagation()}
              dir="rtl"
              style={{ maxWidth: '440px', width: '94%' }}
              {...dashModalMotion(prefersReducedMotion)}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#ef4444', fontWeight: 800, marginBottom: '10px' }}>
                <ShieldAlert size={18} />
                <span>تأكيد حذف السجل نهائياً</span>
              </div>
              <p style={{ fontSize: '13px', lineHeight: 1.6, marginBottom: '12px' }}>
                هل أنت متأكد من حذف السجل <strong dir="ltr">{deletingRow.id}</strong> من جدول{' '}
                <strong>{DB_TABLES_META.find((t) => t.id === selectedTable)?.label}</strong>؟ لا يمكن التراجع عن هذا الإجراء.
              </p>

              {requiresTypedDeleteConfirm && (
                <div style={{ marginBottom: '12px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                    اكتب كلمة &quot;حذف&quot; للتأكيد:
                  </label>
                  <input
                    type="text"
                    className="inp"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="حذف"
                  />
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="btn s" onClick={() => setDeletingRow(null)} disabled={deletingBusy}>
                  إلغاء
                </button>
                <button
                  type="button"
                  className="btn s d"
                  onClick={handleConfirmDelete}
                  disabled={deletingBusy || (requiresTypedDeleteConfirm && deleteConfirmText.trim() !== 'حذف')}
                >
                  {deletingBusy ? 'جارٍ الحذف...' : 'تأكيد الحذف النهائي'}
                </button>
              </div>
            </motion.div>
          </div>,
          document.body
        )}
    </div>
  );
};
