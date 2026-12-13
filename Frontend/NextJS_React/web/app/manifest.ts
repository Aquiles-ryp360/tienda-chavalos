import type { MetadataRoute } from 'next'

// Permite "Agregar a la pantalla de inicio" en el celular con el logo de la tienda
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Ferretería Chavalos',
    short_name: 'Chavalos',
    description: 'Sistema de gestión para Ferretería Chavalos',
    start_url: '/dashboard',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#f47c3c',
    lang: 'es-PE',
    icons: [
      { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  }
}
