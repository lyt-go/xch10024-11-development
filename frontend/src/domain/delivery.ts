import type {
  DeliveryBlock,
  DeliveryItem,
  DeliveryItemStatus,
  DeliveryLogSnapshot,
  DeliveryPackage,
  DeliveryRequest,
  DeliveryState,
  EntryRow,
} from '@/data/types'

/**
 * 按接收人定位的交付包：领域规则。
 *
 * 本文件不碰 localStorage、不碰 DOM，所有状态由参数传入、结果由返回值带出，
 * 以便对「换人冲突 / 签收 / 退回 / 补发」这些规则做可重复的单元测试。
 */

export type DeliveryContext = {
  visits: EntryRow[]
  locations: EntryRow[]
}

export type DeliveryResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; message: string }

export function nowText(clock: () => string = () => new Date().toISOString()): string {
  return clock()
}

function nextId(rows: { id: number }[]): number {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
}

function nextSerial(keys: string[], prefix: string): string {
  const max = keys.reduce((acc, key) => {
    const match = /(\d+)$/.exec(key)
    return match ? Math.max(acc, Number(match[1])) : acc
  }, 0)
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

export function findVisit(ctx: DeliveryContext, visitId: number): EntryRow | undefined {
  return ctx.visits.find((row) => Number(row.id) === Number(visitId))
}

/** 北坡到访：其精确坐标属于受限披露范围。 */
export function isNorthSlope(visit: EntryRow): boolean {
  return String(visit['点位名称'] ?? '').includes('北坡')
}

/**
 * 定位记录通过「关联到访」登记编号挂接到访；只有挂接到本次范围到访的坐标才会进包，
 * 其余定位记录（例如另外三条北坡坐标）在数据层面就取不到。
 */
export function locationForVisit(ctx: DeliveryContext, visit: EntryRow): EntryRow | undefined {
  const visitNo = String(visit['登记编号'] ?? '')
  return ctx.locations.find(
    (row) => String(row['关联到访'] ?? '') === visitNo && visitNo !== '',
  )
}

export function visitLabel(visit: EntryRow): string {
  return `${visit['登记编号'] ?? ''}｜${visit['点位名称'] ?? ''}｜${visit['到访时刻'] ?? ''}`
}

/** 换人后旧接收人进入阻断名单：随后发起的新下载不得再含北坡坐标。 */
export function assertNotBlocked(
  blocks: DeliveryBlock[],
  receiver: string,
  visits: EntryRow[],
): DeliveryResult {
  const hit = blocks.find((block) => block.receiver === receiver)
  if (hit && visits.some(isNorthSlope)) {
    return {
      ok: false,
      message: `接收人「${receiver}」已在接收人变更后被限制接收北坡坐标（${hit.reason}），不能再发起含北坡到访的新下载`,
    }
  }
  return { ok: true, data: undefined }
}

function resolveVisits(ctx: DeliveryContext, visitIds: number[]): DeliveryResult<EntryRow[]> {
  const visits = visitIds
    .map((id) => findVisit(ctx, id))
    .filter((row): row is EntryRow => Boolean(row))
  if (visits.length !== visitIds.length) {
    return { ok: false, message: '定位范围中包含不存在的到访记录' }
  }
  return { ok: true, data: visits }
}

/** 负责人发起一次下载申请：选定接收人与本次定位范围（到访）。 */
export function createRequest(
  state: DeliveryState,
  ctx: DeliveryContext,
  receiver: string,
  visitIds: number[],
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryRequest> {
  const who = receiver.trim()
  if (!who) {
    return { ok: false, message: '接收人员不能为空' }
  }
  const ids = [...new Set(visitIds.map(Number))]
  if (ids.length === 0) {
    return { ok: false, message: '至少选择一条到访作为定位交付范围' }
  }
  const resolved = resolveVisits(ctx, ids)
  if (!resolved.ok) {
    return resolved
  }
  const blocked = assertNotBlocked(state.blocks, who, resolved.data)
  if (!blocked.ok) {
    return blocked
  }
  const request: DeliveryRequest = {
    id: nextId(state.requests),
    requestId: nextSerial(
      state.requests.map((item) => item.requestId),
      'DLV-REQ-',
    ),
    receiver: who,
    visitIds: ids,
    createdAt: nowText(clock),
  }
  state.requests.push(request)
  return { ok: true, data: request }
}

function buildItems(ctx: DeliveryContext, visitIds: number[]): DeliveryItem[] {
  return visitIds.map((visitId) => {
    const visit = findVisit(ctx, visitId)
    const location = visit ? locationForVisit(ctx, visit) : undefined
    return {
      visitId,
      locationId: location ? Number(location.id) : null,
      status: '待签收' as DeliveryItemStatus,
      signedAt: '',
      returnedAt: '',
      returnReason: '',
    }
  })
}

/**
 * 生成定位交付包（只生成文件，尚未发出）。
 * 接收人与定位范围在此刻快照锁定，之后申请单换人不会回写这个包。
 */
export function generatePackage(
  state: DeliveryState,
  ctx: DeliveryContext,
  requestId: string,
  scopeNote: string,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryPackage> {
  const request = state.requests.find((item) => item.requestId === requestId)
  if (!request) {
    return { ok: false, message: `没有找到下载申请 ${requestId}` }
  }
  const resolved = resolveVisits(ctx, request.visitIds)
  if (!resolved.ok) {
    return resolved
  }
  const blocked = assertNotBlocked(state.blocks, request.receiver, resolved.data)
  if (!blocked.ok) {
    return blocked
  }
  const visitIds = [...request.visitIds]
  const items = buildItems(ctx, visitIds)
  const pkg: DeliveryPackage = {
    id: nextId(state.packages),
    requestId: request.requestId,
    packageNo: nextSerial(
      state.packages.map((item) => item.packageNo),
      'DLV-PKG-',
    ),
    receiverSnapshot: request.receiver,
    receiverCurrent: request.receiver,
    visitIds,
    locationIds: items
      .map((item) => item.locationId)
      .filter((id): id is number => id !== null),
    scopeNote: scopeNote.trim(),
    createdAt: nowText(clock),
    sentAt: '',
    voidedAt: '',
    voidReason: '',
    items,
    resendOfId: null,
    resendIds: [],
  }
  state.packages.push(pkg)
  return { ok: true, data: pkg }
}

function getPackage(state: DeliveryState, packageId: number): DeliveryResult<DeliveryPackage> {
  const pkg = state.packages.find((item) => item.id === Number(packageId))
  if (!pkg) {
    return { ok: false, message: `没有找到编号为 ${packageId} 的交付包` }
  }
  return { ok: true, data: pkg }
}

/** 发出交付包。已发出的凭据不受之后换人影响，仍可凭原交付记录签收。 */
export function sendPackage(
  state: DeliveryState,
  packageId: number,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryPackage> {
  const found = getPackage(state, packageId)
  if (!found.ok) {
    return found
  }
  const pkg = found.data
  if (pkg.voidedAt) {
    return {
      ok: false,
      message: `交付包 ${pkg.packageNo} 已因接收人变更作废（${pkg.voidReason}），不能再发出`,
    }
  }
  if (pkg.sentAt) {
    return { ok: false, message: `交付包 ${pkg.packageNo} 已在 ${pkg.sentAt} 发出` }
  }
  pkg.sentAt = nowText(clock)
  return { ok: true, data: pkg }
}

/**
 * 负责人在另一窗口把接收人由甲改成乙。
 * - 已发出的包：原样保留，回查时仍显示当时实际生成给谁、含哪两条到访；
 * - 只生成未发出的包：立即作废，换人后不得再交给原接收人；
 * - 旧接收人加入阻断名单，随后发起的新下载不能再给其发北坡坐标。
 */
export function changeReceiver(
  state: DeliveryState,
  requestId: string,
  nextReceiver: string,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<{ voidedPackageIds: number[] }> {
  const request = state.requests.find((item) => item.requestId === requestId)
  if (!request) {
    return { ok: false, message: `没有找到下载申请 ${requestId}` }
  }
  const next = nextReceiver.trim()
  if (!next) {
    return { ok: false, message: '新接收人员不能为空' }
  }
  if (next === request.receiver) {
    return { ok: false, message: `接收人本来就是「${next}」，无需变更` }
  }
  const previous = request.receiver
  const stamp = nowText(clock)
  const voidedPackageIds: number[] = []
  for (const pkg of state.packages) {
    if (pkg.requestId !== requestId) {
      continue
    }
    pkg.receiverCurrent = next
    if (!pkg.sentAt && !pkg.voidedAt) {
      pkg.voidedAt = stamp
      pkg.voidReason = `接收人已由「${previous}」变更为「${next}」，该文件仅生成未发出，作废后不得再交给${previous}`
      voidedPackageIds.push(pkg.id)
    }
  }
  request.receiver = next
  if (!state.blocks.some((block) => block.receiver === previous)) {
    state.blocks.push({
      receiver: previous,
      reason: `下载申请 ${requestId} 的接收人由「${previous}」变更为「${next}」，北坡坐标不再向其披露`,
      createdAt: stamp,
    })
  }
  return { ok: true, data: { voidedPackageIds } }
}

function assertReceivable(pkg: DeliveryPackage): DeliveryResult {
  if (pkg.voidedAt) {
    return { ok: false, message: `交付包 ${pkg.packageNo} 已作废，不能凭它签收` }
  }
  if (!pkg.sentAt) {
    return { ok: false, message: `交付包 ${pkg.packageNo} 尚未发出，不能凭草稿签收` }
  }
  return { ok: true, data: undefined }
}

function getItem(pkg: DeliveryPackage, visitId: number): DeliveryResult<DeliveryItem> {
  const item = pkg.items.find((entry) => entry.visitId === Number(visitId))
  if (!item) {
    return { ok: false, message: `交付包 ${pkg.packageNo} 的范围内没有到访 ${visitId}` }
  }
  return { ok: true, data: item }
}

/** 接收人在到访页对当次实际发出的凭据逐条签收。 */
export function signVisit(
  state: DeliveryState,
  packageId: number,
  visitId: number,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryPackage> {
  const found = getPackage(state, packageId)
  if (!found.ok) {
    return found
  }
  const pkg = found.data
  const receivable = assertReceivable(pkg)
  if (!receivable.ok) {
    return receivable
  }
  const itemFound = getItem(pkg, visitId)
  if (!itemFound.ok) {
    return itemFound
  }
  const item = itemFound.data
  if (item.status === '已签收') {
    return { ok: false, message: '该到访凭据已签收，不能重复签收' }
  }
  if (item.status === '已退回') {
    return { ok: false, message: '该到访凭据已退回，不能签收；如需交付请走补发' }
  }
  item.status = '已签收'
  item.signedAt = nowText(clock)
  return { ok: true, data: pkg }
}

/** 接收人在到访页退回其中一条凭据。 */
export function returnVisit(
  state: DeliveryState,
  packageId: number,
  visitId: number,
  reason: string,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryPackage> {
  const found = getPackage(state, packageId)
  if (!found.ok) {
    return found
  }
  const pkg = found.data
  const receivable = assertReceivable(pkg)
  if (!receivable.ok) {
    return receivable
  }
  const itemFound = getItem(pkg, visitId)
  if (!itemFound.ok) {
    return itemFound
  }
  const item = itemFound.data
  if (item.status !== '待签收') {
    return { ok: false, message: `凭据当前为「${item.status}」，不能退回` }
  }
  item.status = '已退回'
  item.returnedAt = nowText(clock)
  item.returnReason = reason.trim() || '接收人在到访页退回'
  return { ok: true, data: pkg }
}

/**
 * 按实际退回的那一条给当前接收人补发：
 * 新包只含退回凭据，已签收的另一条保持已交付，范围外的其他坐标绝不带入。
 * 补发属于同一次下载的延续，不是新发起的下载，因此不受换人阻断名单拦截。
 */
export function resendRejected(
  state: DeliveryState,
  ctx: DeliveryContext,
  packageId: number,
  clock: () => string = () => new Date().toISOString(),
): DeliveryResult<DeliveryPackage> {
  const found = getPackage(state, packageId)
  if (!found.ok) {
    return found
  }
  const source = found.data
  if (!source.sentAt || source.voidedAt) {
    return { ok: false, message: '只有已正式发出的交付包才能按退回到访补发' }
  }
  const rejected = source.items.filter((item) => item.status === '已退回')
  if (rejected.length === 0) {
    return { ok: false, message: '该交付包没有已退回的到访凭据，无需补发' }
  }
  const request = state.requests.find((item) => item.requestId === source.requestId)
  const visitIds = rejected.map((item) => item.visitId)
  const items = buildItems(ctx, visitIds)
  const replacement: DeliveryPackage = {
    id: nextId(state.packages),
    requestId: source.requestId,
    packageNo: nextSerial(
      state.packages.map((item) => item.packageNo),
      'DLV-PKG-',
    ),
    // 延续原交付的实际接收人：回查旧交付不因更换接收人而改写。
    receiverSnapshot: source.receiverSnapshot,
    receiverCurrent: request ? request.receiver : source.receiverSnapshot,
    visitIds,
    locationIds: items
      .map((item) => item.locationId)
      .filter((id): id is number => id !== null),
    scopeNote: `按 ${source.packageNo} 实际退回的 ${rejected.length} 条到访补发；已签收凭据与范围外坐标不在本包内`,
    createdAt: nowText(clock),
    sentAt: '',
    voidedAt: '',
    voidReason: '',
    items,
    resendOfId: source.id,
    resendIds: [],
  }
  state.packages.push(replacement)
  source.resendIds.push(replacement.id)
  return { ok: true, data: replacement }
}

export function isPackageCompleted(pkg: DeliveryPackage): boolean {
  return pkg.items.length > 0 && pkg.items.every((item) => item.status === '已签收')
}

export function hasRejected(pkg: DeliveryPackage): boolean {
  return pkg.items.some((item) => item.status === '已退回')
}

/** 交付记录行要展示的不可变快照：当时生成给谁、包含哪两次到访、有没有走完。 */
export function buildLogSnapshot(
  pkg: DeliveryPackage,
  ctx: DeliveryContext,
): DeliveryLogSnapshot {
  return {
    packageNo: pkg.packageNo,
    requestId: pkg.requestId,
    receiverSnapshot: pkg.receiverSnapshot,
    visitIds: [...pkg.visitIds],
    visitLabels: pkg.visitIds.map((id) => {
      const visit = findVisit(ctx, id)
      return visit ? visitLabel(visit) : `到访#${id}`
    }),
    generatedAt: pkg.createdAt,
    sent: Boolean(pkg.sentAt),
    sentAt: pkg.sentAt,
    completed: isPackageCompleted(pkg),
    itemStates: pkg.items.map((item) => item.status),
  }
}

/** 交付包在交付记录模块里的状态映射。 */
export function logStatus(pkg: DeliveryPackage): { status: string; abnormal: boolean; pending: boolean } {
  if (pkg.voidedAt) {
    return { status: '已撤回', abnormal: true, pending: false }
  }
  if (!pkg.sentAt) {
    return { status: '待确认', abnormal: false, pending: true }
  }
  return { status: '已确认', abnormal: hasRejected(pkg), pending: !isPackageCompleted(pkg) }
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * 交付包 CSV：只包含本次锁定范围的到访及其挂接定位坐标。
 * 范围之外的定位记录（例如另外三条北坡坐标）不会出现在输出里。
 */
export function packageCsv(pkg: DeliveryPackage, ctx: DeliveryContext): { filename: string; content: string } {
  const header = [
    '交付包编号',
    '下载申请',
    '接收人(生成时锁定)',
    '到访登记编号',
    '到访时刻',
    '观察人员',
    '点位名称',
    '定位时刻',
    '经纬坐标',
    '定位精度',
    '凭据状态',
  ]
  const lines = [header.map(csvCell).join(',')]
  for (const item of pkg.items) {
    const visit = findVisit(ctx, item.visitId)
    const location = item.locationId
      ? ctx.locations.find((row) => Number(row.id) === item.locationId)
      : undefined
    lines.push(
      [
        pkg.packageNo,
        pkg.requestId,
        pkg.receiverSnapshot,
        visit?.['登记编号'] ?? '',
        visit?.['到访时刻'] ?? '',
        visit?.['观察人员'] ?? '',
        visit?.['点位名称'] ?? '',
        location?.['定位时刻'] ?? '',
        location?.['经纬坐标'] ?? '',
        location?.['定位精度'] ?? '',
        item.status,
      ].map(csvCell).join(','),
    )
  }
  return {
    filename: `${pkg.packageNo}-${pkg.receiverSnapshot}.csv`,
    content: `﻿${lines.join('\n')}`,
  }
}
