'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { logout } from '@/lib/logout-client'
import styles from './header.module.css'
import { Button } from './Button'
import { roleLabel } from '@backend/API/roles'
import { isNavActive, mainNav } from '@backend/API/navigation'

interface HeaderProps {
  user: {
    fullName: string
    role: string
  }
}

export function Header({ user }: HeaderProps) {
  const pathname = usePathname()
  const router = useRouter()

  const [mounted, setMounted] = useState(false)
  useEffect(() => { setMounted(true) }, [])

  const handleLogout = () => logout(() => router.push('/login'))

  return (
    <header className={styles.header}>
      <div className={styles.container}>
        <Link href="/dashboard" className={styles.brand}>
          <img src="/brand/chavalos-simbolo.png" alt="" width={32} height={32} className={styles.brandLogo} />
          <span>Ferretería Chavalos</span>
        </Link>

        {/* Barra de arriba en la computadora: los mismos botones que abajo en el celular */}
        <nav className={styles.nav}>
          {mainNav().map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`${styles.navLink} ${mounted && isNavActive(item, pathname, user.role) ? styles.active : ''}`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className={styles.userInfo}>
          <div className={styles.userDetails}>
            <div className={styles.userName}>{user.fullName}</div>
            <div className={styles.userRole}>{roleLabel(user.role)}</div>
          </div>
          <Button variant="outline" size="small" onClick={handleLogout} className={styles.logout}>
            Salir
          </Button>
        </div>
      </div>
    </header>
  )
}
