'use client'

import { useState, type FormEvent } from 'react'
import { PackageCheck } from 'lucide-react'
import { attachFreeSignedNote } from '@/app/free-request-actions'
import { SignedNoteInput } from '@/components/deliveries/signed-note-input'
import { Button } from '@/components/ui/button'

// Adjunta la foto o el PDF del remito firmado de una entrega de pedido libre (solo admin). La server action
// sube el archivo y lo registra; si algo falla, vuelve a la página con el motivo.
export function FreeSignedNoteForm({ freeRequestId, deliveryId }: { freeRequestId: string; deliveryId: string }) {
  const [file, setFile] = useState<File | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file) return
    setPending(true)
    const formData = new FormData()
    formData.set('file', file)
    // La action redirige con ?success o ?error; si no redirige, se deja de mostrar "Guardando".
    await attachFreeSignedNote(freeRequestId, deliveryId, formData).finally(() => setPending(false))
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <SignedNoteInput value={file} onChange={setFile} disabled={pending} />
      <div>
        <Button type="submit" variant="secondary" disabled={!file || pending}>
          <PackageCheck />{pending ? 'Guardando...' : 'Adjuntar remito firmado'}
        </Button>
      </div>
    </form>
  )
}
