"use client";

import { useState, useEffect } from "react";
import withAuth from "../components/withAuth";
import { useRouter } from "next/navigation";
import ApprovalPanel from "../components/ApprovalPanel";
import PermitSubmitButton from "../components/PermitSubmitButton";
import NotificationToast from "../components/NotificationToast";
import LoadingSpinner from "../components/LoadingSpinner";
import OperationalMonitoringOverview from "../components/OperationalMonitoringOverview";
import { apiFetch } from "@/lib/clientApi";
import { LIFECYCLE_LABELS, OPERATIONAL_LABELS, displayLabel, formatCumulativeProgress, formatWibDateTime } from "@/lib/permitDisplay";

function Dashboard({ user }) {
  const [dashboardData, setDashboardData] = useState(null);
  const [selectedPermit, setSelectedPermit] = useState(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [notification, setNotification] = useState(null);
  const router = useRouter();

  const showNotification = (message, type = "success") => setNotification({ message, type });

  const fetchDashboardData = async () => {
    if (!user) return;
    try {
      setDataLoading(true);
      const response = await apiFetch('/api/dashboard/permits', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Gagal memuat dashboard.');
      setDashboardData(result.data);
      setSelectedPermit((current) => current
        ? result.data.permits.find((permit) => permit.id === current.id) || current
        : null);
    } catch (error) {
      showNotification(error.message, 'error');
    } finally {
      setDataLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, [user]);

  const handlePermitAction = (updatedPermit, message) => {
    showNotification(message, 'success');
    fetchDashboardData();
    if (selectedPermit?.id === updatedPermit.id) setSelectedPermit(updatedPermit);
  };

  const getRoleDescription = (role) => ({
    PTWC: 'Permit to Work Controller',
    AA: 'Area Authority',
    SC: 'Site Controller',
    ADMIN: 'Administrator',
    PA: 'Performing Authority',
  }[role] || 'Verification Required');

  const getStatusBadge = (status) => {
    const styles = {
      DRAFT: 'bg-gray-500',
      PENDING_PTWC: 'bg-purple-600',
      PENDING_AA_APPROVAL: 'bg-yellow-600',
      PENDING_SC_APPROVAL: 'bg-blue-600',
      AA_APPROVED: 'bg-quaternary',
      FULLY_APPROVED: 'bg-secondary',
      ACTIVE: 'bg-secondary',
      REJECTED_BY_AA: 'bg-primary',
      REJECTED_BY_SC: 'bg-primary',
      COMPLETED: 'bg-quaternary',
      CLOSED: 'bg-quaternary',
      EXPIRED: 'bg-orange-600',
      CANCELLED: 'bg-gray-600',
    };
    return <span className={`inline-flex rounded-full px-3 py-1 text-xs font-semibold text-white shadow-sm ${styles[status] || 'bg-gray-500'}`}>{status ? status.replaceAll('_', ' ') : 'Verification Required'}</span>;
  };

  const selectPermit = (permit) => {
    if (!permit) return;
    setSelectedPermit(permit);
    setTimeout(() => document.getElementById('dashboard-approval')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="mb-6 overflow-hidden rounded-2xl bg-primary text-white shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-6 p-8">
          <div>
            <h1 className="text-4xl font-bold">Selamat Datang di SIKA</h1>
            <p className="mt-2 text-xl opacity-90">Sistem Izin Kerja Selamat PT. Pertamina Hulu Energi WMO</p>
            <div className="mt-4 inline-flex items-center gap-3 rounded-lg bg-white/20 px-4 py-2 backdrop-blur-sm">
              <span className="text-lg font-medium">{user?.name}</span>
              <span className="text-sm opacity-75">{getRoleDescription(user?.role)}</span>
            </div>
          </div>
          {dashboardData && (
            <div className="rounded-2xl bg-white/10 px-8 py-6 text-center backdrop-blur-sm">
              <p className="text-4xl font-bold">{dashboardData.stats.total}</p>
              <p className="mt-1 text-sm opacity-75">Total Permits dalam scope Anda</p>
            </div>
          )}
        </div>
      </div>

      {dataLoading && !dashboardData ? (
        <div className="flex min-h-96 items-center justify-center rounded-xl bg-white">
          <LoadingSpinner size="xl" variant="modern" color="primary" text="Loading dashboard data..." />
        </div>
      ) : dashboardData && (
        <div className="space-y-6">
          <OperationalMonitoringOverview
            data={dashboardData}
            user={user}
            onRefresh={fetchDashboardData}
            onSelectPermit={selectPermit}
            showNotification={showNotification}
          />

          <div className="grid gap-6 xl:grid-cols-[1fr_3fr]">
            <div className="space-y-4">
              <div className="rounded-xl bg-white p-6 shadow-lg">
                <h3 className="mb-4 text-lg font-semibold text-quaternary">Quick Actions</h3>
                <div className="space-y-3">
                  {['PTWC', 'PA'].includes(user?.role) && (
                    <button type="button" onClick={() => router.push('/permitplanning')} className="w-full rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-primary/90">Create New Permit</button>
                  )}
                  <button type="button" onClick={() => router.push('/siteplotplans')} className="w-full rounded-lg bg-secondary px-4 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-secondary/90">View Site Plot</button>
                  {user?.role === 'ADMIN' && (
                    <button type="button" onClick={() => router.push('/permitplanning')} className="w-full rounded-lg bg-quaternary px-4 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-quaternary/90">Manage All Permits</button>
                  )}
                  {user?.role === 'PTWC' && dashboardData.stats.pendingPTWC > 0 && (
                    <button type="button" onClick={() => router.push('/permitplanning')} className="flex w-full items-center justify-between rounded-lg bg-purple-700 px-4 py-3 text-sm font-semibold text-white">
                      Review PA Requests <span className="rounded-full bg-white/20 px-2 py-0.5">{dashboardData.stats.pendingPTWC}</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600 shadow-sm">
                <p className="font-semibold text-quaternary">Pemisahan Status</p>
                <p className="mt-2">Lifecycle, Shift Operational Status, dan Work Progress dicatat terpisah. Active tidak otomatis berarti Open.</p>
              </div>
            </div>

            <div className="grid gap-6 2xl:grid-cols-2">
              <div className="rounded-xl bg-white p-6 shadow-lg">
                <div className="mb-5 flex items-center justify-between">
                  <h3 className="text-lg font-semibold text-quaternary">{dashboardData.title}</h3>
                  <span className="rounded-full bg-tertiary px-3 py-1 text-xs font-semibold">{dashboardData.permits.length} permits</span>
                </div>
                <div className="max-h-[36rem] space-y-3 overflow-y-auto pr-1">
                  {dashboardData.permits.map((permit) => (
                    <div
                      key={permit.id}
                      onClick={() => selectPermit(permit)}
                      className={`cursor-pointer rounded-xl border-2 p-4 transition hover:border-primary/50 hover:bg-gray-50 ${selectedPermit?.id === permit.id ? 'border-primary bg-primary/5 shadow-lg' : 'border-gray-200'}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h4 className="truncate font-semibold text-quaternary">{permit.permitNumber || `#${permit.id}`}</h4>
                          <p className="mt-1 truncate text-xs text-gray-500">{permit.workLocation || permit.areaName || '—'}</p>
                        </div>
                        {getStatusBadge(permit.status)}
                      </div>
                      <p className="mb-3 mt-2 line-clamp-2 text-sm text-gray-700">{permit.workDescription}</p>
                      <div className="mb-3 grid grid-cols-2 gap-2 rounded-lg bg-gray-50 p-2 text-xs">
                        <p><span className="font-medium text-gray-600">Start:</span> {formatWibDateTime(permit.startDate)}</p>
                        <p><span className="font-medium text-gray-600">End:</span> {formatWibDateTime(permit.endDate)}</p>
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs">
                        <span className="rounded-full bg-blue-50 px-2 py-1 font-medium text-blue-700">{displayLabel(LIFECYCLE_LABELS, permit.lifecycleStatus)}</span>
                        <span className="rounded-full bg-tertiary px-2 py-1 font-medium text-quaternary">{permit.lifecycleStatus === 'ACTIVE' && permit.lifecycleVerificationRequired ? 'Verification Required' : displayLabel(OPERATIONAL_LABELS, permit.shiftOperationalStatus)}</span>
                        {permit.workShift && <span className="rounded-full bg-gray-100 px-2 py-1 font-medium text-gray-700">{permit.workShift}</span>}
                        <span className="rounded-full bg-green-50 px-2 py-1 font-medium text-green-700">{formatCumulativeProgress(permit.progressPercentage)}</span>
                      </div>
                      {permit.status === 'DRAFT' && (
                        <div className="mt-3 border-t border-gray-200 pt-2" onClick={(event) => event.stopPropagation()}>
                          <PermitSubmitButton permit={permit} user={user} onSubmit={(updated) => handlePermitAction(updated, 'Permit berhasil disubmit.')} hideNotification />
                        </div>
                      )}
                    </div>
                  ))}
                  {dashboardData.permits.length === 0 && <p className="py-12 text-center text-gray-500">Tidak ada permit dalam scope ini.</p>}
                </div>
              </div>

              <div id="dashboard-approval" className="scroll-mt-6">
                <ApprovalPanel
                  permit={selectedPermit}
                  user={user}
                  onApprove={(updated) => handlePermitAction(updated, `Permit disetujui oleh ${user.role}.`)}
                  onReject={(updated) => handlePermitAction(updated, `Permit ditolak oleh ${user.role}.`)}
                  onRefresh={fetchDashboardData}
                  hideNotification
                />
              </div>
            </div>
          </div>
        </div>
      )}

      <NotificationToast notification={notification} onClose={() => setNotification(null)} />
    </div>
  );
}

export default withAuth(Dashboard);
