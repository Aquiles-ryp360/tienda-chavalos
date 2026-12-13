import jsPDF from 'jspdf'
import autoTable, { type Table } from 'jspdf-autotable'
import { amountInWordsPEN, formatMoneyPEN } from './format-money'
import { BRAND_SYMBOL_PNG, BRAND_SYMBOL_RATIO } from './brand-logo'
import { BUSINESS_INFO, BUSINESS_PHONES_TEXT, RECEIPT_DISCLAIMER, RECEIPT_TITLE } from './business-info'

/**
 * Datos de la venta para generar PDF
 */
export interface SaleData {
  saleNumber: string
  createdAt: Date
  customerName?: string | null
  customerDocType?: string | null
  customerDocNumber?: string | null
  customerAddress?: string | null
  institutionName?: string | null
  observations?: string | null
  paymentMethod: string
  subtotal: number | string
  tax: number | string
  total: number | string
  items: Array<{
    product: {
      sku: string
      name: string
      unit: string
    }
    soldUnit: string
    soldQty: number | string
    baseQty: number | string
    unitPrice: number | string
    subtotal: number | string
    presentation?: {
      name: string
      factorToBase: number | string
    } | null
  }>
  user: {
    fullName: string
  }
}

/**
 * Opciones para generar el PDF
 */
export type PdfFormat = 'A4' | 'TICKET'

interface PDFOptions {
  format?: PdfFormat
}

/** Nombre del archivo de la boleta (pantalla Ventas y bot) */
export function receiptFileName(saleNumber: string, format: PdfFormat = 'A4'): string {
  return `Boleta_${saleNumber}${format === 'TICKET' ? '_ticket' : ''}.pdf`
}

/** La boleta como bytes, para mandarla por chat (en el servidor) */
export function salePdfBytes(sale: SaleData, format: PdfFormat = 'A4'): Uint8Array {
  return new Uint8Array(generateSalePDF(sale, { format }).output('arraybuffer'))
}

interface AutoTableDocument extends jsPDF {
  lastAutoTable?: Table
}

/**
 * Helper: redondea a 2 decimales
 */
function to2(n: number): number {
  return Math.round(n * 100) / 100
}

function num(v: number | string | null | undefined): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function txt(v: string | null | undefined, fallback = 'S/N'): string {
  const s = (v ?? '').toString().trim()
  return s.length ? s : fallback
}

function formatDateTime(d: Date): string {
  try {
    // Siempre hora de Lima: el PDF también se arma en el servidor (que está en UTC)
    return new Date(d).toLocaleString('es-PE', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return 'S/N'
  }
}

/**
 * Formatea cantidades:
 * - enteros: "2"
 * - decimales: hasta 3 decimales, sin ceros extra (0.5, 1.25, 2.125)
 */
function formatQty(q: number): string {
  if (!Number.isFinite(q)) return '0'
  if (Math.abs(q % 1) < 1e-9) return q.toFixed(0)
  return q
    .toFixed(3)
    .replace(/\.?0+$/, '') // quita ceros finales
}

function getLastAutoTableFinalY(doc: jsPDF): number {
  return (doc as AutoTableDocument).lastAutoTable?.finalY ?? 0
}

/**
 * Genera el PDF de la boleta de venta (documento interno de la ferretería)
 * NO es boleta electrónica, NO tiene elementos SUNAT
 */
export function generateSalePDF(sale: SaleData, options?: PDFOptions): jsPDF {
  const format = options?.format || 'A4'
  if (format === 'TICKET') return generateTicketPDF(sale)
  return generateA4PDF(sale)
}

/** Colores de la marca (los del logo) */
const BRAND = {
  slate: [74, 96, 109] as [number, number, number],
  orange: [255, 132, 73] as [number, number, number],
  soft: [246, 248, 249] as [number, number, number],
  line: [221, 226, 230] as [number, number, number],
  muted: [110, 122, 130] as [number, number, number],
}

/** "EFECTIVO" → "Efectivo" */
function paymentLabel(method: string | null | undefined): string {
  const m = (method ?? '').trim().toLowerCase()
  return m ? m.charAt(0).toUpperCase() + m.slice(1) : ''
}

/** Solo los datos que tienen algo (así no se llena la boleta de "S/N") */
function filled(rows: Array<[string, string | null | undefined]>): Array<[string, string]> {
  return rows.filter((r): r is [string, string] => Boolean(r[1]?.toString().trim())).map(([k, v]) => [k, v.trim()])
}

/**
 * Genera PDF en formato A4 (vertical): logo y datos de la tienda arriba,
 * recuadro con el número, cliente, detalle, total en letras y pie.
 */
function generateA4PDF(sale: SaleData): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })

  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 15
  const contentWidth = pageWidth - 2 * margin
  const footerTop = pageHeight - 22
  let yPos = 14

  // ==================== ENCABEZADO ====================
  const logoH = 22
  const logoW = logoH * BRAND_SYMBOL_RATIO
  try {
    doc.addImage(BRAND_SYMBOL_PNG, 'PNG', margin, yPos, logoW, logoH)
  } catch {
    // Sin logo el resto de la boleta sale igual
  }

  const textX = margin + logoW + 5
  doc.setTextColor(...BRAND.slate)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text(BUSINESS_INFO.name, textX, yPos + 8)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...BRAND.muted)
  doc.text(BUSINESS_INFO.address, textX, yPos + 14)
  doc.text(`Tel.: ${BUSINESS_PHONES_TEXT}`, textX, yPos + 19)

  // Recuadro de la boleta, a la derecha
  const boxW = 58
  const boxH = 24
  const boxX = pageWidth - margin - boxW
  doc.setDrawColor(...BRAND.orange)
  doc.setLineWidth(0.6)
  doc.roundedRect(boxX, yPos - 1, boxW, boxH, 2, 2, 'S')
  doc.setFillColor(...BRAND.orange)
  doc.roundedRect(boxX, yPos - 1, boxW, 9, 2, 2, 'F')
  doc.rect(boxX, yPos + 4, boxW, 4, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(RECEIPT_TITLE, boxX + boxW / 2, yPos + 5, { align: 'center' })
  doc.setTextColor(...BRAND.slate)
  doc.setFontSize(14)
  doc.text(`N° ${txt(sale.saleNumber)}`, boxX + boxW / 2, yPos + 15.5, { align: 'center' })
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8)
  doc.setTextColor(...BRAND.muted)
  doc.text(formatDateTime(sale.createdAt), boxX + boxW / 2, yPos + 20.5, { align: 'center' })

  yPos += logoH + 6
  doc.setDrawColor(...BRAND.slate)
  doc.setLineWidth(0.4)
  doc.line(margin, yPos, pageWidth - margin, yPos)
  yPos += 6

  // ==================== CLIENTE ====================
  const docType = txt(sale.customerDocType, 'Documento')
  const left = filled([
    ['Cliente', sale.customerName || 'Público en general'],
    [docType, sale.customerDocNumber],
    ['Dirección', sale.customerAddress],
  ])
  const right = filled([
    ['Institución', sale.institutionName],
    ['Pago', paymentLabel(sale.paymentMethod)],
    ['Atendido por', sale.user?.fullName],
  ])
  const infoRows = Array.from({ length: Math.max(left.length, right.length) }, (_, i) => [
    { content: left[i] ? `${left[i][0]}:` : '', styles: { fontStyle: 'bold' as const, textColor: BRAND.muted } },
    { content: left[i]?.[1] ?? '' },
    { content: right[i] ? `${right[i][0]}:` : '', styles: { fontStyle: 'bold' as const, textColor: BRAND.muted } },
    { content: right[i]?.[1] ?? '' },
  ])

  autoTable(doc, {
    startY: yPos,
    theme: 'plain',
    margin: { left: margin, right: margin },
    tableWidth: contentWidth,
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 1.6, bottom: 1.6, left: 3, right: 2 }, overflow: 'linebreak', textColor: [40, 40, 40], fillColor: BRAND.soft },
    body: infoRows,
    columnStyles: {
      0: { cellWidth: 24 },
      1: { cellWidth: 64 },
      2: { cellWidth: 30 },
      3: { cellWidth: contentWidth - (24 + 64 + 30) },
    },
  })
  yPos = getLastAutoTableFinalY(doc) + 7

  // ==================== DETALLE ====================
  const tableData = sale.items.map((item, i) => {
    let description = txt(item.product?.name)
    if (item.presentation?.name) description += ` (${txt(item.presentation.name)})`
    return [
      String(i + 1),
      description,
      formatQty(num(item.soldQty)),
      txt(item.soldUnit).toLowerCase(),
      formatMoneyPEN(to2(num(item.unitPrice))),
      formatMoneyPEN(to2(num(item.subtotal))),
    ]
  })

  // Anchos que suman justo el ancho útil (180 mm)
  const W = { n: 9, qty: 16, unit: 20, price: 26, amount: 28 }
  const descW = contentWidth - (W.n + W.qty + W.unit + W.price + W.amount)

  autoTable(doc, {
    startY: yPos,
    head: [['N°', 'Descripción', 'Cant.', 'Unidad', 'P. unit.', 'Importe']],
    body: tableData,
    theme: 'striped',
    margin: { left: margin, right: margin, bottom: pageHeight - footerTop + 4 },
    tableWidth: contentWidth,
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 2.4, overflow: 'linebreak', valign: 'middle', textColor: [40, 40, 40] },
    headStyles: { fillColor: BRAND.slate, textColor: 255, fontStyle: 'bold', halign: 'center', fontSize: 9 },
    alternateRowStyles: { fillColor: BRAND.soft },
    columnStyles: {
      0: { cellWidth: W.n, halign: 'center', textColor: BRAND.muted },
      1: { cellWidth: descW, halign: 'left' },
      2: { cellWidth: W.qty, halign: 'center' },
      3: { cellWidth: W.unit, halign: 'center' },
      4: { cellWidth: W.price, halign: 'right' },
      5: { cellWidth: W.amount, halign: 'right', fontStyle: 'bold' },
    },
    didDrawCell: (data) => {
      // Línea fina bajo cada fila (en la última celda, para que nada la tape)
      if (data.section === 'body' && data.column.index === 5) {
        doc.setDrawColor(...BRAND.line)
        doc.setLineWidth(0.2)
        doc.line(margin, data.cell.y + data.cell.height, pageWidth - margin, data.cell.y + data.cell.height)
      }
    },
  })
  yPos = getLastAutoTableFinalY(doc) + 6

  // ==================== TOTALES ====================
  if (yPos + 30 > footerTop) {
    doc.addPage()
    yPos = 18
  }
  const totalsW = 74
  const totalsX = pageWidth - margin - totalsW
  const taxNum = to2(num(sale.tax))
  const subtotalNum = to2(num(sale.subtotal))
  const totalNum = to2(num(sale.total))

  doc.setFontSize(9.5)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(...BRAND.muted)
  const smallRow = (label: string, value: string) => {
    doc.text(label, totalsX + 3, yPos)
    doc.text(value, pageWidth - margin - 3, yPos, { align: 'right' })
    yPos += 5
  }
  if (taxNum > 0 || Math.abs(subtotalNum - totalNum) > 0.004) {
    smallRow('Subtotal', formatMoneyPEN(subtotalNum))
    if (taxNum > 0) smallRow('IGV (18%)', formatMoneyPEN(taxNum))
  }
  doc.setFillColor(...BRAND.orange)
  doc.roundedRect(totalsX, yPos - 1, totalsW, 10, 1.5, 1.5, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.text('TOTAL', totalsX + 4, yPos + 5.6)
  doc.text(formatMoneyPEN(totalNum), pageWidth - margin - 4, yPos + 5.6, { align: 'right' })

  // Monto en letras, a la izquierda del total
  doc.setTextColor(...BRAND.slate)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(8.5)
  const words = doc.splitTextToSize(`SON: ${amountInWordsPEN(totalNum)}`, totalsX - margin - 6)
  doc.text(words, margin, yPos + 5.6 - (words.length - 1) * 1.8)
  yPos += 18

  // ==================== OBSERVACIONES ====================
  const obs = (sale.observations ?? '').toString().trim()
  if (obs.length) {
    autoTable(doc, {
      startY: yPos,
      theme: 'plain',
      margin: { left: margin, right: margin, bottom: pageHeight - footerTop + 4 },
      tableWidth: contentWidth,
      styles: { font: 'helvetica', fontSize: 9, cellPadding: 3, overflow: 'linebreak', fillColor: [255, 246, 238], textColor: [60, 60, 60] },
      body: [[{ content: `Observaciones: ${obs}` }]],
    })
  }

  // ==================== PIE (en cada hoja) ====================
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setDrawColor(...BRAND.orange)
    doc.setLineWidth(0.6)
    doc.line(margin, footerTop, pageWidth - margin, footerTop)
    doc.setTextColor(...BRAND.slate)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text('¡Gracias por su compra!', pageWidth / 2, footerTop + 6, { align: 'center' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...BRAND.muted)
    doc.text(RECEIPT_DISCLAIMER, pageWidth / 2, footerTop + 10.5, { align: 'center' })
    if (pages > 1) doc.text(`Hoja ${i} de ${pages}`, pageWidth - margin, footerTop + 10.5, { align: 'right' })
  }
  doc.setTextColor(0, 0, 0)

  return doc
}

/**
 * Genera PDF en formato TICKET (80mm aprox)
 * Diseño simplificado para impresoras térmicas
 * (lo dejé casi igual, pero con wrap seguro en descripción)
 */
function generateTicketPDF(sale: SaleData): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [80, 297],
  })

  const pageWidth = doc.internal.pageSize.getWidth()
  const margin = 5
  let yPos = 8

  const ensureTicketSpace = (minSpace: number) => {
    const pageH = doc.internal.pageSize.getHeight()
    if (yPos + minSpace > pageH - 8) {
      doc.addPage()
      yPos = 8
    }
  }

  // ==================== ENCABEZADO ====================
  doc.setFontSize(14)
  doc.setFont('helvetica', 'bold')
  doc.text('FERRETERÍA', pageWidth / 2, yPos, { align: 'center' })
  yPos += 5
  doc.text('CHAVALOS', pageWidth / 2, yPos, { align: 'center' })
  yPos += 6

  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  doc.text(BUSINESS_INFO.address, pageWidth / 2, yPos, { align: 'center' })
  yPos += 3
  for (const phone of BUSINESS_INFO.phones) {
    doc.text(`Tel: ${phone}`, pageWidth / 2, yPos, { align: 'center' })
    yPos += 3
  }
  yPos += 2

  doc.setLineWidth(0.2)
  doc.line(margin, yPos, pageWidth - margin, yPos)
  yPos += 4

  // ==================== BOLETA DE VENTA ====================
  doc.setFontSize(11)
  doc.setFont('helvetica', 'bold')
  doc.text(RECEIPT_TITLE, pageWidth / 2, yPos, { align: 'center' })
  yPos += 5

  doc.setFontSize(8)
  doc.setFont('helvetica', 'normal')
  doc.text(`N°: ${txt(sale.saleNumber)}`, margin, yPos)
  yPos += 4

  const dateStr = formatDateTime(sale.createdAt)
  doc.text(`Fecha: ${txt(dateStr)}`, margin, yPos)
  yPos += 4

  const ticketLines = [
    sale.customerName ? `Cliente: ${txt(sale.customerName)}` : null,
    sale.customerDocNumber ? `${txt(sale.customerDocType, 'Doc.')}: ${txt(sale.customerDocNumber)}` : null,
    sale.institutionName ? `Institución: ${txt(sale.institutionName)}` : null,
  ]
  for (const line of ticketLines) {
    if (!line) continue
    const cLines = doc.splitTextToSize(line, pageWidth - 2 * margin)
    doc.text(cLines, margin, yPos)
    yPos += cLines.length * 3
  }

  doc.text(`Atendió: ${txt(sale.user?.fullName)}`, margin, yPos)
  yPos += 5

  doc.setLineWidth(0.2)
  doc.line(margin, yPos, pageWidth - margin, yPos)
  yPos += 4

  // ==================== DETALLE ====================
  doc.setFontSize(8)
  doc.setFont('helvetica', 'bold')
  doc.text('DETALLE', margin, yPos)
  yPos += 4

  doc.setFont('helvetica', 'normal')

  sale.items.forEach((item) => {
    ensureTicketSpace(14)

    const qty = num(item.soldQty)
    const qtyStr = formatQty(qty)

    let description = txt(item.product?.name)
    if (item.presentation?.name) description += ` (${txt(item.presentation.name)})`

    const descLines = doc.splitTextToSize(description, pageWidth - 2 * margin)
    doc.text(descLines, margin, yPos)
    yPos += descLines.length * 3

    const itemLine = `${qtyStr} ${txt(item.soldUnit)} x ${formatMoneyPEN(
      to2(num(item.unitPrice))
    )} = ${formatMoneyPEN(to2(num(item.subtotal)))}`
    const itemLines = doc.splitTextToSize(itemLine, pageWidth - 2 * margin)
    doc.text(itemLines, margin + 2, yPos)
    yPos += itemLines.length * 3 + 1
  })

  yPos += 2
  doc.setLineWidth(0.2)
  doc.line(margin, yPos, pageWidth - margin, yPos)
  yPos += 4

  // ==================== TOTALES ====================
  doc.setFontSize(9)
  doc.setFont('helvetica', 'normal')

  doc.text('Subtotal:', margin, yPos)
  doc.text(formatMoneyPEN(to2(num(sale.subtotal))), pageWidth - margin, yPos, { align: 'right' })
  yPos += 4

  const taxNum = to2(num(sale.tax))
  if (taxNum > 0) {
    doc.text('IGV (18%):', margin, yPos)
    doc.text(formatMoneyPEN(taxNum), pageWidth - margin, yPos, { align: 'right' })
    yPos += 4
  }

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(10)
  doc.text('TOTAL:', margin, yPos)
  doc.text(formatMoneyPEN(to2(num(sale.total))), pageWidth - margin, yPos, { align: 'right' })
  yPos += 6

  doc.setLineWidth(0.2)
  doc.line(margin, yPos, pageWidth - margin, yPos)
  yPos += 5

  // ==================== PIE ====================
  doc.setFontSize(8)
  doc.setFont('helvetica', 'italic')
  doc.text('¡Gracias por su compra!', pageWidth / 2, yPos, { align: 'center' })
  yPos += 3
  doc.setFont('helvetica', 'normal')
  doc.text(doc.splitTextToSize(RECEIPT_DISCLAIMER, pageWidth - 2 * margin), pageWidth / 2, yPos, { align: 'center' })

  return doc
}
