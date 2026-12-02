import { fields, seedRecords } from '../domain/records'
import { controls } from '../domain/controls'
import { readState, writeState } from './storage'
import { createSnapshot, draftStale } from './snapshots'
import { validateFields } from './validation'
import type { Handoff, Item, Parameters, Role, Snapshot, State } from './types'

function revalidate(items: Item[], runs: Snapshot[]) {
  return runs.map(run => ({ ...run, stale: draftStale(items, run) }))
}

export function createWorkspace() {
  const stored = readState()
  let current: State = stored ?? { items: structuredClone(seedRecords), runs: [], handoffs: [], role: 'operator' }
  if (stored) current = { ...current, runs: revalidate(current.items, current.runs) }
  const observers = new Set<() => void>()

  function commit(next: State) {
    const error = writeState(next)
    if (!error) {
      current = next
      for (const refresh of observers) refresh()
    }
    return error
  }

  return {
    state: () => current,
    subscribe(refresh: () => void) {
      observers.add(refresh)
      return () => { observers.delete(refresh) }
    },
    role(role: Role) { return commit({ ...current, role }) },
    save(source: Item) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const item = { ...source, name: source.name.trim(), group: source.group.trim(), values: { ...source.values } }
      if (!item.name || !item.group) return '请填写记录名称和分组。'
      const error = validateFields(fields, item.values)
      if (error) return error
      if (!item.id) {
        const items = [...current.items, { ...item, id: crypto.randomUUID() }]
        return commit({ ...current, items, runs: revalidate(items, current.runs) })
      }
      const items = current.items.map(existing => existing.id === item.id ? item : existing)
      return commit({ ...current, items, runs: revalidate(items, current.runs) })
    },
    remove(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const items = current.items.filter(item => item.id !== id)
      return commit({ ...current, items, runs: revalidate(items, current.runs) })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const scope = String(parameters.line)
      const selectedItems = current.items.filter(item => selected.includes(item.id) && (scope === '双线' || String(item.values.line) === scope))
      if (!selectedItems.length) return '请至少选择一条记录。'
      const error = validateFields(controls, parameters)
      if (error) return error
      try {
        const run = createSnapshot(current.items, parameters, scenario, selectedItems.map(item => item.id))
        return commit({ ...current, runs: [run, ...current.runs] })
      } catch {
        return '演算未完成，请检查当前输入和参数。'
      }
    },
    sign(runId: string, note: string) {
      if (current.role !== 'reviewer') return '请切换到复核员后签发。'
      if (!note.trim()) return '请填写交接说明。'
      const run = current.runs.find(row => row.id === runId)
      if (!run) return '这份演算记录已经不存在。'
      if (current.handoffs.some(handoff => handoff.runId === runId)) return '这份记录已签发。'
      if (draftStale(current.items, run)) return '前序记录在演算后有更正或补录，尾迹判断或依据已变，请重算后再签发。'
      // 签发即冻结当时的判断与依据；已签凭证不随后续记录变化。
      const handoffs: Handoff[] = [{
        runId, at: new Date().toISOString(), note: note.trim(),
        frozen: { scenario: run.scenario, parameters: { ...run.parameters }, inputs: [...run.inputs], result: structuredClone(run.result) },
      }, ...current.handoffs]
      return commit({ ...current, handoffs })
    },
  }
}

export const workspace = createWorkspace()
