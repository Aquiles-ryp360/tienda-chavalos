/**
 * Textos de la pantalla de Inicio (saludo por la hora de la tienda y nombre corto).
 * Puro, para poder probarlo y usarlo en el navegador.
 */

/** Hora de 0 a 23 en Lima */
export function limaHour(date: Date): number {
  const h = new Intl.DateTimeFormat('es-PE', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Lima' }).format(date)
  return Number(h) % 24
}

/** "Buenos días" hasta las 12, "Buenas tardes" hasta las 19 y luego "Buenas noches" (hora de Lima) */
export function greetingFor(date: Date): string {
  const h = limaHour(date)
  if (h >= 5 && h < 12) return 'Buenos días'
  if (h >= 12 && h < 19) return 'Buenas tardes'
  return 'Buenas noches'
}

/** Primer nombre para saludar ("Vidal Ramos Huaracha" → "Vidal") */
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? ''
}
