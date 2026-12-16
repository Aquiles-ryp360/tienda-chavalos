'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import styles from './bottomNav.module.css'
import { isNavActive, mainNav } from '@backend/API/navigation'

/** Íconos de línea para los 5 botones (los emoji se ven distintos en cada celular) */
const NAV_ICONS: Record<string, React.ReactNode> = {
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
}

interface BottomNavProps {
  userRole: string
  isCartOpen?: boolean
}

/** Barra de abajo en el celular: los 5 botones principales; lo demás está en "Más" */
export function BottomNav({ userRole, isCartOpen = false }: BottomNavProps) {
  const pathname = usePathname()
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])

  return (
    <nav className={`${styles.bottomNav} ${isCartOpen ? styles.hidden : ''}`}>
      {mainNav().map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={`${styles.navItem} ${mounted && isNavActive(item, pathname, userRole) ? styles.active : ''}`}
        >
          <span className={styles.icon} aria-hidden>
            {NAV_ICONS[item.href] ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {NAV_ICONS[item.href]}
              </svg>
            ) : (
              item.icon
            )}
          </span>
          <span className={styles.label}>{item.label}</span>
        </Link>
      ))}
    </nav>
  )
}
