import { prisma } from '@web/lib/prisma'
import { Prisma, StockMovementType } from '@web/lib/db'

/**
 * Salidas de mercadería que NO son venta: algo se rompió, se perdió, se usó en
 * la casa o se regaló. Resta el stock y deja un movimiento AJUSTE negativo con
 * el stock anterior y el nuevo, todo en una sola transacción.
 *
 * No borra productos. Si no alcanza el stock, no guarda nada.
 */

export interface StockOutflowItem {
  productId: string
  presentationId?: string
  qty: number
}

export interface CreateStockOutflowInput {
  userName: string
  reason: string
  items: StockOutflowItem[]
}

export interface StockOutflowLine {
  productId: string
  productName: string
  unit: string
  baseQty: number
  previousStock: number
  newStock: number
}

const MAX_ITEMS = 50

function round3(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP)
}

function fmt(n: Prisma.Decimal | number): string {
  const v = Number(n)
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

export async function createStockOutflow(input: CreateStockOutflowInput): Promise<{
  reference: string
  lines: StockOutflowLine[]
}> {
  const reason = input.reason.trim()
  if (!reason) throw new Error('Falta el motivo de la salida')
  if (!input.items.length) throw new Error('Se requiere al menos un producto')
  if (input.items.length > MAX_ITEMS) throw new Error(`Máximo ${MAX_ITEMS} productos por salida`)
  for (const item of input.items) {
    if (!(item.qty > 0)) throw new Error('La cantidad debe ser mayor que cero')
  }

  const reference = `SAL-${Date.now().toString(36).toUpperCase()}`

  const lines = await prisma.$transaction(async (tx) => {
    const productIds = [...new Set(input.items.map((i) => i.productId))]
    const products = await tx.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        name: true,
        unit: true,
        isActive: true,
        presentations: {
          where: { isActive: true },
          select: { id: true, factorToBase: true, isDefault: true },
        },
      },
    })
    const byId = new Map(products.map((p) => [p.id, p]))
    const result: StockOutflowLine[] = []

    for (const item of input.items) {
      const product = byId.get(item.productId)
      if (!product) throw new Error(`Producto ${item.productId} no encontrado`)
      if (!product.isActive) throw new Error(`El producto "${product.name}" está desactivado`)

      let factor = new Prisma.Decimal(1)
      if (item.presentationId) {
        const pres = product.presentations.find((p) => p.id === item.presentationId)
        if (!pres) throw new Error(`Presentación no encontrada para "${product.name}"`)
        factor = new Prisma.Decimal(pres.factorToBase)
      } else {
        const def = product.presentations.find((p) => p.isDefault)
        if (def) factor = new Prisma.Decimal(def.factorToBase)
      }

      const baseQty = round3(new Prisma.Decimal(item.qty).mul(factor))

      // Restar de forma atómica y revisar que no quede negativo
      const updated = await tx.product.update({
        where: { id: product.id },
        data: { stock: { decrement: baseQty } },
        select: { stock: true },
      })
      const newStock = new Prisma.Decimal(updated.stock)
      const previousStock = newStock.add(baseQty)
      if (newStock.lessThan(0)) {
        throw new Error(
          `No alcanza el stock de "${product.name}": hay ${fmt(previousStock)} y quieres sacar ${fmt(baseQty)}`
        )
      }

      await tx.stockMovement.create({
        data: {
          productId: product.id,
          type: StockMovementType.AJUSTE,
          quantity: baseQty.neg(),
          reference,
          notes: `Salida sin venta: ${reason.slice(0, 200)} (por ${input.userName})`,
          previousStock,
          newStock,
        },
      })

      result.push({
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        baseQty: Number(baseQty),
        previousStock: Number(previousStock),
        newStock: Number(newStock),
      })
    }

    return result
  })

  return { reference, lines }
}
