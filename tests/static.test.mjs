import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const PLUGIN = new URL('../plugin/', import.meta.url).pathname

async function hostFiles() {
  const out = []
  for (const name of await readdir(join(PLUGIN, 'host'))) {
    if (name.endsWith('.js')) out.push(join(PLUGIN, 'host', name))
  }
  out.push(join(PLUGIN, 'index.js'))
  return out
}

test('production Host plugin creates sessions only through the validated DshBridge path and never forks, uses subagents, workflows or model-default mutation', async () => {
  const files = await hostFiles()
  const byFile = new Map()
  for (const file of files) byFile.set(file, await readFile(file, 'utf8'))
  const text = [...byFile.values()].join('\n')
  for (const forbidden of [
    /\bagents\.create\s*\(/, /\bagents\.resume\s*\(/, /\bagents\.createFromData\s*\(/,
    /\bsessionController\.create\s*\(/, /\bsessionController\.fork\s*\(/,
    /\bagentTeams\b/, /\bsubagents?\b/, /\bworkflowEngine\b/,
    /\bagentDefaultModel\b/, /\bselectModel\s*\(/,
  ]) {
    assert.equal(forbidden.test(text), false, `forbidden production API found: ${forbidden}`)
  }
  const bridgeFile = join(PLUGIN, 'host', 'bridge.js')
  for (const [file, content] of byFile) {
    if (file === bridgeFile) continue
    for (const forbidden of [/\bcontroller\.create\s*\(/, /\bsession\.append\s*\(/]) {
      assert.equal(forbidden.test(content), false, `session mutation outside DshBridge: ${forbidden} in ${file}`)
    }
  }
  assert.match(byFile.get(bridgeFile), /controller\.create\s*\(/)
  assert.equal(/session\.append\s*\(/.test(byFile.get(bridgeFile)), false, 'bridge must not append synthetic session messages')
  assert.match(byFile.get(bridgeFile), /injectPersona/)
  assert.match(byFile.get(bridgeFile), /delivery:\s*'message-envelope'/)
  assert.match(text, /promptHuman/)
  assert.match(text, /followupAuto/)
})

test('built browser bundle only requires React from the DSH module table', async () => {
  const client = await readFile(join(PLUGIN, 'client.js'), 'utf8')
  const required = [...client.matchAll(/require2\("([^"]+)"\)/g)].map(match => match[1])
  assert.deepEqual([...new Set(required)], ['react'])
  assert.match(client, /window\.__ModuleLoader__\.load/)
  assert.match(client, /session-matrix/)
})

test('wide-screen dashboard is viewport-adaptive while narrow layouts remain one column', async () => {
  const source = await readFile(join(PLUGIN, 'src/client.jsx'), 'utf8')
  const client = await readFile(join(PLUGIN, 'client.js'), 'utf8')
  for (const text of [source, client]) {
    assert.match(text, /\.sm-shell \{[^}]*width:100%[^}]*max-width:clamp\(1500px, 90vw, 2400px\)/)
    assert.match(text, /\.sm-network \{ position:relative; display:flex; flex-direction:column; align-items:stretch; min-width:0; padding:2px 0 4px; \}/)
    assert.match(text, /\.sm-network-members \{ position:relative; display:grid; grid-template-columns:repeat\(auto-fit, minmax\(150px, 1fr\)\); gap:10px; padding-top:16px; \}/)
    assert.match(text, /\.sm-pane-grid \{ display:grid; grid-template-columns:repeat\(2, minmax\(0, 1fr\)\); gap:12px; \}/)
    assert.match(text, /\.sm-dashboard-grid \{ display:grid; grid-template-columns:minmax\(0, 1\.18fr\) minmax\(0, \.82fr\); gap:12px; align-items:stretch; \}/)
    assert.match(text, /\.sm-event-layout \{ display:grid; grid-template-columns:minmax\(0, 1fr\) minmax\(0, 1.15fr\); gap:12px; margin-top:10px; min-width:0; \}/)
    assert.match(text, /\.sm-timeline-grid \{ display:grid; grid-template-columns:minmax\(108px, \.42fr\) minmax\(0, 1fr\); column-gap:8px; row-gap:0; align-items:stretch; min-width:0; \}/)
    assert.match(text, /\.sm-participants \{ display:grid; grid-template-columns:minmax\(0, 1fr\) auto minmax\(0, 1fr\); gap:8px; align-items:center; margin-top:10px; \}/)
    assert.match(text, /@media \(max-width:1000px\) \{\s*\.sm-pane-grid, \.sm-graph-layout, \.sm-dashboard-grid, \.sm-event-layout, \.sm-docs-grid \{ grid-template-columns:1fr; \}/)
    assert.match(text, /\.sm-participants \{ grid-template-columns:1fr; \}/)
  }
})
