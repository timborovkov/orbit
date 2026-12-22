import '@fontsource-variable/ibm-plex-sans/wght.css';
import '@fontsource/ibm-plex-mono/latin-400.css';

import type { Viewport } from 'next';
import Script from 'next/script';

import '@/app/globals.css';
import '@/app/styles/ui.css';
import '@/app/styles/components.css';
import '@/app/styles/shell.css';
import '@/app/styles/today-home.css';
import '@/app/styles/abilities.css';
import '@/app/styles/brief-settings.css';
import '@/app/styles/library-people.css';
import '@/app/styles/activity-conversations.css';
import '@/app/styles/login.css';

import { ToastProvider } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
};

export const metadata = {
  title: 'Orbit',
  description: 'Control centre for AI representatives',
  icons: { icon: '/icon.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#fff" />
        <Script src="/theme.js" strategy="beforeInteractive" />
      </head>
      <body>
        <TooltipProvider>
          <ToastProvider>{children}</ToastProvider>
        </TooltipProvider>
      </body>
    </html>
  );
}
