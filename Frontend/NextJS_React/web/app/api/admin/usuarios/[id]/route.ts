/**
 * PATCH /api/admin/usuarios/[id] — actualiza googleEmail, rol o estado de un usuario
 * DELETE /api/admin/usuarios/[id] — quita el googleEmail (revoca acceso Google)
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth-session'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { accessChangeError, type AccessChange } from '@backend/API/roles'

const UpdateSchema = z.object({
  googleEmail: z.string().email().nullable().optional(),
  role:        z.enum(['ADMIN', 'CAJERO']).optional(),
  isActive:    z.boolean().optional(),
  fullName:    z.string().min(2).max(80).optional(),
})

/** Revisa con las reglas de roles si quien pide puede hacer este cambio en esa cuenta */
async function checkChange(id: string, change: AccessChange) {
  let actor
  try {
    actor = await requireAdmin()
  } catch {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true } })
  if (!target) return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 })
  const reason = accessChangeError(actor, target, change)
  return reason ? NextResponse.json({ error: reason }, { status: 403 }) : null
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {

  const { id } = await params
  const body   = await req.json().catch(() => null)
  const parsed = UpdateSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Datos inválidos', issues: parsed.error.issues }, { status: 400 })
  }

  const data = parsed.data
  const denied = await checkChange(id, data)
  if (denied) return denied

  // Si se está asignando un googleEmail, verificar que no esté ya en uso por otro usuario
  if (data.googleEmail) {
    const conflict = await prisma.user.findFirst({
      where: { googleEmail: data.googleEmail, NOT: { id } },
    })
    if (conflict) {
      return NextResponse.json({ error: 'Ese correo ya está asignado a otro usuario' }, { status: 409 })
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data,
    select: { id: true, username: true, fullName: true, role: true, googleEmail: true, isActive: true },
  })

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const denied = await checkChange(id, { googleEmail: null })
  if (denied) return denied

  // Solo quita el googleEmail — no elimina el usuario del sistema
  const updated = await prisma.user.update({
    where: { id },
    data: { googleEmail: null },
    select: { id: true, username: true, fullName: true, role: true, googleEmail: true, isActive: true },
  })

  return NextResponse.json(updated)
}
