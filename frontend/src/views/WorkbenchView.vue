<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button
          v-if="hasCrossModules"
          class="btn"
          data-testid="toggle-cross"
          type="button"
          @click="showCrossPanel = !showCrossPanel"
        >
          {{ showCrossPanel ? '收起' : '展开' }}关联数据
        </button>
        <button
          v-if="props.moduleKey === 'calibration' && showCrossPanel"
          class="btn"
          data-testid="open-reception-check"
          type="button"
          @click="scrollToChecklist"
        >
          查看核查清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div class="cross-bar">
      <p class="cross-hint">样品追溯按整号核对，核查清单按真实收样站核对；前缀相似的编号不会互相代替。</p>
      <button v-if="hasCrossModules" class="btn" data-testid="toggle-cross-inline" type="button" @click="showCrossPanel = !showCrossPanel">
        {{ showCrossPanel ? '收起' : '展开' }}追溯 / 核查
      </button>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 跨模块关联面板：放在查询区之后、列表之前：展开只影响列表，不移动查询按钮 -->
    <section v-if="showCrossPanel && crossModules.length > 0" class="cross-panel" data-testid="cross-panel">
      <header class="cross-head">
        <h4>关联数据 / 追溯与核查</h4>
        <span class="cross-hint">只展示当前筛选结果中的真实样品与真实收样站</span>
      </header>
      <div v-for="mod in crossModules" :key="mod.moduleKey" class="cross-section">
        <h5>{{ mod.label }}</h5>
        <div v-if="mod.rows.length > 0" class="cross-table-wrap">
          <table class="data-table compact" :data-testid="`cross-${mod.moduleKey}`">
            <thead>
              <tr>
                <th v-for="col in mod.columns" :key="col">{{ col }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in mod.rows" :key="i" :data-verdict="r.__verdict">
                <td v-for="col in mod.columns" :key="col">{{ r[col] ?? '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="cross-empty">{{ mod.emptyText || '暂无关联数据' }}</p>
      </div>
    </section>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in rowActions(row)"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runActionWithSideEffect(action, row)"
            >
              {{ action }}
            </button>
            <button
              v-if="props.moduleKey === 'calibration' && heldCalibrationId === Number(row.id)"
              class="link hold-link"
              type="button"
              data-testid="hold-calibration"
              @click="holdCalibration(row)"
            >
              原核查暂不受理，补齐来源后再办
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="sideEffectNote" class="side-effect-note">{{ sideEffectNote }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { allRows } from '@/data/local-store'

// 跨模块消费者
import { getWaterRecordsForStation, getAirRecordsForStation, getNoiseRecordsForStation, getPatrolPathsForStation, getAlertSummaryForStation, getDevicesForStation } from '@/domain/station'
import { submitWaterWithAlertCheck } from '@/domain/water'
import { checkNoiseAndAlert } from '@/domain/noise'
import { checkAirAndAlert } from '@/domain/air'
import { createAuditForLabReport } from '@/domain/lab'
import {
  calibrationReceptionChecklist,
  checkCalibrationAndAlert,
  finalizeCalibrationSource,
  getCalibrationEvidenceForAlert,
  updateDeviceOnCalibration,
  writeBackConclusionToTransfer,
} from '@/domain/calibration'
import { sectionMonitoringSnapshot } from '@/domain/flow'
import { buildSampleTrace, getTransfersForSample, normalizeSampleCode, suggestCalibrationForSample } from '@/domain/transfer'
import { createHandoverTodoForOverdueDevice } from '@/domain/device'
import { createHandoverOnAlertConfirm } from '@/domain/alert'
import { createAuditOnMonthlyConfirm } from '@/domain/monthly'
import { handoverSummaryForPerson, generateHandoverPatrolReminder } from '@/domain/handover'
import { rejectAuditAndRevert } from '@/domain/audit'
import { planktonEcologicalIndicator } from '@/domain/plankton'
import { sedimentFlowJointTrend } from '@/domain/sediment'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const sideEffectNote = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossPanel = ref(false)
const heldCalibrationId = ref<number | null>(null)

// 跨模块关联
const hasCrossModules = computed(() => {
  return ['station', 'patrol', 'flow', 'transfer', 'calibration', 'alert', 'handover'].includes(props.moduleKey)
})

type CrossRow = EntryRow & { __verdict?: string }
type CrossModule = { moduleKey: string; label: string; columns: string[]; rows: CrossRow[]; emptyText?: string }
const crossModules = ref<CrossModule[]>([])

function rowActions(row: EntryRow): string[] {
  // 「暂不受理」只留给还没完成的核查任务：原任务暂不受理，再由经办人补齐来源。
  if (props.moduleKey === 'calibration' && row.status !== '已确认') {
    return meta.actions
  }
  return meta.actions.filter((action) => action !== '暂不受理')
}

function scrollToChecklist() {
  const panel = document.querySelector('[data-testid="cross-panel"]')
  panel?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

function buildCrossPanelData() {
  crossModules.value = []
  const data = allRows()

  // 追溯只看当前筛选结果里的真实样品，按整号归集；前缀相似的样品不并进来。
  if (props.moduleKey === 'transfer') {
    const samples = new Map<string, string>()
    for (const row of rows.value) {
      const code = normalizeSampleCode(row['样品编号'])
      if (code && !samples.has(code)) samples.set(code, code)
    }
    crossModules.value = [...samples.values()].map((code) => {
      const trace = buildSampleTrace(code)
      return {
        moduleKey: `trace-${code}`,
        label: `样品 ${code} 追溯链路（${trace.totalTransferSteps} 次交接，当前在 ${trace.currentLocation}）`,
        columns: ['交接记录', '接收单位', '送样日期', '收样凭据', '现场核查结论', 'status'],
        rows: trace.transfers.map((step) => ({
          id: step.id,
          status: step.status,
          pending: false,
          abnormal: false,
          交接记录: `流转#${step.id}`,
          接收单位: step.receiver,
          送样日期: step.date,
          收样凭据: step.receipt || '—',
          现场核查结论: step.conclusion || '—',
        })),
        emptyText: `样品 ${code} 暂无交接记录`,
      }
    })
    return
  }

  // 标样核查：按真实接收站核对错配的核查项和原样品号。
  if (props.moduleKey === 'calibration') {
    const checklist = calibrationReceptionChecklist(allRows()['calibration'] ?? [])
    const checks = checklist.checks.map((item) => ({
      ...item.calibration,
      __verdict: item.verdict,
      核对结果: item.verdict,
      原样品号: item.sampleCode || '—',
      真实收样站: item.transferStation || item.station || '—',
      对应交接: item.transferId ? `流转#${item.transferId}` : '未关联',
      核对说明: item.note,
    })) as CrossRow[]
    const pending = checks.filter((item) => item.__verdict !== '历史已完成')
    const history = checks.filter((item) => item.__verdict === '历史已完成')
    crossModules.value = [
      {
        moduleKey: 'calibration-check',
        label: `按真实接收站核对：${checklist.byStation.map((s) => `${s.station}（错配 ${s.mismatched}）`).join('、') || '暂无收样站'}`,
        columns: ['标样编号', '原样品号', '真实收样站', '对应交接', '核对结果', '核对说明'],
        rows: pending,
        emptyText: '暂无待核对核查',
      },
    ]
    if (history.length > 0) {
      crossModules.value = [
        ...crossModules.value,
        {
          moduleKey: 'calibration-history',
          label: `历史已完成核查（${history.length} 条，只读，不能移到其他样品）`,
          columns: ['标样编号', '原样品号', '真实收样站', '核对结果', '核对说明'],
          rows: history,
        },
      ]
    }
    return
  }

  // 超标报警：回查真实收件依据（核查 → 样品流转 → 收样凭据）。
  if (props.moduleKey === 'alert') {
    const alertRows = rows.value.filter((row) => String(row['附注'] || '').includes('由标样核查#'))
    crossModules.value = [
      {
        moduleKey: 'alert-evidence',
        label: `核查报警收件依据（${alertRows.length} 条）`,
        columns: ['报警', '标样核查', '原样品号', '实际收样站', '收样凭据', '回查结果'],
        rows: alertRows.map((row) => {
          const evidence = getCalibrationEvidenceForAlert(row)
          return {
            id: row.id,
            status: row.status,
            pending: false,
            abnormal: false,
            报警: `#${row.id} ${row['监测项目']}`,
            标样核查: evidence.calibration ? `#${evidence.calibration.id}` : '未匹配',
            原样品号: evidence.sampleCode || '—',
            实际收样站: evidence.station || '—',
            收样凭据: evidence.receipt || '—',
            回查结果: evidence.found ? `已回查流转#${evidence.transfer?.id}` : '依据不完整',
          } as CrossRow
        }),
        emptyText: '暂无由核查触发的报警',
      },
    ]
    return
  }

  if (props.moduleKey === 'station') {
    // 选取第一条已确认站点
    const confirmedStation = rows.value.find((r) => r.status === '已确认')
    if (confirmedStation) {
      const code = String(confirmedStation['站点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '关联水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: getWaterRecordsForStation(code),
        },
        {
          moduleKey: 'air',
          label: '关联气体分析',
          columns: ['监测点位', '二氧化硫', '氮氧化物', 'status'],
          rows: getAirRecordsForStation(code),
        },
        {
          moduleKey: 'noise',
          label: '关联噪声监测',
          columns: ['监测点位', '分贝读数', '监测时段', 'status'],
          rows: getNoiseRecordsForStation(code),
        },
        {
          moduleKey: 'patrol',
          label: '关联巡查路径',
          columns: ['起点编号', '终点编号', '路径长度', 'status'],
          rows: getPatrolPathsForStation(code),
        },
        {
          moduleKey: 'device',
          label: '关联监测设备',
          columns: ['设备编号', '校准日期', '下次维护', 'status'],
          rows: getDevicesForStation(code),
        },
      ]
      const alertSummary = getAlertSummaryForStation(code)
      if (alertSummary.total > 0) {
        crossModules.value.push({
          moduleKey: 'alert',
          label: `超标报警汇总 (共${alertSummary.total}条)`,
          columns: [],
          rows: [],
        })
      }
    }
  } else if (props.moduleKey === 'patrol') {
    const confirmedPatrol = rows.value.find((r) => r.status === '已确认')
    if (confirmedPatrol) {
      const start = String(confirmedPatrol['起点编号'] || '')
      const end = String(confirmedPatrol['终点编号'] || '')
      crossModules.value = [
        {
          moduleKey: 'water',
          label: '路径覆盖水质记录',
          columns: ['采样点位', '溶解氧值', '浊度读数', 'status'],
          rows: (data['water'] || []).filter((r) => {
            const pt = String(r['采样点位'] || '')
            return pt.includes(start) || pt.includes(end)
          }),
        },
      ]
    }
  } else if (props.moduleKey === 'flow') {
    const confirmedFlow = rows.value.find((r) => r.status === '已确认')
    if (confirmedFlow) {
      const section = String(confirmedFlow['断面编号'] || '')
      const snap = sectionMonitoringSnapshot(section)
      crossModules.value = [
        {
          moduleKey: 'summary',
          label: `断面 ${section} 综合监测`,
          columns: [],
          rows: [],
        },
      ]
    }
  } else if (props.moduleKey === 'handover') {
    const handover = rows.value[rows.value.length - 1]
    if (handover) {
      const person = String(handover['交班人员'] || '')
      const summary = handoverSummaryForPerson(person)
      crossModules.value = [
        {
          moduleKey: 'summary',
          label: `交班汇总：待处理 ${summary.totalPendingItems} 项`,
          columns: [],
          rows: [],
        },
      ]
    }
  }
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runActionWithSideEffect(action: string, row: EntryRow) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  heldCalibrationId.value = null
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) {
      // 新旧依据冲突时不强行落状态：原任务暂不受理，等经办人补齐来源后重办。
      if (props.moduleKey === 'calibration' && action === '完成核查' && row.status !== '已确认') {
        heldCalibrationId.value = Number(row.id)
      }
      throw new Error(result.message)
    }

    // 执行跨模块副作用
    const note = applyCrossModuleSideEffect(action, row)
    if (note) sideEffectNote.value = note

    await reload()
    if (showCrossPanel.value) buildCrossPanelData()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function holdCalibration(row: EntryRow) {
  errorMessage.value = ''
  sideEffectNote.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), '暂不受理')
    if (!result.ok) throw new Error(result.message)
    heldCalibrationId.value = null
    sideEffectNote.value = `核查#${row.id} 暂不受理，请经办人补齐真实来源后再办`
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

function applyCrossModuleSideEffect(action: string, row: EntryRow): string {
  const notes: string[] = []

  // 水质记录提交确认 → 触发超标报警检查
  if (props.moduleKey === 'water' && action === '提交确认') {
    const { alert } = submitWaterWithAlertCheck(row)
    if (alert) notes.push(`自动生成超标报警 #${alert.id}`)
  }

  // 噪声监测提交确认 → 触发噪声报警
  if (props.moduleKey === 'noise' && action === '提交确认') {
    const alert = checkNoiseAndAlert(row)
    if (alert) notes.push(`噪声超标，已生成报警 #${alert.id}`)
  }

  // 气体分析提交确认 → 触发空气质控报警
  if (props.moduleKey === 'air' && action === '提交确认') {
    const alert = checkAirAndAlert(row)
    if (alert) notes.push(`气体超标，已生成报警 #${alert.id}`)
  }

  // 标样核查完成 → 核查结果异常报警 + 结论回写流转台账 + 设备状态更新
  if (props.moduleKey === 'calibration' && action === '完成核查') {
    const finalized = finalizeCalibrationSource(row)
    const held = finalized.ok ? finalized.row : row
    const back = writeBackConclusionToTransfer(held)
    if (back.ok) notes.push(back.message)
    const alert = checkCalibrationAndAlert(held)
    if (alert) notes.push(`核查异常，已生成报警 #${alert.id}（可回查收样凭据）`)
    const { message } = updateDeviceOnCalibration(row)
    notes.push(message)
  }

  // 分析报告生成 → 触发审核
  if (props.moduleKey === 'lab' && action === '生成报告') {
    const audit = createAuditForLabReport(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 监测月报提交 → 触发审核
  if (props.moduleKey === 'monthly' && action === '提交月报') {
    const audit = createAuditOnMonthlyConfirm(row)
    if (audit) notes.push(`已生成审核任务 #${audit.id}`)
  }

  // 超标报警确认 → 生成班次交班
  if (props.moduleKey === 'alert' && action === '发出报警') {
    const todo = createHandoverOnAlertConfirm(row)
    if (todo) notes.push(`已生成交班待办 #${todo.id}`)
  }

  // 样品流转确认 → 生成标样核查建议（按整号，只对本次交接）
  if (props.moduleKey === 'transfer' && (action === '登记流转' || action === '提交确认')) {
    const sampleCode = normalizeSampleCode(row['样品编号'])
    const cal = suggestCalibrationForSample(sampleCode, Number(row.id))
    if (cal) {
      notes.push(`建议标样核查 #${cal.id}（原样品 ${cal['原样品编号']} / ${cal['实际收样站']}）`)
    } else {
      const confirmed = getTransfersForSample(sampleCode).some((item) => item.status === '已确认')
      notes.push(confirmed
        ? `样品 ${sampleCode} 已有核查任务，重复确认未重复生成`
        : `样品 ${sampleCode} 本次交接尚未确认为「已确认」，未生成核查`)
    }
  }

  // 设备确认 → 检测过期生成交班
  if (props.moduleKey === 'device' && action === '提交确认') {
    createHandoverTodoForOverdueDevice(row)
    const overdue = new Date(String(row['下次维护'] || '')).getTime() < Date.now()
    if (overdue) notes.push(`设备已过期，自动生成交班待办`)
  }

  // 审核不通过 → 撤回关联记录
  if (props.moduleKey === 'audit' && action === '提交审核') {
    const { revertCount } = rejectAuditAndRevert(row)
    if (revertCount > 0) notes.push(`审核不通过，已撤回 ${revertCount} 条关联记录`)
  }

  // 班次交班确认 → 生成巡检提醒
  if (props.moduleKey === 'handover' && action === '确认交班') {
    const { message } = generateHandoverPatrolReminder(row)
    notes.push(message)
  }

  return notes.join('；')
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (showCrossPanel.value) buildCrossPanelData()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

watch(showCrossPanel, (val) => {
  if (val) buildCrossPanelData()
})

onMounted(reload)
</script>