import { createMoada, type MoadaStatus } from '../src/index.ts'

const moada = createMoada()
const enable = document.querySelector<HTMLButtonElement>('#adapt-on')!
const disable = document.querySelector<HTMLButtonElement>('#adapt-off')!
const statusNotice = document.querySelector('#adapt-status')!
const physicalStateLabel = document.querySelector('#physical-state')!
const displayModeLabel = document.querySelector('#display-mode')!

const messages: Record<MoadaStatus, string> = {
  idle: 'Motion adaptation is off.',
  requesting: 'Waiting for motion sensor data…',
  active: 'Motion adaptation is on.',
  denied: 'Motion sensor access was denied.',
  unavailable: 'Motion sensors could not be used. Open this demo over HTTPS on a supported phone.',
}

function render() {
  const { status, physicalState, displayMode } = moada.getSnapshot()
  const enabled = status === 'active' || status === 'requesting'
  enable.disabled = enabled
  disable.disabled = !enabled
  document.body.dataset.displayMode = displayMode
  if (statusNotice.textContent !== messages[status]) statusNotice.textContent = messages[status]
  physicalStateLabel.textContent = physicalState
  displayModeLabel.textContent = displayMode
}

moada.subscribe(render)
render()
enable.onclick = () => { void moada.start() }
disable.onclick = () => moada.stop()
