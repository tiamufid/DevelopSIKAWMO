'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/clientApi';
import { formatWibDateTime } from '@/lib/permitDisplay';

const TYPE_LABELS = {
  PENDING_APPROVAL: 'Menunggu approval',
  PERMIT_ACTIVATED: 'Permit aktif',
  INITIAL_OPENING_REQUIRED: 'Pembukaan PTW',
  SHIFT_APPROACHING_COMPLETION: 'Shift mendekati selesai',
  MISSING_PROGRESS_UPDATE: 'Progress belum dicatat',
  TEMPORARY_SHIFT_CLOSURE: 'Penutupan sementara',
  AWAITING_REISSUANCE: 'Menunggu re-issuance',
  APPROACHING_EXPIRATION: 'Mendekati kedaluwarsa',
  PERMIT_EXPIRED: 'Permit kedaluwarsa',
  PERMIT_CLOSED: 'Permit ditutup',
};

export default function NotificationBell() {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const containerRef = useRef(null);
  const router = useRouter();

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiFetch('/api/notifications', { cache: 'no-store' });
      const result = await response.json();
      if (response.ok && result.success) {
        setNotifications(result.data.notifications);
        setUnreadCount(result.data.unreadCount);
      }
    } catch {
      return;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotifications();
    const interval = setInterval(loadNotifications, 60000);
    return () => clearInterval(interval);
  }, [loadNotifications]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!containerRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [open]);

  const markRead = async (ids) => {
    if (!ids.length) return;
    setUpdating(true);
    try {
      const response = await apiFetch('/api/notifications', {
        method: 'PATCH',
        body: JSON.stringify({ ids }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Gagal memperbarui notifikasi.');
      const updatedIds = new Set(ids.map(Number));
      setNotifications((items) => items.map((item) => updatedIds.has(item.id) ? { ...item, status: 'READ' } : item));
      setUnreadCount((count) => Math.max(0, count - result.data.updated));
    } catch {
      return;
    } finally {
      setUpdating(false);
    }
  };

  const unreadIds = notifications.filter((item) => item.status === 'UNREAD').map((item) => item.id);

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((visible) => !visible)}
        className="relative rounded-md p-2 text-gray-500 transition hover:bg-gray-100 hover:text-gray-700"
        title="Notifikasi"
        aria-label={`Notifikasi${unreadCount ? `, ${unreadCount} belum dibaca` : ''}`}
        aria-expanded={open}
      >
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.4-1.4A2 2 0 0118 14.2V11a6 6 0 10-12 0v3.2a2 2 0 01-.6 1.4L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
            <div>
              <p className="font-semibold text-gray-900">Notifikasi</p>
              <p className="text-xs text-gray-500">Diperbarui otomatis setiap menit</p>
            </div>
            <button
              type="button"
              onClick={() => markRead(unreadIds.slice(0, 100))}
              disabled={!unreadIds.length || updating}
              className="text-xs font-semibold text-primary hover:underline disabled:opacity-40"
            >
              Tandai semua dibaca
            </button>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {loading ? <p className="p-4 text-sm text-gray-500">Memuat…</p> : notifications.length === 0 ? (
              <p className="p-4 text-sm text-gray-500">Belum ada notifikasi.</p>
            ) : notifications.map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => {
                  markRead([item.id]);
                  setOpen(false);
                  if (item.permitId) router.push('/permitplanning');
                }}
                className={`block w-full border-b border-gray-100 px-4 py-3 text-left transition last:border-0 hover:bg-gray-50 ${item.status === 'UNREAD' ? 'bg-blue-50/60' : ''}`}
              >
                <div className="flex items-start gap-2">
                  {item.status === 'UNREAD' && <span className="mt-1.5 h-2 w-2 flex-shrink-0 rounded-full bg-primary" />}
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-primary">{TYPE_LABELS[item.type] || item.type}</p>
                    <p className="mt-0.5 text-sm font-semibold text-gray-900">{item.title}</p>
                    <p className="mt-1 text-sm text-gray-600">{item.message}</p>
                    <p className="mt-1 text-xs text-gray-400">{formatWibDateTime(item.createdAt)}</p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
