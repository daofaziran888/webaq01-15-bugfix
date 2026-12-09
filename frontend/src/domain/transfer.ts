import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export const MODULE = 'transfer'
export const ENTITY = '样品流转'
export const NAME = '样品流转'
export const OPERATION_TERM = "登记流转"
export const FIELDS = ["样品编号", "接收单位", "送样日期", "登记编号", "负责人", "生效版本", "附注", "收样凭据", "现场核查结论"]
export const REQUIRED_FIELDS = ["样品编号", "接收单位", "送样日期"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记流转": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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

// === 跨模块业务逻辑 ===

/**
 * 样品编号按「整号」比对，不做前缀/子串匹配。
 * BX-207 和 BX-2071 是两个不同的实际样品，前缀相同不代表同一次交接。
 */
export function normalizeSampleCode(value: unknown): string {
  return String(value ?? '').trim().toUpperCase()
}

export function isSameSampleCode(left: unknown, right: unknown): boolean {
  const a = normalizeSampleCode(left)
  const b = normalizeSampleCode(right)
  return a !== '' && a === b
}

/** 获取某个实际样品的全部流转交接（整号匹配，按登记顺序去重） */
export function getTransfersForSample(sampleCode: string): EntryRow[] {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return []
  const seen = new Set<number>()
  return listRows('transfer')
    .filter((row) => isSameSampleCode(row['样品编号'], code))
    .filter((row) => {
      const id = Number(row.id)
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    .sort((a, b) => Number(a.id) - Number(b.id))
}

/** 获取样品关联的水质记录（消费者：transfer→water） */
export function getWaterForTransferSample(sampleCode: string): EntryRow[] {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return []
  return listRows('water').filter((r) =>
    String(r['登记编号']).includes(code.substring(0, 5))
  )
}

/** 获取样品关联的分析报告（消费者：transfer→lab） */
export function getLabForTransferSample(sampleCode: string): EntryRow[] {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return []
  return listRows('lab').filter((r) =>
    String(r['样本编号']).includes(code.substring(0, 6))
  )
}

/** 获取样品关联的土壤检测（消费者：transfer→soil） */
export function getSoilForTransferSample(sampleCode: string): EntryRow[] {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return []
  return listRows('soil').filter((r) =>
    String(r['采样编号']).includes(code.substring(0, 5))
  )
}

/**
 * 样品流转确认时更新样品追溯（写入者：transfer→trace-internal）。
 * 只按整号归集交接，单次交接不会因为另一件前缀相似样品而重复出现。
 */
export function buildSampleTrace(sampleCode: string) {
  const code = normalizeSampleCode(sampleCode)
  const transferRecs = getTransfersForSample(code)
  const waterRecs = getWaterForTransferSample(code)
  const labRecs = getLabForTransferSample(code)
  const soilRecs = getSoilForTransferSample(code)
  const latest = transferRecs[transferRecs.length - 1]

  return {
    sampleCode,
    transfers: transferRecs.map((t) => ({
      id: t.id,
      receiver: t['接收单位'],
      date: t['送样日期'],
      status: t.status,
      receipt: t['收样凭据'] || '',
      conclusion: t['现场核查结论'] || '',
    })),
    totalTransferSteps: transferRecs.length,
    hasWaterData: waterRecs.length > 0,
    hasLabReport: labRecs.length > 0,
    hasSoilData: soilRecs.length > 0,
    currentLocation: latest ? latest['接收单位'] : '未流转',
    currentTransferId: latest ? latest.id : null,
    receipt: latest ? latest['收样凭据'] || '' : '',
  }
}

/**
 * 样品流转确认后触发标样核查（写入者：transfer→calibration）。
 * - 按整号找到该样品的已确认交接，绝不落到前缀相似的另一个样品；
 * - 同一实际样品重复确认只生成一次核查任务；
 * - 核查任务带上原编号、实际收样站和收样凭据。
 */
export function suggestCalibrationForSample(sampleCode: string, transferId?: number): EntryRow | null {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return null

  const confirmed = getTransfersForSample(code).filter((r) => r.status === '已确认')
  if (confirmed.length === 0) return null
  const transfer = transferId !== undefined
    ? confirmed.find((r) => Number(r.id) === Number(transferId))
    : confirmed[confirmed.length - 1]
  if (!transfer) return null

  const calRows = listRows('calibration')
  const existing = calRows.find((row) => {
    if (row.status === '已撤回') return false
    const original = normalizeSampleCode(row['原样品编号'])
    if (original && original === code) return true
    return String(row['附注'] || '').includes(`样品流转#${transfer.id}`)
  })
  if (existing) return null

  const id = Math.max(0, ...calRows.map((r) => Number(r.id) || 0)) + 1
  const cal: EntryRow = {
    id,
    status: '草稿',
    pending: true,
    abnormal: false,
    标样编号: `CAL-${code}`,
    标样浓度: '待测定',
    核查结果: '未核查',
    登记编号: `CALI-${String(id).padStart(4, '0')}`,
    负责人: transfer['负责人'] || '质控组',
    生效版本: `v1.${id}`,
    附注: `由样品流转#${transfer.id}（${code} / ${transfer['接收单位']}）建议核查`,
    原样品编号: code,
    实际收样站: String(transfer['接收单位'] || ''),
    收样凭据: String(transfer['收样凭据'] || ''),
  }
  saveRows('calibration', [...calRows, cal])
  return cal
}
