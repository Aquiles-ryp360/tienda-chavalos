/**
 * Búsqueda de productos por nombre para los buscadores de la app (Productos,
 * Entradas, ventas y la tienda pública). Usa la misma búsqueda aproximada que
 * el asistente: entiende plurales, tildes, mayúsculas, medidas escritas de
 * otra forma y palabras mal escritas o que suenan parecido.
 *
 * El catálogo es pequeño (cientos de productos), así que se traen los nombres
 * y se ordenan aquí, del más al menos parecido.
 */
import { prisma } from '@web/lib/prisma'
import type { Prisma } from '@web/lib/db'
import { searchCatalog } from './assistant-match'

export async function rankedProductIds(search: string, where: Prisma.ProductWhereInput = {}, max = 500): Promise<string[]> {
  const q = search.trim()
  if (!q) return []
  const rows = await prisma.product.findMany({
    where,
    select: { id: true, name: true, sku: true },
    take: 5000,
  })
  return searchCatalog(q, rows, { max }).map((r) => r.product.id)
}

/** Ordena filas según el orden de ids que dio la búsqueda */
export function inOrder<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const pos = new Map(ids.map((id, i) => [id, i]))
  return [...rows].sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0))
}
