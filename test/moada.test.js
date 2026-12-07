import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDeviceMotionSource } from '../src/device-motion.ts'
import { createMoada } from '../src/index.ts'
import { createMoadaWithMotionSource } from '../src/moada.ts'

const idle = { status: 'idle', physicalState: 'unknown', displayMode: 'normal' }
const activation = { type: 'active', sample: { receivedAtMs: 0, x: 0, y: 0, z: 0 } }

function activate(notify) {
  notify(activation)
  return Promise.resolve('active')
}

function fixture(t, requestPermission) {
  let receivedAtMs = 0
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const browser = Object.assign(new EventTarget(), {
    document,
    isSecureContext: true,
    DeviceMotionEvent: { requestPermission },
    setTimeout,
    clearTimeout,
  })
  const moada = createMoadaWithMotionSource((notify) => createDeviceMotionSource(notify, {
    getBrowser: () => browser,
    now: () => receivedAtMs,
  }))
  t.after(moada.stop)

  return {
    moada,
    feed(fromMs, throughMs, x) {
      for (let atMs = fromMs; atMs <= throughMs; atMs += 20) {
        receivedAtMs = atMs
        browser.dispatchEvent(Object.assign(new Event('devicemotion'), { acceleration: { x, y: 0, z: 0 } }))
      }
    },
  }
}

test('the public entry can create Moada without a browser and reports unavailable on start', async () => {
  const moada = createMoada()
  const initial = moada.getSnapshot()
  assert.deepEqual(initial, idle)
  assert.ok(Object.isFrozen(initial))
  assert.equal(moada.getSnapshot(), initial)

  const statuses = []
  moada.subscribe(() => statuses.push(moada.getSnapshot().status))
  const started = moada.start()
  assert.equal(moada.start(), started)
  assert.deepEqual(statuses, ['requesting'])
  assert.equal(await started, 'unavailable')
  assert.deepEqual(statuses, ['requesting', 'unavailable'])
  assert.equal(moada.getSnapshot().displayMode, 'normal')
})

test('publishes stable snapshots and maps stabilized physical states to display modes', async (t) => {
  const { moada, feed } = fixture(t)
  const snapshots = []
  const unsubscribe = moada.subscribe((...args) => {
    assert.equal(args.length, 0)
    snapshots.push(moada.getSnapshot())
  })

  const started = moada.start()
  assert.equal(moada.start(), started)
  feed(0, 1_000, 2)
  assert.equal(await started, 'active')
  assert.deepEqual(moada.getSnapshot(), { ...idle, status: 'active' })
  assert.equal(moada.getSnapshot(), snapshots.at(-1))

  feed(1_020, 1_400, 2)
  const walking = moada.getSnapshot()
  feed(1_420, 2_000, 4)
  assert.equal(moada.getSnapshot(), walking)
  assert.equal(await moada.start(), 'active')
  feed(2_020, 2_600, 4)
  feed(2_620, 3_400, 0)

  unsubscribe()
  moada.stop()
  assert.deepEqual(moada.getSnapshot(), idle)
  assert.deepEqual(snapshots, [
    { ...idle, status: 'requesting' },
    { ...idle, status: 'active' },
    { status: 'active', physicalState: 'walking', displayMode: 'walking' },
    { status: 'active', physicalState: 'running', displayMode: 'running' },
    { status: 'active', physicalState: 'stationary', displayMode: 'normal' },
  ])
  assert.ok(snapshots.every(Object.isFrozen))

  const restarted = moada.start()
  feed(4_000, 4_000, 4)
  assert.equal(await restarted, 'active')
  assert.deepEqual(moada.getSnapshot(), { ...idle, status: 'active' })
})

test('reports denial and can restart once permission is granted', async (t) => {
  let permission = 'denied'
  const { moada, feed } = fixture(t, async () => permission)
  assert.equal(await moada.start(), 'denied')
  assert.deepEqual(moada.getSnapshot(), { ...idle, status: 'denied' })

  permission = 'granted'
  const restarted = moada.start()
  await Promise.resolve()
  feed(0, 0, 0)
  assert.equal(await restarted, 'active')
  assert.deepEqual(moada.getSnapshot(), { ...idle, status: 'active' })
})

test('a subscriber can stop before permission settles without a stale notification', async (t) => {
  const permission = Promise.withResolvers()
  const { moada, feed } = fixture(t, () => permission.promise)
  moada.subscribe(() => {
    if (moada.getSnapshot().status === 'requesting') moada.stop()
  })
  const seen = []
  moada.subscribe(() => seen.push(moada.getSnapshot().status))

  assert.equal(await moada.start(), 'idle')
  permission.resolve('granted')
  await permission.promise
  feed(0, 0, 2)
  assert.deepEqual(seen, ['idle'])
  assert.deepEqual(moada.getSnapshot(), idle)
})

test('notifies idle once when a subscriber restarts and stops during the idle notification', async () => {
  const moada = createMoada()
  let restarted
  moada.subscribe(() => {
    if (moada.getSnapshot().status !== 'idle' || restarted) return
    restarted = moada.start()
    moada.stop()
  })
  const statuses = []
  moada.subscribe(() => statuses.push(moada.getSnapshot().status))

  const started = moada.start()
  moada.stop()
  assert.equal(await started, 'idle')
  assert.equal(await restarted, 'idle')
  assert.deepEqual(statuses, ['requesting', 'requesting', 'idle'])

  const stopped = moada.getSnapshot()
  moada.stop()
  assert.equal(moada.getSnapshot(), stopped)
  assert.deepEqual(statuses, ['requesting', 'requesting', 'idle'])
})

test('synchronous startup results are not overwritten by the requesting snapshot', async () => {
  const failure = { type: 'start-failure', status: 'unavailable', reason: 'device-motion-unsupported', atMs: 0 }
  for (const [notification, expected] of [[failure, 'unavailable'], [activation, 'active']]) {
    const moada = createMoadaWithMotionSource((notify) => ({
      start() {
        notify(notification)
        return Promise.resolve(expected)
      },
      stop() {},
    }))
    assert.equal(await moada.start(), expected)
    assert.equal(moada.getSnapshot().status, expected)
  }
})

test('ignores startup notifications after stopping', async () => {
  let emit
  const pending = Promise.withResolvers()
  const moada = createMoadaWithMotionSource((notify) => {
    emit = notify
    return { start: () => pending.promise, stop: () => pending.resolve('idle') }
  })
  const started = moada.start()
  moada.stop()
  emit({ type: 'start-failure', status: 'unavailable', reason: 'no-events', atMs: 3_000 })
  emit({ type: 'active', sample: { receivedAtMs: 3_000, x: 0, y: 0, z: 0 } })
  assert.equal(await started, 'idle')
  assert.deepEqual(moada.getSnapshot(), idle)
})

test('ignores synchronous source notifications during cleanup and allows restart from idle', async () => {
  const pending = Promise.withResolvers()
  let starts = 0
  const moada = createMoadaWithMotionSource((notify) => ({
    start() {
      if (starts++ === 0) return pending.promise
      return activate(notify)
    },
    stop() {
      notify({ type: 'start-failure', status: 'unavailable', reason: 'no-events', atMs: 0 })
      pending.resolve('idle')
    },
  }))
  const statuses = []
  let restarted
  moada.subscribe(() => {
    const { status } = moada.getSnapshot()
    statuses.push(status)
    if (!restarted && (status === 'idle' || status === 'unavailable')) restarted = moada.start()
  })

  const started = moada.start()
  moada.stop()
  assert.equal(await started, 'idle')
  assert.equal(await restarted, 'active')
  assert.equal(moada.getSnapshot().status, 'active')
  assert.deepEqual(statuses, ['requesting', 'idle', 'active'])
})

test('a synchronous start error restores the previous snapshot and allows a retry', async () => {
  const error = new Error('Start failed')
  let shouldThrow = true
  const moada = createMoadaWithMotionSource((notify) => ({
    start() {
      if (shouldThrow) throw error
      return activate(notify)
    },
    stop() {},
  }))
  const initial = moada.getSnapshot()

  assert.throws(() => moada.start(), error)
  assert.equal(moada.getSnapshot(), initial)

  shouldThrow = false
  assert.equal(await moada.start(), 'active')
  assert.equal(moada.getSnapshot().status, 'active')
})

test('a stop error still restores the idle snapshot and allows a restart', async () => {
  const error = new Error('Stop failed')
  const moada = createMoadaWithMotionSource((notify) => ({
    start: () => activate(notify),
    stop() { throw error },
  }))
  const initial = moada.getSnapshot()
  const statuses = []
  moada.subscribe(() => statuses.push(moada.getSnapshot().status))

  assert.equal(await moada.start(), 'active')
  assert.throws(() => moada.stop(), error)
  assert.deepEqual(moada.getSnapshot(), idle)
  assert.notEqual(moada.getSnapshot(), initial)
  assert.equal(await moada.start(), 'active')
  assert.deepEqual(statuses, ['active', 'idle', 'active'])
})

test('reports subscriber errors and continues notifying other subscribers', async (t) => {
  const moada = createMoada()
  const error = new Error('Subscriber failed')
  const report = typeof globalThis.reportError === 'function'
    ? t.mock.method(globalThis, 'reportError', () => {})
    : t.mock.method(console, 'error', () => {})
  const unsubscribe = moada.subscribe(() => { throw error })
  const statuses = []
  moada.subscribe(() => statuses.push(moada.getSnapshot().status))

  const started = moada.start()
  assert.deepEqual(statuses, ['requesting'])
  assert.equal(await started, 'unavailable')
  assert.deepEqual(statuses, ['requesting', 'unavailable'])
  assert.deepEqual(report.mock.calls.map((call) => call.arguments[0]), [error, error])
  unsubscribe()
})

test('two subscriptions of the same listener can be removed independently', async () => {
  const moada = createMoada()
  const statuses = []
  const listener = () => statuses.push(moada.getSnapshot().status)
  const unsubscribeFirst = moada.subscribe(listener)
  const unsubscribeSecond = moada.subscribe(listener)

  const started = moada.start()
  assert.deepEqual(statuses, ['requesting', 'requesting'])
  unsubscribeFirst()
  assert.equal(await started, 'unavailable')
  assert.deepEqual(statuses, ['requesting', 'requesting', 'unavailable'])
  unsubscribeSecond()
  moada.stop()
  assert.deepEqual(statuses, ['requesting', 'requesting', 'unavailable'])
})
