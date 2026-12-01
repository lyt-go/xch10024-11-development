import { SEED_ROWS } from './seed'
import type { DeliveryBlock, DeliveryPackage, DeliveryRequest, DeliveryState, EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'field-notebook:entries'
// 定位交付包（申请 / 交付包 / 接收人阻断）单独存放，避免和普通台账行混在一起。
const DELIVERY_KEY = 'field-notebook:delivery'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

/** 定位交付工作台的全部持久化状态（类型定义见 data/types.ts）。 */

function emptyDelivery(): DeliveryState {
  return { requests: [], packages: [], blocks: [] }
}

let deliveryCache: DeliveryState | null = null

export function loadDelivery(): DeliveryState {
  if (deliveryCache !== null) {
    return deliveryCache
  }
  if (typeof window === 'undefined' || !window.localStorage) {
    deliveryCache = emptyDelivery()
    return deliveryCache
  }
  const raw = window.localStorage.getItem(DELIVERY_KEY)
  if (!raw) {
    deliveryCache = emptyDelivery()
    return deliveryCache
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DeliveryState>
    deliveryCache = {
      requests: Array.isArray(parsed.requests) ? parsed.requests : [],
      packages: Array.isArray(parsed.packages) ? parsed.packages : [],
      blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
    }
  } catch {
    deliveryCache = emptyDelivery()
  }
  return deliveryCache
}

export function saveDelivery(state: DeliveryState): void {
  deliveryCache = clone(state)
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(DELIVERY_KEY, JSON.stringify(deliveryCache))
  }
}

export function resetDelivery(): DeliveryState {
  const fresh = emptyDelivery()
  saveDelivery(fresh)
  return fresh
}

export function deliveryStorageKey(): string {
  return DELIVERY_KEY
}

/** 测试专用：清空模块级缓存，下一次读取会重新从 localStorage 播种。 */
export function __resetCachesForTest(): void {
  cache = null
  deliveryCache = null
}
