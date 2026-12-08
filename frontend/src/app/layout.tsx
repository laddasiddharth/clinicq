import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  // Absolute URLs for share previews (og:url) come from the public origin.
  metadataBase: new URL(process.env.NEXT_PUBLIC_WEB_URL || 'http://localhost:3000'),
  title: { default: 'ClinicQ', template: '%s · ClinicQ' },
  description: 'Take a clinic token from your phone and see your live place in the queue.',
  openGraph: { siteName: 'ClinicQ', type: 'website' },
  twitter: { card: 'summary' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f766e',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
