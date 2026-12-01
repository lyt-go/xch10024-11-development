import assert from 'node:assert/strict'
import { test, beforeEach } from 'node:test'

import {
  changeDeliveryReceiver,
  createDeliveryRequest,
  downloadDeliveryPackage,
  findPackageByLogRow,
  generateDeliveryPackage,
  resendRejectedPackage,
  returnDeliveryVisit,
  sendDeliveryPackage,
  signDeliveryVisit,
} from '../src/api/delivery-service'
import {
  __resetCachesForTest,
  listRows,
  loadDelivery,
  resetRows,
  saveRows,
  storageKey,
} from '../src/data/local-store'
import { SEED_ROWS } from '../src/data/seed'

// 最小 localStorage 内存实现，让 local-store 跑在 Node 里。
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

beforeEach(() => {
  const storage = new MemoryStorage()
  // @ts-expect-error 测试环境注入
  globalThis.window = { localStorage: storage }
  __resetCachesForTest()
  // 重新播种台账（visit/location）。
  saveRows('visit', structuredClone(SEED_ROWS.visit))
  saveRows('location', structuredClone(SEED_ROWS.location))
  saveRows('exportlog', [])
  storage.removeItem('field-notebook:delivery')
  __resetCachesForTest()
})

test('服务层端到端：乙→丙换人冲突、签收、退回补发，并同步交付记录', () => {
  // 1. 给乙发起北坡两条到访的下载并生成包。
  const created = createDeliveryRequest('乙', [1, 2])
  assert.equal(created.ok, true, created.message)
  const requestId = loadDelivery().requests[0].requestId

  const generated = generateDeliveryPackage(requestId, '北坡两条经核对到访')
  assert.equal(generated.ok, true)
  const draftPkg = loadDelivery().packages[0]
  assert.equal(draftPkg.receiverSnapshot, '乙')
  assert.equal(draftPkg.sentAt, '')

  // 交付记录已出现一条「待确认/仅生成未发出」投影。
  let logs = listRows('exportlog')
  assert.equal(logs.length, 1)
  assert.equal(logs[0]['接收人员'], '乙')
  assert.equal(logs[0].status, '待确认')

  // 2. 再生成一个并正式发出（模拟按原申请发出的文件）。
  const generated2 = generateDeliveryPackage(requestId, '正式交付')
  assert.equal(generated2.ok, true)
  const sentPkg = loadDelivery().packages[1]
  const sent = sendDeliveryPackage(sentPkg.id)
  assert.equal(sent.ok, true)

  // 3. 负责人把接收人由乙改成丙。
  const changed = changeDeliveryReceiver(requestId, '丙')
  assert.equal(changed.ok, true, changed.message)
  const after = loadDelivery()
  assert.equal(after.packages[0].voidedAt !== '', true) // 未发出的作废
  assert.equal(after.packages[1].voidedAt, '') // 已发出的不动
  assert.equal(after.blocks[0].receiver, '乙')
  assert.equal(after.requests[0].receiver, '丙')

  // 作废包不能下载。
  const blockedDownload = downloadDeliveryPackage(after.packages[0].id)
  assert.equal(blockedDownload.ok, false)

  // 交付记录：历史行仍显示生成给乙，没有被换人改写。
  logs = listRows('exportlog')
  assert.equal(logs[0]['接收人员'], '乙')
  assert.equal(logs[0]['当前接收人'], '丙')
  assert.equal(logs[0].status, '已撤回')
  assert.equal(logs[1]['接收人员'], '乙')
  assert.equal(logs[1].status, '已确认')

  // 4. 已发出的文件仍可凭原交付记录逐条签收。
  const s1 = signDeliveryVisit(sentPkg.id, 1)
  assert.equal(s1.ok, true)
  const ret = returnDeliveryVisit(sentPkg.id, 2, '现场核对不符')
  assert.equal(ret.ok, true)

  // 5. 按退回的那一条补发。
  const resent = resendRejectedPackage(sentPkg.id)
  assert.equal(resent.ok, true, resent.message)
  const replacement = loadDelivery().packages[2]
  assert.deepEqual(replacement.visitIds, [2])
  assert.equal(replacement.receiverSnapshot, '乙')
  // 补发文件里没有另外三条北坡坐标。
  // downloadDeliveryPackage 需要 DOM，这里直接校验其范围字段。
  assert.deepEqual(replacement.locationIds, [2])

  // 交付记录新增补发行，并能从台账反查回包。
  logs = listRows('exportlog')
  assert.equal(logs.length, 3)
  const found = findPackageByLogRow(logs[2])
  assert.equal(found?.id, replacement.id)

  // 已签收的第一条在原包里仍标作已交付。
  const original = loadDelivery().packages[1]
  assert.equal(original.items[0].status, '已签收')
  assert.equal(original.items[1].status, '已退回')
})

test('换人后新下载不能再给乙发北坡坐标', () => {
  const created = createDeliveryRequest('乙', [1, 2])
  assert.equal(created.ok, true)
  const requestId = loadDelivery().requests[0].requestId
  assert.equal(changeDeliveryReceiver(requestId, '丙').ok, true)

  const again = createDeliveryRequest('乙', [1, 2])
  assert.equal(again.ok, false)
  assert.match(again.message, /北坡坐标/)

  // 丙可以正常发起。
  const forBing = createDeliveryRequest('丙', [1, 2])
  assert.equal(forBing.ok, true)
})

test('重置后交付记录与交付状态一致清空', async () => {
  const created = createDeliveryRequest('乙', [1, 2])
  assert.equal(created.ok, true)
  const requestId = loadDelivery().requests[0].requestId
  assert.equal(generateDeliveryPackage(requestId, 'x').ok, true)
  assert.ok(listRows('exportlog').length >= 1)

  const { resetDeliveryWorkbench } = await import('../src/api/delivery-service')
  const result = resetDeliveryWorkbench()
  assert.equal(result.ok, true)
  assert.equal(loadDelivery().packages.length, 0)
  assert.equal(listRows('exportlog').length, 0)
  assert.ok(storageKey())
})

test('resetRows 可把到访与定位恢复到播种数据', () => {
  saveRows('visit', [])
  assert.equal(listRows('visit').length, 0)
  resetRows('visit')
  assert.equal(listRows('visit').length, SEED_ROWS.visit.length)
})
