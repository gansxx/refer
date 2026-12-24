/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FoloClientApp } from './client/FoloClientApp';
import { getAdminPanelUrl } from './lib/apiConfig';

export default function App() {
  const handleOpenAdminConsole = useCallback(() => {
    const adminUrl = getAdminPanelUrl();
    window.open(adminUrl, '_blank', 'noopener,noreferrer');
  }, []);

  return (
    <ErrorBoundary>
      <FoloClientApp onOpenAdminConsole={handleOpenAdminConsole} />
    </ErrorBoundary>
  );
}
