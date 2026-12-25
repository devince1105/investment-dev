import type { Metadata } from 'next';
import './globals.css';

const title = 'NEXUS Integrated Financial Terminal | 全球金融終端';
const description = '台股與美股行情儀表板：權值股報價、K 線與多條均線。';

export const metadata: Metadata = {
  metadataBase: new URL('https://investment-dev.vince115.workers.dev'),
  title,
  description,
  keywords: ['台股', '美股', '即時報價', 'NYSE', 'NASDAQ', 'TWSE', 'Fugle', 'SerpApi', 'Yahoo Finance', '投資終端'],
  // "./" 會依目前頁面解析，子頁面才會有自己的網址
  alternates: { canonical: './' },
  openGraph: { type: 'website', locale: 'zh_TW', siteName: 'NEXUS Terminal', url: './', title, description },
  twitter: { card: 'summary', title, description },
};

import ClientLayout from '@/components/ClientLayout';

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-TW" suppressHydrationWarning>
      <ClientLayout>{children}</ClientLayout>
    </html>
  );
}
