import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('lint rejects an optional void call and allows an optional value', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'moada-lint-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const fixture = join(directory, 'returns.ts')
  writeFileSync(fixture, [
    'declare const notify: (() => void) | undefined',
    'declare const read: (() => number) | undefined',
    'export function invalid() { return notify?.() }',
    'export function valid() { return read?.() }',
    'export function noValue() { return undefined }',
  ].join('\n'))

  const { status, stderr } = spawnSync(process.execPath, ['scripts/lint.mjs', fixture], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  })
  assert.equal(status, 1, stderr)
  assert.equal(stderr.trim().split('\n').length, 1, stderr)
  assert.ok(stderr.startsWith(`${fixture}:3:`), stderr)
})
