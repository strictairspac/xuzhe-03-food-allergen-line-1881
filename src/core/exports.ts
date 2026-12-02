import type { Handoff, Snapshot } from './types'
import { meta } from './workspace'

export function exportHandoff(run: Snapshot, handoff?: Handoff) {
  const frozen = handoff?.frozen
  const payload = {
    workspace: meta.title,
    run: frozen ? { id: run.id, at: handoff!.at, scenario: frozen.scenario, parameters: frozen.parameters, inputs: frozen.inputs } : run,
    result: frozen?.result ?? run.result,
    handoff: handoff ?? null,
  }
  const text = JSON.stringify(payload, null, 2)
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }))
  const anchor = Object.assign(document.createElement('a'), {
    href: url,
    download: meta.slug + '-' + run.id.slice(0, 8) + '.json',
  })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
