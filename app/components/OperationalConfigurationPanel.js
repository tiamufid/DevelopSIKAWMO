'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/clientApi';

export default function OperationalConfigurationPanel({ user, showNotification }) {
  const [configuration, setConfiguration] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (user?.role !== 'ADMIN') return undefined;
    let active = true;
    apiFetch('/api/operational-config', { cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json();
        if (active && response.ok && result.success) setConfiguration(result.data);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [user?.role]);

  if (user?.role !== 'ADMIN') return null;

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch('/api/operational-config', {
        method: 'PATCH',
        body: JSON.stringify({
          dayShiftEnabled: configuration.dayShiftEnabled,
          nightShiftEnabled: configuration.nightShiftEnabled,
          reminderLeadMinutes: Number(configuration.reminderLeadMinutes),
          policyReference: configuration.policyReference || '',
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Gagal menyimpan konfigurasi.');
      setConfiguration(result.data);
      showNotification('Konfigurasi shift diperbarui.', 'success');
    } catch (saveError) {
      setError(saveError.message);
      showNotification(saveError.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!configuration) return null;

  return (
    <details className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <summary className="cursor-pointer font-semibold text-quaternary">Konfigurasi Shift &amp; Reminder (Admin)</summary>
      <p className="mt-2 text-sm text-gray-600">
        Day Shift dan Night Shift adalah dua pilihan terpisah. Aktifkan keduanya setelah mencatat referensi persetujuan perusahaan. Kombinasi Day &amp; Night Shift tetap nonaktif.
      </p>
      <form onSubmit={save} className="mt-4 grid gap-4 md:grid-cols-2">
        <button type="button" onClick={() => setConfiguration((current) => ({ ...current, dayShiftEnabled: true, nightShiftEnabled: true }))} className="justify-self-start text-sm font-semibold text-primary hover:underline md:col-span-2">
          Pilih kedua shift individual
        </button>
        <label className="flex items-start gap-3 rounded-lg border border-gray-200 p-3">
          <input
            type="checkbox"
            checked={configuration.dayShiftEnabled}
            onChange={(event) => setConfiguration((current) => ({ ...current, dayShiftEnabled: event.target.checked }))}
            className="mt-1 h-4 w-4 rounded border-gray-300 text-primary"
          />
          <span><strong className="block text-sm text-gray-900">Day Shift</strong><span className="text-xs text-gray-500">06:00–18:00 WIB</span></span>
        </label>
        <label className="flex items-start gap-3 rounded-lg border border-gray-200 p-3">
          <input
            type="checkbox"
            checked={configuration.nightShiftEnabled}
            onChange={(event) => setConfiguration((current) => ({ ...current, nightShiftEnabled: event.target.checked }))}
            className="mt-1 h-4 w-4 rounded border-gray-300 text-primary"
          />
          <span><strong className="block text-sm text-gray-900">Night Shift</strong><span className="text-xs text-gray-500">18:00–06:00 WIB hari berikutnya</span></span>
        </label>
        <div>
          <label htmlFor="reminder-lead" className="mb-1 block text-sm font-medium text-gray-700">Lead reminder (menit)</label>
          <input
            id="reminder-lead"
            type="number"
            min={0}
            max={180}
            value={configuration.reminderLeadMinutes}
            onChange={(event) => setConfiguration((current) => ({ ...current, reminderLeadMinutes: event.target.value }))}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
          <p className="mt-1 text-xs text-gray-500">0 menonaktifkan reminder sebelum tenggat.</p>
        </div>
        <div>
          <label htmlFor="policy-reference" className="mb-1 block text-sm font-medium text-gray-700">Referensi persetujuan untuk aktivasi shift</label>
          <input
            id="policy-reference"
            value={configuration.policyReference || ''}
            onChange={(event) => setConfiguration((current) => ({ ...current, policyReference: event.target.value }))}
            placeholder="Nomor/revisi kebijakan atau persetujuan tertulis"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
        {error && <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 md:col-span-2">{error}</p>}
        <div className="md:col-span-2">
          <button type="submit" disabled={saving} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? 'Menyimpan…' : 'Simpan Konfigurasi'}
          </button>
        </div>
      </form>
    </details>
  );
}
