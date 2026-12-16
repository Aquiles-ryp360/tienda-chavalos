import React from 'react'
import styles from './loadState.module.css'

/**
 * Estados de espera de toda la app en el estilo Taller: cargando, lista
 * vacía y error. Una sola fuente para que todas las pantallas se vean igual.
 */

type SpinnerSize = 'sm' | 'md' | 'lg'

/** Tres barras ámbar que suben y bajan. */
export function Spinner({ size = 'md', label }: { size?: SpinnerSize; label?: string }) {
  return (
    <span
      className={`${styles.spinner} ${styles[`spinner_${size}`]}`}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <span />
      <span />
      <span />
    </span>
  )
}

/** Panel centrado con las barras y un texto corto de espera. */
export function LoadingPanel({ text = 'Cargando', compact = false }: { text?: string; compact?: boolean }) {
  return (
    <div className={`${styles.panel} ${compact ? styles.compact : ''}`} role="status" aria-live="polite">
      <Spinner size={compact ? 'md' : 'lg'} />
      <p className={styles.panelText}>{text}</p>
    </div>
  )
}

/** Filas grises con la forma de la lista de productos mientras llegan los datos. */
export function SkeletonList({ rows = 7, label = 'Cargando' }: { rows?: number; label?: string }) {
  return (
    <div className={styles.skeleton} role="status" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={styles.skelRow} aria-hidden="true">
          <div className={styles.skelInfo}>
            <span className={`${styles.bone} ${styles.boneName}`} style={{ width: `${62 + ((i * 17) % 30)}%` }} />
            <span className={`${styles.bone} ${styles.boneSub}`} />
          </div>
          <span className={`${styles.bone} ${styles.bonePrice}`} />
        </div>
      ))}
    </div>
  )
}

/** Pantalla completa de carga: banda oscura con el título y la lista en gris. */
export function PageSkeleton({ title, search = true, label }: { title?: string; search?: boolean; label?: string }) {
  return (
    <div className={styles.page}>
      <div className={styles.band}>
        {title ? <h1 className={styles.bandTitle}>{title}</h1> : <span className={`${styles.boneDark} ${styles.boneTitle}`} />}
        {search && <span className={`${styles.boneDark} ${styles.boneSearch}`} />}
      </div>
      <div className={styles.pageBody}>
        <SkeletonList label={label ?? (title ? `Cargando ${title.toLowerCase()}` : 'Cargando')} />
      </div>
    </div>
  )
}

function BoxIcon() {
  return (
    <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 8l-9-5-9 5 9 5 9-5z" />
      <path d="M3 8v8l9 5 9-5V8" />
      <path d="M12 13v8" />
    </svg>
  )
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l10 18H2L12 3z" />
      <path d="M12 10v5" />
      <path d="M12 18h.01" />
    </svg>
  )
}

/** Lista vacía o búsqueda sin resultados. */
export function EmptyState({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) {
  return (
    <div className={styles.state}>
      <span className={styles.stateIcon}><BoxIcon /></span>
      <h3 className={styles.stateTitle}>{title}</h3>
      {text && <p className={styles.stateText}>{text}</p>}
      {children && <div className={styles.stateActions}>{children}</div>}
    </div>
  )
}

/** Algo falló: título, una línea y, si se puede, un botón para reintentar. */
export function ErrorState({
  title = 'Algo salió mal',
  text,
  children,
}: {
  title?: string
  text?: string
  children?: React.ReactNode
}) {
  return (
    <div className={`${styles.state} ${styles.stateError}`} role="alert">
      <span className={styles.stateIcon}><AlertIcon /></span>
      <h3 className={styles.stateTitle}>{title}</h3>
      {text && <p className={styles.stateText}>{text}</p>}
      {children && <div className={styles.stateActions}>{children}</div>}
    </div>
  )
}
