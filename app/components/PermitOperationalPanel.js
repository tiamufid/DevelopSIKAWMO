'use client';

import { useCallback, useEffect, useState } from 'react';
import ConfirmModal from './ConfirmModal';
import useWorkShiftConfiguration from './useWorkShiftConfiguration';
import { apiFetch } from '@/lib/clientApi';
import { isWithinApprovedValidity, needsOperationalVerification } from '@/lib/permitLifecycle';
import { isSameOperationalShift, isShiftEnabled, resolveOperationalShift } from '@/lib/operationalShift';
import {
  LIFECYCLE_LABELS,
  OPERATIONAL_LABELS,
  workProgressLabel,
  WORK_SHIFT_LABELS,
  displayLabel, formatCumulativeProgress,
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

const HISTORY = { mode: 'history', label: 'View History' };
const TERMINAL = ['CLOSED', 'EXPIRED', 'CANCELLED'];

export function getPermitOperationalActions(permit, user, configuration, at = new Date()) {
  if (TERMINAL.includes(permit.lifecycleStatus)) return [HISTORY];
  if (!['APPROVED', 'ACTIVE'].includes(permit.lifecycleStatus)) return [];
  const isOwner = user?.role === 'PTWC' && (permit.userId === user.id || permit.ptwcAssignedBy === user.id);
  if (needsOperationalVerification(permit)) {
    return user?.role === 'ADMIN' || isOwner ? [{ mode: 'verify', label: 'Administrative Verification' }] : [];
  }
  const status = permit.shiftOperationalStatus;
  const actions = status === 'TEMPORARILY_CLOSED' ? [HISTORY] : [];
  if (!isOwner || permit.lifecycleStatus !== 'ACTIVE' || !isWithinApprovedValidity(permit, at)) return actions;
  if (status === 'OPEN' && permit.currentOperationalSessionId && at < new Date(permit.currentOperationalShift?.scheduledEnd)) {
    if (permit.progressPercentage === 100 && permit.workProgressStatus === 'COMPLETED') {
      return [{ mode: 'complete', label: 'Confirm Permanent Closure' }];
    }
    return [{ mode: 'progress', label: 'Update Progress' }, { mode: 'close', label: 'Close Current Shift' }];
  }
  if (permit.progressPercentage === 100 || permit.workProgressStatus === 'COMPLETED') return actions;
  const window = resolveOperationalShift(at);
  if (!isShiftEnabled(configuration, permit.workShift) || window.shiftType !== permit.workShift) return actions;
  if (status === 'AWAITING_OPENING') return [{ mode: 'open', label: 'Open Permit' }];
  if (status === 'AWAITING_REISSUANCE') return [{ mode: 'open', label: 'Re-Issue Permit' }];
  if (status === 'TEMPORARILY_CLOSED' && isSameOperationalShift(permit.currentOperationalShift, window)) {
    return [...actions, { mode: 'open', label: 'Reopen Permit' }];
  }
  return actions;
}

export default function PermitOperationalPanel({ permit, user, configuration, mode, onUpdated, showNotification }) {
  const [history, setHistory] = useState(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [openingConfirmed, setOpeningConfirmed] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [progressValue, setProgressValue] = useState(String(permit.progressPercentage ?? 0));
  const [progressRemarks, setProgressRemarks] = useState('');
  const [verificationShift, setVerificationShift] = useState(permit.workShift || '');
  const [recordsReviewed, setRecordsReviewed] = useState(false);
  const [documentReference, setDocumentReference] = useState('');
  const [neverOpened, setNeverOpened] = useState(false);
  const [approvedStart, setApprovedStart] = useState('');
  const [approvedEnd, setApprovedEnd] = useState('');
  const [verifiedProgress, setVerifiedProgress] = useState('');
  const [historicalEvidence, setHistoricalEvidence] = useState('');
  const [showCompletion, setShowCompletion] = useState(false);
  const [showClose, setShowClose] = useState(false);
  const [showCorrection, setShowCorrection] = useState(false);
  const [correctionOfId, setCorrectionOfId] = useState('');
  const [correctionValue, setCorrectionValue] = useState('0');
  const [correctionReason, setCorrectionReason] = useState('');
  const [showHistory, setShowHistory] = useState(mode === 'history');

  const actions = getPermitOperationalActions(permit, user, configuration);
  const allows = (key) => (!mode || mode === key) && actions.some((action) => action.mode === key);
  const canVerify = allows('verify');
  const {
    configuration: verificationConfiguration,
    options: verificationShiftOptions,
    error: verificationConfigurationError,
  } = useWorkShiftConfiguration(canVerify);
  const canOpen = allows('open');
  const openLabel = actions.find((action) => action.mode === 'open')?.label;
  const canReportProgress = allows('progress');
  const canComplete = allows('complete');
  const canCorrect = !mode && user?.role === 'ADMIN' && permit.lifecycleStatus === 'ACTIVE'
    && !permit.lifecycleVerificationRequired && permit.progressPercentage > 0;
  const percentage = Number(progressValue);
  const validProgress = progressValue !== '' && Number.isInteger(percentage)
    && percentage >= (permit.progressPercentage ?? 0) && percentage <= 100 && progressRemarks.trim();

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
    if (showHistory || canCorrect) loadHistory();
  }, [loadHistory, showHistory, canCorrect]);

  useEffect(() => {
    setProgressValue(String(permit.progressPercentage ?? 0));
    setOpeningConfirmed(false);
    setRemarks('');
    setProgressRemarks('');
    setError('');
  }, [permit.id, permit.progressPercentage, permit.lifecycleStatus, permit.shiftOperationalStatus]);

  const handleUpdated = (updated) => {
    if (updated?.id) onUpdated(updated);
    if (showHistory || canCorrect) loadHistory();
  };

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
      if (result.data?.blockers?.length) setError(result.data.blockers.join(", "));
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

  const handleOpen = () => performAction('open', 'open', {
    body: { formalPtwRequirementsConfirmed: openingConfirmed, remarks, expectedStatus: permit.shiftOperationalStatus },
  });
  const handleClose = async () => {
    if (busyAction || !remarks.trim()) return;
    const result = await performAction('close', 'close', {
      body: { confirmed: true, remarks, operationalSessionId: permit.currentOperationalSessionId },
    });
    if (result) setShowClose(false);
  };
  const saveProgress = (confirmCompletion = false) => performAction('progress', 'progress', {
    method: 'PATCH',
    body: {
      percentage,
      remarks: progressRemarks,
      confirmCompletion,
      operationalShiftId: permit.currentOperationalShiftId,
      operationalSessionId: permit.currentOperationalSessionId,
    },
  });
  const handleProgress = async (event) => {
    event.preventDefault();
    if (!validProgress || busyAction) return;
    if (percentage === 100) setShowCompletion(true);
    else await saveProgress();
  };
  const handleComplete = async () => {
    if (busyAction) return;
    const result = canComplete
      ? await performAction('complete', 'complete', { body: { confirmCompletion: true } })
      : await saveProgress(true);
    if (result) setShowCompletion(false);
  };
  const handleVerification = () => performAction('verify', 'verify-legacy', {
    body: {
      workShift: verificationShift || null,
      remarks,
      recordsReviewed,
      documentReference,
      neverOpened,
      approvedValidityStart: approvedStart ? `${approvedStart}+07:00` : null,
      approvedValidityEnd: approvedEnd ? `${approvedEnd}+07:00` : null,
      progressPercentage: verifiedProgress === '' ? null : Number(verifiedProgress),
      historicalEvidence,
    },
  });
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

  return (
    <div className="mt-4 space-y-4 rounded-lg border border-primary/20 bg-primary/[0.03] p-4">
      {!mode && <h3 className="font-semibold text-quaternary">Shift &amp; Operational Monitoring</h3>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Lifecycle</p>
          <div className="mt-1"><Badge value={permit.lifecycleStatus} labels={LIFECYCLE_LABELS} /></div>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Operational</p>
          <div className="mt-1"><Badge value={needsOperationalVerification(permit) ? null : permit.shiftOperationalStatus} labels={OPERATIONAL_LABELS} /></div>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Work Shift</p>
          <p className="mt-1 text-sm font-semibold text-gray-800">{displayLabel(WORK_SHIFT_LABELS, permit.workShift, 'Unassigned')}</p>
        </div>
        <div className="rounded-md border border-gray-200 bg-white p-3">
          <p className="text-xs text-gray-500">Previous Cumulative Progress</p>
          <p className="mt-1 text-lg font-bold text-primary">{formatCumulativeProgress(permit.progressPercentage)}</p>
          <p className="text-xs text-gray-500">{workProgressLabel(permit)}</p>
        </div>
      </div>

      {needsOperationalVerification(permit) && (
        <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Verifikasi administratif diperlukan: {permit.lifecycleVerificationReason || 'data lifecycle lama belum lengkap'}.
        </p>
      )}

      {error && <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {canVerify && (
        <div className="space-y-3 rounded-md border border-gray-200 bg-white p-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              Awal masa berlaku yang disetujui (WIB)
              {permit.approvedValidityStart ? <strong className="block">{formatWibDateTime(permit.approvedValidityStart)}</strong> : (
                <input type="datetime-local" value={approvedStart} onChange={(event) => setApprovedStart(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
              )}
            </label>
            <label className="block">
              Akhir masa berlaku yang disetujui (WIB)
              {permit.approvedValidityEnd ? <strong className="block">{formatWibDateTime(permit.approvedValidityEnd)}</strong> : (
                <input type="datetime-local" value={approvedEnd} onChange={(event) => setApprovedEnd(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
              )}
            </label>
          </div>
          <label className="block">
            Assigned Work Shift
            <select value={verificationShift} disabled={Boolean(permit.workShift) || !verificationConfiguration} onChange={(event) => setVerificationShift(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2">
              <option value="">Belum dapat diverifikasi</option>
              {verificationShiftOptions.map(({ value, label, disabled }) => (
                <option key={value} value={value} disabled={disabled}>{label}</option>
              ))}
            </select>
          </label>
          {verificationConfigurationError && <p role="alert" className="text-red-700">Konfigurasi shift gagal dimuat.</p>}
          {!verificationConfiguration && !verificationConfigurationError && <p role="status">Memuat konfigurasi shift…</p>}
          {permit.progressPercentage == null && (
            <label className="block">
              Progres kumulatif yang tercatat (%)
              <input type="number" min={0} max={100} step={1} value={verifiedProgress} placeholder="Not Verified" onChange={(event) => setVerifiedProgress(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
            </label>
          )}
          <label className="block">
            Referensi dokumen sumber
            <input value={documentReference} onChange={(event) => setDocumentReference(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={recordsReviewed} onChange={(event) => setRecordsReviewed(event.target.checked)} />
            Saya telah memeriksa dokumen persetujuan, masa berlaku, penetapan shift, dan riwayat operasi.
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={neverOpened} onChange={(event) => setNeverOpened(event.target.checked)} />
            Dokumen memastikan permit belum pernah dibuka.
          </label>
          <label className="block">
            Catatan verifikasi
            <textarea rows={3} value={remarks} onChange={(event) => setRemarks(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
          </label>
          <label className="block">
            Bukti operasi sebelumnya (jika tersedia)
            <textarea rows={2} value={historicalEvidence} onChange={(event) => setHistoricalEvidence(event.target.value)} className="mt-1 block w-full rounded-md border border-gray-300 p-2" />
          </label>
          <button type="button" onClick={handleVerification} disabled={!recordsReviewed || !documentReference.trim() || !remarks.trim() || Boolean(busyAction)} className="rounded-md bg-primary px-4 py-2 font-semibold text-white disabled:opacity-50">
            Simpan Verifikasi
          </button>
        </div>
      )}

      {(canOpen || allows('close')) && (
        <div className="rounded-md border border-gray-200 bg-white p-4">
          <SectionTitle>{canOpen ? openLabel : 'Close Current Shift'}</SectionTitle>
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
                onClick={() => setShowClose(true)}
                disabled={!remarks.trim() || Boolean(busyAction)}
                className="rounded-md bg-orange-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                Close Current Shift
              </button>
            </div>
          )}
        </div>
      )}

      {canReportProgress && (
        <form onSubmit={handleProgress} className="rounded-md border border-gray-200 bg-white p-4">
          <SectionTitle>Current Cumulative Progress</SectionTitle>
          <div className="mt-3 grid gap-3 sm:grid-cols-[140px_1fr]">
            <div>
              <label htmlFor={`progress-${permit.id}`} className="mb-1 block text-sm font-medium text-gray-700">Progress (%)</label>
              <input
                id={`progress-${permit.id}`}
                type="number"
                min={permit.progressPercentage ?? 0}
                max={100}
                required
                step={1}
                value={progressValue}
                onChange={(event) => setProgressValue(event.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor={`progress-remarks-${permit.id}`} className="mb-1 block text-sm font-medium text-gray-700">Progress Remarks *</label>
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
          <progress aria-label="Current Cumulative Progress" max={100} value={percentage || 0} className="mt-3 w-full accent-primary" />
          <button type="submit" disabled={!validProgress || Boolean(busyAction)} className="mt-3 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {busyAction ? 'Menyimpan...' : 'Save Progress'}
          </button>
        </form>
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

      {canCorrect && originalUpdates.length > 0 && (
        <button type="button" onClick={openCorrection} className="text-sm font-medium text-red-700 hover:underline">
          Koreksi Progress Turun (Admin)
        </button>
      )}

      {(!mode || mode === 'history') && <div>
        {!mode && <button type="button" onClick={() => setShowHistory((visible) => !visible)} className="text-sm font-semibold text-primary hover:underline">
          {showHistory ? 'Sembunyikan' : 'Lihat'} riwayat shift, progress, dan audit
        </button>}
        {showHistory && loadingHistory && <p className="mt-2 text-sm text-gray-500">Memuat riwayat…</p>}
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
      </div>}

      <ConfirmModal
        isOpen={showClose}
        onClose={() => { if (!busyAction) setShowClose(false); }}
        onConfirm={handleClose}
        confirmDisabled={Boolean(busyAction)}
        title="Konfirmasi Penutupan Shift"
        message="Sesi saat ini akan ditutup sementara. Progres kumulatif dan riwayat permit tetap tersimpan."
        confirmText="Close Current Shift"
        type="warning"
      />

      <ConfirmModal
        isOpen={showCompletion}
        onClose={() => { if (!busyAction) setShowCompletion(false); }}
        confirmDisabled={Boolean(busyAction)}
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
