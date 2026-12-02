import type { Finding, Item, Mark, Parameters, Result, ResultFootprint } from '../core/types'

type Blocker = { id: string; name: string }
type TraceValue = { sourceId: string; source: string; blockers: Blocker[] }
type TraceMap = Map<string, TraceValue>
type TraceInfo = { sources: Set<string>; sourceIds: Set<string>; blockers: Set<string> }

/** 同一线别同一批序最多穷举的记录数，超出时按记录编号推定先后。 */
const MAX_TIE = 7

function allergens(input: string): Set<string> {
  return new Set(input.split(/[、，,;；]/u).map(word => word.trim()).filter(word => word && word !== '无'))
}

function cloneTrace(trace: TraceMap): TraceMap {
  const copy: TraceMap = new Map()
  for (const [key, value] of trace) copy.set(key, { ...value, blockers: value.blockers.map(blocker => ({ ...blocker })) })
  return copy
}

function traceKey(trace: TraceMap): string {
  return [...trace.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'zh'))
    .map(([key, value]) => key + '>' + value.sourceId + '[' + [...value.blockers].map(blocker => blocker.id).sort().join(',') + ']')
    .join('|')
}

function dedupeStates(states: TraceMap[]): TraceMap[] {
  const seen = new Map<string, TraceMap>()
  for (const state of states) {
    const key = traceKey(state)
    if (!seen.has(key)) seen.set(key, state)
  }
  return [...seen.values()]
}

function permutationsOf<T>(list: T[]): { rows: T[][]; overflow: boolean } {
  if (list.length <= 1) return { rows: [list.slice()], overflow: false }
  let count = 1
  for (let index = 2; index <= list.length; index++) count *= index
  if (count > 5040 || list.length > MAX_TIE) {
    return { rows: [[...list].sort((left, right) => String((left as { id?: string }).id).localeCompare(String((right as { id?: string }).id)))], overflow: true }
  }
  const rows: T[][] = []
  const walk = (prefix: T[], rest: T[]) => {
    if (!rest.length) {
      rows.push(prefix)
      return
    }
    for (let index = 0; index < rest.length; index++) {
      walk([...prefix, rest[index]], [...rest.slice(0, index), ...rest.slice(index + 1)])
    }
  }
  walk([], list)
  return { rows, overflow: false }
}

/** 对结果做稳定指纹，用于判断草稿的判断或依据是否发生变化。 */
export function fingerprintOf(result: Result): string {
  const text = JSON.stringify(result)
  let first = 2166136261
  let second = 2246822519
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    first = Math.imul(first ^ code, 16777619)
    second = Math.imul(second ^ code, 3266489917)
  }
  return (first >>> 0).toString(36) + '-' + (second >>> 0).toString(36) + '-' + text.length
}

export function analyze(items: Item[], p: Parameters, selected?: string[]): { result: Result; footprint: ResultFootprint } {
  const scope = String(p.line)
  const loose = p.mode === '观察擦拭即可'
  const inScope = items.filter(item => scope === '双线' || String(item.values.line) === scope)
  const selectedIds = selected ? new Set(selected) : undefined
  const chosen = selectedIds ? inScope.filter(item => selectedIds.has(item.id)) : inScope

  // 勾选任一批次时，同线未勾选但可能排在其前面的记录仍参与过敏原传播。
  let effective = inScope
  if (selectedIds) {
    const lastOrder = new Map<string, number>()
    for (const item of chosen) {
      const line = String(item.values.line)
      lastOrder.set(line, Math.max(lastOrder.get(line) ?? -Infinity, Number(item.values.order)))
    }
    effective = inScope.filter(item => selectedIds.has(item.id)
      || (lastOrder.has(String(item.values.line)) && Number(item.values.order) <= lastOrder.get(String(item.values.line))!))
  }

  const groupMap = new Map<string, { line: string; order: number; items: Item[] }>()
  for (const item of effective) {
    const line = String(item.values.line)
    const order = Number(item.values.order)
    const key = line + '\u0001' + order
    const group = groupMap.get(key) ?? { line, order, items: [] }
    group.items.push(item)
    groupMap.set(key, group)
  }
  const groups = [...groupMap.values()].sort((left, right) =>
    left.line.localeCompare(right.line, 'zh') || left.order - right.order)

  const observations = new Map<string, Map<string, TraceMap>>()
  const traceDepth: Record<string, number> = {}
  const findings: Finding[] = []
  const marks: Mark[] = []
  const priorBlockers = new Map<string, { name: string; line: string }>()
  let processed = 0
  let reviewCount = 0
  let resetCount = 0
  let unresolvedCount = 0
  let mustTotal = 0
  let mayTotal = 0
  const statesByLine = new Map<string, TraceMap[]>()

  for (const group of groups) {
    const lineStates = statesByLine.get(group.line) ?? [new Map<string, TraceValue>()]
    const { rows: orderings, overflow } = permutationsOf(group.items)
    const nextStates: TraceMap[] = []
    for (const state of lineStates) {
      for (const ordering of orderings) {
        const current = cloneTrace(state)
        for (const item of ordering) {
          const step = String(item.values.step)
          if (step === '配餐批次') {
            if (selectedIds?.has(item.id)) {
              const seen = observations.get(item.id) ?? new Map<string, TraceMap>()
              const key = traceKey(current)
              if (!seen.has(key)) seen.set(key, cloneTrace(current))
              observations.set(item.id, seen)
            }
            for (const allergen of allergens(String(item.values.ingredients))) {
              current.set(allergen, { sourceId: item.id, source: item.name, blockers: [] })
            }
          } else {
            const accepted = step === '有复核清场' || loose
            if (selectedIds?.has(item.id)) accepted ? resetCount++ : unresolvedCount++
            if (accepted) {
              current.clear()
            } else {
              for (const value of current.values()) value.blockers.push({ id: item.id, name: item.name })
            }
          }
        }
        nextStates.push(current)
      }
    }
    statesByLine.set(group.line, dedupeStates(nextStates))

    const groupSelected = selectedIds ? group.items.filter(item => selectedIds.has(item.id)) : group.items
    for (const item of groupSelected.sort((left, right) => left.id.localeCompare(right.id))) {
      if (item.values.step !== '配餐批次') {
        const accepted = item.values.step === '有复核清场' || loose
        findings.push({
          id: item.id, title: item.name, tone: accepted ? 'neutral' : 'warn',
          detail: accepted ? `${group.line}的推演残留已清空。` : `${group.line}缺复核凭证，推演沿用上批尾迹。`,
          value: accepted ? '已重置' : '待补凭证',
        })
        traceDepth[item.id] = (traceDepth[item.id] ?? 0) + 1
        continue
      }

      processed++
      const own = allergens(String(item.values.ingredients))
      const declared = allergens(String(item.values.label))
      const missing = [...own].filter(key => !declared.has(key)).sort((left, right) => left.localeCompare(right, 'zh'))

      const variants = observations.get(item.id) ?? new Map<string, TraceMap>()
      if (!variants.size) variants.set('empty', new Map())
      const info = new Map<string, TraceInfo>()
      const seenIn = new Map<string, number>()
      for (const trace of variants.values()) {
        for (const [allergen, value] of trace) {
          if (own.has(allergen) || declared.has(allergen)) continue
          seenIn.set(allergen, (seenIn.get(allergen) ?? 0) + 1)
          const row = info.get(allergen) ?? { sources: new Set<string>(), sourceIds: new Set<string>(), blockers: new Set<string>() }
          row.sources.add(value.source)
          row.sourceIds.add(value.sourceId)
          for (const blocker of value.blockers) {
            row.blockers.add(blocker.id)
            if (!priorBlockers.has(blocker.id)) priorBlockers.set(blocker.id, { name: blocker.name, line: group.line })
          }
          info.set(allergen, row)
        }
      }
      const variantCount = variants.size
      const certain = [...seenIn.entries()].filter(([, count]) => count === variantCount).map(([key]) => key)
        .sort((left, right) => left.localeCompare(right, 'zh'))
      const possible = [...seenIn.entries()].filter(([, count]) => count < variantCount).map(([key]) => key)
        .sort((left, right) => left.localeCompare(right, 'zh'))

      const describe = (allergen: string) => {
        const row = info.get(allergen)!
        return `${allergen}（${[...row.sources].sort((left, right) => left.localeCompare(right, 'zh')).join('、')}）`
      }
      const blockerNames = [...new Map([...info.values()].flatMap(row => [...row.blockers])
        .map(id => [id, priorBlockers.get(id)?.name ?? id]) as [string, string][])]
      const details: string[] = []
      if (certain.length) details.push(`同线必有尾迹：${certain.map(describe).join('、')}。`)
      if (possible.length) details.push(`同线可能有尾迹（同批序先后不明）：${possible.map(describe).join('、')}。`)
      if (blockerNames.length) details.push(`相关清场单：${blockerNames.map(([id, name]) => `${name}（${id}）`).join('、')}。`)

      const dependency = new Set<string>([item.id])
      for (const row of info.values()) {
        for (const id of row.sourceIds) dependency.add(id)
        for (const id of row.blockers) dependency.add(id)
      }
      for (const id of dependency) traceDepth[id] = (traceDepth[id] ?? 0) + 1

      const risks = missing.length + certain.length + possible.length
      if (risks) reviewCount++
      mustTotal += certain.length
      mayTotal += possible.length
      if (missing.length) {
        findings.push({
          id: item.id + ':missing', title: item.name + ' · 配方缺项', tone: 'warn',
          detail: `标签声明缺少配方过敏原：${missing.join('、')}。`, value: `${missing.length} 项缺项`,
        })
      }
      if (certain.length || possible.length) {
        findings.push({
          id: item.id + ':trace', title: item.name + ' · 同线尾迹', tone: 'warn',
          detail: details.join(''),
          value: `${certain.length} 项必有` + (possible.length ? ` · ${possible.length} 项可能` : ''),
        })
      }
      if (!risks) {
        findings.push({
          id: item.id, title: item.name, tone: 'good',
          detail: '样本标签已覆盖配方和记录中的尾迹。', value: '已核对',
        })
      }
      marks.push({ label: item.name, value: risks, group: group.line })
    }

    if (overflow) {
      findings.push({
        id: 'tie:' + group.line + ':' + group.order, title: '同批序排法未穷举', tone: 'warn',
        detail: `${group.line}第 ${group.order} 批序有 ${group.items.length} 条记录，超出穷举上限，已按记录编号推定先后。`,
        value: '需人工确认',
      })
    }
  }

  // 未勾选、但截断尾迹能力不足的前序清场单，单独指出。
  for (const [id, blocker] of priorBlockers) {
    if (selectedIds?.has(id)) continue
    findings.push({
      id: 'prior:' + id, title: `前序清场单 · ${blocker.name}`, tone: 'warn',
      detail: `${blocker.line}前序清场单「${blocker.name}」缺复核凭证，尾迹在其后延续。`,
      value: '关联前序',
    })
  }

  const priorCount = effective.length - chosen.length
  const result: Result = {
    headline: processed ? `${scope}有 ${reviewCount} 笔待核对` : '暂无配餐批次可核对',
    summary: processed
      ? `本轮检查了 ${processed} 笔样例配餐批次，并纳入 ${priorCount} 条同线前序记录；同批序撞号按全部排法推演。供培训交接使用。`
      : '本轮没有可核对的配餐批次，请检查复核范围和勾选记录。',
    metrics: [
      { label: '待核对配餐', value: String(reviewCount), detail: '按批次去重计数' },
      { label: '必有尾迹', value: String(mustTotal), detail: '全部排法均出现' },
      { label: '可能有尾迹', value: String(mayTotal), detail: '部分排法才出现' },
      { label: '前序纳入', value: String(priorCount), detail: '同线未勾选的前序记录' },
      { label: '尾迹已重置', value: String(resetCount), detail: '具备复核证据的清场' },
      { label: '待补清场证据', value: String(unresolvedCount), detail: '证据不足的清场不重置尾迹' },
    ],
    findings,
    plot: { title: '批次待确认项', unit: '项', variant: 'bars', marks },
  }
  return { result, footprint: { fingerprint: fingerprintOf(result), traceDepth } }
}

export function evaluate(items: Item[], p: Parameters, selected?: string[]): Result {
  return analyze(items, p, selected).result
}
