// Datos de la tienda que aparecen en las boletas de venta (pantalla, PDF y bot).
// Cambiar aquí para que se actualicen en todos los formatos a la vez.
export const BUSINESS_INFO = {
  name: 'FERRETERÍA CHAVALOS',
  address: 'Jr. Libertad 121, Limbani',
  phones: ['+51 965 470 064', '+51 965 777 130'],
} as const

export const BUSINESS_PHONES_TEXT = BUSINESS_INFO.phones.join(' / ')

/** Título y aviso de la boleta: los mismos en pantalla, PDF y bot */
export const RECEIPT_TITLE = 'BOLETA DE VENTA'
export const RECEIPT_DISCLAIMER = 'Documento interno, no es comprobante electrónico SUNAT'
