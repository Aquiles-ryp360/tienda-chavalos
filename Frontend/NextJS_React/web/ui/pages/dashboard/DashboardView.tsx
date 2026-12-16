'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { getBusinessDayKey } from '@/lib/business-time'
import { formatMoneyPEN } from '@/lib/format-money'
import { firstName, greetingFor } from '@backend/API/home'
import { unitName } from '@backend/API/catalog-report'
import { roleLabel } from '@backend/API/roles'
import styles from './dashboard.module.css'

interface DashboardData {
  productsCount: number
  lowStockCount: number
  todaySales: number
  todayRevenue: number
  lowStockProducts: Array<{
    id: string
    sku: string
    name: string
    stock: number
    minStock: number
    unit: string
  }>
  recentSales: Array<{
    id: string
    saleNumber: string
    createdAt: string
    customerName: string | null
    total: number
  }>
}

interface DashboardViewProps {
  user: {
    fullName: string
    role: string
  }
  data: DashboardData
}

const timeLima = (iso: string) =>
  new Intl.DateTimeFormat('es-PE', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Lima' }).format(new Date(iso))

/** Inicio: lo vendido hoy, accesos rápidos, lo que hay que reponer y las últimas ventas */
export function DashboardView({ user, data }: DashboardViewProps) {
  const router = useRouter()

  const handleGenerateLowStockPDF = () => {
    if (data.lowStockProducts.length === 0) {
      return
    }

    // Generar PDF simple con window.print y CSS
    const printWindow = window.open('', '_blank')
    if (!printWindow) return

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Reporte de Stock Bajo</title>
        <style>
          body {
            font-family: Arial, sans-serif;
            padding: 20px;
            max-width: 800px;
            margin: 0 auto;
          }
          h1 {
            text-align: center;
            color: #1f2937;
            margin-bottom: 30px;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-top: 20px;
          }
          th, td {
            border: 1px solid #ddd;
            padding: 12px;
            text-align: left;
          }
          th {
            background-color: #f3f4f6;
            font-weight: bold;
          }
          tr:nth-child(even) {
            background-color: #f9fafb;
          }
          .footer {
            margin-top: 30px;
            text-align: center;
            color: #6b7280;
            font-size: 14px;
          }
          @media print {
            body { padding: 0; }
            button { display: none; }
          }
        </style>
      </head>
      <body>
        <h1>Reporte de Productos con Stock Bajo</h1>
        <p><strong>Fecha:</strong> ${new Date().toLocaleDateString('es-PE')}</p>
        <p><strong>Total de productos:</strong> ${data.lowStockProducts.length}</p>
        
        <table>
          <thead>
            <tr>
              <th>SKU</th>
              <th>Nombre</th>
              <th>Stock Actual</th>
              <th>Stock Mínimo</th>
              <th>Unidad</th>
            </tr>
          </thead>
          <tbody>
            ${data.lowStockProducts
              .map(
                (p) => `
              <tr>
                <td>${p.sku}</td>
                <td>${p.name}</td>
                <td style="color: #ef4444; font-weight: bold;">${p.stock}</td>
                <td>${p.minStock}</td>
                <td>${p.unit}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
        
        <div class="footer">
          <p>Ferretería Chavalos - Sistema de Gestión</p>
        </div>
        
        <script>
          window.onload = () => {
            setTimeout(() => {
              window.print();
            }, 500);
          };
        </script>
      </body>
      </html>
    `

    printWindow.document.write(html)
    printWindow.document.close()
  }

  const goTodaySales = () => router.push(`/ventas?date=${getBusinessDayKey(new Date())}`)

  return (
    <>
      <Header user={user} />

      <main className={styles.container}>
        <div className={styles.hello}>
          <h1 className={styles.title}>{greetingFor(new Date())}, {firstName(user.fullName)}</h1>
          <span className={styles.roleChip}>{roleLabel(user.role)}</span>
        </div>

        <button className={styles.todayCard} onClick={goTodaySales} disabled={data.todaySales === 0}>
          <span className={styles.todayLabel}>Vendido hoy</span>
          <span className={styles.todayAmount}>{formatMoneyPEN(data.todayRevenue)}</span>
          <span className={styles.todayMeta}>
            {data.todaySales === 1 ? '1 venta' : `${data.todaySales} ventas`}
            {data.todaySales > 0 && <span className={styles.todayLink}>Ver ventas de hoy ›</span>}
          </span>
        </button>

        <div className={styles.actions}>
          <Link href="/caja" className={`${styles.action} ${styles.actionMain}`}>
            <span className={styles.actionIcon} aria-hidden>🛒</span>
            <span>Vender</span>
          </Link>
          <Link href="/entradas" className={styles.action}>
            <span className={styles.actionIcon} aria-hidden>📥</span>
            <span>Llegó mercadería</span>
          </Link>
          <Link href="/asistente" className={styles.action}>
            <span className={styles.actionIcon} aria-hidden>🎤</span>
            <span>Asistente</span>
          </Link>
        </div>

        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>
              Por reponer
              {data.lowStockCount > 0 && <span className={styles.countBadge}>{data.lowStockCount}</span>}
            </h2>
            {data.lowStockCount > 0 && (
              <button className={styles.linkBtn} onClick={handleGenerateLowStockPDF}>Imprimir lista</button>
            )}
          </div>
          {data.lowStockProducts.length === 0 ? (
            <p className={styles.empty}>Todo con stock suficiente.</p>
          ) : (
            <div className={styles.list}>
              {data.lowStockProducts.slice(0, 5).map((p) => (
                <div key={p.id} className={styles.row}>
                  <span className={`${styles.dot} ${p.stock <= 0 ? styles.dotOut : styles.dotLow}`} aria-hidden />
                  <span className={styles.rowText}>
                    <span className={styles.rowName}>{p.name}</span>
                    <span className={styles.rowHint}>Mínimo {p.minStock} {unitName(p.unit, p.minStock)}</span>
                  </span>
                  <span className={`${styles.rowValue} ${p.stock <= 0 ? styles.valueOut : ''}`}>
                    {p.stock <= 0 ? 'Agotado' : `Quedan ${p.stock} ${unitName(p.unit, p.stock)}`}
                  </span>
                </div>
              ))}
              {data.lowStockProducts.length > 5 && (
                <Link href="/productos" className={styles.more}>Ver los {data.lowStockProducts.length} productos ›</Link>
              )}
            </div>
          )}
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Últimas ventas</h2>
            <Link href="/ventas" className={styles.linkBtn}>Ver todas</Link>
          </div>
          {data.recentSales.length === 0 ? (
            <p className={styles.empty}>Todavía no hay ventas.</p>
          ) : (
            <div className={styles.list}>
              {data.recentSales.map((s) => (
                <Link key={s.id} href="/ventas" className={styles.row}>
                  <span className={styles.rowText}>
                    <span className={styles.rowName}>{s.customerName || 'Cliente'}</span>
                    <span className={styles.rowHint}>{s.saleNumber} · {timeLima(s.createdAt)}</span>
                  </span>
                  <span className={styles.rowValue}>{formatMoneyPEN(s.total)}</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <p className={styles.footNote}>
          <Link href="/productos">{data.productsCount} productos activos ›</Link>
        </p>
      </main>

      <BottomNav userRole={user.role} />
    </>
  )
}
