/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 交付包内每一条到访凭据的签收状态。 */
export type DeliveryItemStatus = '待签收' | '已签收' | '已退回'

/**
 * 一次「按接收人定位的交付包」。
 *
 * 不可变约束（换人冲突的核心）：
 * - `receiverSnapshot` 是本次下载生成时锁定的接收人；后续申请单换人不改写这里。
 * - `visitIds` 是本次定位范围锁定的到访；坐标披露只随这些到访走，其他定位记录永不进包。
 * - `sent` 区分「只生成了文件」与「已经发出」，已发出的凭据可凭原交付记录签收，
 *   未发出的在接收人变更后不得再交给原接收人。
 */
export type DeliveryPackage = {
  id: number
  /** 关联的下载申请编号（同一次下载的接收人与定位范围始终对应）。 */
  requestId: string
  /** 包文件编号，写进交付记录与 CSV。 */
  packageNo: string
  /** 生成时锁定的接收人（快照，换人不回写）。 */
  receiverSnapshot: string
  /** 当前申请单上的接收人，仅用于提示与冲突判断。 */
  receiverCurrent: string
  /** 定位范围：本次纳入的到访记录 id，顺序即凭据顺序。 */
  visitIds: number[]
  /** 随每条到访披露的定位记录 id；范围之外的定位坐标不会出现在包里。 */
  locationIds: number[]
  /** 生成时负责人填写的披露说明。 */
  scopeNote: string
  /** 生成时刻。 */
  createdAt: string
  /** 发出时刻；空串表示只生成了文件、尚未发出。 */
  sentAt: string
  /** 作废时刻（换人后未发出的包不得再交给原接收人）。 */
  voidedAt: string
  /** 作废原因。 */
  voidReason: string
  /** 每条到访凭据的签收情况。 */
  items: DeliveryItem[]
  /** 由此包补发产生的新包 id 列表。 */
  resendOfId: number | null
  resendIds: number[]
}

export type DeliveryItem = {
  visitId: number
  locationId: number | null
  status: DeliveryItemStatus
  /** 签收时刻。 */
  signedAt: string
  /** 退回时刻。 */
  returnedAt: string
  /** 退回原因。 */
  returnReason: string
}

/** 下载申请：负责人选择接收人与定位范围后发起。 */
export type DeliveryRequest = {
  id: number
  requestId: string
  receiver: string
  visitIds: number[]
  createdAt: string
}

/** 接收人阻断记录：换人后，随后发起的新下载不得再把北坡坐标发给原接收人。 */
export type DeliveryBlock = {
  receiver: string
  reason: string
  createdAt: string
}

/** 交付记录（exportlog 行）上附带的交付包快照字段。 */
export type DeliveryLogSnapshot = {
  packageNo: string
  requestId: string
  receiverSnapshot: string
  visitIds: number[]
  visitLabels: string[]
  generatedAt: string
  sent: boolean
  sentAt: string
  completed: boolean
  itemStates: DeliveryItemStatus[]
}

/** 定位交付工作台的全部持久化状态。 */
export type DeliveryState = {
  requests: DeliveryRequest[]
  packages: DeliveryPackage[]
  blocks: DeliveryBlock[]
}
