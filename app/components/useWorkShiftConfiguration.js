'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/clientApi';
import { getWorkShiftOptions } from '@/lib/operationalShift';

export default function useWorkShiftConfiguration(load = true) {
  const [configuration, setConfiguration] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!load) return;
    let active = true;
    apiFetch('/api/operational-config', { cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok || !result.success || !result.data) throw new Error('Shift configuration unavailable');
        if (active) {
          setConfiguration(result.data);
          setError(false);
        }
      })
      .catch(() => {
        if (active) {
          setConfiguration(null);
          setError(true);
        }
      });
    return () => { active = false; };
  }, [load]);

  const options = getWorkShiftOptions(configuration);
  return { configuration, error, options, hasEnabledShift: options.some((option) => !option.disabled) };
}
