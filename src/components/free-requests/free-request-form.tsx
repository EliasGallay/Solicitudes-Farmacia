'use client'

import { useRef, useState } from 'react'
import { ArrowLeft, PackagePlus, Plus, X } from 'lucide-react'
import { createFreeRequest } from '@/app/free-request-actions'
import { FormError } from '@/components/form-feedback'
import { RequestStepper } from '@/components/requests/request-stepper'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { feedbackMessage } from '@/lib/feedback'
import { FREE_REQUEST_COMMENT_MAX_LENGTH, FREE_REQUEST_LINES_MAX, freeRequestLinesSchema, FREE_QUANTITY_MAX, type FreeRequestLineInput } from '@/lib/free-requests'

type Row = { id: number; description: string; quantity: string }

// Pedido de compra general en dos vistas: cargar los ítems (descripción y cantidad opcional) y revisarlos.
// `back` es la ruta a la que vuelve si hay un error (createFreeRequest la valida contra una lista cerrada).
// `stepper`: muestra el recorrido de Nueva solicitud (Rubro → Pedido → Revisión → Enviada).
export function FreeRequestForm({ back, error, stepper = false }: { back: string; error?: string; stepper?: boolean }) {
  const nextId = useRef(2)
  const [rows, setRows] = useState<Row[]>([{ id: 1, description: '', quantity: '1' }])
  const [comment, setComment] = useState('')
  const [parsed, setParsed] = useState<FreeRequestLineInput[] | null>(null)
  const [localError, setLocalError] = useState<string>()

  function updateRow(id: number, patch: Partial<Row>) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  function addRow() {
    setRows((current) => [...current, { id: nextId.current++, description: '', quantity: '1' }])
  }

  function removeRow(id: number) {
    setRows((current) => (current.length > 1 ? current.filter((row) => row.id !== id) : current))
  }

  function review() {
    // Filas totalmente vacías se descartan; las demás tienen que tener descripción y cantidad válida.
    const filled = rows.filter((row) => row.description.trim() !== '' || row.quantity.trim() !== '')
    const items = filled.map((row) => ({ description: row.description.trim(), quantity: Number(row.quantity.replace(',', '.')) }))
    const valid = freeRequestLinesSchema.safeParse(items)
    if (!valid.success) {
      setLocalError(items.length === 0 ? 'Escribí al menos un ítem.' : `Revisá los ítems: descripción obligatoria y cantidad mayor que cero (hasta ${FREE_QUANTITY_MAX}), con hasta ${FREE_REQUEST_LINES_MAX} ítems.`)
      return
    }
    setLocalError(undefined)
    setParsed(valid.data)
  }

  return (
    <>
      {stepper && <RequestStepper current={parsed ? 3 : 2} free />}
      <Card>
        <CardHeader>
          <CardTitle>{parsed ? 'Revisá el pedido' : 'Nuevo pedido de compra general'}</CardTitle>
          <CardDescription>
            {parsed
              ? 'Confirmá que los ítems y las cantidades estén bien antes de enviarlo.'
              : `Un ítem por fila, con su cantidad. Hasta ${FREE_REQUEST_LINES_MAX} ítems.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {feedbackMessage(error) && <div className="mb-4"><FormError>{feedbackMessage(error)}</FormError></div>}
          {localError && <div className="mb-4"><FormError>{localError}</FormError></div>}

          {parsed ? (
            <div className="flex flex-col gap-6">
              <ul className="flex flex-col gap-2 text-sm">
                {parsed.map((line, index) => (
                  <li key={index} className="flex justify-between gap-4 border-b border-border pb-2">
                    <span>{line.description}</span>
                    <span className="shrink-0 text-foreground-secondary">{line.quantity} {line.quantity === 1 ? 'unidad' : 'unidades'}</span>
                  </li>
                ))}
              </ul>
              {comment.trim() && <p className="text-sm text-foreground-secondary">Comentario: {comment.trim()}</p>}
              <div className="flex flex-col gap-3 sm:flex-row">
                <Button type="button" variant="secondary" onClick={() => setParsed(null)}><ArrowLeft />Volver a editar</Button>
                <form action={createFreeRequest}>
                  <input type="hidden" name="back" value={back} />
                  <input type="hidden" name="items" value={JSON.stringify(parsed)} />
                  <input type="hidden" name="comment" value={comment.trim()} />
                  <Button type="submit"><PackagePlus />Confirmar y enviar</Button>
                </form>
              </div>
            </div>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault()
                review()
              }}
            >
              <div className="flex flex-col gap-3">
                {rows.map((row, index) => (
                  <div key={row.id} className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    <div className="flex flex-1 flex-col gap-2">
                      <Label htmlFor={`item-${row.id}`}>Ítem {index + 1}</Label>
                      <Input id={`item-${row.id}`} value={row.description} onChange={(event) => updateRow(row.id, { description: event.target.value })} maxLength={300} placeholder="Ej.: unión doble de 32" />
                    </div>
                    <div className="flex flex-col gap-2 sm:w-40">
                      <Label htmlFor={`qty-${row.id}`}>Cantidad</Label>
                      <Input id={`qty-${row.id}`} type="number" inputMode="decimal" min={0.01} step="0.01" value={row.quantity} onChange={(event) => updateRow(row.id, { quantity: event.target.value })} required />
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => removeRow(row.id)} disabled={rows.length === 1} aria-label={`Quitar el ítem ${index + 1}`}><X /></Button>
                  </div>
                ))}
              </div>
              <div>
                <Button type="button" variant="secondary" onClick={addRow} disabled={rows.length >= FREE_REQUEST_LINES_MAX}><Plus />Agregar ítem</Button>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="comment">Comentario (opcional)</Label>
                <Textarea id="comment" rows={3} value={comment} onChange={(event) => setComment(event.target.value)} maxLength={FREE_REQUEST_COMMENT_MAX_LENGTH} placeholder="Ej.: urgente para la base del tanque" />
              </div>
              <div>
                <Button type="submit">Revisar pedido</Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </>
  )
}
