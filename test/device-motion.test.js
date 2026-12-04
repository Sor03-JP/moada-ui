import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDeviceMotionSource } from '../src/device-motion.ts'

function fixture({ requestPermission, visible = true, secure = true } = {}) {
  let time = 0
  let nextId = 0
  const timers = new Map()
  const notices = []
  const document = new EventTarget()
  const browser = Object.assign(new EventTarget(), {
    document,
    isSecureContext: secure,
    DeviceMotionEvent: class { static requestPermission = requestPermission },
    setTimeout(callback, delay) {
      const id = nextId++
      timers.set(id, { atMs: time + delay, callback })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
  })
  const source = createDeviceMotionSource((notice) => notices.push(notice), {
    getBrowser: () => browser,
    now: () => time,
  })

  function show(visible) {
    document.visibilityState = visible ? 'visible' : 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
  }

  show(visible)
  return {
    browser, source, notices, show,
    advance(ms) { time += ms },
    tick(ms) {
      time += ms
      for (const [id, { atMs, callback }] of timers) {
        if (atMs > time) continue
        timers.delete(id)
        callback()
      }
    },
    motion(acceleration = { x: 0, y: 0, z: 0 }) {
      browser.dispatchEvent(Object.assign(new Event('devicemotion'), {
        acceleration,
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 },
      }))
    },
  }
}

function sample(type, receivedAtMs, x = 0, y = 0, z = 0) {
  return { type, sample: { receivedAtMs, x, y, z } }
}

function failure(reason, atMs = 0, errorName, status = 'unavailable') {
  return { type: 'start-failure', status, reason, atMs, errorName }
}

test('requests permission synchronously and activates on the first finite sample', async (t) => {
  const permission = Promise.withResolvers()
  const requestPermission = t.mock.fn(() => permission.promise)
  const { browser, source, notices, tick, motion } = fixture({ requestPermission })
  const started = source.start()
  let resolved
  void started.then((result) => { resolved = result })
  assert.equal(requestPermission.mock.callCount(), 1)
  assert.equal(requestPermission.mock.calls[0].this, browser.DeviceMotionEvent)
  assert.equal(source.start(), started)

  tick(10_000)
  permission.resolve('granted')
  await permission.promise
  for (const incomplete of [null, { x: null, y: 0, z: 0 }, { x: 0, y: Infinity, z: 0 }, { x: 0, y: 0 }]) {
    motion(incomplete)
  }
  assert.deepEqual(notices, [])
  tick(2_999)
  motion()
  assert.equal(resolved, undefined)
  assert.deepEqual(notices, [sample('active', 12_999)])
  assert.equal(await started, 'active')
  assert.equal(source.start(), started)

  tick(10_000)
  motion({ x: 1, y: 2, z: 3 })
  source.stop()
  motion()
  assert.deepEqual(notices, [sample('active', 12_999), sample('sample', 22_999, 1, 2, 3)])
})

test('times out after three cumulative visible seconds and permits a retry', async () => {
  const { source, notices, tick, show, motion } = fixture({ visible: false })
  const started = source.start()
  for (const [visible, elapsed] of [[false, 10_000], [true, 1_200], [false, 10_000], [true, 1_799]]) {
    show(visible)
    tick(elapsed)
    if (!visible) motion()
  }
  assert.equal(source.start(), started)
  assert.deepEqual(notices, [])
  tick(1)
  motion()
  assert.equal(await started, 'unavailable')
  assert.deepEqual(notices, [failure('no-events', 23_000)])

  const retry = source.start()
  motion()
  assert.equal(await retry, 'active')
  assert.deepEqual(notices, [failure('no-events', 23_000), sample('active', 23_000)])
  source.stop()
})

test('handles valid and invalid samples arriving before a delayed timeout callback', async () => {
  const cases = [
    { acceleration: { x: 0, y: 0, z: 0 }, notice: sample('active', 3_001), result: 'active' },
    { acceleration: null, notice: failure('invalid-acceleration', 3_001), result: 'unavailable' },
  ]
  for (const { acceleration, notice, result } of cases) {
    const { source, notices, advance, tick, motion } = fixture()
    const started = source.start()
    advance(3_001)
    motion(acceleration)
    if (result === 'unavailable') assert.deepEqual(notices, [])
    tick(0)
    assert.equal(await started, result)
    assert.deepEqual(notices, [notice])
    source.stop()
  }
})

test('reports visibility changes and invalid acceleration after activation', async () => {
  const { source, notices, tick, show, motion } = fixture()
  const started = source.start()
  motion()
  assert.equal(await started, 'active')
  tick(5)
  motion({ x: 0, y: NaN, z: 0 })
  show(false)
  motion()
  tick(5_000)
  show(true)
  assert.equal(await source.start(), 'active')
  motion()
  source.stop()
  show(false)
  assert.deepEqual(notices, [
    sample('active', 0), { type: 'invalid-sample', atMs: 5 }, { type: 'hidden', atMs: 5 },
    { type: 'visible', atMs: 5_005 }, sample('sample', 5_005),
  ])
})

test('stopping cancels pending permission and the first-sample wait', async (t) => {
  const delayed = Promise.withResolvers()
  const requestPermission = t.mock.fn(() => Promise.resolve('granted'))
  requestPermission.mock.mockImplementationOnce(() => delayed.promise)
  const { source, notices, tick, motion } = fixture({ requestPermission })

  for (let attempt = 0; attempt < 2; attempt++) {
    const started = source.start()
    await Promise.resolve()
    source.stop()
    assert.equal(await started, 'idle')
  }
  tick(3_000)
  motion()
  assert.deepEqual(notices, [])

  const retry = source.start()
  delayed.resolve('granted')
  await delayed.promise
  motion()
  assert.equal(await retry, 'active')
  assert.deepEqual(notices, [sample('active', 3_000)])
  source.stop()
})

test('classifies permission failures and allows retries', async (t) => {
  const requestPermission = t.mock.fn(() => Promise.resolve('granted'))
  requestPermission.mock.mockImplementationOnce(() => Promise.resolve('denied'), 0)
  requestPermission.mock.mockImplementationOnce(() => Promise.reject(new DOMException('', 'NotAllowedError')), 1)
  requestPermission.mock.mockImplementationOnce(() => Promise.resolve('prompt'), 2)
  const { browser, source, notices, motion } = fixture({ requestPermission })
  browser.DeviceMotionEvent = { requestPermission }

  const failures = [
    failure('permission-denied', 0, undefined, 'denied'),
    failure('permission-error', 0, 'NotAllowedError'),
    failure('unexpected-permission-result'),
  ]
  for (const { status } of failures) assert.equal(await source.start(), status)
  motion()
  assert.deepEqual(notices, failures)

  const retry = source.start()
  await Promise.resolve()
  motion()
  assert.equal(await retry, 'active')
  source.stop()
})

test('reports absent, insecure and unsupported browser environments asynchronously', async (t) => {
  const standalone = createDeviceMotionSource(t.mock.fn())
  assert.equal(await standalone.start(), 'unavailable')

  const requestPermission = t.mock.fn()
  const { browser, source, notices } = fixture({ requestPermission, secure: false })
  const started = source.start()
  assert.equal(source.start(), started)
  assert.deepEqual(notices, [])
  assert.equal(await started, 'unavailable')
  assert.equal(requestPermission.mock.callCount(), 0)

  browser.isSecureContext = true
  delete browser.DeviceMotionEvent
  assert.equal(await source.start(), 'unavailable')
  assert.deepEqual(notices, [failure('insecure-context'), failure('device-motion-unsupported')])
})

test('stopping a queued permission failure leaves a new attempt unaffected', async (t) => {
  const requestPermission = t.mock.fn(() => Promise.resolve('granted'))
  requestPermission.mock.mockImplementationOnce(() => { throw new Error('Permission setup failed') })
  const { source, notices, motion } = fixture({ requestPermission })

  const failed = source.start()
  assert.equal(requestPermission.mock.callCount(), 1)
  assert.deepEqual(notices, [])
  source.stop()
  const retry = source.start()
  assert.equal(await failed, 'idle')
  motion()
  assert.equal(await retry, 'active')
  assert.deepEqual(notices, [sample('active', 0)])
  source.stop()
})

test('ignores a non-callable permission method and recovers from listener setup errors', async () => {
  const { browser, source, notices, show, tick, motion } = fixture({ requestPermission: true })
  const addEventListener = browser.addEventListener
  browser.addEventListener = () => { throw new TypeError('Cannot register listener') }
  assert.equal(await source.start(), 'unavailable')
  show(false)
  show(true)
  tick(3_000)
  assert.deepEqual(notices, [failure('acquisition-error', 0, 'TypeError')])

  browser.addEventListener = addEventListener
  const retry = source.start()
  motion()
  assert.equal(await retry, 'active')
  source.stop()
})
