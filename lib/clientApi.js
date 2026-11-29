export async function apiFetch(input, init = {}) {
  const response = await fetch(input, {
    credentials: 'same-origin',
    ...init,
  });

  if (response.status === 401 && typeof window !== 'undefined') {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/auth/')) {
      window.dispatchEvent(new CustomEvent('sikawmo:session-expired'));
    }
  }

  return response;
}
