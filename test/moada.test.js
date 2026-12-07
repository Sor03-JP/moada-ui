import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDeviceMotionSource } from '../src/device-motion.ts'
import { createMoada } from '../src/index.ts'
import { createMoadaWithMotionSource } from '../src/moada.ts'

const idle = { status: 'idle', physicalState: 'unknown', displayMode: 'normal' }
const activeNormal = { ...idle, status: 'active' }
const heldWalking = { ...activeNormal, displayMode: 'walking' }
const acceleration = { stationary: 0, walking: 2, running: 4 }
const activation = { type: 'active', sample: { receivedAtMs: 0, x: 0, y: 0, z: 0 } }

function activate(notify) {
  notify(activation)
  return Promise.resolve('active')
}

function createClock() {
  let nowMs = 0
  let nextTimerId = 0
  const timers = new Map()

  function moveTo(atMs) {
    assert.ok(atMs >= nowMs, 'The test clock cannot move backwards')
    nowMs = atMs
  }

  return {
    now: () => nowMs,
    setTimeout(callback, delayMs) {
      assert.ok(Number.isFinite(delayMs) && delayMs >= 0, 'The timer delay must be finite and non-negative')
      const id = ++nextTimerId
      timers.set(id, { callback, atMs: nowMs + delayMs })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    moveTo,
    advanceTo(atMs) {
      for (;;) {
        const [next] = [...timers].sort(([, a], [, b]) => a.atMs - b.atMs)
        if (!next || next[1].atMs > atMs) break
        const [id, timer] = next
        moveTo(Math.max(nowMs, timer.atMs))
        timers.delete(id)
        timer.callback()
      }
      moveTo(atMs)
    },
    pendingDeadlines: () => [...timers.values()].map(({ atMs }) => atMs),
  }
}

function fixture(t, requestPermission, options) {
  const clock = createClock()
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const browser = Object.assign(new EventTarget(), {
    document,
    isSecureContext: true,
    DeviceMotionEvent: { requestPermission },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  })
  let moada
  if (options !== undefined) {
    moada = createMoada(options)
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    globalThis.window = browser
    t.after(() => {
      try {
        moada.stop()
      } finally {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
        else delete globalThis.window
      }
    })
    t.mock.method(performance, 'now', clock.now)
    t.mock.method(globalThis, 'setTimeout', clock.setTimeout)
    t.mock.method(globalThis, 'clearTimeout', clock.clearTimeout)
  } else {
    moada = createMoadaWithMotionSource((notify) => createDeviceMotionSource(notify, {
      getBrowser: () => browser,
      now: clock.now,
    }), clock)
    t.after(moada.stop)
  }

  function emitSample(x) {
    browser.dispatchEvent(Object.assign(new Event('devicemotion'), { acceleration: { x, y: 0, z: 0 } }))
  }

  function feed(fromMs, throughMs, x, intervalMs = 20) {
    for (let atMs = fromMs; atMs <= throughMs; atMs += intervalMs) {
      clock.advanceTo(atMs)
      emitSample(x)
    }
  }

  return {
    moada,
    feed,
    async startStable(physicalState = 'walking') {
      const started = moada.start()
      feed(0, 1_400, acceleration[physicalState])
      assert.equal(await started, 'active')
      const snapshot = moada.getSnapshot()
      const displayMode = physicalState === 'stationary' ? 'normal' : physicalState
      assert.deepEqual(snapshot, { status: 'active', physicalState, displayMode })
      return snapshot
    },
    feedBeforeTimers(atMs, x) {
      clock.moveTo(atMs)
      emitSample(x)
    },
    advanceTo: clock.advanceTo,
    flushTimers: () => clock.advanceTo(clock.now()),
    pendingDeadlines: clock.pendingDeadlines,
    setVisibility(visibilityState) {
      document.visibilityState = visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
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
  assert.deepEqual(moada.getSnapshot(), activeNormal)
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
    activeNormal,
    { status: 'active', physicalState: 'walking', displayMode: 'walking' },
    { status: 'active', physicalState: 'running', displayMode: 'running' },
    { status: 'active', physicalState: 'stationary', displayMode: 'normal' },
  ])
  assert.ok(snapshots.every(Object.isFrozen))

  const restarted = moada.start()
  feed(4_000, 4_000, 4)
  assert.equal(await restarted, 'active')
  assert.deepEqual(moada.getSnapshot(), activeNormal)
})

test('uses initial options, keeps updates after expiry, and resets to library defaults', async (t) => {
  const { moada, feed, advanceTo } = fixture(t, undefined, { walkingThreshold: 2.5 })
  const started = moada.start()
  feed(0, 1_400, 2)
  assert.equal(await started, 'active')
  assert.equal(moada.getSnapshot().physicalState, 'stationary')

  moada.setOptions({ walkingThreshold: 0.5, runningThreshold: 1.5 })
  advanceTo(2_000)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  feed(2_020, 3_400, 2)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  feed(3_420, 3_420, 2)
  assert.equal(moada.getSnapshot().displayMode, 'running')

  moada.resetOptions()
  feed(3_440, 4_020, 2)
  assert.equal(moada.getSnapshot().physicalState, 'walking')

  feed(4_040, 4_820, 0.7)
  assert.equal(moada.getSnapshot().physicalState, 'stationary')
})

test('rejects non-object options at creation and update', () => {
  const moada = createMoada()
  const error = { name: 'TypeError', message: 'options must be an object' }
  for (const options of [null, 42, 'threshold', [], () => {}]) {
    assert.throws(() => createMoada(options), error)
    assert.throws(() => moada.setOptions(options), error)
  }
  assert.throws(() => moada.setOptions(), error)
})

test('validates threshold overrides and applies partial settings without losing samples', async (t) => {
  assert.throws(() => createMoada({ walkingThreshold: 3.4 }), {
    name: 'RangeError',
    message: /walkingThreshold.*runningThreshold/,
  })
  const { moada, feed, startStable } = fixture(t)
  const walking = await startStable()
  const onChange = t.mock.fn()
  moada.subscribe(onChange)

  moada.setOptions({ runningThreshold: 1.5 })
  assert.equal(moada.getSnapshot(), walking)
  feed(1_420, 1_600, 2)
  moada.setOptions({ walkingThreshold: 0.9 })
  feed(1_620, 2_000, 2)
  assert.equal(moada.getSnapshot(), walking)
  moada.setOptions({})
  moada.setOptions({ runningThreshold: undefined })
  moada.setOptions({ walkingThreshold: 0.9 })

  for (const name of ['walkingThreshold', 'runningThreshold']) {
    for (const value of [0, -1, NaN, Infinity, '1.5', null, true]) {
      assert.throws(() => moada.setOptions({ [name]: value }), {
        name: 'RangeError',
        message: `${name} must be finite and positive`,
      })
    }
  }
  assert.throws(() => moada.setOptions({ walkingThreshold: 2.5, runningThreshold: Infinity }), {
    name: 'RangeError',
    message: /runningThreshold.*finite and positive/,
  })
  for (const runningThreshold of [0.8, 0.9]) {
    assert.throws(() => moada.setOptions({ runningThreshold }), {
      name: 'RangeError',
      message: /walkingThreshold.*runningThreshold/,
    })
  }
  assert.equal(onChange.mock.callCount(), 0)
  feed(2_020, 2_200, 2)
  assert.equal(moada.getSnapshot().displayMode, 'running')

  moada.resetOptions()
  assert.equal(onChange.mock.callCount(), 1)
  feed(2_220, 2_600, 2)
  moada.resetOptions()
  feed(2_620, 2_800, 2)
  assert.equal(moada.getSnapshot().displayMode, 'walking')

  moada.setOptions({ walkingThreshold: 2.5 })
  feed(2_820, 3_400, 2)
  assert.equal(moada.getSnapshot().physicalState, 'stationary')

  moada.setOptions({ walkingThreshold: 4, runningThreshold: 5 })
  feed(3_420, 4_800, 4.5)
  assert.equal(moada.getSnapshot().physicalState, 'walking')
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
  assert.deepEqual(moada.getSnapshot(), activeNormal)
})

for (const mode of ['walking', 'running']) {
  test(`holds ${mode} from the last valid sample even when evaluation is skipped`, async (t) => {
    const { moada, feed, advanceTo, startStable } = fixture(t)
    const moving = await startStable(mode)
    const x = acceleration[mode]

    const changes = []
    moada.subscribe(() => changes.push(moada.getSnapshot()))
    feed(1_420, 1_580, x)
    feed(1_600, 2_160, NaN)
    advanceTo(2_179)
    assert.equal(moada.getSnapshot(), moving)
    advanceTo(2_180)
    const holding = { ...activeNormal, displayMode: mode }
    assert.deepEqual(changes, [holding])
    advanceTo(3_179)
    assert.deepEqual(changes, [holding])
    advanceTo(3_180)
    assert.deepEqual(changes, [holding, activeNormal])

    feed(3_280, 4_660, x)
    assert.deepEqual(moada.getSnapshot(), activeNormal)
    feed(4_680, 4_680, x)
    assert.deepEqual(moada.getSnapshot(), moving)
  })
}

test('a sample delivered before an overdue timer uses the original hold deadline', async (t) => {
  const { moada, feed, feedBeforeTimers, advanceTo, flushTimers, pendingDeadlines, startStable } = fixture(t)
  await startStable()

  advanceTo(1_999)
  assert.deepEqual(pendingDeadlines(), [2_000])
  feedBeforeTimers(2_500, 2)
  assert.deepEqual(moada.getSnapshot(), heldWalking)
  flushTimers()
  assert.deepEqual(pendingDeadlines(), [3_000])
  feed(2_520, 2_980, 2)
  advanceTo(2_999)
  assert.equal(moada.getSnapshot().displayMode, 'walking')
  advanceTo(3_000)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  feed(3_000, 3_880, 2)
  assert.equal(moada.getSnapshot().physicalState, 'unknown')
  feed(3_900, 3_900, 2)
  assert.equal(moada.getSnapshot().physicalState, 'walking')

  feedBeforeTimers(5_499, 2)
  assert.deepEqual(moada.getSnapshot(), heldWalking)
  feedBeforeTimers(5_500, 2)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  flushTimers()
  assert.deepEqual(pendingDeadlines(), [6_100])
})

test('one late sample can expire the estimate and end the display hold', async (t) => {
  const { moada, feedBeforeTimers, advanceTo, flushTimers, pendingDeadlines, startStable } = fixture(t)
  await startStable()
  advanceTo(1_999)
  assert.deepEqual(pendingDeadlines(), [2_000])

  const changes = []
  moada.subscribe(() => changes.push(moada.getSnapshot()))
  feedBeforeTimers(3_100, 2)
  assert.deepEqual(changes, [activeNormal])
  flushTimers()
  assert.equal(changes.length, 1)
  assert.deepEqual(pendingDeadlines(), [3_700])
})

test('a short gap keeps the estimator and a later expiry does not extend the hold', async (t) => {
  const { moada, feed, advanceTo, pendingDeadlines, startStable } = fixture(t)
  await startStable()

  feed(1_520, 1_520, 2)
  feed(1_620, 1_620, 2)
  assert.deepEqual(moada.getSnapshot(), heldWalking)
  feed(1_640, 2_600, 2)
  advanceTo(2_620)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  feed(2_620, 2_800, 2)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  feed(2_820, 2_820, 2)
  assert.equal(moada.getSnapshot().physicalState, 'walking')

  const changes = []
  moada.subscribe(() => changes.push(moada.getSnapshot()))
  feed(3_020, 3_020, 2)
  assert.deepEqual(changes, [heldWalking])
  advanceTo(3_620)
  assert.deepEqual(changes, [heldWalking])
  advanceTo(4_019)
  assert.deepEqual(changes, [heldWalking])
  advanceTo(4_020)
  assert.deepEqual(changes, [heldWalking, activeNormal])
  assert.deepEqual(pendingDeadlines(), [])
})

test('expiring again during warm-up keeps the first display deadline', async (t) => {
  const { moada, feed, advanceTo, pendingDeadlines, startStable } = fixture(t)
  await startStable()

  advanceTo(2_000)
  const holding = moada.getSnapshot()
  assert.deepEqual(holding, heldWalking)
  feed(2_100, 2_100, 2)
  assert.deepEqual(pendingDeadlines(), [2_700])
  advanceTo(2_700)
  assert.equal(moada.getSnapshot(), holding)
  assert.deepEqual(pendingDeadlines(), [3_000])
  advanceTo(2_999)
  assert.equal(moada.getSnapshot(), holding)
  advanceTo(3_000)
  assert.deepEqual(moada.getSnapshot(), activeNormal)
  assert.deepEqual(pendingDeadlines(), [])
})

for (const [physicalState, displayMode, deadlinesAfterExpiry] of [
  ['walking', 'walking', [4_080]],
  ['stationary', 'normal', []],
]) {
  const holdOnExpiry = deadlinesAfterExpiry.length > 0 ? 'starts' : 'skips'
  test(`${physicalState} recovery clears the old hold and ${holdOnExpiry} a new hold on expiry`, async (t) => {
    const { moada, feed, advanceTo, pendingDeadlines, startStable } = fixture(t)
    await startStable()
    feed(1_480, 1_880, 2, 80)
    assert.deepEqual(moada.getSnapshot(), heldWalking)

    feed(1_890, 2_480, acceleration[physicalState], 10)
    const recovered = moada.getSnapshot()
    assert.deepEqual(recovered, { status: 'active', physicalState, displayMode })
    advanceTo(2_880)
    assert.equal(moada.getSnapshot(), recovered)
    assert.deepEqual(pendingDeadlines(), [3_080])

    advanceTo(3_080)
    assert.deepEqual(moada.getSnapshot(), { ...activeNormal, displayMode })
    assert.deepEqual(pendingDeadlines(), deadlinesAfterExpiry)
  })
}

test('a sample at 600 ms starts a fresh estimator and one at 599 ms keeps it', async (t) => {
  for (const [gapMs, expected] of [[599, 'walking'], [600, 'unknown']]) {
    const { moada, feed, feedBeforeTimers, advanceTo, startStable } = fixture(t)
    await startStable()

    advanceTo(1_998)
    feedBeforeTimers(1_400 + gapMs, 2)
    assert.deepEqual(moada.getSnapshot(), heldWalking)
    feed(2_020, 2_180, 2)
    feed(2_198, 2_198, 2)
    feed(2_298, 2_298, 2)
    feed(2_300, 3_300, 2)
    assert.equal(moada.getSnapshot().physicalState, expected, `${gapMs} ms without samples`)
    feed(3_320, 3_400, 2)
    assert.equal(moada.getSnapshot().physicalState, 'walking')
  }
})

for (const physicalState of ['walking', 'stationary']) {
  test(`hiding the tab while ${physicalState} restores normal immediately and clears deadlines`, async (t) => {
    const { moada, pendingDeadlines, setVisibility, startStable } = fixture(t)
    await startStable(physicalState)
    assert.ok(pendingDeadlines().length > 0)

    const changes = []
    moada.subscribe(() => changes.push(moada.getSnapshot()))
    setVisibility('hidden')
    assert.deepEqual(changes, [activeNormal])
    assert.deepEqual(pendingDeadlines(), [])
  })
}

test('expires during warm-up and clears pending deadlines when hidden or stopped', async (t) => {
  const { moada, feed, advanceTo, pendingDeadlines, setVisibility } = fixture(t)
  const started = moada.start()
  feed(0, 100, 2)
  assert.equal(await started, 'active')
  advanceTo(699)
  assert.deepEqual(pendingDeadlines(), [700])
  advanceTo(700)
  assert.deepEqual(pendingDeadlines(), [])
  feed(760, 2_140, 2)
  assert.equal(moada.getSnapshot().physicalState, 'unknown')
  feed(2_160, 2_160, 2)
  assert.equal(moada.getSnapshot().displayMode, 'walking')

  advanceTo(2_760)
  assert.deepEqual(moada.getSnapshot(), heldWalking)
  assert.deepEqual(pendingDeadlines(), [3_760])
  setVisibility('hidden')
  const hidden = moada.getSnapshot()
  assert.deepEqual(hidden, activeNormal)
  assert.deepEqual(pendingDeadlines(), [])
  feed(2_780, 2_940, 2)
  assert.deepEqual(pendingDeadlines(), [])
  advanceTo(4_000)
  assert.equal(moada.getSnapshot(), hidden)
  setVisibility('visible')
  feed(4_020, 5_400, 2)
  assert.equal(moada.getSnapshot(), hidden)
  feed(5_420, 5_420, 2)
  assert.equal(moada.getSnapshot().displayMode, 'walking')

  advanceTo(6_020)
  assert.deepEqual(pendingDeadlines(), [7_020])
  moada.stop()
  const stopped = moada.getSnapshot()
  assert.deepEqual(pendingDeadlines(), [])
  advanceTo(7_020)
  assert.equal(moada.getSnapshot(), stopped)
  assert.deepEqual(stopped, idle)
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

test('synchronous startup results are not overwritten by the requesting snapshot', async (t) => {
  const failure = { type: 'start-failure', status: 'unavailable', reason: 'device-motion-unsupported', atMs: 0 }
  for (const [notification, expected] of [[failure, 'unavailable'], [activation, 'active']]) {
    const moada = createMoadaWithMotionSource((notify) => ({
      start() {
        notify(notification)
        return Promise.resolve(expected)
      },
      stop() {},
    }), createClock())
    t.after(moada.stop)
    assert.equal(await moada.start(), expected)
    assert.equal(moada.getSnapshot().status, expected)
  }
})

test('ignores startup notifications after stopping', async (t) => {
  let emit
  const clock = createClock()
  const pending = Promise.withResolvers()
  const moada = createMoadaWithMotionSource((notify) => {
    emit = notify
    return { start: () => pending.promise, stop: () => pending.resolve('idle') }
  }, clock)
  t.after(moada.stop)
  const started = moada.start()
  moada.stop()
  emit({ type: 'start-failure', status: 'unavailable', reason: 'no-events', atMs: 3_000 })
  emit({ type: 'active', sample: { receivedAtMs: 3_000, x: 0, y: 0, z: 0 } })
  assert.equal(await started, 'idle')
  assert.deepEqual(moada.getSnapshot(), idle)
  assert.deepEqual(clock.pendingDeadlines(), [])
})

test('ignores synchronous source notifications during cleanup and allows restart from idle', async (t) => {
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
  }), createClock())
  t.after(moada.stop)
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

test('a synchronous start error restores the previous snapshot and allows a retry', async (t) => {
  const error = new Error('Start failed')
  let shouldThrow = true
  const moada = createMoadaWithMotionSource((notify) => ({
    start() {
      if (shouldThrow) throw error
      return activate(notify)
    },
    stop() {},
  }), createClock())
  t.after(moada.stop)
  const initial = moada.getSnapshot()

  assert.throws(() => moada.start(), error)
  assert.equal(moada.getSnapshot(), initial)

  shouldThrow = false
  assert.equal(await moada.start(), 'active')
  assert.equal(moada.getSnapshot().status, 'active')
})

test('a stop error still restores the idle snapshot and allows a restart', async (t) => {
  const error = new Error('Stop failed')
  const moada = createMoadaWithMotionSource((notify) => ({
    start: () => activate(notify),
    stop() { throw error },
  }), createClock())
  t.after(() => assert.throws(() => moada.stop(), error))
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
