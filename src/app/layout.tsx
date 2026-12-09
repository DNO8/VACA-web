import type { Metadata, Viewport } from 'next';
import './globals.css';
import ErrorBoundary from '@/components/ErrorBoundary';
import { LangProvider } from '@/lib/i18n';
import { Analytics } from '@vercel/analytics/next';
import { siteMetadata } from '@/lib/site-metadata';

export const viewport: Viewport = {
  themeColor: '#D4AF37',
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'dark',
};

export const metadata: Metadata = siteMetadata;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es" dir="ltr">
      <body className="antialiased">
        <ErrorBoundary name="VACA Core">
          <LangProvider>{children}</LangProvider>
          <Analytics />
        </ErrorBoundary>
      </body>
    </html>
  );
}
