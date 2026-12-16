import { PageSkeleton } from '@/ui/components/LoadState'

/** Carga general de cualquier pantalla que no tenga la suya. */
export default function Loading() {
  return <PageSkeleton search={false} label="Cargando" />
}
