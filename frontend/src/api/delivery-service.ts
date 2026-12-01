import { listRows, loadDelivery, resetDelivery, saveDelivery, saveRows } from '@/data/local-store'
import type {
  ActionResult,
  DeliveryPackage,
  DeliveryState,
  EntryRow,
} from '@/data/types'
import {
  buildLogSnapshot,
  createRequest as domainCreateRequest,
  generatePackage as domainGeneratePackage,
  logStatus,
  packageCsv,
  resendRejected as domainResend,
  returnVisit as domainReturn,
  sendPackage as domainSend,
  signVisit as domainSign,
  changeReceiver as domainChangeReceiver,
  visitLabel,
  type DeliveryContext,
} from '@/domain/delivery'

/**
 * 定位交付服务：把领域规则落到 localStorage，并把每个交付包同步成一条交付记录。
 * 交付记录是交付包的只读投影，回查时看到的永远是「当时实际生成/发出」的情况。
 */

const PACKAGE_ID_FIELD = '交付包ID'

export function deliveryContext(): DeliveryContext {
  return { visits: listRows('visit'), locations: listRows('location') }
}

export function getDeliveryState(): DeliveryState {
  return loadDelivery()
}

function fail(message: string): ActionResult {
  return { ok: false, message }
}

function syncExportLog(state: DeliveryState): void {
  const ctx = deliveryContext()
  const rows: EntryRow[] = state.packages.map((pkg) => {
    const snapshot = buildLogSnapshot(pkg, ctx)
    const mapped = logStatus(pkg)
    const labels = snapshot.visitLabels.join('；')
    const itemLine = pkg.items
      .map((item) => {
        const visit = ctx.visits.find((row) => Number(row.id) === item.visitId)
        const name = visit ? visitLabel(visit) : `到访#${item.visitId}`
        return `${name}＝${item.status}`
      })
      .join('；')
    const noteParts = [
      pkg.scopeNote,
      `凭据：${itemLine}`,
      pkg.voidedAt ? `作废说明：${pkg.voidReason}` : '',
      pkg.resendOfId ? `本包为补发，来源交付包ID ${pkg.resendOfId}` : '',
      pkg.resendIds.length ? `已产生补发：${pkg.resendIds.join(', ')}` : '',
    ].filter(Boolean)
    return {
      id: 1000 + pkg.id,
      status: mapped.status,
      pending: mapped.pending,
      abnormal: mapped.abnormal,
      交付包编号: pkg.packageNo,
      导出范围: labels,
      接收人员: pkg.receiverSnapshot,
      当前接收人: pkg.receiverCurrent,
      交付时刻: pkg.sentAt || (pkg.voidedAt ? '' : pkg.createdAt),
      凭据状态: snapshot.itemStates.join('、') + (snapshot.completed ? '（已全部签收）' : ''),
      登记编号: pkg.packageNo,
      负责人: '现场负责人',
      生效版本: pkg.requestId,
      附注: noteParts.join('。'),
      [PACKAGE_ID_FIELD]: pkg.id,
    }
  })
  saveRows('exportlog', rows)
}

function commit(state: DeliveryState): ActionResult {
  saveDelivery(state)
  syncExportLog(state)
  return { ok: true, message: 'ok' }
}

export function createDeliveryRequest(receiver: string, visitIds: number[]): ActionResult {
  const state = loadDelivery()
  const result = domainCreateRequest(state, deliveryContext(), receiver, visitIds)
  if (!result.ok) {
    return fail(result.message)
  }
  saveDelivery(state)
  return { ok: true, message: `下载申请 ${result.data.requestId} 已发起，接收人「${result.data.receiver}」，定位范围 ${result.data.visitIds.length} 条到访` }
}

export function generateDeliveryPackage(requestId: string, scopeNote: string): ActionResult {
  const state = loadDelivery()
  const result = domainGeneratePackage(state, deliveryContext(), requestId, scopeNote)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  return { ok: true, message: `交付包 ${result.data.packageNo} 已生成（尚未发出），接收人「${result.data.receiverSnapshot}」，含 ${result.data.visitIds.length} 条到访` }
}

export function sendDeliveryPackage(packageId: number): ActionResult {
  const state = loadDelivery()
  const result = domainSend(state, packageId)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  return { ok: true, message: `交付包 ${result.data.packageNo} 已发出，接收人可凭原交付记录逐条签收` }
}

export function changeDeliveryReceiver(requestId: string, nextReceiver: string): ActionResult {
  const state = loadDelivery()
  const result = domainChangeReceiver(state, requestId, nextReceiver)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  const voided = result.data.voidedPackageIds.length
  return {
    ok: true,
    message:
      `接收人已变更为「${nextReceiver}」。` +
      (voided > 0 ? `${voided} 个只生成未发出的交付包已作废，不得再交给原接收人；` : '已发出的交付保持原样；') +
      '原接收人此后不能再通过新下载取得北坡坐标，可按新接收人继续发送范围正确的交付包。',
  }
}

export function signDeliveryVisit(packageId: number, visitId: number): ActionResult {
  const state = loadDelivery()
  const result = domainSign(state, packageId, visitId)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  return { ok: true, message: `到访 ${visitId} 已凭交付包 ${result.data.packageNo} 签收` }
}

export function returnDeliveryVisit(packageId: number, visitId: number, reason: string): ActionResult {
  const state = loadDelivery()
  const result = domainReturn(state, packageId, visitId, reason)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  return { ok: true, message: `到访 ${visitId} 已在交付包 ${result.data.packageNo} 中退回，可按该条发起补发` }
}

export function resendRejectedPackage(packageId: number): ActionResult {
  const state = loadDelivery()
  const result = domainResend(state, deliveryContext(), packageId)
  if (!result.ok) {
    return fail(result.message)
  }
  const after = commit(state)
  if (!after.ok) {
    return after
  }
  return {
    ok: true,
    message: `补发交付包 ${result.data.packageNo} 已生成，只含实际退回的 ${result.data.visitIds.length} 条到访，接收人仍为「${result.data.receiverSnapshot}」；确认后发出`,
  }
}

/** 按交付包编号找包（供交付记录台账反查）。 */
export function findPackageByLogRow(row: EntryRow): DeliveryPackage | undefined {
  const state = loadDelivery()
  const packageId = Number(row[PACKAGE_ID_FIELD])
  return state.packages.find((pkg) => pkg.id === packageId)
}

export function downloadDeliveryPackage(packageId: number): ActionResult {
  const state = loadDelivery()
  const pkg = state.packages.find((item) => item.id === Number(packageId))
  if (!pkg) {
    return fail(`没有找到编号为 ${packageId} 的交付包`)
  }
  if (pkg.voidedAt) {
    return fail(`交付包 ${pkg.packageNo} 已作废，不能下载`)
  }
  const { filename, content } = packageCsv(pkg, deliveryContext())
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
  return { ok: true, message: `交付包 ${pkg.packageNo} 已按锁定范围下载（${pkg.visitIds.length} 条到访凭据）` }
}

export function resetDeliveryWorkbench(): ActionResult {
  const state = resetDelivery()
  syncExportLog(state)
  return { ok: true, message: '定位交付工作台已重置，交付记录已清空' }
}
