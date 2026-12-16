import Link from 'next/link'
import { EmptyState } from '@/ui/components/LoadState'

export default function NotFound() {
  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '48px 16px 96px' }}>
      <EmptyState title="No encontramos esta página" text="Puede que el enlace esté mal o que la página ya no exista.">
        <Link href="/dashboard" style={{ fontWeight: 700, color: 'var(--primary-hover)' }}>Ir al inicio</Link>
      </EmptyState>
    </main>
  )
}
