/**
 * Íconos de línea del menú (la barra de abajo y el menú lateral).
 * Una sola fuente: los emoji se ven distintos en cada celular.
 */
const PATHS: Record<string, React.ReactNode> = {
  '/dashboard': <path d="M4 11 12 4l8 7v9h-5v-6h-6v6H4z" />,
  '/caja': (
    <>
      <path d="M3 4h2l2.4 11h10.2L20 8H7" />
      <circle cx="9" cy="19" r="1.5" />
      <circle cx="17" cy="19" r="1.5" />
    </>
  ),
  '/productos': <path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" />,
  '/asistente': (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  '/mas': <path d="M4 7h16M4 12h16M4 17h16" />,
  '/ventas': <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  '/entradas': <path d="M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10" />,
  '/pagos': <path d="M3 6h18v12H3zM3 10h18M7 15h3" />,
  '/asistente/telegram': <path d="M21 4 3 11l6 2 2 6 3-4 5 4z" />,
  '/dashboard/acceso': (
    <>
      <circle cx="10" cy="7" r="3" />
      <path d="M4 21v-2a6 6 0 0 1 12 0v2M19 8v6M16 11h6" />
    </>
  ),
  '/asistente/observaciones': <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />,
  '/panel': (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4" />
    </>
  ),
  '/tienda': <path d="M3 9l2-5h14l2 5M4 9v11h16V9M9 20v-6h6v6" />,
}

/** Ícono del enlace `href`; si no hay uno dibujado, muestra `fallback` (el emoji de antes) */
export function NavIcon({ href, fallback, size = 24 }: { href: string; fallback?: string; size?: number }) {
  const path = PATHS[href]
  if (!path) return <>{fallback}</>
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {path}
    </svg>
  )
}
