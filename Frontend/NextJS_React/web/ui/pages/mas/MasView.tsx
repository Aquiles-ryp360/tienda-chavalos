'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { logout } from '@/lib/logout-client'
import { moreSections } from '@backend/API/navigation'
import { roleLabel } from '@backend/API/roles'
import styles from './mas.module.css'

interface Props {
  user: { fullName: string; role: string }
}

/** Pantalla "Más": lo que no cabe en la barra de abajo, agrupado y según el rol */
export function MasView({ user }: Props) {
  const router = useRouter()

  return (
    <div className={styles.page}>
      <Header user={user} />

      <main className={styles.main}>
        <div className={styles.who}>
          <span className={styles.name}>{user.fullName}</span>
          <span className={styles.role}>{roleLabel(user.role)}</span>
        </div>

        {moreSections(user.role).map((section) => (
          <section key={section.title} className={styles.section}>
            <h2 className={styles.sectionTitle}>{section.title}</h2>
            {section.note && <p className={styles.note}>{section.note}</p>}
            <div className={styles.list}>
              {section.items.map((item) => (
                <Link key={item.href} href={item.href} className={styles.item}>
                  <span className={styles.icon} aria-hidden>{item.icon}</span>
                  <span className={styles.text}>
                    <span className={styles.label}>{item.label}</span>
                    {item.hint && <span className={styles.hint}>{item.hint}</span>}
                  </span>
                  <span className={styles.chevron} aria-hidden>›</span>
                </Link>
              ))}
            </div>
          </section>
        ))}

        <button className={styles.logout} onClick={() => logout(() => router.push('/login'))}>
          Cerrar sesión
        </button>
      </main>

      <BottomNav userRole={user.role} />
    </div>
  )
}
