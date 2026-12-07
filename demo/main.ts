import { createMoada, type MoadaStatus } from '../src/index.ts'
import { createMoadaWithMotionSource } from '../src/moada.ts'

const live = createMoada()
let moada = live
const enable = document.querySelector<HTMLButtonElement>('#adapt-on')!
const disable = document.querySelector<HTMLButtonElement>('#adapt-off')!
const simulate = document.querySelector<HTMLButtonElement>('#simulate-walking')!
const pause = document.querySelector<HTMLButtonElement>('#pause-simulation')!
const statusNotice = document.querySelector('#adapt-status')!
const physicalStateLabel = document.querySelector('#physical-state')!
const displayModeLabel = document.querySelector('#display-mode')!
const readDiagnostics = document.querySelector<HTMLButtonElement>('#read-diagnostics')!
const diagnosticsOutput = document.querySelector<HTMLPreElement>('#motion-diagnostics')!

const messages: Record<MoadaStatus, string> = {
  idle: 'Motion adaptation is off.',
  requesting: 'Waiting for motion sensor data…',
  active: 'Motion adaptation is on.',
  denied: 'Motion sensor access was denied.',
  unavailable: 'Motion sensors could not be used. Open this demo over HTTPS on a supported phone.',
}

let paused = false
const simulation = createMoadaWithMotionSource((notify) => {
  let started: Promise<'active'> | undefined
  let timer: number | undefined

  function emit(type: 'active' | 'sample') {
    notify({ type, sample: { receivedAtMs: performance.now(), x: 2, y: 0, z: 0 } })
  }

  function notifyVisibility() {
    notify({ type: document.visibilityState === 'visible' ? 'visible' : 'hidden', atMs: performance.now() })
  }

  return {
    start() {
      if (started) return started
      const result = Promise.resolve('active' as const)
      started = result
      paused = false
      document.addEventListener('visibilitychange', notifyVisibility)
      timer = window.setInterval(() => {
        if (!paused && document.visibilityState === 'visible') emit('sample')
      }, 20)
      emit('active')
      return result
    },
    stop() {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', notifyVisibility)
      started = undefined
      paused = false
    },
  }
})

function render() {
  const { status, physicalState, displayMode } = moada.getSnapshot()
  const enabled = status === 'active' || status === 'requesting'
  enable.disabled = enabled
  disable.disabled = !enabled
  simulate.disabled = enabled
  pause.disabled = moada !== simulation || !enabled
  pause.textContent = paused ? 'Resume simulated input' : 'Pause simulated input'
  document.body.dataset.displayMode = displayMode
  if (statusNotice.textContent !== messages[status]) statusNotice.textContent = messages[status]
  physicalStateLabel.textContent = physicalState
  displayModeLabel.textContent = displayMode
}

live.subscribe(render)
simulation.subscribe(render)
render()
enable.onclick = () => {
  moada = live
  diagnosticsOutput.hidden = true
  void moada.start()
}
simulate.onclick = () => {
  moada = simulation
  diagnosticsOutput.hidden = true
  void moada.start()
}
pause.onclick = () => {
  paused = !paused
  render()
}
disable.onclick = () => moada.stop()
readDiagnostics.onclick = () => {
  diagnosticsOutput.textContent = JSON.stringify(moada.getDiagnostics(), null, 2)
  diagnosticsOutput.hidden = false
}
