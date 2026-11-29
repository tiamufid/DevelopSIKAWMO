'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import ConfirmModal from './ConfirmModal';
import { apiFetch } from '@/lib/clientApi';
import {
  LIFECYCLE_LABELS,
  OPERATIONAL_LABELS,
  PROGRESS_LABELS,
  WORK_SHIFT_LABELS,
  displayLabel,
  formatWibDate,
  formatWibDateTime,
} from '@/lib/permitDisplay';

const STATUS_COLORS = {
  AWAITING_OPENING: 'bg-amber-100 text-amber-800',
  OPEN: 'bg-green-100 text-green-800',
  TEMPORARILY_CLOSED: 'bg-orange-100 text-orange-800',
  AWAITING_REISSUANCE: 'bg-yellow-100 text-yellow-800',
  CLOSED: 'bg-gray-100 text-gray-700',
  NOT_APPLICABLE: 'bg-gray-100 text-gray-600',
};

function Badge({ value, labels, colors = STATUS_COLORS }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${colors[value] || 'bg-blue-50 text-blue-700'}`}>
      {displayLabel(labels, value)}
    </span>
  );
}

function SectionTitle({ children, action }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-gray-200 pb-2">
      <h4 className="font-semibold text-quaternary">{children}</h4>
      {action}
    </div>
  );
}

export default function PermitOperationalPanel({ permit, user, onUpdated, showNotification }) {
  const [history, setHistory] = useState(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [openingConfirmed, setOpeningConfirmed] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [progressValue, setProgressValue] = useState(String(permit.progressPercentage ?? 0));
  const [progressRemarks, setProgressRemarks] = useState('');
  const [progressShiftId, setProgressShiftId] = useState('');
  const [showCompletion, setShowCompletion] = useState(false);
  const [showCorrection, setShowCorrection] = useState(false);
  const [correctionOfId, setCorrectionOfId] = useState('');
  const [correctionValue, setCorrectionValue] = useState('0');
  const [correctionReason, setCorrectionReason] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const isOwnerPtwc = user?.role === 'PTWC'
    && (permit.userId === user.id || permit.ptwcAssignedBy === user.id);
  const operationalPermit = ['DAY', 'NIGHT'].includes(permit.workShift);
  const canReportProgress = isOwnerPtwc && operationalPermit
    && ['ACTIVE', 'EXPIRED'].includes(permit.lifecycleStatus)
    && permit.progressPercentage !== 100
    && permit.workProgressStatus !== 'COMPLETED';
  const canComplete = isOwnerPtwc && permit.lifecycleStatus === 'ACTIVE'
    && permit.progressPercentage === 100 && permit.workProgressStatus === 'COMPLETED';

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const response = await apiFetch(`/api/permit-planning/${permit.id}/operational-history`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Gagal memuat riwayat operasional.');
      setHistory(result.data);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoadingHistory(false);
    }
  }, [permit.id]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    setProgressValue(String(permit.progressPercentage ?? 0));
    setProgressShiftId('');
    setOpeningConfirmed(false);
    setRemarks('');
    setProgressRemarks('');
    setError('');
  }, [permit.id, permit.progressPercentage, permit.lifecycleStatus, permit.shiftOperationalStatus]);

  const openedShifts = useMemo(
    () => (history?.shifts || []).filter((shift) => shift.openedAt),
    [history],
  );

  useEffect(() => {
    if (!openedShifts.length) return;
    const current = openedShifts.find((shift) => shift.id === permit.currentOperationalShiftId);
    setProgressShiftId((selected) => selected || String(current?.id || openedShifts[openedShifts.length - 1].id));
  }, [openedShifts, permit.currentOperationalShiftId]);

  const handleUpdated = useCallback((updated) => {
    if (updated?.id) onUpdated(updated);
    loadHistory();
  }, [loadHistory, onUpdated]);

  const performAction = async (name, pathname, { method = 'POST', body } = {}) => {
    setBusyAction(name);
    setError('');
    try {
      const response = await apiFetch(`/api/permit-planning/${permit.id}/${pathname}`, {
        method,
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Aksi operasional gagal.');
      const updated = result.data?.permit || result.data;
      handleUpdated(updated);
      showNotification(result.message || 'Aksi operasional berhasil.', 'success');
      return result;
    } catch (actionError) {
      setError(actionError.message);
      showNotification(actionError.message, 'error');
      return null;
    } finally {
      setBusyAction(false);
    }
  };

  const openLabel = permit.shiftOperationalStatus === 'TEMPORARILY_CLOSED'
    ? 'Buka Kembali Shift'
    : permit.shiftOperationalStatus === 'AWAITING_REISSUANCE'
      ? 'Terbitkan Ulang PTW'
      : 'Buka PTW';
  const canOpen = isOwnerPtwc && operationalPermit && permit.lifecycleStatus === 'ACTIVE'
    && ['AWAITING_OPENING', 'TEMPORARILY_CLOSED', 'AWAITING_REISSUANCE', 'NOT_OPENED', 'NOT_APPLICABLE'].includes(permit.shiftOperationalStatus);

  const handleOpen = () => performAction('open', 'open', {
    body: { formalPtwRequirementsConfirmed: openingConfirmed, remarks },
  });
  const handleClose = () => performAction('close', 'close', { body: { remarks } });
  const handleProgress = async () => {
    const result = await performAction('progress', 'progress', {
      method: 'PATCH',
      body: {
        percentage: Number(progressValue),
        remarks: progressRemarks,
        operationalShiftId: permit.shiftOperationalStatus === 'OPEN' ? null : Number(progressShiftId),
      },
    });
    if (result) {
      setProgressRemarks('');
      if (result.data?.completionRequired) setShowCompletion(true);
    }
  };
  const handleComplete = async () => {
    const result = await performAction('complete', 'complete', { body: {} });
    if (result) setShowCompletion(false);
  };
  const handleCorrection = async () => {
    const result = await performAction('correction', 'progress-correction', {
      body: { correctionOfId: Number(correctionOfId), percentage: Number(correctionValue), reason: correctionReason },
    });
    if (result) {
      setShowCorrection(false);
      setCorrectionReason('');
    }
  };

  const originalUpdates = (history?.progressUpdates || []).filter((update) => !update.isCorrection);

  const openCorrection = () => {
    const latest = originalUpdates[originalUpdates.length - 1];
    setCorrectionOfId(latest ? String(latest.id) : '');
    setCorrectionValue(String(Math.max(0, Number(permit.progressPercentage || 0) - 1)));
    setCorrectionReason('');
    setShowCorrection(true);
  };

  if (!operationalPermit) {
    return (
      <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-600">
        <p className="font-medium text-gray-800">Status operasional shift tidak tersedia</p>
        <p className="mt-1">Permit ini tidak memiliki Work Shift. Alur progress lama tetap digunakan dan data historis tidak dibuat ulang.</p>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-4 rounded-lg border border-primary/20 bg-primary/[0.03] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-quaternary">Shift &amp; Operational Monitoring</h3>
          <p className="text-xs text-gray-500">Status operasional tidak menggantikan konfirmasi keselamatan atau isolasi.</p>
        </div>
        <button type="button" onClick={loadHistory} className="text-xs font-medium text-primary hover:underline">
          Refresh riwayat
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Lifecycle</p>
          <div className="mt-1"><Badge value={permit.lifecycleStatus} labels={LIFECYCLE_LABELS} /></div>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Operational</p>
          <div className="mt-1"><Badge value={permit.shiftOperationalStatus} labels={OPERATIONAL_LABELS} /></div>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Work Shift</p>
          <p className="mt-1 text-sm font-semibold text-gray-800">{WORK_SHIFT_LABELS[permit.workShift]}</p>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Progress kumulatif</p>
          <p className="mt-1 text-lg font-bold text-primary">{permit.progressPercentage ?? 0}%</p>
          <p className="text-xs text-gray-500">{displayLabel(PROGRESS_LABELS, permit.workProgressStatus)}</p>
        </div>
      </div>

      {permit.lifecycleVerificationRequired && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Verifikasi administratif diperlukan: {permit.lifecycleVerificationReason || 'data lifecycle lama belum lengkap'}.
        </p>
      )}

      {error && <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {(canOpen || permit.shiftOperationalStatus === 'OPEN') && (
        <div className="rounded-md border border-gray-200 bg-white p-4">
          <SectionTitle>{canOpen ? openLabel : 'Shift sedang Open'}</SectionTitle>
          {canOpen ? (
            <div className="mt-3 space-y-3">
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={openingConfirmed}
                  onChange={(event) => setOpeningConfirmed(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary"
                />
                <span>Saya mengonfirmasi persyaratan pembukaan PTW formal telah dipenuhi.</span>
              </label>
              <textarea
                value={remarks}
                onChange={(event) => setRemarks(event.target.value)}
                rows={2}
                placeholder="Keterangan pembukaan / penerbitan ulang (opsional)"
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={handleOpen}
                disabled={!openingConfirmed || Boolean(busyAction)}
                className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === 'open' ? 'Memproses…' : openLabel}
              </button>
            </div>
          ) : (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-gray-600">Progress dapat dicatat beberapa kali. Penutupan sementara wajib disertai alasan.</p>
              <textarea
                value={remarks}
                onChange={(event) => setRemarks(event.target.value)}
                rows={2}
                placeholder="Alasan penutupan sementara *"
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={handleClose}
                disabled={!remarks.trim() || Boolean(busyAction)}
                className="rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === 'close' ? 'Memproses…' : 'Tutup Shift Sementara'}
              </button>
            </div>
          )}
        </div>
      )}

      {canReportProgress && (
        <div className="rounded-md border border-gray-200 bg-white p-4">
          <SectionTitle>Catat Progress Kumulatif</SectionTitle>
          <div className="mt-3 grid gap-3 sm:grid-cols-[140px_1fr]">
            <div>
              <label htmlFor={`progress-${permit.id}`} className="mb-1 block text-sm font-medium text-gray-700">Progress (%)</label>
              <input
                id={`progress-${permit.id}`}
                type="number"
                min={permit.lifecycleStatus === 'EXPIRED' ? 0 : permit.progressPercentage ?? 0}
                max={permit.lifecycleStatus === 'EXPIRED' ? 99 : 100}
                step={1}
                value={progressValue}
                onChange={(event) => setProgressValue(event.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor={`progress-remarks-${permit.id}`} className="mb-1 block text-sm font-medium text-gray-700">Keterangan *</label>
              <textarea
                id={`progress-remarks-${permit.id}`}
                rows={2}
                value={progressRemarks}
                onChange={(event) => setProgressRemarks(event.target.value)}
                placeholder="Wajib diisi, termasuk ketika progress tidak berubah"
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          {permit.shiftOperationalStatus !== 'OPEN' && (
            <div className="mt-3">
              <label htmlFor={`progress-shift-${permit.id}`} className="mb-1 block text-sm font-medium text-gray-700">Shift terlapor</label>
              <select
                id={`progress-shift-${permit.id}`}
                value={progressShiftId}
                onChange={(event) => setProgressShiftId(event.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm sm:max-w-sm"
              >
                <option value="">Pilih operational shift</option>
                {openedShifts.map((shift) => (
                  <option key={shift.id} value={shift.id}>
                    {formatWibDate(shift.shiftDate)} — {shift.shiftType} — {shift.compliance?.status || 'Tanpa compliance'}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500">Pelaporan terlambat tetap dicatat; rekaman missed tidak dihapus.</p>
            </div>
          )}
          <button
            type="button"
            onClick={handleProgress}
            disabled={!progressRemarks.trim() || (permit.shiftOperationalStatus !== 'OPEN' && !progressShiftId) || Boolean(busyAction)}
            className="mt-3 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === 'progress' ? 'Menyimpan…' : 'Simpan Progress'}
          </button>
        </div>
      )}

      {canComplete && (
        <button
          type="button"
          onClick={() => setShowCompletion(true)}
          className="w-full rounded-md bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800"
        >
          Konfirmasi &amp; Tutup Permit
        </button>
      )}

      {user?.role === 'ADMIN' && ['ACTIVE', 'EXPIRED'].includes(permit.lifecycleStatus) && (
        <button type="button" onClick={openCorrection} className="text-sm font-medium text-red-700 hover:underline">
          Koreksi Progress Turun (Admin)
        </button>
      )}

      <div>
        <button type="button" onClick={() => setShowHistory((visible) => !visible)} className="text-sm font-semibold text-primary hover:underline">
          {showHistory ? 'Sembunyikan' : 'Lihat'} riwayat shift, progress, dan audit
        </button>
        {loadingHistory && <p className="mt-2 text-sm text-gray-500">Memuat riwayat…</p>}
        {showHistory && history && (
          <div className="mt-3 max-h-[28rem] space-y-4 overflow-auto rounded-md border border-gray-200 bg-white p-3">
            <div>
              <SectionTitle>Operational Shifts</SectionTitle>
              {history.shifts.length === 0 ? <p className="mt-2 text-sm text-gray-500">Belum ada shift operasional.</p> : history.shifts.map((shift) => (
                <div key={shift.id} className="mt-2 rounded border border-gray-200 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>{formatWibDate(shift.shiftDate)} — {shift.shiftType}</strong>
                    <Badge value={shift.status} labels={OPERATIONAL_LABELS} />
                  </div>
                  <p className="mt-1 text-gray-600">Jadwal: {formatWibDateTime(shift.scheduledStart)} s/d {formatWibDateTime(shift.scheduledEnd)}</p>
                  <p className="text-gray-600">Dibuka: {formatWibDateTime(shift.openedAt)} oleh {shift.opener?.name || '—'} · Ditutup: {formatWibDateTime(shift.closedAt)}</p>
                  <p className="text-gray-600">Compliance: {shift.compliance?.status || '—'} · Reminder: {formatWibDateTime(shift.compliance?.reminderAt)} · Tenggat: {formatWibDateTime(shift.compliance?.dueAt)}</p>
                  <div className="mt-2">
                    {shift.sessions.map((session) => (
                      <p key={session.id} className="text-gray-600">Segment {session.segmentNumber}: {formatWibDateTime(session.openedAt)}–{formatWibDateTime(session.closedAt)} oleh {session.opener?.name || '—'}</p>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div>
              <SectionTitle>Progress Updates</SectionTitle>
              {history.progressUpdates.length === 0 ? <p className="mt-2 text-sm text-gray-500">Belum ada progress.</p> : history.progressUpdates.map((update) => (
                <div key={update.id} className="mt-2 border-b border-gray-100 pb-2 text-xs last:border-0">
                  <strong>{update.previousPercentage}% → {update.newPercentage}%</strong> {update.isCorrection && <span className="font-semibold text-red-700">(koreksi Admin)</span>}
                  <p className="text-gray-600">{update.remarks}</p>
                  <p className="text-gray-500">{formatWibDateTime(update.actualUpdatedAt)} · {update.updater?.name} ({update.updater?.role}) · {update.shift ? `${formatWibDate(update.shift.shiftDate)} ${update.shift.shiftType}` : 'legacy'}</p>
                  {update.correctionReason && <p className="text-red-700">Alasan koreksi: {update.correctionReason}</p>}
                </div>
              ))}
            </div>
            <div>
              <SectionTitle>Status Audit</SectionTitle>
              {history.statusHistory.length === 0 ? <p className="mt-2 text-sm text-gray-500">Belum ada audit status.</p> : history.statusHistory.map((entry) => (
                <div key={entry.id} className="mt-2 border-b border-gray-100 pb-2 text-xs last:border-0">
                  <strong>{entry.action || entry.toStatus || 'UPDATE'}</strong>{' '}
                  {entry.fromStatus || '—'} → {entry.toStatus || '—'}
                  {(entry.previousProgress != null || entry.newProgress != null) && (
                    <p className="text-gray-600">Progress: {entry.previousProgress ?? '—'}% → {entry.newProgress ?? '—'}%</p>
                  )}
                  <p className="text-gray-600">{entry.reason || entry.details || '—'}</p>
                  <p className="text-gray-500">{formatWibDateTime(entry.effectiveAt || entry.createdAt)} · {entry.actor?.name || 'Sistem'} ({entry.actor?.role || 'AUTOMATIC'}) · {entry.source || 'MANUAL'}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={showCompletion}
        onClose={() => setShowCompletion(false)}
        onConfirm={handleComplete}
        title="Konfirmasi Penutupan Permanen"
        message="Progress 100% akan mengubah permit menjadi Closed, menutup operational status, dan mengakhiri session aktif. Pastikan pekerjaan benar-benar selesai."
        confirmText="Confirm & Close Permit"
        cancelText="Cancel"
        type="warning"
      />

      <ConfirmModal
        isOpen={showCorrection}
        onClose={() => setShowCorrection(false)}
        onConfirm={handleCorrection}
        title="Koreksi Progress Admin"
        message="Koreksi turun tidak menghapus progress asli dan akan dicatat sebagai audit terpisah."
        confirmText="Simpan Koreksi"
        cancelText="Cancel"
        type="danger"
      >
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Referensi progress update</label>
            <select value={correctionOfId} onChange={(event) => setCorrectionOfId(event.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm">
              {originalUpdates.map((update) => (
                <option key={update.id} value={update.id}>#{update.id} — {update.newPercentage}% — {formatWibDateTime(update.actualUpdatedAt)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Progress terkoreksi (0–{Math.max(0, Number(permit.progressPercentage || 0) - 1)}%)</label>
            <input type="number" min={0} max={Math.max(0, Number(permit.progressPercentage || 0) - 1)} value={correctionValue} onChange={(event) => setCorrectionValue(event.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">Alasan wajib</label>
            <textarea rows={3} value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
          </div>
        </div>
      </ConfirmModal>
    </div>
  );
}
