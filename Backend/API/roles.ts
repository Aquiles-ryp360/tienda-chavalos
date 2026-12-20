/**
 * Permisos por rol: una sola fuente para la web, los bots y la pantalla de Acceso.
 * Puro (sin base de datos), para poder probarlo y usarlo también en el navegador.
 *
 * - SUPERADMIN: el desarrollador. Todo, incluido lo técnico.
 * - ADMIN: los dueños. Manejan la tienda y las cuentas de cajero, nada técnico.
 * - CAJERO: vende, registra llegadas y usa el asistente.
 */

export type Role = 'SUPERADMIN' | 'ADMIN' | 'CAJERO'

/** Dueños o superadmin: manejan la tienda (precios, catálogo, anular, salidas, conteos). */
export const isAdminRole = (role: string): boolean => role === 'ADMIN' || role === 'SUPERADMIN'

/** Solo el superadmin: lo técnico (bot, panel, importar). */
export const isSuperRole = (role: string): boolean => role === 'SUPERADMIN'

const ROLE_LABELS: Record<Role, string> = { SUPERADMIN: 'Superadmin', ADMIN: 'Administrador', CAJERO: 'Cajero' }

/** Nombre del rol para mostrar a la persona */
export const roleLabel = (role: string): string => ROLE_LABELS[role as Role] ?? role

const ROLE_HINTS: Record<Role, string> = {
  SUPERADMIN: 'Todo, también la parte técnica',
  ADMIN: 'Vende y además cambia precios, productos y accesos',
  CAJERO: 'Vende, registra llegadas y usa el asistente',
}

/** Qué puede hacer cada rol, en una línea, para elegirlo al dar acceso */
export const roleHint = (role: string): string => ROLE_HINTS[role as Role] ?? ''

export interface AccessActor { id: string; role: string }
export interface AccessTarget { id: string; role: string }
export interface AccessChange {
  googleEmail?: string | null
  role?: string
  isActive?: boolean
  fullName?: string
}

/** Roles que puede dar quien maneja los accesos (nadie da SUPERADMIN desde la web). */
export function assignableRoles(actorRole: string): Role[] {
  if (isSuperRole(actorRole)) return ['ADMIN', 'CAJERO']
  if (isAdminRole(actorRole)) return ['CAJERO']
  return []
}

/** Motivo por el que no puede crear una cuenta con ese rol, o null si puede. */
export function accessCreateError(actorRole: string, role: string): string | null {
  if (!isAdminRole(actorRole)) return 'Solo un administrador maneja los accesos.'
  if (!assignableRoles(actorRole).includes(role as Role)) {
    return 'Solo el superadministrador puede dar el rol de administrador.'
  }
  return null
}

/**
 * Motivo por el que `actor` no puede hacer `change` en la cuenta `target`, o null si puede.
 * Quitar el acceso con Google es el cambio { googleEmail: null }.
 */
export function accessChangeError(actor: AccessActor, target: AccessTarget, change: AccessChange): string | null {
  if (!isAdminRole(actor.role)) return 'Solo un administrador maneja los accesos.'

  if (actor.id === target.id) {
    // Nadie se deja fuera a sí mismo: solo puede cambiar su nombre
    const touchesAccess =
      (change.role !== undefined && change.role !== target.role) ||
      change.isActive === false ||
      change.googleEmail !== undefined
    return touchesAccess ? 'No puedes cambiar tu propio rol, estado ni correo.' : null
  }

  if (isSuperRole(target.role)) return 'La cuenta del superadministrador solo la cambia él mismo.'

  if (!isSuperRole(actor.role)) {
    if (target.role !== 'CAJERO') return 'Un administrador solo maneja cuentas de cajero.'
    if (change.role !== undefined && change.role !== 'CAJERO') {
      return 'Solo el superadministrador puede dar el rol de administrador.'
    }
  }
  return null
}

/** Qué se puede tocar en una fila de Acceso (para mostrar u ocultar controles). */
export function accessRowControls(actor: AccessActor, target: AccessTarget) {
  const manage = accessChangeError(actor, target, { isActive: false }) === null
  return { manage, role: manage && assignableRoles(actor.role).length > 1 }
}
