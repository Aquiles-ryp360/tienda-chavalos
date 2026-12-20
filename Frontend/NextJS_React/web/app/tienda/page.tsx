import Link from 'next/link'
import { formatMoneyPEN } from '@/lib/format-money'
import { Suspense } from 'react'
import { prisma } from '@/lib/prisma'
import { inOrder, rankedProductIds } from '@backend/API/product-search'
import { LoadingPanel, EmptyState } from '@/ui/components/LoadState'
import { unitName } from '@backend/API/catalog-report'
import styles from './tienda.module.css'
import { SearchInput } from './SearchInput'

async function ProductGrid({ q }: { q: string }) {
  // Búsqueda aproximada (plurales, tildes, palabras mal escritas), ordenada por parecido
  const ids = q ? await rankedProductIds(q, { isActive: true }, 200) : null
  const found = await prisma.product.findMany({
    where: {
      isActive: true,
      ...(ids && { id: { in: ids } }),
    },
    select: {
      id:          true,
      sku:         true,
      name:        true,
      description: true,
      unit:        true,
      price:       true,
      _count:      { select: { forumPosts: { where: { isHidden: false } } } },
    },
    orderBy: { name: 'asc' },
    take: 200,
  })
  const products = ids ? inOrder(found, ids) : found

  if (products.length === 0) {
    return (
      <EmptyState
        title={q ? `No encontramos "${q}"` : 'Todavía no hay productos'}
        text={q ? 'Prueba con otro nombre o pregúntanos en la tienda.' : undefined}
      />
    )
  }

  return (
    <div className={styles.grid}>
      {products.map(p => (
        <Link key={p.id} href={`/tienda/${p.id}`} className={styles.card}>
          <span className={styles.cardSku}>{p.sku}</span>
          <span className={styles.cardName}>{p.name}</span>
          {p.description && (
            <span className={styles.cardDesc}>{p.description}</span>
          )}
          <div className={styles.cardFooter}>
            <span className={styles.cardPrice}>{formatMoneyPEN(Number(p.price))}</span>
            <span className={styles.cardUnit}>por {unitName(p.unit, 1)}</span>
          </div>
          {p._count.forumPosts > 0 && (
            <span className={styles.cardForumBadge}>
              {p._count.forumPosts} comentario{p._count.forumPosts !== 1 ? 's' : ''}
            </span>
          )}
        </Link>
      ))}
    </div>
  )
}

export default async function TiendaPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>
}) {
  const { q = '' } = await searchParams

  return (
    <>
      <h1 className={styles.pageTitle}>Productos</h1>
      <p className={styles.pageSubtitle}>
        Busca un artículo para ver su precio y deja tu pregunta en cada producto.
      </p>

      <div className={styles.searchRow}>
        <Suspense fallback={null}>
          <SearchInput />
        </Suspense>
      </div>

      <Suspense
        fallback={<LoadingPanel text="Cargando productos" compact />}
      >
        <ProductGrid q={q} />
      </Suspense>
    </>
  )
}
