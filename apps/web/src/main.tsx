import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { router } from './app/router';
import { AuthProvider } from './auth/AuthProvider';
import { AppErrorBoundary } from './components/layout/RouteError';
import { TooltipProvider } from './components/ui';
import { I18nProvider } from './lib/i18n';
import { queryClient } from './lib/query';
import { ThemeProvider } from './lib/theme';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <I18nProvider>
            <TooltipProvider>
              <AuthProvider>
                <RouterProvider router={router} />
              </AuthProvider>
              <Toaster richColors position="top-center" closeButton />
            </TooltipProvider>
          </I18nProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
