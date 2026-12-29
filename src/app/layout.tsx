import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { SessionProvider } from './providers';
import { DevtoolsGuard } from '@/components/DevtoolsGuard';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'ISP Logística | Gestão de Equipes',
  description: 'Sistema de gestão logística de equipes técnicas',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`dark ${inter.variable}`}>
      <body className={`${inter.className} font-sans antialiased`}>
        <DevtoolsGuard />
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
