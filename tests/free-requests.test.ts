import { describe, expect, it } from 'vitest'
import { freeLinePending, freeLineStatus, freeReceiptNeedsReason, freeRequestErrorCode, freeRequestLinesSchema, freeRequestMatches, parseFreeRequestLine, sortFreeTimeline } from '../src/lib/free-requests'

describe('estado de línea de pedido libre', () => {
  it('cerrada gana a cualquier otro estado', () => {
    expect(freeLineStatus(0, 5, true)).toBe('closed')
    expect(freeLineStatus(2, 3, true)).toBe('closed')
  })

  it('sin pendiente es entregada; con entrega parcial es partial; sin entregas es pending', () => {
    expect(freeLineStatus(5, 0, false)).toBe('completed')
    expect(freeLineStatus(2, 3, false)).toBe('partial')
    expect(freeLineStatus(0, 5, false)).toBe('pending')
  })

  it('traduce los códigos nuevos de cierre y cancelación', () => {
    expect(freeRequestErrorCode('free_line_closed', 'pedido-libre-sin-permiso')).toBe('pedido-libre-linea-cerrada')
    expect(freeRequestErrorCode('free_has_deliveries', 'pedido-libre-sin-permiso')).toBe('pedido-libre-con-entregas')
  })
})

describe('línea de pedido libre', () => {
  it('toma la cantidad del principio cuando viene con "x"', () => {
    expect(parseFreeRequestLine('2 x unión doble de 32')).toEqual({ description: 'unión doble de 32', quantity: 2 })
  })
  it('acepta el signo × y decimales con coma', () => {
    expect(parseFreeRequestLine('1,5 × caño de 110')).toEqual({ description: 'caño de 110', quantity: 1.5 })
  })
  it('sin cantidad, el texto completo es la descripción', () => {
    expect(parseFreeRequestLine('  materiales de plomería para la base  ')).toEqual({
      description: 'materiales de plomería para la base',
      quantity: null,
    })
  })
  it('no confunde un número dentro del texto con cantidad', () => {
    expect(parseFreeRequestLine('unión doble de 32')).toEqual({ description: 'unión doble de 32', quantity: null })
  })
  it('descarta líneas vacías y cantidades cero', () => {
    expect(parseFreeRequestLine('   ')).toBeNull()
    expect(parseFreeRequestLine('0 x caño')).toBeNull()
    expect(parseFreeRequestLine('2 x ')).toEqual({ description: '2 x', quantity: null })
  })
})

describe('validación de líneas', () => {
  it('exige entre 1 y 50 líneas', () => {
    expect(freeRequestLinesSchema.safeParse([]).success).toBe(false)
    expect(freeRequestLinesSchema.safeParse(Array.from({ length: 51 }, () => ({ description: 'a', quantity: null }))).success).toBe(false)
    expect(freeRequestLinesSchema.safeParse([{ description: 'a', quantity: null }]).success).toBe(true)
  })
  it('rechaza descripciones de más de 300 caracteres', () => {
    expect(freeRequestLinesSchema.safeParse([{ description: 'x'.repeat(301), quantity: null }]).success).toBe(false)
  })
  it('rechaza cantidades no positivas', () => {
    expect(freeRequestLinesSchema.safeParse([{ description: 'a', quantity: 0 }]).success).toBe(false)
    expect(freeRequestLinesSchema.safeParse([{ description: 'a', quantity: -1 }]).success).toBe(false)
  })
})

describe('pendiente de una línea', () => {
  it('con cantidad, pendiente = pedido − entregado', () => expect(freeLinePending(5, 2)).toBe(3))
  it('sin cantidad, es 1 hasta que se entrega', () => {
    expect(freeLinePending(null, 0)).toBe(1)
    expect(freeLinePending(null, 1)).toBe(0)
  })
  it('nunca es negativo', () => expect(freeLinePending(2, 5)).toBe(0))
})

describe('recepción', () => {
  it('una cantidad menor a la entregada es diferencia', () => {
    expect(freeReceiptNeedsReason(5, 4)).toBe(true)
    expect(freeReceiptNeedsReason(5, 5)).toBe(false)
  })
})

describe('errores de pedido libre', () => {
  it('traduce el código de la RPC a feedback', () => {
    expect(freeRequestErrorCode('free_over_delivery', 'pedido-libre-sin-permiso')).toBe('pedido-libre-sobreentrega')
  })
  it('usa el fallback para errores desconocidos', () => {
    expect(freeRequestErrorCode('algo raro de postgres', 'pedido-libre-datos-invalidos')).toBe('pedido-libre-datos-invalidos')
    expect(freeRequestErrorCode(undefined, 'pedido-libre-datos-invalidos')).toBe('pedido-libre-datos-invalidos')
  })
})

describe('filtros del listado de pedidos libres', () => {
  const request = { healthCenterId: 'c1', status: 'partial' }
  it('sin filtros, muestra todo', () => expect(freeRequestMatches({}, request)).toBe(true))
  it('filtra por estado', () => {
    expect(freeRequestMatches({ estado: 'partial' }, request)).toBe(true)
    expect(freeRequestMatches({ estado: 'closed' }, request)).toBe(false)
  })
  it('filtra por centro', () => {
    expect(freeRequestMatches({ centro: 'c1' }, request)).toBe(true)
    expect(freeRequestMatches({ centro: 'c2' }, request)).toBe(false)
  })
})

describe('trazabilidad de pedido libre', () => {
  it('ordena cronológicamente sin mutar la entrada', () => {
    const input = [
      { at: '2026-11-30T12:00:00.000Z', actor: 'B', text: 'entrega' },
      { at: '2026-11-29T09:00:00.000Z', actor: 'A', text: 'alta' },
    ]
    expect(sortFreeTimeline(input).map((e) => e.text)).toEqual(['alta', 'entrega'])
    expect(input[0].text).toBe('entrega')
  })
})
