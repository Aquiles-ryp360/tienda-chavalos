import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import '@/styles/globals.css'
import { ToastProvider } from '@/ui/components/Toast/ToastContext'
import { ToastContainer } from '@/ui/components/Toast/ToastContainer'
import { IdleRedirectProvider } from '@/ui/components/IdleRedirectProvider'

// Letra de toda la app (se descarga al compilar y se sirve desde la misma web)
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-sans' })

export const metadata: Metadata = {
  title: 'Ferretería Chavalos',
  description: 'Sistema de gestión para Ferretería Chavalos',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="es" className={inter.variable}>
      <body>
        <ToastProvider>
          <IdleRedirectProvider>
            {children}
            <ToastContainer />
          </IdleRedirectProvider>
        </ToastProvider>
      </body>
    </html>
  )
}
