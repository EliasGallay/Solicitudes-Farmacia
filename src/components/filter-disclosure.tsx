import type { ReactNode } from 'react'

// Filtros plegables en mobile (como en Solicitudes): una barra con el número de filtros activos que despliega
// el bloque. Desde lg los filtros se ven siempre.
export function FiltersDisclosure({ activeCount = 0, children }: { activeCount?: number; children: ReactNode }) {
  return (
    <details className="group mb-6">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 font-semibold text-foreground shadow-card lg:hidden">
        <span className="flex items-center gap-2">
          Filtros
          {activeCount > 0 && <span className="rounded-full bg-primary-100 px-2 text-xs text-primary-700 tabular-nums">{activeCount}</span>}
        </span>
        <span aria-hidden className="text-foreground-secondary transition-transform group-open:rotate-180">▾</span>
      </summary>
      <div className="mt-4 hidden group-open:block lg:mt-0 lg:block">{children}</div>
    </details>
  )
}
