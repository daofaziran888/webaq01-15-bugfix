/**
 * 样品追溯 / 标样核查 / 收样凭据 / 报警回查的业务回归测试。
 * 场景：BX-207 与 BX-2071 前缀相似但收样站不同。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { allRows, saveRows } from '@/data/local-store'
import { SEED_ROWS } from '@/data/seed'
import type { EntryRow } from '@/data/types'
import {
  buildSampleTrace,
  getTransfersForSample,
  suggestCalibrationForSample,
} from '@/domain/transfer'
import {
  actionGuard,
  auditCalibrationLinks,
  calibrationReceptionChecklist,
  checkCalibrationAndAlert,
  finalizeCalibrationSource,
  getCalibrationEvidenceForAlert,
  getCalibrationsForSample,
  getTransferForCalibration,
  parseSampleCodeFromCalibration,
  resolveCalibrationSample,
  writeBackConclusionToTransfer,
} from '@/domain/calibration'
import { runAction, createEntry } from '@/api/local-service'

function resetAll() {
  for (const [key, rows] of Object.entries(SEED_ROWS)) {
    saveRows(key, rows.map((row) => ({ ...row })))
  }
}

function transfer(id: number, sample: string, receiver: string, receipt: string, status = '已确认'): EntryRow {
  return {
    id,
    status,
    pending: false,
    abnormal: false,
    样品编号: sample,
    接收单位: receiver,
    送样日期: '2026-11-20',
    收样凭据: receipt,
    现场核查结论: '',
    登记编号: `TRAN-${id}`,
    负责人: '送样人',
    生效版本: 'v1.1',
    附注: '',
  }
}

function calibration(values: Partial<EntryRow> & Pick<EntryRow, 'id'>): EntryRow {
  return {
    status: '草稿',
    pending: true,
    abnormal: false,
    标样编号: '',
    原样品编号: '',
    实际收样站: '',
    标样浓度: '100mg/L',
    核查结果: '合格',
    收样凭据: '',
    登记编号: `CALI-${values.id}`,
    负责人: '质控员',
    生效版本: 'v1',
    附注: '',
    ...values,
  }
}

beforeEach(() => resetAll())

describe('样品追溯按整号归集', () => {
  it('BX-207 的追溯只包含自己的交接，不并入 BX-2071', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    const trace = buildSampleTrace('BX-207')
    expect(trace.transfers.map((item) => item.id)).toEqual([1])
    expect(trace.totalTransferSteps).toBe(1)
    expect(trace.currentLocation).toBe('北溪实验站')
    expect(trace.receipt).toBe('凭据-北溪-207')
  })

  it('同一实际样品的多次交接按登记顺序去重展示', () => {
    saveRows('transfer', [
      transfer(7, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(9, 'BX-207', '质控留样室', '凭据-留样-207'),
      transfer(8, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    const trace = buildSampleTrace('bx-207')
    expect(trace.transfers.map((item) => item.id)).toEqual([7, 9])
    expect(trace.currentLocation).toBe('质控留样室')
  })

  it('BX-2071 不会被当作 BX-207 的交接', () => {
    saveRows('transfer', [transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071')])
    expect(getTransfersForSample('BX-207')).toHaveLength(0)
    expect(buildSampleTrace('BX-207').currentLocation).toBe('未流转')
  })
})

describe('流转确认生成核查指向真实交接', () => {
  it('BX-207 的核查带原编号、北溪实验站和收样凭据，不指向 BX-2071', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    saveRows('calibration', [])
    const cal = suggestCalibrationForSample('BX-207', 1)
    expect(cal).not.toBeNull()
    expect(cal?.['原样品编号']).toBe('BX-207')
    expect(cal?.['实际收样站']).toBe('北溪实验站')
    expect(cal?.['收样凭据']).toBe('凭据-北溪-207')
    expect(String(cal?.['附注'])).toContain('样品流转#1')
    expect(String(cal?.['附注'])).not.toContain('样品流转#2')
  })

  it('同一实际样品重复确认只生成一条核查', () => {
    saveRows('transfer', [transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207')])
    saveRows('calibration', [])
    const first = suggestCalibrationForSample('BX-207', 1)
    const second = suggestCalibrationForSample('BX-207', 1)
    expect(first).not.toBeNull()
    expect(second).toBeNull()
    expect(allRows()['calibration']).toHaveLength(1)
  })

  it('同时有 BX-207 与 BX-2071 时两条核查各自独立', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    saveRows('calibration', [])
    suggestCalibrationForSample('BX-207', 1)
    suggestCalibrationForSample('BX-2071', 2)
    const rows = allRows()['calibration']
    expect(rows.map((row) => row['原样品编号']).sort()).toEqual(['BX-207', 'BX-2071'])
  })
})

describe('新旧依据冲突与旧任务凭据放行', () => {
  it('只凭前缀相似的编号不能完成核查', () => {
    saveRows('transfer', [transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071')])
    const row = calibration({ id: 10, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207' })
    const blocked = actionGuard(row, [row], '完成核查')
    expect(blocked).toContain('BX-2071')
  })

  it('旧核查只记半截编号时，凭唯一对应收样站的凭据可以继续使用旧任务', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    const row = calibration({ id: 11, 标样编号: 'CAL-20', 收样凭据: '凭据-北溪-207' })
    expect(actionGuard(row, [row], '完成核查')).toBeNull()
    const resolved = resolveCalibrationSample(row)
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.sampleCode).toBe('BX-207')
      expect(resolved.station).toBe('北溪实验站')
    }
  })

  it('凭据不能唯一对应收样站时不能提交有效核查', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '共用凭据'),
      transfer(2, 'BX-2071', '南岸分站', '共用凭据'),
    ])
    const row = calibration({ id: 12, 标样编号: 'CAL-20', 收样凭据: '共用凭据' })
    expect(actionGuard(row, [row], '完成核查')).toContain('无法唯一确定')
  })

  it('前缀相同但填写了另一件的实际收样站时拒绝', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    const row = calibration({ id: 13, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '南岸分站' })
    expect(actionGuard(row, [row], '完成核查')).toContain('不一致')
  })

  it('原任务暂不受理后不进入已确认，来源仍可补齐', () => {
    saveRows('calibration', [calibration({ id: 20, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207' })])
    const result = runAction('calibration', 20, '暂不受理')
    expect(result.ok).toBe(true)
    const row = allRows()['calibration'].find((item) => item.id === 20)
    expect(row?.status).toBe('已撤回')
    // 补齐凭据后重新提交
    saveRows('transfer', [transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207')])
    const fixed = calibration({ id: 21, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 收样凭据: '凭据-北溪-207' })
    saveRows('calibration', [...allRows()['calibration'], fixed])
    expect(runAction('calibration', 21, '完成核查').ok).toBe(true)
  })
})

describe('核查结论去重与历史核查保护', () => {
  it('同一实际样品的核查结论重复提交只生效一次', () => {
    saveRows('transfer', [transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207')])
    saveRows('calibration', [
      calibration({ id: 30, status: '已确认', 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '北溪实验站' }),
      calibration({ id: 31, 标样编号: 'CAL-BX-207-B', 原样品编号: 'BX-207', 实际收样站: '北溪实验站' }),
    ])
    expect(runAction('calibration', 31, '完成核查').ok).toBe(false)
    expect(allRows()['calibration'].find((item) => item.id === 31)?.status).toBe('草稿')
    // 已确认记录再次提交也不生效
    expect(runAction('calibration', 30, '完成核查').ok).toBe(false)
  })

  it('已完成的历史核查不能移到另一件样品上', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    saveRows('calibration', [])
    const created = createEntry('calibration', {
      标样编号: 'CALI-0040',
      原样品编号: 'BX-207',
      实际收样站: '北溪实验站',
      标样浓度: '100mg/L',
      核查结果: '合格',
      收样凭据: '凭据-北溪-207',
    })
    expect(created.ok).toBe(true)
    const row = allRows()['calibration'].find((item) => item['标样编号'] === 'CALI-0040')
    saveRows('calibration', allRows()['calibration'].map((item) => item.id === row?.id ? { ...item, status: '已确认' } : item))
    // 改成另一件样品后不能再完成
    const moved: EntryRow = { ...(row as EntryRow), status: '已确认', 原样品编号: 'BX-2071', 实际收样站: '南岸分站', 收样凭据: '凭据-南岸-2071' }
    expect(actionGuard(moved, [moved], '完成核查')).toContain('重复提交')
  })

  it('兼容历史核查号并还原原样品编号', () => {
    expect(parseSampleCodeFromCalibration('CAL-BX-207')).toBe('BX-207')
    expect(parseSampleCodeFromCalibration('CALI-BX-207')).toBe('BX-207')
    expect(parseSampleCodeFromCalibration('CALI-0002')).toBe('')
  })
})

describe('核查清单按真实接收站核对', () => {
  it('指出错配的核查项和原样品号', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    saveRows('calibration', [
      calibration({ id: 50, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '南岸分站', 收样凭据: '凭据-南岸-2071' }),
      calibration({ id: 51, 标样编号: 'CAL-BX-2071', 原样品编号: 'BX-2071', 实际收样站: '南岸分站', 收样凭据: '凭据-南岸-2071' }),
      calibration({ id: 52, status: '已确认', 标样编号: 'CALI-0001' }),
    ])
    const checks = auditCalibrationLinks(allRows()['calibration'])
    const mismatch = checks.find((item) => item.calibration.id === 50)
    expect(mismatch?.verdict).toBe('错配')
    expect(mismatch?.note).toContain('北溪实验站')
    const ok = checks.find((item) => item.calibration.id === 51)
    expect(ok?.verdict).toBe('一致')
    expect(ok?.transferStation).toBe('南岸分站')
    const history = checks.find((item) => item.calibration.id === 52)
    expect(history?.verdict).toBe('历史已完成')

    const checklist = calibrationReceptionChecklist(allRows()['calibration'])
    expect(checklist.mismatched.map((item) => item.calibration.id)).toEqual([50])
    expect(checklist.historical.map((item) => item.calibration.id)).toEqual([52])
  })

  it('按真实接收站统计错配数量', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071'),
    ])
    saveRows('calibration', [
      calibration({ id: 60, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '北溪实验站' }),
      calibration({ id: 61, 标样编号: 'CAL-BX-2071', 原样品编号: 'BX-2071', 实际收样站: '北溪实验站' }),
    ])
    const checklist = calibrationReceptionChecklist(allRows()['calibration'])
    const north = checklist.byStation.find((item) => item.station === '北溪实验站')
    expect(north?.total).toBe(2)
    expect(north?.mismatched).toBe(1)
  })
})

describe('核查结论回写流转台账与报警回查', () => {
  it('完成核查后结论回写到真实样品的流转记录', () => {
    saveRows('transfer', [
      transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207', '待确认'),
      transfer(2, 'BX-2071', '南岸分站', '凭据-南岸-2071', '待确认'),
    ])
    saveRows('calibration', [
      calibration({ id: 70, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '北溪实验站', 收样凭据: '凭据-北溪-207', 核查结果: '合格' }),
    ])
    const result = writeBackConclusionToTransfer(allRows()['calibration'][0])
    expect(result.ok).toBe(true)
    expect(result.transferId).toBe(1)
    const flow = allRows()['transfer']
    expect(flow.find((item) => item.id === 1)?.['现场核查结论']).toContain('核查#70')
    expect(flow.find((item) => item.id === 2)?.['现场核查结论']).toBe('')
  })

  it('旧任务凭据办结后核查清单能查到原编号和实际收样站', () => {
    saveRows('transfer', [transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207')])
    saveRows('calibration', [calibration({ id: 80, 标样编号: 'CAL-20', 收样凭据: '凭据-北溪-207' })])
    const finalized = finalizeCalibrationSource(allRows()['calibration'][0])
    expect(finalized.ok).toBe(true)
    expect(finalized.row['原样品编号']).toBe('BX-207')
    expect(finalized.row['实际收样站']).toBe('北溪实验站')
    expect(getCalibrationsForSample('BX-207').map((item) => item.id)).toEqual([80])
    expect(getTransferForCalibration('CAL-20').map((item) => item.id)).toEqual([1])
  })

  it('报警能回查到真实收件依据', () => {
    saveRows('transfer', [transfer(1, 'BX-207', '北溪实验站', '凭据-北溪-207')])
    saveRows('calibration', [
      calibration({ id: 90, 标样编号: 'CAL-BX-207', 原样品编号: 'BX-207', 实际收样站: '北溪实验站', 收样凭据: '凭据-北溪-207', 核查结果: '异常-偏差超限' }),
    ])
    saveRows('alert', [])
    const alert = checkCalibrationAndAlert(allRows()['calibration'][0])
    expect(alert).not.toBeNull()
    if (!alert) return
    expect(String(alert['附注'])).toContain('凭据-北溪-207')
    const evidence = getCalibrationEvidenceForAlert(alert)
    expect(evidence.found).toBe(true)
    expect(evidence.sampleCode).toBe('BX-207')
    expect(evidence.station).toBe('北溪实验站')
    expect(evidence.transfer?.id).toBe(1)
    // 同一核查重复触发只生成一条报警
    const second = checkCalibrationAndAlert(allRows()['calibration'][0])
    expect(second).toBeNull()
    expect(allRows()['alert']).toHaveLength(1)
  })
})
