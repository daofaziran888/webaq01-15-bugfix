import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { getTransfersForSample, isSameSampleCode, normalizeSampleCode } from './transfer'

export const MODULE = 'calibration'
export const ENTITY = '标样核查'
export const NAME = '标样核查'
export const OPERATION_TERM = "完成核查"
export const FIELDS = ["标样编号", "原样品编号", "实际收样站", "标样浓度", "核查结果", "收样凭据", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["标样编号", "标样浓度", "核查结果"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"完成核查": "已确认", "提交确认": "待确认", "撤回记录": "已撤回", "暂不受理": "已撤回"}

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
 * 从核查号还原样品编号。
 * 兼容历史核查号：CAL-BX-207 / CALI-BX-207 → BX-207；纯数字的历史流水号不当作样品编号。
 */
export function parseSampleCodeFromCalibration(calNumber: unknown): string {
  const raw = normalizeSampleCode(calNumber)
  if (!raw) return ''
  const stripped = raw.replace(/^CALI?-/, '').trim()
  return /[A-Z]/.test(stripped) ? stripped : ''
}

function calibrationSampleCodeOf(row: EntryRow): string {
  const explicit = normalizeSampleCode(row['原样品编号'])
  return explicit || parseSampleCodeFromCalibration(row['标样编号'])
}

/** 找到核查声称的原样品在流转台账里的真实交接（与凭据/站点填写是否冲突无关）。 */
function trueTransferForCalibration(calRow: EntryRow): EntryRow | null {
  const code = calibrationSampleCodeOf(calRow)
  if (code) {
    const exact = getTransfersForSample(code)
    if (exact.length > 0) return exact[exact.length - 1]
  }
  const receipt = String(calRow['收样凭据'] ?? '').trim()
  if (receipt) {
    const byReceipt = listRows('transfer').filter((t) => String(t['收样凭据'] ?? '').trim() === receipt)
    if (byReceipt.length === 1) return byReceipt[0]
  }
  return null
}

function sameStation(left: string, right: unknown): boolean {
  return left.trim() !== '' && left.trim() === String(right ?? '').trim()
}

export type CalibrationSource =
  | {
      ok: true
      linked: boolean
      sampleCode: string
      station: string
      receipt: string
      transfer: EntryRow | null
      message: string
    }
  | { ok: false; message: string }

/**
 * 按「原样品编号整号 + 实际收样站 + 收样凭据」解析核查对应的真实交接。
 * - 绝不用 BX-207 / BX-2071 这类前缀相似编号代替；
 * - 旧核查只记了半截编号时，只有能唯一对应某一收样站点的已核验凭据才放行；
 * - 凭据对应多家收样站/多件样品视为歧义，不放行。
 */
export function resolveCalibrationSample(calRow: EntryRow): CalibrationSource {
  const transfers = listRows('transfer')
  const code = calibrationSampleCodeOf(calRow)
  const receipt = String(calRow['收样凭据'] ?? '').trim()
  const station = String(calRow['实际收样站'] ?? '').trim()

  const exact = code ? transfers.filter((t) => isSameSampleCode(t['样品编号'], code)) : []

  if (exact.length > 0) {
    let pool = exact
    if (receipt) {
      pool = exact.filter((t) => String(t['收样凭据'] ?? '').trim() === receipt)
      if (pool.length === 0) {
        return { ok: false, message: `收样凭据「${receipt}」与样品 ${code} 的交接不一致，不能提交有效核查` }
      }
      if (pool.length > 1) {
        return { ok: false, message: `收样凭据「${receipt}」可对应多条交接，无法唯一确定收样站点` }
      }
    }
    const transfer = pool[pool.length - 1]
    if (station && !sameStation(station, transfer['接收单位'])) {
      return {
        ok: false,
        message: `实际收样站「${station}」与样品 ${code} 的真实接收单位「${transfer['接收单位']}」不一致，请按真实收样站核对`,
      }
    }
    return {
      ok: true,
      linked: true,
      sampleCode: normalizeSampleCode(transfer['样品编号']),
      station: String(transfer['接收单位'] ?? ''),
      receipt: String(transfer['收样凭据'] ?? ''),
      transfer,
      message: '',
    }
  }

  // 旧核查只记半截编号：凭已核验、可唯一对应收样站点的凭据继续使用旧任务。
  if (receipt) {
    const byReceipt = transfers.filter((t) => String(t['收样凭据'] ?? '').trim() === receipt)
    if (byReceipt.length === 0) {
      return { ok: false, message: `收样凭据「${receipt}」未核验，不能提交有效核查` }
    }
    if (byReceipt.length > 1) {
      return { ok: false, message: `收样凭据「${receipt}」对应多件样品或多个收样站，无法唯一确定来源` }
    }
    const transfer = byReceipt[0]
    if (station && !sameStation(station, transfer['接收单位'])) {
      return {
        ok: false,
        message: `凭据「${receipt}」归属「${transfer['接收单位']}」，与填写的实际收样站「${station}」不一致`,
      }
    }
    return {
      ok: true,
      linked: true,
      sampleCode: normalizeSampleCode(transfer['样品编号']),
      station: String(transfer['接收单位'] ?? ''),
      receipt: String(transfer['收样凭据'] ?? ''),
      transfer,
      message: '',
    }
  }

  if (code) {
    const prefixMatches = transfers
      .filter((t) => normalizeSampleCode(t['样品编号']).startsWith(code) && !isSameSampleCode(t['样品编号'], code))
      .map((t) => t['样品编号'])
    const hint = prefixMatches.length > 0 ? `；仅有前缀相似编号 ${prefixMatches.join('、')}，不能代替` : ''
    return {
      ok: false,
      message: `无法按整号核对原样品「${code}」的交接${hint}。请补充能唯一对应收样站点的收样凭据，或暂不受理后由经办人补齐来源`,
    }
  }

  // 与样品无关的历史手工核查：允许完成，但不能凭空挂到某件样品上。
  return { ok: true, linked: false, sampleCode: '', station: '', receipt: '', transfer: null, message: '' }
}

/** 旧任务凭已核验凭据继续使用时，把真实来源补写到核查记录上（只对未完成记录生效）。 */
export function adoptPendingCalibrationSource(calRow: EntryRow): { ok: boolean; message: string; sampleCode: string; station: string; receipt: string } {
  if (String(calRow.status) === '已确认') {
    const existing = calibrationSampleCodeOf(calRow)
    const resolved = resolveCalibrationSample(calRow)
    if (resolved.ok && resolved.sampleCode && existing && !isSameSampleCode(existing, resolved.sampleCode)) {
      return { ok: false, message: '已完成的核查不能移到另一件样品上', sampleCode: existing, station: '', receipt: '' }
    }
    if (resolved.ok && resolved.sampleCode && !existing) {
      return { ok: false, message: '已完成的历史核查不能补挂到其他样品', sampleCode: '', station: '', receipt: '' }
    }
    return { ok: true, message: '', sampleCode: existing, station: String(calRow['实际收样站'] ?? ''), receipt: String(calRow['收样凭据'] ?? '') }
  }

  const resolved = resolveCalibrationSample(calRow)
  if (!resolved.ok) {
    return { ok: false, message: resolved.message, sampleCode: '', station: '', receipt: '' }
  }
  if (!resolved.linked || !resolved.transfer) {
    return { ok: true, message: '', sampleCode: '', station: '', receipt: '' }
  }

  const rows = listRows('calibration')
  const index = rows.findIndex((row) => Number(row.id) === Number(calRow.id))
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${calRow.id} 的标样核查`, sampleCode: '', station: '', receipt: '' }
  }
  const updated: EntryRow = {
    ...rows[index],
    原样品编号: resolved.sampleCode,
    实际收样站: resolved.station,
    收样凭据: resolved.receipt || String(calRow['收样凭据'] ?? ''),
  }
  const next = [...rows]
  next[index] = updated
  saveRows('calibration', next)
  return { ok: true, message: '', sampleCode: resolved.sampleCode, station: resolved.station, receipt: resolved.receipt }
}

/**
 * runAction 前置校验（由 local-service 调用）：
 * - 只凭前缀相似的编号不能完成核查；
 * - 实际收样站与真实接收单位不一致不能完成；
 * - 同一实际样品的核查结论重复提交只生效一次；
 * - 已完成的历史核查不能移到另一件样品上。
 */
export function actionGuard(row: EntryRow, rows: EntryRow[], action: string): string | null {
  if (action !== '完成核查') return null

  const stored = rows.find((item) => Number(item.id) === Number(row.id)) ?? row
  if (String(stored.status) === '已确认') {
    return '该核查已完成，同一结论重复提交不生效'
  }

  const resolved = resolveCalibrationSample(stored)
  if (!resolved.ok) return resolved.message

  const existing = calibrationSampleCodeOf(stored)
  if (resolved.ok && resolved.sampleCode && existing && !isSameSampleCode(existing, resolved.sampleCode)) {
    return `核查记录已关联样品 ${existing}，不能改挂到 ${resolved.sampleCode}`
  }

  if (resolved.sampleCode) {
    const code = normalizeSampleCode(resolved.sampleCode)
    const completed = rows.filter((item) => {
      if (Number(item.id) === Number(stored.id)) return false
      if (String(item.status) !== '已确认') return false
      const linked = calibrationSampleCodeOf(item)
      if (linked && isSameSampleCode(linked, code)) return true
      const other = resolveCalibrationSample(item)
      return other.ok && Boolean(other.sampleCode) && isSameSampleCode(other.sampleCode, code)
    })
    if (completed.length > 0) {
      return `样品 ${code} 已有生效的核查结论#${completed[0].id}，重复提交不生效`
    }
  }

  return null
}

/** 获取标样关联的监测设备（消费者：calibration→device） */
export function getDeviceForCalibration(calCode: string): EntryRow[] {
  const raw = normalizeSampleCode(calCode)
  const code = calibrationSampleCodeOf({ 标样编号: raw, id: 0, status: '', pending: false, abnormal: false })
  const needle = code || raw
  return listRows('device').filter((r) =>
    String(r['设备编号']).includes(needle.substring(0, 8)) || String(r['附注'] || '').includes(needle)
  )
}

/** 获取核查关联的真实样品流转（消费者：calibration→transfer），按原样品编号整号匹配。 */
export function getTransferForCalibration(calCode: string): EntryRow[] {
  const raw = normalizeSampleCode(calCode)
  const calRow = listRows('calibration').find((r) => isSameSampleCode(r['标样编号'], raw) || isSameSampleCode(r['登记编号'], raw))
  if (calRow) {
    const resolved = resolveCalibrationSample(calRow)
    if (resolved.ok && resolved.transfer) return [resolved.transfer]
    const code = calibrationSampleCodeOf(calRow)
    if (code) return getTransfersForSample(code)
    return []
  }
  const parsed = parseSampleCodeFromCalibration(raw)
  if (!parsed) return []
  const transfers = getTransfersForSample(parsed)
  if (transfers.length > 0) return transfers
  return []
}

/** 某件真实样品的核查记录（按整号，不含前缀相似样品） */
export function getCalibrationsForSample(sampleCode: string): EntryRow[] {
  const code = normalizeSampleCode(sampleCode)
  if (!code) return []
  return listRows('calibration').filter((row) => {
    const linked = calibrationSampleCodeOf(row)
    if (linked && isSameSampleCode(linked, code)) return true
    const resolved = resolveCalibrationSample(row)
    return resolved.ok && Boolean(resolved.sampleCode) && isSameSampleCode(resolved.sampleCode, code)
  })
}

/** 核查结果异常时触发报警（写入者：calibration→alert）。同一核查只生成一条报警。 */
export function checkCalibrationAndAlert(calRow: EntryRow): EntryRow | null {
  const result = String(calRow['核查结果'] || '')
  if (!result.includes('异常') && !result.includes('不合格') && !result.includes('偏差')) return null

  const alertRows = listRows('alert')
  const marker = `由标样核查#${calRow.id}触发`
  if (alertRows.some((row) => String(row['附注'] || '').includes(marker))) return null

  const stored = listRows('calibration').find((row) => Number(row.id) === Number(calRow.id)) ?? calRow
  const resolved = resolveCalibrationSample(stored)
  const sampleCode = resolved.ok ? resolved.sampleCode : String(stored['原样品编号'] ?? '')
  const station = resolved.ok ? resolved.station : String(stored['实际收样站'] ?? '')
  const receipt = resolved.ok ? resolved.receipt : String(stored['收样凭据'] ?? '')
  const transferId = resolved.ok && resolved.transfer ? resolved.transfer.id : null

  const id = Math.max(0, ...alertRows.map((r) => Number(r.id) || 0)) + 1
  const evidence = [
    `原样品 ${sampleCode || '—'}`,
    `实际收样站 ${station || '—'}`,
    `收样凭据 ${receipt || '—'}`,
    `样品流转#${transferId ?? '—'}`,
  ].join('；')
  const alert: EntryRow = {
    id,
    status: '草稿',
    pending: true,
    abnormal: true,
    监测项目: `标样核查-${stored['标样编号']}`,
    超标倍数: `核查结果：${result}（标样浓度：${stored['标样浓度']}）`,
    通知对象: String(stored['负责人'] || '质控主管'),
    登记编号: `ALRT-${String(id).padStart(4, '0')}`,
    负责人: String(stored['负责人'] || '系统'),
    生效版本: `v1.${id}`,
    附注: `${marker}；${evidence}`,
  }
  saveRows('alert', [...alertRows, alert])
  return alert
}

/** 从报警回查真实收件依据（消费者：alert→calibration→transfer） */
export function getCalibrationEvidenceForAlert(alertRow: EntryRow): {
  found: boolean
  calibration: EntryRow | null
  transfer: EntryRow | null
  sampleCode: string
  station: string
  receipt: string
} {
  const note = String(alertRow['附注'] || '')
  const match = note.match(/由标样核查#(\d+)触发/)
  if (!match) {
    return { found: false, calibration: null, transfer: null, sampleCode: '', station: '', receipt: '' }
  }
  const calId = Number(match[1])
  const calibration = listRows('calibration').find((row) => Number(row.id) === calId) ?? null
  if (!calibration) {
    return { found: false, calibration: null, transfer: null, sampleCode: '', station: '', receipt: '' }
  }
  const resolved = resolveCalibrationSample(calibration)
  const sampleCode = resolved.ok ? resolved.sampleCode : String(calibration['原样品编号'] ?? '')
  const station = resolved.ok ? resolved.station : String(calibration['实际收样站'] ?? '')
  const receipt = resolved.ok ? resolved.receipt : String(calibration['收样凭据'] ?? '')
  return {
    found: resolved.ok && Boolean(resolved.transfer),
    calibration,
    transfer: resolved.ok ? resolved.transfer : null,
    sampleCode,
    station,
    receipt,
  }
}

/**
 * 完成核查后把真实来源固化到核查记录上：
 * 旧任务凭已核验凭据办结时，也能在标样核查清单里查到原编号和实际收样站。
 */
export function finalizeCalibrationSource(calRow: EntryRow): { ok: boolean; message: string; row: EntryRow } {
  const resolved = resolveCalibrationSample(calRow)
  if (!resolved.ok) {
    return { ok: false, message: resolved.message, row: calRow }
  }
  if (!resolved.linked) {
    return { ok: true, message: '', row: calRow }
  }

  const rows = listRows('calibration')
  const index = rows.findIndex((row) => Number(row.id) === Number(calRow.id))
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${calRow.id} 的标样核查`, row: calRow }
  }
  const stored = rows[index]
  const updated: EntryRow = {
    ...stored,
    原样品编号: resolved.sampleCode,
    实际收样站: resolved.station,
    收样凭据: resolved.receipt || String(stored['收样凭据'] ?? ''),
  }
  const next = [...rows]
  next[index] = updated
  saveRows('calibration', next)
  return { ok: true, message: '', row: updated }
}

/** 现场核查结论回写到对应样品的流转台账。 */
export function writeBackConclusionToTransfer(calRow: EntryRow): { ok: boolean; message: string; transferId: number | null } {
  const resolved = resolveCalibrationSample(calRow)
  if (!resolved.ok || !resolved.transfer) {
    return { ok: false, message: resolved.ok ? '该核查未关联真实样品，无流转台账可回写' : resolved.message, transferId: null }
  }
  const transferId = Number(resolved.transfer.id)
  const rows = listRows('transfer')
  const index = rows.findIndex((row) => Number(row.id) === transferId)
  if (index < 0) return { ok: false, message: '没有找到对应的样品流转记录', transferId: null }

  const conclusion = `核查#${calRow.id}：${String(calRow['核查结果'] || '已完成')}`
  const updated: EntryRow = { ...rows[index], 现场核查结论: conclusion }
  const next = [...rows]
  next[index] = updated
  saveRows('transfer', next)
  return { ok: true, message: `核查结论已回写样品流转#${transferId}`, transferId }
}

export type CalibrationCheck = {
  calibration: EntryRow
  sampleCode: string
  station: string
  receipt: string
  transferSample: string
  transferStation: string
  transferId: number | null
  verdict: '一致' | '错配' | '待补齐' | '历史已完成'
  note: string
}

/**
 * 标样核查清单核对：按真实接收站逐条比对原样品号和收样站。
 * 供标样核查页面直接指出错配项，而不是让前缀相似的样品互相顶替。
 */
export function auditCalibrationLinks(rows: EntryRow[] = listRows('calibration')): CalibrationCheck[] {
  return rows.map((calibration) => {
    const resolved = resolveCalibrationSample(calibration)
    const sampleCode = resolved.ok ? resolved.sampleCode : calibrationSampleCodeOf(calibration)
    const station = resolved.ok ? resolved.station : String(calibration['实际收样站'] ?? '')
    const receipt = resolved.ok ? resolved.receipt : String(calibration['收样凭据'] ?? '')
    const transfer = trueTransferForCalibration(calibration)
    const transferSample = transfer ? normalizeSampleCode(transfer['样品编号']) : ''
    const transferStation = transfer ? String(transfer['接收单位'] ?? '') : ''
    const transferId = transfer ? Number(transfer.id) : null

    let verdict: CalibrationCheck['verdict'] = '一致'
    let note = '原样品号与收样站一致'
    if (!resolved.ok) {
      verdict = '错配'
      const truth = transfer ? `真实交接：${transferSample} / ${transferStation}` : '流转台账中没有对应交接'
      note = `${resolved.message}（${truth}）`
    } else if (!resolved.linked) {
      verdict = String(calibration.status) === '已确认' ? '历史已完成' : '待补齐'
      note = String(calibration.status) === '已确认'
        ? '已完成的历史核查未关联样品，不能移到其他样品'
        : '缺少原样品号或收样凭据，需经办人补齐来源'
    } else {
      const storedCode = calibrationSampleCodeOf(calibration)
      const storedStation = String(calibration['实际收样站'] ?? '').trim()
      if (!transfer) {
        verdict = '待补齐'
        note = '流转台账中没有能唯一对应的交接，需经办人补齐收样凭据'
      } else if (storedCode && !isSameSampleCode(storedCode, transferSample)) {
        verdict = '错配'
        note = `原样品号 ${storedCode} 与真实交接 ${transferSample} 不一致`
      } else if (storedStation && !sameStation(storedStation, transferStation)) {
        verdict = '错配'
        note = `实际收样站 ${storedStation} 与真实接收单位 ${transferStation} 不一致`
      } else if (!storedCode || !storedStation) {
        verdict = '待补齐'
        note = '原样品号或实际收样站缺失，可凭已核验凭据补齐'
      }
    }

    return {
      calibration,
      sampleCode,
      station,
      receipt,
      transferSample,
      transferStation,
      transferId,
      verdict,
      note,
    }
  })
}

/** 核查确认后更新设备校准状态通知（写入者：calibration→device 反馈） */
export function updateDeviceOnCalibration(caLRow: EntryRow): { deviceCount: number; message: string } {
  const devices = getDeviceForCalibration(String(caLRow['标样编号']))
  return {
    deviceCount: devices.length,
    message: devices.length > 0
      ? `关联设备 ${devices.map((d) => d['设备编号']).join('、')} 已完成备查`
      : '无关联设备',
  }
}

/**
 * 标样核查页面用：按真实接收站核对错配的核查项和原样品号。
 * 只读数据，不写盘；界面据此把错配、待补齐和历史已完成分开呈现。
 */
export function calibrationReceptionChecklist(rows: EntryRow[] = listRows('calibration')): {
  checks: CalibrationCheck[]
  mismatched: CalibrationCheck[]
  pendingSource: CalibrationCheck[]
  historical: CalibrationCheck[]
  byStation: { station: string; total: number; mismatched: number }[]
} {
  const checks = auditCalibrationLinks(rows)
  const mismatched = checks.filter((item) => item.verdict === '错配')
  const pendingSource = checks.filter((item) => item.verdict === '待补齐')
  const historical = checks.filter((item) => item.verdict === '历史已完成')

  const stationNames = new Set<string>()
  for (const item of checks) {
    const station = String(item.calibration['实际收样站'] ?? '').trim() || item.station.trim()
    if (station) stationNames.add(station)
  }
  const byStation = [...stationNames].map((station) => {
    const related = checks.filter((item) =>
      (String(item.calibration['实际收样站'] ?? '').trim() || item.station.trim()) === station,
    )
    return {
      station,
      total: related.length,
      mismatched: related.filter((item) => item.verdict === '错配').length,
    }
  })

  return { checks, mismatched, pendingSource, historical, byStation }
}

/** 标样核查完成率统计（转换者：calibration→按状态聚合） */
export function calibrationCompletionRate(): { total: number; completed: number; pending: number; rate: number } {
  const recs = listRows('calibration')
  const completed = recs.filter((r) => r.status === '已确认').length
  return {
    total: recs.length,
    completed,
    pending: recs.filter((r) => r.status !== '已确认').length,
    rate: recs.length > 0 ? completed / recs.length : 0,
  }
}
