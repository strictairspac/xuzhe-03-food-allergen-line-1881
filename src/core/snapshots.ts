import type { Item, Parameters, Snapshot } from './types'
import { analyze } from '../domain/analysis'

export function createSnapshot(items: Item[], values: Parameters, scenario: string, selected?: string[]): Snapshot {
  const inScope = items.filter(item => values.line === '双线' || String(item.values.line) === values.line)
  const inputs = (selected ? inScope.filter(item => selected.includes(item.id)) : inScope)
    .map(item => item.name + ' · ' + item.id)
  const parameters = { ...values }
  const outcome = analyze(items, parameters, selected)
  return {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    scenario, parameters, inputs,
    result: outcome.result,
    footprint: outcome.footprint,
  }
}

/** 从前序记录更正或补录后，尾迹判断或依据已变的草稿需要重算。 */
export function draftStale(items: Item[], run: Snapshot): string {
  if (!run.footprint) return ''
  const outcome = analyze(items, run.parameters, selectedOf(items, run))
  if (outcome.footprint.fingerprint === run.footprint.fingerprint) return ''
  const affected = Object.keys(outcome.footprint.traceDepth)
    .filter(id => !(id in run.footprint!.traceDepth))
    .map(id => items.find(item => item.id === id)?.name ?? id)
  return affected.length
    ? '前序记录更正或补录后，尾迹判断或依据已变（新增涉及：' + affected.join('、') + '），请重算再签发。'
    : '前序记录更正或补录后，判断或依据已变，请重算再签发。'
}

function selectedOf(items: Item[], run: Snapshot): string[] {
  return run.inputs
    .map(input => input.slice(input.lastIndexOf(' · ') + 3).trim())
    .filter(id => items.some(item => item.id === id))
}
