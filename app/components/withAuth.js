'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/clientApi';

export default function withAuth(WrappedComponent) {
  return function AuthenticatedComponent(props) {
    const [user, setUser] = useState(null);
    const [loading, setLoading] = useState(true);
    const expired = useRef(false);
    const router = useRouter();

    useEffect(() => {
      const handleExpiry = () => {
        if (expired.current) return;
        expired.current = true;
        localStorage.removeItem('user');
        const next = `${window.location.pathname}${window.location.search}`;
        window.setTimeout(() => {
          router.replace(`/login?expired=1&next=${encodeURIComponent(next)}`);
        }, 0);
      };

      window.addEventListener('sikawmo:session-expired', handleExpiry);
      return () => window.removeEventListener('sikawmo:session-expired', handleExpiry);
    }, [router]);

    useEffect(() => {
      let active = true;

      const checkAuth = async () => {
        try {
          const response = await apiFetch('/api/auth/me', {
            cache: 'no-store',
          });
          const result = await response.json();

          if (!active) return;
          if (!response.ok || !result.success || !result.user) {
            localStorage.removeItem('user');
            router.replace('/login');
            return;
          }

          localStorage.setItem('user', JSON.stringify(result.user));
          setUser(result.user);
        } catch (error) {
          if (!active) return;
          console.error('Authentication check failed:', error);
          localStorage.removeItem('user');
          router.replace('/login');
        } finally {
          if (active) setLoading(false);
        }
      };

      checkAuth();
      return () => {
        active = false;
      };
    }, [router]);

    if (loading) {
      return (
        <div className="flex h-screen items-center justify-center">
          <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-primary"></div>
        </div>
      );
    }

    if (!user) {
      return null;
    }

    return <WrappedComponent {...props} user={user} />;
  };
}
