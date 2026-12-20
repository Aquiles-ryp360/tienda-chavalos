'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import styles from './bottomNav.module.css'
import { isNavActive, mainNav } from '@backend/API/navigation'
import { NavIcon } from './NavIcon'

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
    <nav className={`${styles.bottomNav} ${isCartOpen ? styles.hidden : ''}`} data-bottom-nav>
      {mainNav().map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={`${styles.navItem} ${mounted && isNavActive(item, pathname, userRole) ? styles.active : ''}`}
        >
          <span className={styles.icon} aria-hidden>
            <NavIcon href={item.href} fallback={item.icon} />
          </span>
          <span className={styles.label}>{item.label}</span>
        </Link>
      ))}
    </nav>
  )
}
