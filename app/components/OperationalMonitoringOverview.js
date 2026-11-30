'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import OperationalConfigurationPanel from './OperationalConfigurationPanel';
import {
  LIFECYCLE_LABELS,
  OPERATIONAL_LABELS,
  PROGRESS_LABELS,
  WORK_SHIFT_LABELS,
  displayLabel, formatCumulativeProgress,
  formatWibDate,
  formatWibDateTime,
  getWibClock,
} from '@/lib/permitDisplay';

const LIFECYCLE_CARDS = [
  { key: 'total', label: 'Total', filter: null, color: 'border-l-primary', value: 'text-quaternary' },
  { key: 'draft', label: 'Draft', filter: 'DRAFT', color: 'border-l-gray-400', value: 'text-gray-700' },
  { key: 'pendingApproval', label: 'Pending Approval', filter: 'PENDING_APPROVAL', color: 'border-l-yellow-500', value: 'text-yellow-700' },
  { key: 'fullyApproved', label: 'Fully Approved', filter: 'APPROVED', color: 'border-l-green-500', value: 'text-green-700' },
  { key: 'active', label: 'Active', filter: 'ACTIVE', color: 'border-l-secondary', value: 'text-secondary' },
  { key: 'rejected', label: 'Rejected', filter: 'REJECTED', color: 'border-l-red-500', value: 'text-red-700' },
  { key: 'closed', label: 'Closed', filter: 'CLOSED', color: 'border-l-quaternary', value: 'text-quaternary' },
  { key: 'expired', label: 'Expired', filter: 'EXPIRED', color: 'border-l-orange-500', value: 'text-orange-700' },
  { key: 'cancelled', label: 'Cancelled', filter: 'CANCELLED', color: 'border-l-gray-500', value: 'text-gray-700' },
];

const OPERATIONAL_CARDS = [
  { key: 'open', label: 'Currently Open', status: 'OPEN', color: 'border-l-green-600', value: 'text-green-700' },
  { key: 'temporarilyClosed', label: 'Temporarily Closed', status: 'TEMPORARILY_CLOSED', color: 'border-l-orange-500', value: 'text-orange-700' },
  { key: 'awaitingOpening', label: 'Awaiting Opening', status: 'AWAITING_OPENING', color: 'border-l-yellow-500', value: 'text-yellow-700' },
  { key: 'awaitingReissuance', label: 'Awaiting Re-Issuance', status: 'AWAITING_REISSUANCE', color: 'border-l-amber-600', value: 'text-amber-700' },
  { key: 'verificationRequired', label: 'Verification Required', status: 'VERIFICATION', color: 'border-l-red-600', value: 'text-red-700' },
];

function StatusBadge({ value, labels }) {
  const styles = {
    ACTIVE: 'bg-green-100 text-green-800',
    OPEN: 'bg-green-100 text-green-800',
    APPROVED: 'bg-green-100 text-green-800',
    CLOSED: 'bg-gray-100 text-gray-700',
    EXPIRED: 'bg-orange-100 text-orange-800',
    REJECTED: 'bg-red-100 text-red-800',
    CANCELLED: 'bg-gray-100 text-gray-600',
    VERIFICATION: 'bg-red-100 text-red-800',
    AWAITING_OPENING: 'bg-yellow-100 text-yellow-800',
    TEMPORARILY_CLOSED: 'bg-orange-100 text-orange-800',
    AWAITING_REISSUANCE: 'bg-amber-100 text-amber-800',
  };
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${styles[value] || 'bg-blue-50 text-blue-700'}`}>{displayLabel(labels, value)}</span>;
}

function requiresOperationalVerification(permit) {
  if (permit.lifecycleStatus !== 'ACTIVE') return false;
  return permit.lifecycleVerificationRequired || !['OPEN', 'TEMPORARILY_CLOSED', 'AWAITING_OPENING', 'AWAITING_REISSUANCE', 'NOT_APPLICABLE'].includes(permit.shiftOperationalStatus);
}

export default function OperationalMonitoringOverview({ data, user, onRefresh, onSelectPermit, showNotification }) {
  const [now, setNow] = useState(() => new Date(data.serverTime || Date.now()));
  const [lastRefresh, setLastRefresh] = useState(data.serverTime || null);
  const [lifecycleFilter, setLifecycleFilter] = useState('');
  const [operationalFilter, setOperationalFilter] = useState('');
  const [shiftFilter, setShiftFilter] = useState('');
  const [areaFilter, setAreaFilter] = useState('');
  const [search, setSearch] = useState('');
  const router = useRouter();

  useEffect(() => {
    setNow(new Date(data.serverTime || Date.now()));
    setLastRefresh(data.serverTime || null);
  }, [data.serverTime]);

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  const monitoring = data.monitoring;
  const stats = data.stats;
  const clock = getWibClock(now);
  const areas = useMemo(() => [...new Set(data.permits.map((permit) => permit.areaName).filter(Boolean))].sort(), [data.permits]);

  const filteredPermits = useMemo(() => data.permits.filter((permit) => {
    if (lifecycleFilter && permit.lifecycleStatus !== lifecycleFilter) return false;
    if (operationalFilter === 'VERIFICATION') {
      if (!requiresOperationalVerification(permit)) return false;
    } else if (operationalFilter && permit.shiftOperationalStatus !== operationalFilter) return false;
    if (shiftFilter && permit.workShift !== shiftFilter) return false;
    if (areaFilter && permit.areaName !== areaFilter) return false;
    if (search) {
      const haystack = `${permit.permitNumber || ''} ${permit.workDescription || ''} ${permit.workLocation || ''} ${permit.user?.name || ''}`.toLowerCase();
      if (!haystack.includes(search.toLowerCase())) return false;
    }
    return true;
  }), [data.permits, lifecycleFilter, operationalFilter, shiftFilter, areaFilter, search]);

  const refresh = () => {
    onRefresh();
    setLastRefresh(new Date().toISOString());
  };

  const clearFilters = () => {
    setLifecycleFilter('');
    setOperationalFilter('');
    setShiftFilter('');
    setAreaFilter('');
    setSearch('');
  };

  const shiftSummary = (type) => {
    const summary = monitoring.shiftSummary[type];
    return (
      <div key={type} className="rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex items-center justify-between">
          <div><p className="font-semibold text-quaternary">{type === 'DAY' ? 'Day Shift' : 'Night Shift'}</p><p className="text-xs text-gray-500">{WORK_SHIFT_LABELS[type]}</p></div>
          <p className="text-2xl font-bold text-primary">{summary.total}</p>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <p><span className="text-gray-500">Open:</span> <strong>{summary.open}</strong></p>
          <p><span className="text-gray-500">Tutup sementara:</span> <strong>{summary.temporarilyClosed}</strong></p>
          <p><span className="text-gray-500">Menunggu buka:</span> <strong>{summary.awaitingOpening}</strong></p>
          <p><span className="text-gray-500">Re-issuance:</span> <strong>{summary.awaitingReissuance}</strong></p>
        </div>
        <p className="mt-2 text-xs text-gray-500">Setiap permit dihitung sekali pada shift yang ditetapkan.</p>
      </div>
    );
  };

  return (
    <section className="space-y-6">
      <div className="overflow-hidden rounded-2xl bg-quaternary text-white shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-6 p-6">
          <div>
            <p className="text-xs uppercase tracking-widest text-white/60">Waktu operasional</p>
            <p className="mt-1 text-3xl font-bold tabular-nums">{clock.time} <span className="text-lg font-medium">WIB</span></p>
            <p className="text-sm text-white/75">{formatWibDate(clock.date)} · Asia/Jakarta (UTC+7)</p>
          </div>
          <div className="rounded-xl bg-white/10 px-5 py-4">
            <p className="text-xs text-white/60">Current Shift</p>
            <p className="mt-1 text-xl font-semibold">{clock.shiftType === 'DAY' ? 'Day Shift' : 'Night Shift'}</p>
            <p className="text-xs text-white/75">Shift date: {clock.shiftDate}</p>
            <p className="text-xs text-white/75">Scheduled: {clock.scheduledStart} – {clock.scheduledEnd}</p>
          </div>
          <div className="rounded-xl bg-white/10 px-5 py-4">
            <p className="text-xs text-white/60">Last refresh</p>
            <p className="mt-1 text-sm font-semibold">{lastRefresh ? formatWibDateTime(lastRefresh) : '—'}</p>
            <button type="button" onClick={refresh} className="mt-3 rounded-md bg-white px-3 py-1.5 text-xs font-semibold text-quaternary hover:bg-white/90">Refresh data</button>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-quaternary">Permit Lifecycle</h2>
          <p className="text-xs text-gray-500">Klik kartu untuk memfilter tabel.</p>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-9">
          {LIFECYCLE_CARDS.map((card) => (
            <button
              type="button"
              key={card.key}
              onClick={() => { setLifecycleFilter(card.filter || ''); setOperationalFilter(''); }}
              className={`rounded-xl border border-gray-200 border-l-4 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${card.color} ${lifecycleFilter === (card.filter || '') && card.key !== 'total' ? 'ring-2 ring-primary/30' : ''}`}
            >
              <p className="text-xs font-medium text-gray-600">{card.label}</p>
              <p className={`mt-1 text-2xl font-bold ${card.value}`}>{stats[card.key]}</p>
              {card.key === 'fullyApproved' && <p className="mt-1 text-[10px] text-gray-500">All Approved (AA + SC): {stats.allApproved}</p>}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-quaternary">Shift Operational Status</h2>
          <p className={`text-xs font-semibold ${monitoring.reconciliation.balanced ? 'text-green-700' : 'text-red-700'}`}>
            Active reconciliation: {monitoring.reconciliation.categorized}/{monitoring.reconciliation.active} {monitoring.reconciliation.balanced ? 'seimbang' : 'perlu verifikasi'}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {OPERATIONAL_CARDS.map((card) => (
            <button
              type="button"
              key={card.key}
              onClick={() => { setOperationalFilter(card.status); setLifecycleFilter('ACTIVE'); }}
              className={`rounded-xl border border-gray-200 border-l-4 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${card.color}`}
            >
              <p className="text-xs font-medium text-gray-600">{card.label}</p>
              <p className={`mt-1 text-2xl font-bold ${card.value}`}>{monitoring.operational[card.key]}</p>
              <p className="mt-1 text-[10px] text-gray-500">Active permits only</p>
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {shiftSummary('DAY')}
        {shiftSummary('NIGHT')}
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <p className="font-semibold text-quaternary">Compliance Shift</p>
          <div className="mt-3 space-y-2 text-sm">
            {['ON_TIME', 'MISSED', 'PENDING', 'NOT_RECORDED'].map((status) => (
              <p key={status} className="flex justify-between"><span className="text-gray-600">{status.replaceAll('_', ' ')}</span><strong>{monitoring.analytics.compliance[status] || 0}</strong></p>
            ))}
          </div>
          <p className="mt-2 text-xs text-gray-500">Denominator: unique operational shift, bukan session segment.</p>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-quaternary">Attention Alerts</h2>
            <span className="rounded-full bg-tertiary px-3 py-1 text-xs font-semibold">{monitoring.alerts.length}</span>
          </div>
          {monitoring.alerts.length === 0 ? (
            <p className="mt-4 rounded-lg bg-green-50 p-4 text-sm text-green-800">Tidak ada alert operasional aktif.</p>
          ) : (
            <div className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">
              {monitoring.alerts.map((alert, index) => (
                <button
                  type="button"
                  key={`${alert.permitId}-${alert.type}-${index}`}
                  onClick={() => onSelectPermit(data.permits.find((permit) => permit.id === alert.permitId))}
                  className={`w-full rounded-lg border p-3 text-left ${alert.severity === 'critical' ? 'border-red-200 bg-red-50' : alert.severity === 'warning' ? 'border-amber-200 bg-amber-50' : 'border-blue-200 bg-blue-50'}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div><p className="text-sm font-semibold text-gray-900">{alert.title}</p><p className="mt-0.5 text-xs text-gray-600">{alert.message}</p></div>
                    <span className="whitespace-nowrap text-xs font-semibold text-gray-700">{alert.permitNumber}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-gray-500">{alert.location}</p>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="font-semibold text-quaternary">Analytics</h2>
          <p className="mt-1 text-xs text-gray-500">Rata-rata progress Active: <strong>{formatCumulativeProgress(monitoring.analytics.averageActiveProgress)}</strong></p>
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Work Type</p>
            {Object.entries(monitoring.analytics.workTypes).map(([type, count]) => (
              <p key={type} className="mt-1 flex justify-between text-sm"><span>{type.replaceAll('_', ' ')}</span><strong>{count}</strong></p>
            ))}
          </div>
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Area Aktif</p>
            {Object.keys(monitoring.analytics.activeAreas).length === 0 ? <p className="mt-1 text-sm text-gray-500">Tidak ada permit Active.</p> : Object.entries(monitoring.analytics.activeAreas).map(([area, count]) => (
              <p key={area} className="mt-1 flex justify-between text-sm"><span>{area}</span><strong>{count}</strong></p>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-200 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-semibold text-quaternary">Monitoring Permits</h2><p className="text-xs text-gray-500">Filter lifecycle, operational, shift, area, dan pencarian bersifat independen.</p></div>
            <button type="button" onClick={() => router.push('/permitplanning')} className="text-sm font-semibold text-primary hover:underline">Buka Work Permit Planning</button>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-6">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari nomor/deskripsi/lokasi" className="rounded-md border border-gray-300 px-3 py-2 text-sm" />
            <select value={lifecycleFilter} onChange={(event) => setLifecycleFilter(event.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
              <option value="">Semua Lifecycle</option>
              {Object.entries(LIFECYCLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select value={operationalFilter} onChange={(event) => setOperationalFilter(event.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
              <option value="">Semua Operational</option>
              <option value="VERIFICATION">Verification Required</option>
              {Object.entries(OPERATIONAL_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select value={shiftFilter} onChange={(event) => setShiftFilter(event.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
              <option value="">Semua Shift</option>
              <option value="DAY">Day</option><option value="NIGHT">Night</option>
            </select>
            <select value={areaFilter} onChange={(event) => setAreaFilter(event.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
              <option value="">Semua Area</option>
              {areas.map((area) => <option key={area} value={area}>{area}</option>)}
            </select>
            <button type="button" onClick={clearFilters} className="rounded-md bg-gray-100 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-200">Clear Filters</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500"><tr>
              {['Permit', 'Area / Lokasi', 'Lifecycle', 'Operational', 'Shift', 'Progress', 'Approved Validity', 'Actions'].map((heading) => <th key={heading} className="px-4 py-3 text-left">{heading}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {filteredPermits.map((permit) => (
                <tr key={permit.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3"><p className="font-semibold text-gray-900">{permit.permitNumber || `#${permit.id}`}</p><p className="max-w-xs truncate text-xs text-gray-500">{permit.workDescription}</p></td>
                  <td className="px-4 py-3"><p>{permit.areaName || '—'}</p><p className="max-w-xs truncate text-xs text-gray-500">{permit.workLocation || permit.zone || '—'}</p></td>
                  <td className="px-4 py-3"><StatusBadge value={permit.lifecycleStatus} labels={LIFECYCLE_LABELS} /></td>
                  <td className="px-4 py-3"><StatusBadge value={requiresOperationalVerification(permit) ? 'VERIFICATION' : permit.shiftOperationalStatus} labels={OPERATIONAL_LABELS} />{requiresOperationalVerification(permit) && <p className="mt-1 max-w-xs text-[11px] text-red-700">{permit.lifecycleVerificationReason || 'Status operasional perlu diverifikasi.'}</p>}</td>
                  <td className="px-4 py-3 text-xs">{permit.workShift || '—'}</td>
                  <td className="px-4 py-3"><p className="font-semibold">{formatCumulativeProgress(permit.progressPercentage)}</p><p className="text-xs text-gray-500">{displayLabel(PROGRESS_LABELS, permit.workProgressStatus)}</p></td>
                  <td className="px-4 py-3 text-xs"><p>{formatWibDate(permit.approvedValidityStart)}</p><p className="text-gray-500">s/d {formatWibDate(permit.approvedValidityEnd)}</p></td>
                  <td className="px-4 py-3"><button type="button" onClick={() => onSelectPermit(permit)} className="font-semibold text-primary hover:underline">Detail</button></td>
                </tr>
              ))}
              {filteredPermits.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center text-gray-500">Tidak ada permit yang cocok dengan filter.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <OperationalConfigurationPanel user={user} showNotification={showNotification} />
    </section>
  );
}
