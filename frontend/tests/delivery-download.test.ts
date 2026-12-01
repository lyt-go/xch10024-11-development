import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  changeDeliveryReceiver,
  createDeliveryRequest,
  downloadDeliveryPackage,
  generateDeliveryPackage,
  sendDeliveryPackage,
} from '../src/api/delivery-service'
import { __resetCachesForTest, loadDelivery, saveRows } from '../src/data/local-store'
import { SEED_ROWS } from '../src/data/seed'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

let captured: { filename: string; text: string } | null = null
let lastAnchor: { href: string; download: string; click: () => void }

function installDom() {
  const blobs = new Map<string, Blob>()
  lastAnchor = { href: '', download: '', click: () => {} }
  const fakeUrl = {
    createObjectURL: (blob: Blob) => {
      const url = `blob:${blobs.size + 1}`
      blobs.set(url, blob)
      return url
    },
    // 服务点击后会立即撤销；测试里保留内容以便断言，不真正删除。
    revokeObjectURL: () => {},
  }
  // @ts-expect-error 测试环境注入
  globalThis.window = { localStorage: new MemoryStorage(), URL: fakeUrl, Blob }
  // 服务里直接使用全局 URL / document，需要一并打桩。
  // @ts-expect-error 测试桩
  globalThis.URL = fakeUrl
  globalThis.document = {
    createElement: () => lastAnchor,
    body: {
      appendChild() {},
      removeChild() {},
    },
  } as unknown as Document
  return blobs
}

beforeEach(() => {
  captured = null
  installDom()
  __resetCachesForTest()
  saveRows('visit', structuredClone(SEED_ROWS.visit))
  saveRows('location', structuredClone(SEED_ROWS.location))
  saveRows('exportlog', [])
})

async function captureDownload(packageId: number, blobs: Map<string, Blob>) {
  const result = downloadDeliveryPackage(packageId)
  const url = lastAnchor.href
  const blob = blobs.get(url)
  const text = blob ? await blob.text() : ''
  captured = { filename: lastAnchor.download, text }
  return result
}

test('下载入口产出的 CSV 只含锁定的两条到访坐标，另外三条北坡坐标不出现', async () => {
  const blobs = installDom()
  const created = createDeliveryRequest('乙', [1, 2])
  assert.equal(created.ok, true)
  const requestId = loadDelivery().requests[0].requestId
  const generated = generateDeliveryPackage(requestId, '北坡两条')
  assert.equal(generated.ok, true)
  const pkg = loadDelivery().packages[0]

  const result = await captureDownload(pkg.id, blobs)
  assert.equal(result.ok, true)

  assert.ok(captured!.filename.includes('乙'))
  const text = captured!.text
  assert.match(text, /36\.0612, 103\.8341/)
  assert.match(text, /36\.0628, 103\.8357/)
  assert.doesNotMatch(text, /36\.0645/)
  assert.doesNotMatch(text, /36\.0661/)
  assert.doesNotMatch(text, /36\.0677/)
  const dataRows = text.trim().split('\n').slice(1)
  assert.equal(dataRows.length, 2)
  assert.match(text, /"乙"/)
})

test('换人后未发出的包无法下载；已发出历史包仍可下载且内容仍生成给乙', async () => {
  const blobs = installDom()
  const created = createDeliveryRequest('乙', [1, 2])
  assert.equal(created.ok, true)
  const requestId = loadDelivery().requests[0].requestId

  assert.equal(generateDeliveryPackage(requestId, '草稿').ok, true)
  assert.equal(generateDeliveryPackage(requestId, '正式').ok, true)
  const pkgs = loadDelivery().packages
  assert.equal(sendDeliveryPackage(pkgs[1].id).ok, true)

  assert.equal(changeDeliveryReceiver(requestId, '丙').ok, true)
  const after = loadDelivery()

  const blocked = downloadDeliveryPackage(after.packages[0].id)
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /作废/)

  const allowed = await captureDownload(after.packages[1].id, blobs)
  assert.equal(allowed.ok, true)
  assert.match(captured!.text, /"乙"/)
  assert.doesNotMatch(captured!.text, /36\.0645|36\.0661|36\.0677/)
  assert.equal(captured!.text.trim().split('\n').slice(1).length, 2)
})
