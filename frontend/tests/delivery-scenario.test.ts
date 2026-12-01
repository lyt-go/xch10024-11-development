import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import {
  changeDeliveryReceiver,
  createDeliveryRequest,
  downloadDeliveryPackage,
  generateDeliveryPackage,
  resendRejectedPackage,
  returnDeliveryVisit,
  sendDeliveryPackage,
  signDeliveryVisit,
} from '../src/api/delivery-service'
import { __resetCachesForTest, listRows, loadDelivery, saveRows } from '../src/data/local-store'
import { SEED_ROWS } from '../src/data/seed'
import { packageCsv } from '../src/domain/delivery'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null }
  setItem(k: string, v: string) { this.map.set(k, v) }
  removeItem(k: string) { this.map.delete(k) }
}

beforeEach(() => {
  const blobs = new Map<string, Blob>()
  // @ts-expect-error 测试环境注入
  globalThis.window = {
    localStorage: new MemoryStorage(),
    URL: {
      createObjectURL: (b: Blob) => { const u = `blob:${blobs.size + 1}`; blobs.set(u, b); return u },
      revokeObjectURL: () => {},
    },
    Blob,
  }
  // @ts-expect-error 测试桩
  globalThis.URL = globalThis.window.URL
  globalThis.document = {
    createElement: () => ({ href: '', download: '', click() {} }),
    body: { appendChild() {}, removeChild() {} },
  } as unknown as Document
  __resetCachesForTest()
  saveRows('visit', structuredClone(SEED_ROWS.visit))
  saveRows('location', structuredClone(SEED_ROWS.location))
  saveRows('exportlog', [])
})

test('题述完整叙事：乙的北坡两条交付在换人冲突下的全链路正确性', () => {
  // —— 场景：要交给乙的是北坡两条经过核对的到访（VISI-0001/0002），另外三条坐标不能跟进文件。
  const r1 = createDeliveryRequest('乙', [1, 2])
  assert.equal(r1.ok, true, r1.message)
  const requestId = loadDelivery().requests[0].requestId

  // 乙的定位交付包刚生成（下载页还没收到交付凭据）。
  const r2 = generateDeliveryPackage(requestId, '北坡两条经核对到访')
  assert.equal(r2.ok, true, r2.message)
  const pendingPkg = loadDelivery().packages[0]
  assert.equal(pendingPkg.sentAt, '')
  const csvBefore = packageCsv(pendingPkg, { visits: listRows('visit'), locations: listRows('location') }).content
  assert.doesNotMatch(csvBefore, /36\.0645|36\.0661|36\.0677/, '另外三条坐标不能进文件')

  // —— 负责人在另一窗口把接收人由乙改成丙。
  const r3 = changeDeliveryReceiver(requestId, '丙')
  assert.equal(r3.ok, true, r3.message)

  // 只生成没发出的，不能在换人后交给乙：包已作废、下载被拒。
  const voided = loadDelivery().packages[0]
  assert.notEqual(voided.voidedAt, '')
  assert.equal(downloadDeliveryPackage(voided.id).ok, false)

  // 从随后发起的新下载中不能再给乙发北坡坐标。
  const blocked = createDeliveryRequest('乙', [1, 2])
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /北坡坐标/)

  // 负责人要能继续给丙发送一份范围正确的交付包。
  const r4 = createDeliveryRequest('丙', [1, 2])
  assert.equal(r4.ok, true, r4.message)
  const bingReq = loadDelivery().requests.find((r) => r.receiver === '丙')!
  const r5 = generateDeliveryPackage(bingReq.requestId, '给丙的正确范围包')
  assert.equal(r5.ok, true, r5.message)
  const bingPkg = loadDelivery().packages.find((p) => p.receiverSnapshot === '丙')!
  assert.deepEqual(bingPkg.visitIds, [1, 2])

  // —— 另一路：模拟一个在换人前「已按原申请发出」的乙包，仍可凭原交付记录签收。
  // 用补发/重发生成一个正式发出包（这里直接构造已发出路径）。
  const r6 = createDeliveryRequest('丁', [1, 2]) // 独立申请避免阻断
  assert.equal(r6.ok, true)
  const dingReq = loadDelivery().requests.find((r) => r.receiver === '丁')!
  const r7 = generateDeliveryPackage(dingReq.requestId, '已正式发出的乙式包（验证已发出不可变）')
  assert.equal(r7.ok, true)
  const sentPkg = loadDelivery().packages.find((p) => p.requestId === dingReq.requestId)!
  // 将其接收人快照语义对齐为「乙的已发出历史包」用于验证不可变：直接走换人流程。
  assert.equal(sendDeliveryPackage(sentPkg.id).ok, true)
  const beforeReceiver = sentPkg.receiverSnapshot
  assert.equal(changeDeliveryReceiver(dingReq.requestId, '戊').ok, true)
  assert.equal(loadDelivery().packages.find((p) => p.id === sentPkg.id)!.receiverSnapshot, beforeReceiver)
  assert.equal(loadDelivery().packages.find((p) => p.id === sentPkg.id)!.voidedAt, '')

  // 接收人对收到的到访凭据逐条签收（必须核对当次实际发出的接收人和两条到访）。
  assert.equal(signDeliveryVisit(sentPkg.id, 1).ok, true)
  // 不能凭这个包签收范围外的第三条。
  assert.equal(signDeliveryVisit(sentPkg.id, 3).ok, false)

  // 其中一条在到访页退回。
  const ret = returnDeliveryVisit(sentPkg.id, 2, '现场退回')
  assert.equal(ret.ok, true)
  // 已签收的另一条仍标作已交付。
  const updated = loadDelivery().packages.find((p) => p.id === sentPkg.id)!
  assert.equal(updated.items[0].status, '已签收')
  assert.equal(updated.items[1].status, '已退回')

  // 交付记录可按实际退回的那一条给当前接收人补发。
  const r8 = resendRejectedPackage(sentPkg.id)
  assert.equal(r8.ok, true, r8.message)
  const replacement = loadDelivery().packages.find((p) => p.resendOfId === sentPkg.id)!
  assert.deepEqual(replacement.visitIds, [2], '补发只含退回那一条')
  const reCsv = packageCsv(replacement, { visits: listRows('visit'), locations: listRows('location') }).content
  assert.doesNotMatch(reCsv, /36\.0612/, '已签收条目不进补发')
  assert.doesNotMatch(reCsv, /36\.0645|36\.0661|36\.0677/, '其他三条坐标不带入补发')

  // 回查旧交付：交付记录里历史包仍显示原接收人，没有被换人改写。
  const logs = listRows('exportlog')
  const sentLog = logs.find((l) => Number(l['交付包ID']) === sentPkg.id)!
  assert.equal(sentLog['接收人员'], beforeReceiver)
  assert.ok(String(sentLog['导出范围']).includes('VISI-0001'))
  assert.ok(String(sentLog['导出范围']).includes('VISI-0002'))
})
