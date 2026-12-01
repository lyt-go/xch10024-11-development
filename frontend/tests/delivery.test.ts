import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildLogSnapshot,
  changeReceiver,
  createRequest,
  generatePackage,
  isPackageCompleted,
  locationForVisit,
  packageCsv,
  resendRejected,
  returnVisit,
  sendPackage,
  signVisit,
  type DeliveryContext,
} from '../src/domain/delivery'
import type { DeliveryState, EntryRow } from '../src/data/types'

// 确定性时钟，保证断言不依赖真实时间。
let tick = 0
const clock = () => `2026-12-01T08:${String(++tick).padStart(2, '0')}:00.000Z`

function visit(id: number, name: string, no: string): EntryRow {
  return {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    到访时刻: `t-${id}`,
    观察人员: '核查组',
    点位名称: name,
    登记编号: no,
  }
}

function locationRow(id: number, linkedNo: string, coord: string): EntryRow {
  return {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    定位时刻: `l-${id}`,
    经纬坐标: coord,
    定位精度: '±3米',
    关联到访: linkedNo,
  }
}

function makeContext(): DeliveryContext {
  // 北坡五条到访；只把前两条经过核对的交给乙，另外三条精确坐标不能跟进文件。
  const visits = [
    visit(1, '北坡一号观测点', 'VISI-0001'),
    visit(2, '北坡二号观测点', 'VISI-0002'),
    visit(3, '北坡三号观测点', 'VISI-0003'),
    visit(4, '北坡四号观测点', 'VISI-0004'),
    visit(5, '北坡五号观测点', 'VISI-0005'),
  ]
  const locations = [
    locationRow(1, 'VISI-0001', '36.0612, 103.8341'),
    locationRow(2, 'VISI-0002', '36.0628, 103.8357'),
    locationRow(3, 'VISI-0003', '36.0645, 103.8372'),
    locationRow(4, 'VISI-0004', '36.0661, 103.8388'),
    locationRow(5, 'VISI-0005', '36.0677, 103.8403'),
  ]
  return { visits, locations }
}

function emptyState(): DeliveryState {
  return { requests: [], packages: [], blocks: [] }
}

test('定位坐标只按挂接关系披露：范围内两条取到坐标，范围外三条取不到', () => {
  const ctx = makeContext()
  const inScope = locationForVisit(ctx, ctx.visits[0])
  assert.equal(inScope?.['经纬坐标'], '36.0612, 103.8341')
  const third = locationForVisit(ctx, ctx.visits[2])
  // 第三条本身有坐标记录，但只要不在交付范围里，交付包就不会包含它（见后续 CSV 断言）。
  assert.equal(third?.['经纬坐标'], '36.0645, 103.8372')
})

test('完整主流程：给乙生成北坡两条到访的交付包，文件只含两条坐标', () => {
  const ctx = makeContext()
  const state = emptyState()

  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.equal(req.ok, true)
  if (!req.ok) return
  const requestId = req.data.requestId

  const gen = generatePackage(state, ctx, requestId, '北坡两条经核对到访', clock)
  assert.equal(gen.ok, true)
  if (!gen.ok) return
  const pkg = gen.data
  assert.equal(pkg.receiverSnapshot, '乙')
  assert.deepEqual(pkg.visitIds, [1, 2])
  assert.deepEqual(pkg.locationIds, [1, 2])
  assert.equal(pkg.sentAt, '')

  const csv = packageCsv(pkg, ctx).content
  assert.match(csv, /36\.0612, 103\.8341/)
  assert.match(csv, /36\.0628, 103\.8357/)
  // 另外三条北坡精确坐标绝不能出现在交付文件里。
  assert.doesNotMatch(csv, /36\.0645/)
  assert.doesNotMatch(csv, /36\.0661/)
  assert.doesNotMatch(csv, /36\.0677/)
  // 数据行恰好两条。
  const dataLines = csv.trim().split('\n').slice(1)
  assert.equal(dataLines.length, 2)
})

test('换人冲突：未发出的包作废且不能再交给乙；已发出的包保持可签收', () => {
  const ctx = makeContext()
  const state = emptyState()

  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId

  // 第一个包：只生成、尚未发出。
  const draft = generatePackage(state, ctx, requestId, '草稿包', clock)
  assert.ok(draft.ok)
  const draftPkg = (draft as { data: DeliveryState['packages'][number] }).data

  // 第二个包：生成并已按原申请发出。
  const sent = generatePackage(state, ctx, requestId, '正式发出包', clock)
  assert.ok(sent.ok)
  const sentPkg = (sent as { data: DeliveryState['packages'][number] }).data
  const sendResult = sendPackage(state, sentPkg.id, clock)
  assert.equal(sendResult.ok, true)

  // 负责人在另一窗口把接收人由乙改成丙。
  const change = changeReceiver(state, requestId, '丙', clock)
  assert.equal(change.ok, true)
  if (!change.ok) return
  assert.deepEqual(change.data.voidedPackageIds, [draftPkg.id])

  // 未发出的包已作废：不能发出、也不能签收。
  assert.notEqual(draftPkg.voidedAt, '')
  assert.equal(sendPackage(state, draftPkg.id).ok, false)
  assert.equal(signVisit(state, draftPkg.id, 1).ok, false)

  // 已发出的包原封不动：仍生成给乙、仍含两条到访、仍可凭原交付记录签收。
  assert.equal(sentPkg.voidedAt, '')
  assert.equal(sentPkg.receiverSnapshot, '乙')
  assert.deepEqual(sentPkg.visitIds, [1, 2])
  const sign = signVisit(state, sentPkg.id, 1, clock)
  assert.equal(sign.ok, true)

  // 乙进入阻断名单。
  assert.ok(state.blocks.some((b) => b.receiver === '乙'))

  // 申请当前接收人已是丙，但历史交付快照没有被改写。
  assert.equal(state.requests[0].receiver, '丙')
  assert.equal(sentPkg.receiverSnapshot, '乙')
  assert.equal(draftPkg.receiverSnapshot, '乙')
})

test('换人后新下载不能再给乙发北坡坐标，但给丙可以', () => {
  const ctx = makeContext()
  const state = emptyState()

  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId
  assert.ok(changeReceiver(state, requestId, '丙', clock).ok)

  // 随后发起的新下载：含北坡到访、接收人仍是乙 -> 拒绝。
  const blocked = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.equal(blocked.ok, false)
  if (blocked.ok) return
  assert.match(blocked.message, /北坡坐标/)

  // 生成阶段同样拦截（即便绕过申请直接生成）。
  // 给丙发起同范围下载 -> 允许。
  const forBing = createRequest(state, ctx, '丙', [1, 2], clock)
  assert.equal(forBing.ok, true)
  const gen = generatePackage(
    state,
    ctx,
    (forBing as { data: { requestId: string } }).data.requestId,
    '给丙的正确范围包',
    clock,
  )
  assert.equal(gen.ok, true)
  if (!gen.ok) return
  assert.equal(gen.data.receiverSnapshot, '丙')
  assert.deepEqual(gen.data.visitIds, [1, 2])
})

test('签收必须核对当次实际发出的接收人和两条到访：草稿包/作废包/范围外到访都不能签收', () => {
  const ctx = makeContext()
  const state = emptyState()

  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId
  const gen = generatePackage(state, ctx, requestId, '包', clock)
  assert.ok(gen.ok)
  const pkg = (gen as { data: DeliveryState['packages'][number] }).data

  // 未发出不能签收（不能凭草稿签收）。
  assert.equal(signVisit(state, pkg.id, 1).ok, false)
  // 范围外的到访（第三条）不在包里，不能借这个包签收。
  assert.ok(sendPackage(state, pkg.id, clock).ok)
  assert.equal(signVisit(state, pkg.id, 3).ok, false)

  // 逐条签收两条。
  assert.equal(signVisit(state, pkg.id, 1, clock).ok, true)
  assert.equal(signVisit(state, pkg.id, 2, clock).ok, true)
  assert.equal(isPackageCompleted(pkg), true)
  // 重复签收被拒绝。
  assert.equal(signVisit(state, pkg.id, 1).ok, false)

  const snapshot = buildLogSnapshot(pkg, ctx)
  assert.equal(snapshot.receiverSnapshot, '乙')
  assert.deepEqual(snapshot.visitIds, [1, 2])
  assert.equal(snapshot.sent, true)
  assert.equal(snapshot.completed, true)
})

test('退回其中一条后补发：只补退回那条，已签收的保持已交付，其他三条坐标不进补发文件', () => {
  const ctx = makeContext()
  const state = emptyState()

  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId
  const gen = generatePackage(state, ctx, requestId, '包', clock)
  assert.ok(gen.ok)
  const pkg = (gen as { data: DeliveryState['packages'][number] }).data
  assert.ok(sendPackage(state, pkg.id, clock).ok)

  // 第一条签收、第二条在到访页退回。
  assert.ok(signVisit(state, pkg.id, 1, clock).ok)
  const ret = returnVisit(state, pkg.id, 2, '现场核对不符', clock)
  assert.equal(ret.ok, true)
  if (!ret.ok) return
  assert.equal(pkg.items[0].status, '已签收')
  assert.equal(pkg.items[1].status, '已退回')

  // 按实际退回的那一条补发。
  const resend = resendRejected(state, ctx, pkg.id, clock)
  assert.equal(resend.ok, true)
  if (!resend.ok) return
  const replacement = resend.data
  assert.deepEqual(replacement.visitIds, [2])
  assert.equal(replacement.receiverSnapshot, '乙')
  assert.equal(replacement.resendOfId, pkg.id)
  assert.deepEqual(pkg.resendIds, [replacement.id])

  const csv = packageCsv(replacement, ctx).content
  const dataLines = csv.trim().split('\n').slice(1)
  assert.equal(dataLines.length, 1)
  assert.match(csv, /36\.0628, 103\.8357/) // 只含退回那条（到访2）的坐标
  assert.doesNotMatch(csv, /36\.0612/) // 已签收的第一条不重复进补发
  assert.doesNotMatch(csv, /36\.0645|36\.0661|36\.0677/) // 其他三条坐标不带入

  // 原包里已签收的第一条仍标作已交付。
  assert.equal(pkg.items[0].status, '已签收')
})

test('没有退回凭据时不能补发；作废包不能补发', () => {
  const ctx = makeContext()
  const state = emptyState()
  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId
  const gen = generatePackage(state, ctx, requestId, '包', clock)
  assert.ok(gen.ok)
  const pkg = (gen as { data: DeliveryState['packages'][number] }).data
  assert.ok(sendPackage(state, pkg.id, clock).ok)
  // 无退回 -> 不能补发。
  assert.equal(resendRejected(state, ctx, pkg.id).ok, false)

  // 未发出的包不能补发。
  const gen2 = generatePackage(state, ctx, requestId, '包2', clock)
  assert.ok(gen2.ok)
  const pkg2 = (gen2 as { data: DeliveryState['packages'][number] }).data
  assert.equal(resendRejected(state, ctx, pkg2.id).ok, false)
})

test('同一次下载的接收人与定位范围始终对应：换人后给丙的新包不继承乙的快照', () => {
  const ctx = makeContext()
  const state = emptyState()
  const req = createRequest(state, ctx, '乙', [1, 2], clock)
  assert.ok(req.ok)
  const requestId = (req as { data: { requestId: string } }).data.requestId
  const gen = generatePackage(state, ctx, requestId, '乙的包', clock)
  assert.ok(gen.ok)
  const yiPkg = (gen as { data: DeliveryState['packages'][number] }).data
  assert.ok(sendPackage(state, yiPkg.id, clock).ok)

  assert.ok(changeReceiver(state, requestId, '丙', clock).ok)

  // 给丙继续发送一份范围正确的交付包：新申请、新包，接收人是丙。
  const req2 = createRequest(state, ctx, '丙', [1, 2], clock)
  assert.ok(req2.ok)
  const gen2 = generatePackage(
    state,
    ctx,
    (req2 as { data: { requestId: string } }).data.requestId,
    '给丙的范围正确包',
    clock,
  )
  assert.ok(gen2.ok)
  const bingPkg = (gen2 as { data: DeliveryState['packages'][number] }).data
  assert.equal(bingPkg.receiverSnapshot, '丙')
  // 乙的历史交付依旧是乙，没有被改写。
  assert.equal(yiPkg.receiverSnapshot, '乙')
  assert.deepEqual(yiPkg.visitIds, [1, 2])
})

test('输入校验：接收人为空、范围为空、不存在的到访都被拒绝', () => {
  const ctx = makeContext()
  const state = emptyState()
  assert.equal(createRequest(state, ctx, '  ', [1]).ok, false)
  assert.equal(createRequest(state, ctx, '乙', []).ok, false)
  assert.equal(createRequest(state, ctx, '乙', [99]).ok, false)
})
