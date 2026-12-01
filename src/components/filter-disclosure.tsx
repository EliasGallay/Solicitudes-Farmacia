'use client'

import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

// Filtros plegables en mobile (como en Solicitudes): una barra con el número de filtros activos que despliega
// el bloque. Desde lg los filtros se ven siempre.
// Estado en React y no con <details>: un <details> cerrado oculta todo su contenido, también en escritorio,
// y ahí se perdían los filtros.
export function FiltersDisclosure({ activeCount = 0, children }: { activeCount?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mb-6">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 font-semibold text-foreground shadow-card lg:hidden"
      >
        <span className="flex items-center gap-2">
          Filtros
          {activeCount > 0 && <span className="rounded-full bg-primary-100 px-2 text-xs text-primary-700 tabular-nums">{activeCount}</span>}
        </span>
        <span aria-hidden className={cn('text-foreground-secondary transition-transform', open && 'rotate-180')}>▾</span>
      </button>
      <div className={cn('mt-4 lg:mt-0 lg:block', open ? 'block' : 'hidden')}>{children}</div>
    </div>
  )
}
