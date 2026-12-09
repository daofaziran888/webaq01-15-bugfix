import type { EntryRow } from '@/data/types'
import * as station from './station'
import * as water from './water'
import * as noise from './noise'
import * as air from './air'
import * as soil from './soil'
import * as patrol from './patrol'
import * as device from './device'
import * as lab from './lab'
import * as photo from './photo'
import * as flow from './flow'
import * as plankton from './plankton'
import * as sediment from './sediment'
import * as alert from './alert'
import * as transfer from './transfer'
import * as calibration from './calibration'
import * as monthly from './monthly'
import * as handover from './handover'
import * as audit from './audit'

const DOMAINS = {
  station,
  water,
  noise,
  air,
  soil,
  patrol,
  device,
  lab,
  photo,
  flow,
  plankton,
  sediment,
  alert,
  transfer,
  calibration,
  monthly,
  handover,
  audit,
}


export type DomainModule = {
  validate(values: Record<string, string>): string[]
  actionTarget(action: string): string | undefined
  domainSnapshot(rows: EntryRow[]): unknown
  actionGuard?(row: EntryRow, rows: EntryRow[], action: string): string | null
  [key: string]: unknown
}

export function domainFor(key: string): DomainModule {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain as unknown as DomainModule
}
