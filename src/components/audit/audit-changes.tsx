import { auditChanges } from '@/lib/audit'

// Cambios de un evento de auditoría. En mobile se muestran solo los campos que cambiaron; el JSON completo
// queda para desktop, donde entra.
export function AuditChanges({ before, after }: { before: unknown; after: unknown }) {
  const changes = auditChanges(before, after)
  return (
    <div className="text-xs">
      {changes.length > 0
        ? (
          <ul className="flex flex-col gap-1.5">
            {changes.map((change) => (
              <li key={change.field} className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-foreground">{change.label}:</span>
                <span className="text-foreground-secondary line-through">{change.from}</span>
                <span aria-hidden className="text-foreground-secondary">→</span>
                <span className="font-semibold text-foreground">{change.to}</span>
              </li>
            ))}
          </ul>
        )
        : <p className="text-foreground-secondary">Sin cambios de campos.</p>}
      <details className="mt-2 hidden md:block">
        <summary className="cursor-pointer py-2 text-foreground-secondary hover:text-foreground">Datos completos</summary>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {[['Antes', before], ['Después', after]].map(([label, value]) => (
            <div key={label as string} className="min-w-0">
              <p className="mb-1 font-semibold text-foreground-secondary">{label as string}</p>
              <pre className="overflow-x-auto rounded-md bg-surface-muted p-2">{value ? JSON.stringify(value, null, 2) : '—'}</pre>
            </div>
          ))}
        </div>
      </details>
    </div>
  )
}
