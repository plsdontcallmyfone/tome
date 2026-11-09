import { Suspense } from 'react';
import { Provider as ReduxProvider } from 'react-redux';

import { QueryClientProvider } from '@tanstack/react-query';
import { PersistGate } from 'redux-persist/integration/react';

import { Tooltip } from '@cadre/ui';
import '@cadre/ui-styles';

import { queryClient } from '@app/common/persistence';
import { ThemeSwitcherProvider } from '@app/common/theme-provider';
import { FullPageLoadingSpinner } from '@app/components/loading-spinner';
import { HeadProvider } from '@app/features/html-head/head-provider';
import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { AppRoutes } from '@app/routes/app-routes';
import { persistor, store } from '@app/store';

import './index.css';

export function App() {
  return (
    <ReduxProvider store={store}>
      <PersistGate loading={<FullPageLoadingSpinner />} persistor={persistor}>
        <HeadProvider />
        <ToastsProvider>
          <ThemeSwitcherProvider>
            <Tooltip.Provider>
              <QueryClientProvider client={queryClient}>
                <Suspense fallback={<FullPageLoadingSpinner />}>
                  <AppRoutes />
                </Suspense>
              </QueryClientProvider>
            </Tooltip.Provider>
          </ThemeSwitcherProvider>
        </ToastsProvider>
      </PersistGate>
    </ReduxProvider>
  );
}
