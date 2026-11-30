import { cache } from 'react'
import type { ProductTypeOption } from './product-types'
import { getSession, type AreaKey } from './session'

export type Area = { key: AreaKey; name: string; active: boolean }

// Rubros de insumos ('supplies'); Movilidad es 'fleet' y no usa catálogo ni solicitudes por ítems.
export type AreaKind = 'supplies' | 'fleet' | 'free'

// Rubro de compras generales (kind 'free', supabase/migrations/202611300008_compras_generales_rubro.sql): sus solicitudes son pedidos libres.
export const FREE_AREA_KEY = 'compras_generales'

// Nombre para mostrar; un rubro inactivo (fuera de getAreas) se muestra por su clave.
export function areaName(areas: Area[], key: AreaKey) {
  return areas.find((area) => area.key === key)?.name ?? key
}

// Rubro elegido por URL (?rubro=), solo si es uno de los visibles.
export function selectedArea(areas: Area[], key: AreaKey | undefined) {
  return key ? areas.find((area) => area.key === key) : undefined
}

// Ambas consultas devuelven null ante un error, para que cada página muestre su estado de error.

// Rubros visibles para el usuario (RLS): todos para el admin, los asignados para el solicitante.
// Por defecto solo los activos; `includeInactive` es para la gestión del admin. Por defecto solo los
// de insumos; `includeFleet` suma Movilidad (asignación de rubros a usuarios y perfil); `includeFree` suma
// compras generales (listados y filtros de solicitudes: no es un rubro de catálogo).
export const getAreas = cache(async (includeInactive = false, includeFleet = false, includeFree = false): Promise<Area[] | null> => {
  const session = await getSession()
  if (!session) return []
  const kinds = ['supplies', ...(includeFleet ? ['fleet'] : []), ...(includeFree ? ['free'] : [])]
  let query = session.supabase.from('areas').select('key, name, active')
  if (!includeInactive) query = query.eq('active', true)
  query = query.in('kind', kinds)
  const { data, error } = await query.order('name')
  if (error) console.error('Error al cargar rubros', error)
  return error ? null : (data ?? []) as Area[]
})

// Tipos de producto de los rubros visibles, incluidos los inactivos (el admin los gestiona y los
// productos existentes pueden conservarlos). Los selectores de alta muestran solo los activos.
export const getProductTypes = cache(async (): Promise<ProductTypeOption[] | null> => {
  const session = await getSession()
  if (!session) return []
  const { data, error } = await session.supabase.from('product_types').select('area, key, label, active').order('label')
  if (error) console.error('Error al cargar tipos de producto', error)
  return error ? null : (data ?? []) as ProductTypeOption[]
})
