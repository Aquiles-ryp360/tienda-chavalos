'use client'

import { useState, useEffect, useCallback, FormEvent } from 'react'
import { Header } from '@/ui/components/Header'
import { BottomNav } from '@/ui/components/BottomNav'
import { accessRowControls, assignableRoles, roleHint, roleLabel, type Role } from '@backend/API/roles'
import { LoadingPanel } from '@/ui/components/LoadState'
import styles from './acceso.module.css'

interface UsuarioAcceso {
  id:          string
  username:    string
  fullName:    string
  role:        Role
  googleEmail: string | null
  isActive:    boolean
}

interface Props {
  user: { id: string; fullName: string; role: string }
}

export function AccesoView({ user }: Props) {
  const [usuarios,      setUsuarios]      = useState<UsuarioAcceso[]>([])
  const [loading,       setLoading]       = useState(true)
  const [toast,         setToast]         = useState('')

  // Form nuevo usuario
  const [showForm, setShowForm]         = useState(false)
  const [nuevoNombre, setNuevoNombre]   = useState('')
  const [nuevoEmail,  setNuevoEmail]    = useState('')
  const [nuevoRol,    setNuevoRol]      = useState<Role>('CAJERO')
  const rolesToGive = assignableRoles(user.role)
  const [saving,      setSaving]        = useState(false)

  // Edición inline de email
  const [editingId,    setEditingId]    = useState<string | null>(null)
  const [editingEmail, setEditingEmail] = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  const cargar = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/admin/usuarios')
    if (res.ok) setUsuarios(await res.json())
    setLoading(false)
  }, [])

  useEffect(() => { cargar() }, [cargar])

  const actualizarUsuario = async (id: string, data: Partial<UsuarioAcceso>) => {
    const res = await fetch(`/api/admin/usuarios/${id}`, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(data),
    })
    if (res.ok) {
      const updated: UsuarioAcceso = await res.json()
      setUsuarios(prev => prev.map(u => u.id === id ? updated : u))
      showToast('Guardado')
    } else {
      const e = await res.json().catch(() => ({}))
      showToast(`Error: ${e.error ?? 'No se pudo guardar'}`)
    }
  }

  const quitarAcceso = async (id: string) => {
    const res = await fetch(`/api/admin/usuarios/${id}`, { method: 'DELETE' })
    if (res.ok) {
      const updated: UsuarioAcceso = await res.json()
      setUsuarios(prev => prev.map(u => u.id === id ? updated : u))
      showToast('Acceso con Google quitado')
    } else {
      showToast('Error al revocar acceso')
    }
  }

  const guardarEmail = async (id: string) => {
    if (!editingEmail.includes('@')) { showToast('Correo inválido'); return }
    await actualizarUsuario(id, { googleEmail: editingEmail.trim().toLowerCase() })
    setEditingId(null)
  }

  const crearNuevo = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const res = await fetch('/api/admin/usuarios', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ fullName: nuevoNombre, googleEmail: nuevoEmail, role: nuevoRol }),
    })
    if (res.ok) {
      showToast('Acceso creado')
      setNuevoNombre(''); setNuevoEmail(''); setNuevoRol('CAJERO'); setShowForm(false)
      cargar()
    } else {
      const e = await res.json().catch(() => ({}))
      showToast(`Error: ${e.error ?? 'No se pudo crear'}`)
    }
    setSaving(false)
  }

  const X = (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  )
  const CHECK = (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12l5 5 9-10" />
    </svg>
  )

  return (
    <div className={styles.page}>
      <Header user={user} />

      <main className={styles.main}>
        <div className={styles.topBar}>
          <div>
            <h1 className={styles.title}>Personas con acceso</h1>
            <p className={styles.subtitle}>Quién puede entrar al panel con su cuenta de Google y qué puede hacer</p>
          </div>
          <button className={styles.btnAdd} onClick={() => setShowForm(v => !v)} aria-expanded={showForm}>
            {showForm ? 'Cancelar' : 'Dar acceso a alguien'}
          </button>
        </div>

        <div className={`${styles.layout} ${showForm ? styles.withForm : ''}`}>
        {/* Formulario: dar acceso a alguien nuevo */}
        {showForm && (
          <form className={styles.form} onSubmit={crearNuevo}>
            <h2 className={styles.formTitle}>Dar acceso a alguien</h2>
            <div className={styles.field}>
              <label htmlFor="acceso-nombre">Nombre</label>
              <input
                id="acceso-nombre"
                type="text" required
                placeholder="María López"
                value={nuevoNombre}
                onChange={e => setNuevoNombre(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="acceso-correo">Correo de Google</label>
              <input
                id="acceso-correo"
                type="email" required
                placeholder="maria@gmail.com"
                value={nuevoEmail}
                onChange={e => setNuevoEmail(e.target.value)}
              />
            </div>
            <fieldset className={styles.roleChoice}>
              <legend>Qué puede hacer</legend>
              {rolesToGive.map(r => (
                <label key={r} className={`${styles.roleOption} ${nuevoRol === r ? styles.roleOptionActive : ''}`}>
                  <input type="radio" name="nuevo-rol" value={r} checked={nuevoRol === r} onChange={() => setNuevoRol(r)} />
                  <span>
                    <b>{roleLabel(r)}</b>
                    <small>{roleHint(r)}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            <button type="submit" className={styles.btnSave} disabled={saving}>
              {saving ? 'Guardando…' : 'Dar acceso'}
            </button>
          </form>
        )}

        {/* Tabla de usuarios */}
        {loading ? (
          <LoadingPanel text="Cargando usuarios" compact />
        ) : (
          <div className={styles.tableWrap}>
            {usuarios.map(u => {
              const can = accessRowControls(user, u)
              return (
              <div key={u.id} className={`${styles.row} ${!u.isActive ? styles.rowInactive : ''}`}>
                {/* Identidad */}
                <div className={styles.rowMain}>
                  <span className={styles.rowName}>
                    {u.fullName}
                    {u.id === user.id && <span className={styles.youChip}>Tú</span>}
                  </span>
                  <span className={styles.rowUser}>@{u.username}</span>
                </div>

                {/* Rol: solo se cambia donde las reglas de roles lo permiten */}
                {can.role ? (
                  <select
                    className={`${styles.roleSelect} ${styles[`role${u.role}`]}`}
                    value={u.role}
                    onChange={e => actualizarUsuario(u.id, { role: e.target.value as Role })}
                  >
                    {rolesToGive.map(r => <option key={r} value={r}>{roleLabel(r)}</option>)}
                  </select>
                ) : (
                  <span className={`${styles.roleSelect} ${styles[`role${u.role}`] ?? ''}`}>{roleLabel(u.role)}</span>
                )}

                {/* Google Email */}
                <div className={styles.emailCell}>
                  {editingId === u.id ? (
                    <div className={styles.emailEdit}>
                      <input
                        type="email"
                        autoFocus
                        value={editingEmail}
                        onChange={e => setEditingEmail(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') guardarEmail(u.id)
                          if (e.key === 'Escape') setEditingId(null)
                        }}
                        placeholder="correo@gmail.com"
                      />
                      <button className={styles.btnOk} onClick={() => guardarEmail(u.id)} aria-label="Guardar correo">{CHECK}</button>
                      <button className={styles.btnCancel} onClick={() => setEditingId(null)} aria-label="Cancelar">{X}</button>
                    </div>
                  ) : u.googleEmail && !can.manage ? (
                    <div className={styles.emailSet}>
                      <span className={styles.googleDot}>G</span>
                      <span className={styles.emailText}>{u.googleEmail}</span>
                    </div>
                  ) : u.googleEmail ? (
                    <div className={styles.emailSet}>
                      <span className={styles.googleDot}>G</span>
                      <span
                        className={styles.emailText}
                        onClick={() => { setEditingId(u.id); setEditingEmail(u.googleEmail!) }}
                        title="Clic para editar"
                      >
                        {u.googleEmail}
                      </span>
                      <button
                        className={styles.btnRevoke}
                        onClick={() => quitarAcceso(u.id)}
                        title="Quitar acceso Google"
                        aria-label={`Quitar el acceso con Google de ${u.fullName}`}
                      >{X}</button>
                    </div>
                  ) : !can.manage ? (
                    <span className={styles.emailMuted}>Sin correo</span>
                  ) : (
                    <button
                      className={styles.btnAssign}
                      onClick={() => { setEditingId(u.id); setEditingEmail('') }}
                    >
                      + Asignar correo Google
                    </button>
                  )}
                </div>

                {/* Activo/Inactivo */}
                <label className={styles.toggle} title={u.isActive ? 'Puede entrar' : 'No puede entrar'}>
                  <span className={styles.toggleText}>{u.isActive ? 'Activa' : 'Inactiva'}</span>
                  <input
                    type="checkbox"
                    checked={u.isActive}
                    disabled={!can.manage}
                    onChange={e => actualizarUsuario(u.id, { isActive: e.target.checked })}
                    aria-label={`Cuenta de ${u.fullName} activa`}
                  />
                  <span className={styles.toggleSlider} />
                </label>
              </div>
              )
            })}
          </div>
        )}
        </div>

        <p className={styles.hint}>
          Solo los correos de esta lista pueden entrar con Google. Cualquier otro va a la tienda pública.
        </p>
      </main>

      {/* Toast */}
      {toast && <div className={styles.toast}>{toast}</div>}

      <BottomNav userRole={user.role} />
    </div>
  )
}
