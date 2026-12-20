/**
 * Menús de la web por rol: una sola fuente para la barra de abajo (celular),
 * la barra de arriba (computadora) y la pantalla "Más". Puro, sin base de datos.
 */
import { isAdminRole, isSuperRole } from './roles'

export interface NavItem {
  href: string
  label: string
  icon: string
  /** Una línea corta que explica para qué es (en la pantalla Más) */
  hint?: string
}

export interface NavSection {
  title: string
  /** Aviso bajo el título, por ejemplo quién ve esta parte */
  note?: string
  items: NavItem[]
}

export const MORE_HREF = '/mas'

/** Los 5 botones principales: iguales para todos los roles */
export function mainNav(): NavItem[] {
  return [
    { href: '/dashboard', label: 'Inicio', icon: '🏠' },
    { href: '/caja', label: 'Vender', icon: '🛒' },
    { href: '/productos', label: 'Productos', icon: '📦' },
    { href: '/asistente', label: 'Asistente', icon: '🎤' },
    { href: MORE_HREF, label: 'Más', icon: '☰' },
  ]
}

/** Lo que va en la pantalla Más, agrupado; cada grupo aparece solo para quien puede usarlo */
export function moreSections(role: string): NavSection[] {
  const sections: NavSection[] = [
    {
      title: 'La tienda',
      items: [
        { href: '/ventas', label: 'Ventas y boletas', icon: '🧾', hint: 'Lo vendido y sus boletas en PDF' },
        { href: '/entradas', label: 'Llegadas de mercadería', icon: '📥', hint: 'Lo que llegó a la tienda' },
        { href: '/pagos', label: 'Pagos y Yape', icon: '💳', hint: 'Cómo pagaron los clientes' },
        { href: '/asistente/telegram', label: 'Telegram', icon: '✈️', hint: 'Usar el asistente desde Telegram' },
      ],
    },
  ]
  if (isAdminRole(role)) {
    sections.push({
      title: 'Dueños',
      items: [
        { href: '/dashboard/acceso', label: 'Personas con acceso', icon: '🔑', hint: 'Quién puede entrar y con qué rol' },
        { href: '/asistente/observaciones', label: 'Observaciones del asistente', icon: '📝', hint: 'Dudas que anotó la IA para revisar' },
      ],
    })
  }
  if (isSuperRole(role)) {
    sections.push({
      title: 'Sistema',
      note: 'Solo lo ve el superadministrador',
      items: [
        { href: '/panel', label: 'Panel técnico', icon: '⚙️', hint: 'Importar productos y ajustes' },
        { href: '/tienda', label: 'Tienda pública', icon: '🌐', hint: 'La página que ven los clientes' },
      ],
    })
  }
  return sections
}

/**
 * Menú lateral de la computadora: los botones principales y, debajo, los mismos
 * grupos de "Más" a la vista (en la computadora no hace falta el botón Más).
 */
export function sidebarSections(role: string): NavSection[] {
  return [
    { title: '', items: mainNav().filter((i) => i.href !== MORE_HREF) },
    ...moreSections(role),
  ]
}

/** ¿Este enlace corresponde a la página abierta? Inicio y Asistente solo en su página exacta */
export function isLinkActive(href: string, pathname: string): boolean {
  // El asistente tiene subpáginas que van aparte (Telegram, observaciones) y /dashboard/acceso es de Dueños
  if (href === '/asistente' || href === '/dashboard') return pathname === href
  return matches(href, pathname)
}

/** ¿Este botón corresponde a la página abierta? "Más" se marca en las páginas que viven dentro de Más */
export function isNavActive(item: NavItem, pathname: string, role: string): boolean {
  if (item.href === MORE_HREF) {
    return pathname === MORE_HREF || moreSections(role).some((s) => s.items.some((i) => matches(i.href, pathname)))
  }
  return isLinkActive(item.href, pathname)
}

const matches = (href: string, pathname: string) => pathname === href || pathname.startsWith(`${href}/`)
