/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FoloClientApp } from './client/FoloClientApp';
import { ServerAdminConsole } from './admin/ServerAdminConsole';

function isAdminPath(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/');
}

export default function App() {
  const [routeMode, setRouteMode] = useState<'client' | 'admin'>(() =>
    typeof window !== 'undefined' && isAdminPath(window.location.pathname) ? 'admin' : 'client',
  );
  // Admin Bearer token is kept strictly in React memory (never persisted to localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setRouteMode(isAdminPath(window.location.pathname) ? 'admin' : 'client');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = useCallback((mode: 'client' | 'admin') => {
    const nextPath = mode === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setRouteMode(mode);
  }, []);

  return (
    <ErrorBoundary>
      {routeMode === 'admin' ? (
        <ServerAdminConsole
          adminToken={adminToken}
          onAdminTokenChange={setAdminToken}
          onReturnToClient={() => navigateTo('client')}
        />
      ) : (
        <FoloClientApp onOpenAdminConsole={() => navigateTo('admin')} />
      )}
    </ErrorBoundary>
  );
}
