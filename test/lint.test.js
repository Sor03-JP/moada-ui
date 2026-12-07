import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

function lintFixture(t, lines) {
  const directory = mkdtempSync(join(tmpdir(), 'moada-lint-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = './fixture.ts'
  writeFileSync(join(directory, file), lines.join('\n'))

  const script = fileURLToPath(new URL('../scripts/lint.mjs', import.meta.url))
  const { status, stderr } = spawnSync(process.execPath, [script, file], {
    cwd: directory,
    encoding: 'utf8',
  })
  return { file, status, stderr }
}

test('lint rejects an optional void call and allows an optional value', (t) => {
  const { file, status, stderr } = lintFixture(t, [
    'declare const notify: (() => void) | undefined',
    'declare const read: (() => number) | undefined',
    'export function invalid() { return notify?.() }',
    'export function valid() { return read?.() }',
    'export function noValue() { return undefined }',
  ])
  assert.equal(status, 1, stderr)
  assert.equal(stderr.trim().split('\n').length, 1, stderr)
  assert.ok(stderr.startsWith(`${file}:3:`), stderr)
})

test('lint rejects a custom clock when the factory is imported through a directory link', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'moada-lint-link-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const linkedRoot = join(directory, 'repository')
  symlinkSync(fileURLToPath(new URL('../', import.meta.url)), linkedRoot, 'junction')
  const modulePath = join(linkedRoot, 'src', 'moada.ts').replaceAll('\\', '/')
  const { file, status, stderr } = lintFixture(t, [
    `import { createMoadaWithMotionSource as create } from ${JSON.stringify(modulePath)}`,
    'declare const source: Parameters<typeof create>[0]',
    'declare const clock: NonNullable<Parameters<typeof create>[1]>',
    'create(source)',
    'create(source, clock)',
  ])
  assert.equal(status, 1, stderr)
  assert.equal(stderr.trim().split('\n').length, 1, stderr)
  assert.ok(stderr.startsWith(`${file}:5:`), stderr)
  assert.match(stderr, /clock only in tests/)
})
