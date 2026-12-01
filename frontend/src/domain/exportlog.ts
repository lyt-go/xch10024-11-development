import type { EntryRow } from '@/data/types'

export const MODULE = 'exportlog'
export const ENTITY = '交付记录'
export const NAME = '交付记录'
export const OPERATION_TERM = "确认交付"
export const FIELDS = ["交付包编号", "导出范围", "接收人员", "当前接收人", "交付时刻", "凭据状态", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["导出范围", "接收人员", "交付时刻"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认交付": "已确认", "提交确认": "待确认", "撤回记录": "已撤回", "按退回补发": "已确认"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
