import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPhysicalStateEstimator } from '../src/physical-state-estimation.ts'

function feed(estimator, fromMs, throughMs, x, stepMs = 20) {
  let receivedAtMs = fromMs
  for (; receivedAtMs <= throughMs; receivedAtMs += stepMs) {
    estimator.append({ receivedAtMs, x, y: 0, z: 0 })
  }
  return receivedAtMs
}

function sampleStream(estimator, nextSampleAtMs = 0) {
  return (atMs, x = 2) => {
    nextSampleAtMs = feed(estimator, nextSampleAtMs, atMs, x)
    return estimator.evaluate(atMs)
  }
}

test('calculates RMS from all three axes and applies the trial threshold boundaries', () => {
  const mixed = createPhysicalStateEstimator(0)
  for (let receivedAtMs = 0; receivedAtMs <= 1_000; receivedAtMs += 20) {
    const magnitudeScale = receivedAtMs % 40 === 0 ? 1 : 0
    mixed.append({ receivedAtMs, x: 2 * magnitudeScale, y: 3 * magnitudeScale, z: 6 * magnitudeScale })
  }
  const estimate = mixed.evaluate(1_000)
  assert.ok(Math.abs(estimate.rms - Math.sqrt(49 / 2)) < 1e-12)
  assert.equal(estimate.classifiedState, 'running')

  for (const [x, state] of [[0, 'stationary'], [0.8, 'walking'], [3.399, 'walking'], [3.4, 'running']]) {
    const estimator = createPhysicalStateEstimator(0)
    feed(estimator, 0, 1_000, x)
    assert.equal(estimator.evaluate(1_000).classifiedState, state)
  }
})

test('limits evaluations to every 200 ms and waits 400 ms before adopting a candidate', () => {
  const evaluateThrough = sampleStream(createPhysicalStateEstimator(0))
  assert.deepEqual(evaluateThrough(1_000), {
    status: 'evaluated', evaluatedAtMs: 1_000, rms: 2, stationaryRms: 2, classificationRms: 2,
    classifiedState: 'walking', stabilizedState: 'unknown',
  })
  assert.deepEqual(evaluateThrough(1_199), { status: 'skipped' })
  assert.equal(evaluateThrough(1_200).stabilizedState, 'unknown')
  assert.equal(evaluateThrough(1_400).stabilizedState, 'walking')
})

test('rejects windows with too few samples or gaps over 100 ms', () => {
  for (const chunks of [
    [[0, 975, 25]], [[0, 1_000, 25.01]], [[101, 1_000, 20]], [[20, 899, 20]],
    [[20, 360, 20], [500, 1_000, 20]],
  ]) {
    const estimator = createPhysicalStateEstimator(0)
    for (const [from, to, step] of chunks) feed(estimator, from, to, 0, step)
    assert.deepEqual(estimator.evaluate(1_000), {
      status: 'evaluated', evaluatedAtMs: 1_000, rms: null, stationaryRms: undefined, classificationRms: null,
      classifiedState: 'unknown', stabilizedState: 'unknown',
    })
  }

  const estimator = createPhysicalStateEstimator(0)
  feed(estimator, 0, 0, 2)
  feed(estimator, 100, 900, 2)
  assert.equal(estimator.evaluate(1_000).classifiedState, 'walking')

  const atFortyHz = createPhysicalStateEstimator(0)
  feed(atFortyHz, 0, 1_000, 2, 25)
  assert.equal(atFortyHz.evaluate(1_000).stationaryRms, 2)
})

test('warm-up does not delay evaluation at the end of the first full window', () => {
  const estimator = createPhysicalStateEstimator(1_000)
  const evaluateThrough = sampleStream(estimator, 1_000)
  for (let atMs = 1_000; atMs <= 1_980; atMs += 20) {
    assert.deepEqual(evaluateThrough(atMs), { status: 'warming-up' })
  }
  feed(estimator, 1_995, 1_995, 2)
  assert.deepEqual(estimator.evaluate(1_995), { status: 'warming-up' })
  const first = evaluateThrough(2_000)
  assert.equal(first.status, 'evaluated')
  assert.equal(first.classifiedState, 'walking')
  assert.equal(first.stabilizedState, 'unknown')
})

test('uses a healthy 400 ms window to detect a stop before the long window clears', () => {
  const estimator = createPhysicalStateEstimator(0)
  const evaluateThrough = sampleStream(estimator)
  evaluateThrough(1_000, 4)
  evaluateThrough(1_200, 4)
  assert.equal(evaluateThrough(1_400, 4).stabilizedState, 'running')
  evaluateThrough(1_600, 0)
  assert.deepEqual(evaluateThrough(1_800, 0), {
    status: 'evaluated', evaluatedAtMs: 1_800, rms: 4 * Math.sqrt(30 / 50), stationaryRms: 0, classificationRms: 0,
    classifiedState: 'stationary', stabilizedState: 'running',
  })
  assert.equal(evaluateThrough(2_000, 0).stabilizedState, 'running')
  assert.equal(evaluateThrough(2_200, 0).stabilizedState, 'stationary')

  const sparseStop = createPhysicalStateEstimator(0)
  feed(sparseStop, 0, 600, 4, 10)
  feed(sparseStop, 630, 990, 0, 30)
  const missingShortSamples = sparseStop.evaluate(1_000)
  assert.equal(missingShortSamples.classifiedState, 'running')
  assert.equal(missingShortSamples.stationaryRms, null)
  assert.equal(estimator.evaluate(2_400).stationaryRms, undefined)
})

test('requires an intermediate confirmation and resets on a gap over 600 ms or an unusable window', () => {
  const estimator = createPhysicalStateEstimator(0)
  const evaluateThrough = sampleStream(estimator)
  assert.equal(evaluateThrough(1_000).stabilizedState, 'unknown')
  const second = evaluateThrough(1_550)
  assert.equal(second.classifiedState, 'walking')
  assert.equal(second.stabilizedState, 'unknown')
  assert.equal(evaluateThrough(1_750).stabilizedState, 'walking')
  assert.equal(evaluateThrough(1_999).stabilizedState, 'walking')
  const afterGap = evaluateThrough(2_600)
  assert.equal(afterGap.classifiedState, 'walking')
  assert.equal(afterGap.stabilizedState, 'unknown')

  assert.equal(evaluateThrough(2_800).stabilizedState, 'unknown')
  assert.equal(evaluateThrough(3_000).stabilizedState, 'walking')
  assert.equal(estimator.evaluate(3_200).stabilizedState, 'unknown')

  const resumed = sampleStream(estimator, 3_220)
  assert.equal(resumed(4_200).classifiedState, 'walking')
  assert.equal(resumed(4_400).stabilizedState, 'unknown')
  assert.equal(resumed(4_600).stabilizedState, 'walking')
})

test('skipped and completed evaluations leave room for late samples in the window', () => {
  const estimator = createPhysicalStateEstimator(0)
  const appendAt = (receivedAtMs) => estimator.append({ receivedAtMs, x: 2, y: 0, z: 0 })
  feed(estimator, 0, 980, 2)
  assert.equal(estimator.evaluate(1_000).classifiedState, 'walking')
  assert.equal(appendAt(990), 'accepted')
  assert.equal(estimator.evaluate(1_199.8).status, 'skipped')
  assert.equal(appendAt(1_000), 'accepted')
  feed(estimator, 1_020, 1_200, 2)
  assert.equal(estimator.evaluate(1_200).classifiedState, 'walking')
})

test('invalid inputs and duplicate timestamps do not affect valid sample history', () => {
  assert.throws(() => createPhysicalStateEstimator(-1), RangeError)
  const estimator = createPhysicalStateEstimator(100)
  const append = (receivedAtMs, x = 0) => estimator.append({ receivedAtMs, x, y: 0, z: 0 })
  assert.equal(estimator.evaluate(Infinity).status, 'invalid-time')
  assert.equal(append(99), 'ignored')
  assert.equal(append(NaN), 'invalid')
  feed(estimator, 100, 1_100, 0, 25)
  assert.equal(append(5_000, NaN), 'invalid')
  assert.equal(append(1_100, 5), 'ignored')
  assert.equal(append(1_099), 'ignored')
  assert.equal(estimator.evaluate(1_100).rms, 0)

  const sparse = createPhysicalStateEstimator(0)
  for (let i = 0; i < 40; i++) feed(sparse, 100, 1_000, 2, 100)
  assert.equal(sparse.evaluate(1_000).classifiedState, 'unknown')
})

test('finite extreme acceleration stays usable for RMS classification', () => {
  const estimator = createPhysicalStateEstimator(0)
  for (let receivedAtMs = 0; receivedAtMs <= 1_000; receivedAtMs += 25) {
    const axis = Number.MAX_VALUE
    assert.equal(estimator.append({ receivedAtMs, x: axis, y: axis, z: axis }), 'accepted')
  }
  const estimate = estimator.evaluate(1_000)
  assert.equal(estimate.rms, Number.MAX_VALUE)
  assert.equal(estimate.classifiedState, 'running')
})

test('slightly early evaluations do not discard a pending candidate', () => {
  for (const middleTimes of [[1_199, 1_400], [1_200, 1_399]]) {
    const evaluateThrough = sampleStream(createPhysicalStateEstimator(0))
    assert.equal(evaluateThrough(1_000).stabilizedState, 'unknown')
    for (const atMs of middleTimes) {
      const result = evaluateThrough(atMs)
      assert.notEqual(result.status, 'invalid-time')
      assert.notEqual(result.stabilizedState, 'walking')
    }
    assert.equal(evaluateThrough(1_600).stabilizedState, 'walking')
  }
})

test('a future sample does not enter an earlier evaluation', () => {
  for (const futureAtMs of [1_005, 1_101]) {
    const estimator = createPhysicalStateEstimator(0)
    feed(estimator, 0, 1_000, 2, 25)
    feed(estimator, futureAtMs, futureAtMs, 10)
    assert.equal(estimator.evaluate(1_000).rms, 2)
    assert.equal(estimator.evaluate(999).status, 'invalid-time')
    assert.equal(estimator.evaluate(1_199).status, 'skipped')
  }
})

test('allows a gap of 100 ms at either end of the window', () => {
  for (const [firstAtMs, lastAtMs, state] of [
    [100, 1_000, 'walking'], [101, 1_000, 'unknown'],
    [0, 900, 'walking'], [0, 899, 'unknown'],
  ]) {
    const estimator = createPhysicalStateEstimator(0)
    feed(estimator, firstAtMs, lastAtMs, 2, 10)
    feed(estimator, lastAtMs, lastAtMs, 2)
    assert.equal(estimator.evaluate(1_000).classifiedState, state)
  }
})

test('the existing estimator resumes classification when a short gap leaves the window', () => {
  const estimator = createPhysicalStateEstimator(0)
  assert.equal(sampleStream(estimator)(2_000).classifiedState, 'walking')
  const evaluateThrough = sampleStream(estimator, 2_200)
  for (const atMs of [2_200, 2_500, 2_800]) {
    assert.equal(evaluateThrough(atMs).classifiedState, 'unknown')
  }
  const resumed = evaluateThrough(3_100)
  assert.equal(resumed.classifiedState, 'walking')
  assert.equal(resumed.stabilizedState, 'unknown')
})

test('prunes stale history even if evaluation has not started', () => {
  const estimator = createPhysicalStateEstimator(0)
  feed(estimator, 0, 2_000, 2)
  assert.equal(estimator.evaluate(1_899).status, 'invalid-time')
  assert.equal(estimator.evaluate(1_900).rms, 2)
  feed(estimator, 2_020, 4_000, 2)
  assert.equal(estimator.evaluate(2_500).status, 'invalid-time')
  assert.equal(estimator.evaluate(4_000).rms, 2)
})

test('sample-driven evaluations confirm a candidate within two sample intervals of 400 ms', () => {
  const estimator = createPhysicalStateEstimator(0)
  const sampleIntervalMs = 1_000 / 60
  let firstWalkingAtMs
  for (let index = 0; index <= 120; index++) {
    const receivedAtMs = index * sampleIntervalMs
    estimator.append({ receivedAtMs, x: 2, y: 0, z: 0 })
    const result = estimator.evaluate(receivedAtMs)
    if (result.status !== 'evaluated' || result.classifiedState !== 'walking') continue
    firstWalkingAtMs ??= receivedAtMs
    if (result.stabilizedState === 'walking') {
      const elapsedMs = receivedAtMs - firstWalkingAtMs
      assert.ok(elapsedMs >= 400 && elapsedMs <= 400 + 2 * sampleIntervalMs)
      return
    }
  }
  assert.fail('The walking candidate never stabilized')
})

test('overflow invalidates an evaluation shortly before the latest sample', () => {
  const estimator = createPhysicalStateEstimator(0)
  const evaluateThrough = sampleStream(estimator)
  evaluateThrough(1_000)
  evaluateThrough(1_200)
  assert.equal(evaluateThrough(1_800).stabilizedState, 'walking')

  for (let index = 0; index <= 1_024; index++) {
    estimator.append({ receivedAtMs: 2_000 + index * 50 / 1_024, x: 2, y: 0, z: 0 })
  }
  feed(estimator, 2_116, 2_116, 2)
  const current = estimator.evaluate(2_110)
  assert.equal(current.status, 'evaluated')
  assert.equal(current.rms, null)
  assert.equal(current.stabilizedState, 'unknown')
  feed(estimator, 2_136, 3_116, 2)
  assert.equal(estimator.evaluate(3_116).classifiedState, 'walking')
})
