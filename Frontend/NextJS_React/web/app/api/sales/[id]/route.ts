import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { requireAuth } from '@/lib/auth-session'
import { getErrorMessage, readJsonObject } from '@/lib/api-utils'
import { CACHE_TAGS } from '@/lib/cache-tags'
import * as salesAPI from '@backend/API/sales'
import { ReceiptAccessError, canSeeSale, updateSaleReceipt } from '@backend/API/receipts'
import { ReceiptFieldError } from '@backend/API/receipt-fields'

type SaleDetail = NonNullable<Awaited<ReturnType<typeof salesAPI.getSaleById>>>
type SaleDetailItem = SaleDetail['items'][number]

type SerializedSaleDetail = Omit<SaleDetail, 'subtotal' | 'tax' | 'total' | 'items'> & {
  subtotal: number
  tax: number
  total: number
  items: Array<
    Omit<
      SaleDetailItem,
      'soldQty' | 'baseQty' | 'unitPrice' | 'unitPriceOverride' | 'subtotal' | 'presentation'
    > & {
      soldQty: number
      baseQty: number
      unitPrice: number
      unitPriceOverride: number | null
      subtotal: number
      presentation:
        | {
            name: string
            factorToBase: number
          }
        | null
    }
  >
}

function serializeSaleDetail(sale: SaleDetail): SerializedSaleDetail {
  return {
    ...sale,
    subtotal: Number(sale.subtotal ?? 0),
    tax: Number(sale.tax ?? 0),
    total: Number(sale.total ?? 0),
    items: sale.items.map((item) => ({
      ...item,
      soldQty: Number(item.soldQty ?? 0),
      baseQty: Number(item.baseQty ?? 0),
      unitPrice: Number(item.unitPrice ?? 0),
      unitPriceOverride:
        item.unitPriceOverride !== null ? Number(item.unitPriceOverride) : null,
      subtotal: Number(item.subtotal ?? 0),
      presentation: item.presentation
        ? {
            ...item.presentation,
            factorToBase: Number(item.presentation.factorToBase ?? 0),
          }
        : null,
    })),
  }
}

/**
 * GET /api/sales/[id] - Obtener venta por ID
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth()
    const { id } = await params

    const sale = await salesAPI.getSaleById(id)

    if (!sale) {
      return NextResponse.json(
        { error: 'Venta no encontrada' },
        { status: 404 }
      )
    }

    if (!canSeeSale(user, sale)) {
      return NextResponse.json(
        { error: 'No autorizado para ver esta venta' },
        { status: 403 }
      )
    }

    return NextResponse.json(serializeSaleDetail(sale))
  } catch (error: unknown) {
    console.error('Error en GET /api/sales/[id]:', error)

    if (getErrorMessage(error) === 'No autenticado') {
      return NextResponse.json({ error: 'No autenticado' }, { status: 401 })
    }

    return NextResponse.json(
      { error: 'Error al obtener venta' },
      { status: 500 }
    )
  }
}

/**
 * PATCH /api/sales/[id] - Actualizar datos de la boleta
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth()
    const { id } = await params
    const body = await readJsonObject(request)

    const updatedSale = await updateSaleReceipt(id, body, user, {
        id: true,
        saleNumber: true,
        userId: true,
        customerName: true,
        customerDocType: true,
        customerDocNumber: true,
        customerAddress: true,
        institutionName: true,
        observations: true,
        paymentMethod: true,
        subtotal: true,
        tax: true,
        total: true,
        stockOverride: true,
        overrideNote: true,
        createdAt: true,
        updatedAt: true,
        items: {
          select: {
            id: true,
            soldUnit: true,
            soldQty: true,
            baseQty: true,
            unitPrice: true,
            unitPriceOverride: true,
            priceAdjustNote: true,
            subtotal: true,
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                unit: true,
              },
            },
            presentation: {
              select: {
                name: true,
                factorToBase: true,
              },
            },
          },
        },
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
          },
        },
      })

    revalidateTag(CACHE_TAGS.salesList)
    revalidateTag(CACHE_TAGS.dashboardSummary)

    return NextResponse.json(serializeSaleDetail(updatedSale))
  } catch (error: unknown) {
    if (error instanceof ReceiptFieldError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error instanceof ReceiptAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Error en PATCH /api/sales/[id]:', error)

    if (getErrorMessage(error) === 'No autenticado') {
      return NextResponse.json({ error: 'No autenticado' }, { status: 401 })
    }

    return NextResponse.json(
      { error: 'Error al actualizar venta' },
      { status: 500 }
    )
  }
}
