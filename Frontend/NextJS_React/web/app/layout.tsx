import type { Metadata, Viewport } from 'next'
import { Atkinson_Hyperlegible_Next, Barlow_Condensed } from 'next/font/google'
import '@/styles/globals.css'
import { ToastProvider } from '@/ui/components/Toast/ToastContext'
import { ToastContainer } from '@/ui/components/Toast/ToastContainer'
import { IdleRedirectProvider } from '@/ui/components/IdleRedirectProvider'
import { OfflineBanner } from '@/ui/components/OfflineBanner'

// Letras de la app (se descargan al compilar y se sirven desde la misma web):
// Atkinson para leer fácil, Barlow Condensed para títulos y precios (estilo Taller)
const bodyFont = Atkinson_Hyperlegible_Next({ subsets: ['latin', 'latin-ext'], display: 'swap', variable: '--font-sans' })
const headFont = Barlow_Condensed({ subsets: ['latin', 'latin-ext'], weight: ['600', '700', '800'], display: 'swap', variable: '--font-head' })

export const metadata: Metadata = {
  title: 'Ferretería Chavalos',
  description: 'Sistema de gestión para Ferretería Chavalos',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  // Barra de arriba del celular del mismo color que el encabezado
  themeColor: '#1c1917',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="es" className={`${bodyFont.variable} ${headFont.variable}`}>
      <body>
        <ToastProvider>
          <IdleRedirectProvider>
            {children}
            <ToastContainer />
            <OfflineBanner />
          </IdleRedirectProvider>
        </ToastProvider>
      </body>
    </html>
  )
}
