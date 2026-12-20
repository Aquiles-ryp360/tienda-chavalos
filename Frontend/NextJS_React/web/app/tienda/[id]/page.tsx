import { notFound } from 'next/navigation'
import Link from 'next/link'
import { formatMoneyPEN } from '@/lib/format-money'
import type { Metadata } from 'next'
import { prisma } from '@/lib/prisma'
import styles from '../tienda.module.css'
import { unitName } from '@backend/API/catalog-report'
import { ForumSection } from './ForumSection'

// Metadata dinámica para SEO
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const { id } = await params
  const product = await prisma.product.findUnique({
    where:  { id, isActive: true },
    select: { name: true, description: true },
  })
  if (!product) return { title: 'Producto no encontrado' }
  return {
    title:       `${product.name} — Ferretería Chavalos`,
    description: product.description ?? `Ver precio y comentarios de ${product.name}`,
  }
}

export default async function ProductoPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params

  const product = await prisma.product.findUnique({
    where:  { id, isActive: true },
    select: {
      id:          true,
      sku:         true,
      name:        true,
      description: true,
      unit:        true,
      price:       true,
      presentations: {
        where:   { isActive: true },
        select:  { id: true, name: true, unit: true, priceOverride: true, factorToBase: true },
        orderBy: { isDefault: 'desc' },
      },
    },
  })

  if (!product) notFound()

  return (
    <>
      {/* Encabezado del producto */}
      <div className={styles.productHeader}>
        <Link href="/tienda" className={styles.backLink}>
          ← Volver al catálogo
        </Link>

        <p className={styles.productSku}>Código {product.sku}</p>
        <h1 className={styles.productName}>{product.name}</h1>

        {product.description && (
          <p className={styles.productDescription}>{product.description}</p>
        )}

        <div className={styles.productMeta}>
          <span className={styles.productPrice}>{formatMoneyPEN(Number(product.price))}</span>
          <span className={styles.productUnit}>por {unitName(product.unit, 1)}</span>
        </div>

        {/* Presentaciones adicionales */}
        {product.presentations.length > 0 && (
          <div className={styles.presentations}>
            <p className={styles.presentationsLabel}>También se vende por:</p>
            <div className={styles.presentationList}>
              {product.presentations.map(p => (
                <span key={p.id} className={styles.presentationChip}>
                  {p.name}
                  {p.priceOverride && (
                    <strong className={styles.presentationPrice}>{formatMoneyPEN(Number(p.priceOverride))}</strong>
                  )}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Sección del foro */}
      <ForumSection productId={product.id} />
    </>
  )
}
