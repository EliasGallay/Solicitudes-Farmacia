import { describe, expect, it } from 'vitest'
import { auditChanges, auditFieldLabel } from '../src/lib/audit'

describe('cambios de auditoría', () => {
  it('muestra solo los campos que cambiaron', () => {
    const changes = auditChanges({ last_name: 'GAMINO', first_name: 'Ana', active: true }, { last_name: 'GAMIÑO', first_name: 'Ana', active: true })
    expect(changes).toEqual([{ field: 'last_name', label: 'Apellido', from: 'GAMINO', to: 'GAMIÑO' }])
  })

  it('un alta no tiene antes: cada campo va de —', () => {
    const changes = auditChanges(null, { leave_kind: 'vacation', days: 3 })
    expect(changes.map((change) => [change.field, change.from, change.to])).toEqual([
      ['leave_kind', '—', 'Vacaciones'],
      ['days', '—', '3'],
    ])
  })

  it('ignora ids y marcas de tiempo', () => {
    const changes = auditChanges({ id: 'a', created_at: 'x', health_center_id: 'h', name: 'Uno' }, { id: 'b', created_at: 'y', health_center_id: 'k', name: 'Dos' })
    expect(changes.map((change) => change.field)).toEqual(['name'])
  })

  it('traduce booleanos y nulos', () => {
    const changes = auditChanges({ active: true, note: null }, { active: false, note: 'nueva' })
    expect(changes).toEqual([
      { field: 'active', label: 'Activo', from: 'Sí', to: 'No' },
      { field: 'note', label: 'Nota', from: '—', to: 'nueva' },
    ])
  })

  it('sin diferencias no hay cambios', () => {
    expect(auditChanges({ a: 1 }, { a: 1 })).toEqual([])
  })
})

describe('etiqueta de campo', () => {
  it('reemplaza guiones bajos y capitaliza', () => {
    expect(auditFieldLabel('start_date')).toBe('Start date')
  })
})
