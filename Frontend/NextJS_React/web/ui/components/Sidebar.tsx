'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { logout } from '@/lib/logout-client'
import { isLinkActive, sidebarSections } from '@backend/API/navigation'
import { roleLabel } from '@backend/API/roles'
import { NavIcon } from './NavIcon'
import styles from './sidebar.module.css'

interface SidebarProps {
  user: { fullName: string; role: string }
}

/** Menú lateral de la computadora (desde 1024 px): todo a la vista, sin pasar por "Más" */
export function Sidebar({ user }: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])

  return (
    <aside className={styles.sidebar} data-sidebar>
      <Link href="/dashboard" className={styles.brand}>
        <img src="/brand/chavalos-simbolo.png" alt="" width={36} height={36} className={styles.brandLogo} />
        <span className={styles.brandText}>
          <span className={styles.brandName}>Chavalos</span>
          <span className={styles.brandSub}>Ferretería · Panel</span>
        </span>
      </Link>

      <nav className={styles.nav} aria-label="Menú principal">
        {sidebarSections(user.role).map((section) => (
          <div key={section.title || 'principal'} className={styles.group}>
            {section.title && <span className={styles.groupTitle}>{section.title}</span>}
            {section.items.map((item) => {
              const active = mounted && isLinkActive(item.href, pathname)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`${styles.link} ${active ? styles.active : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  <NavIcon href={item.href} fallback={item.icon} size={20} />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </div>
        ))}
      </nav>

      <div className={styles.user}>
        <span className={styles.avatar} aria-hidden>{user.fullName.trim().charAt(0).toUpperCase() || '?'}</span>
        <span className={styles.userText}>
          <span className={styles.userName}>{user.fullName}</span>
          <span className={styles.userRole}>{roleLabel(user.role)}</span>
        </span>
        <button
          type="button"
          className={styles.logout}
          aria-label="Cerrar sesión"
          title="Cerrar sesión"
          onClick={() => logout(() => router.push('/login'))}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
          </svg>
        </button>
      </div>
    </aside>
  )
}
