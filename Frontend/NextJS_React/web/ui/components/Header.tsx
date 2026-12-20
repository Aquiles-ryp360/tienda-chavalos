'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { logout } from '@/lib/logout-client'
import styles from './header.module.css'
import { Button } from './Button'
import { roleLabel } from '@backend/API/roles'
import { Sidebar } from './Sidebar'

interface HeaderProps {
  user: {
    fullName: string
    role: string
  }
}

/**
 * Encabezado de todas las pantallas del panel: banda oscura arriba en celular y tableta,
 * y menú lateral en la computadora (desde 1024 px).
 */
export function Header({ user }: HeaderProps) {
  const router = useRouter()

  const handleLogout = () => logout(() => router.push('/login'))

  return (
    <>
      <Sidebar user={user} />
      <header className={styles.header}>
        <div className={styles.container}>
          <Link href="/dashboard" className={styles.brand}>
            <img src="/brand/chavalos-simbolo.png" alt="" width={32} height={32} className={styles.brandLogo} />
            <span>Ferretería Chavalos</span>
          </Link>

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
    </>
  )
}
