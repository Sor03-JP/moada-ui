import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement, StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { createMoada } from '../src/index.ts'
import { createMoadaWithMotionSource } from '../src/moada.ts'
import { useMoada } from '../src/react.ts'

function Status({ moada }) {
  const { status, physicalState, displayMode } = useMoada(moada)
  return createElement('output', { 'data-display-mode': displayMode }, `${status} / ${physicalState}`)
}

function trackSubscriptions(t, moada) {
  const subscribe = moada.subscribe
  const removals = t.mock.fn()
  const registrations = t.mock.method(moada, 'subscribe', (listener) => {
    const unsubscribe = subscribe(listener)
    return () => {
      unsubscribe()
      removals()
    }
  })
  return { active: () => registrations.mock.callCount() - removals.mock.callCount(), registrations, removals }
}

test('server renders normal, hydrates live state, and cleans up under Strict Mode', async (t) => {
  const replacement = createMoada()
  const startReplacement = t.mock.method(replacement, 'start')
  const replacementSubscriptions = trackSubscriptions(t, replacement)
  const view = (store) => createElement(StrictMode, null, createElement(Status, { moada: store }))
  const html = renderToString(view(replacement))
  assert.equal(html, '<output data-display-mode="normal">idle / unknown</output>')
  assert.equal(startReplacement.mock.callCount(), 0)
  assert.equal(replacementSubscriptions.registrations.mock.callCount(), 0)

  let nowMs = 0
  let emit
  const moada = createMoadaWithMotionSource((notify) => {
    emit = (type) => notify({ type, sample: { receivedAtMs: nowMs, x: 2, y: 0, z: 0 } })
    return {
      start() {
        emit('active')
        return Promise.resolve('active')
      },
      stop() {},
    }
  }, { now: () => nowMs, setTimeout: () => 1, clearTimeout() {} })
  const subscriptions = trackSubscriptions(t, moada)

  assert.equal(await moada.start(), 'active')
  for (nowMs = 20; nowMs <= 1_400; nowMs += 20) emit('sample')
  assert.equal(moada.getSnapshot().displayMode, 'walking')
  assert.equal(renderToString(view(moada)), html)

  const dom = new JSDOM('<main id="root"></main>')
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previousGlobals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  let root
  t.after(async () => {
    try {
      if (root) await act(() => root.unmount())
      moada.stop()
      replacement.stop()
    } finally {
      dom.window.close()
      for (const [key, descriptor] of previousGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  const container = document.getElementById('root')
  container.innerHTML = html
  const serverOutput = container.firstElementChild
  const errors = []
  const { hydrateRoot } = await import('react-dom/client')
  await act(() => {
    root = hydrateRoot(container, view(moada), { onRecoverableError: (error) => errors.push(error) })
  })
  assert.deepEqual(errors, [])
  assert.equal(container.firstElementChild, serverOutput)
  assert.equal(serverOutput.textContent, 'active / walking')
  assert.equal(serverOutput.dataset.displayMode, 'walking')
  assert.ok(subscriptions.removals.mock.callCount() > 0)
  assert.equal(subscriptions.active(), 1)

  await act(() => { moada.stop() })
  assert.equal(serverOutput.textContent, 'idle / unknown')
  assert.equal(serverOutput.dataset.displayMode, 'normal')
  await act(async () => { await moada.start() })
  assert.equal(serverOutput.textContent, 'active / unknown')

  await act(() => { root.render(view(replacement)) })
  assert.equal(subscriptions.active(), 0)
  assert.equal(replacementSubscriptions.active(), 1)
  assert.equal(serverOutput.textContent, 'idle / unknown')
  await act(async () => { assert.equal(await replacement.start(), 'unavailable') })
  assert.equal(serverOutput.textContent, 'unavailable / unknown')

  await act(() => { root.unmount() })
  root = undefined
  assert.equal(replacementSubscriptions.active(), 0)
  assert.equal(moada.getSnapshot().status, 'active')
})
