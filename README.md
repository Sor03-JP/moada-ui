# moada-ui

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/logo-full-white.png">
  <img src="./docs/logo-full-black.png" alt="Moada UI logo" width="320">
</picture>

Headless UI library for motion-adaptive web interfaces. Moada UI uses device motion to report a display mode. Your app controls the layout and CSS.

## Install

```sh
npm install moada-ui
# or
pnpm add moada-ui
yarn add moada-ui
```

The package ships JavaScript ES modules and TypeScript declarations. React 18 or 19 is optional and only needed for `moada-ui/react`.

## Use with JavaScript or TypeScript

In a web app that resolves npm imports, add controls and a panel that can use the current display mode.

```html
<button id="adapt-on" type="button">Enable motion</button>
<button id="adapt-off" type="button">Disable motion</button>
<p id="adapt-status" role="status"></p>
<section id="adaptive-panel" data-display-mode="normal">Departure in 3 minutes</section>
```

```css
#adaptive-panel[data-display-mode='walking'] { font-size: 1.25rem; }
#adaptive-panel[data-display-mode='running'] { font-size: 1.5rem; }
```

```js
import { createMoada } from 'moada-ui'

const moada = createMoada()
const enable = document.querySelector('#adapt-on')
const disable = document.querySelector('#adapt-off')
const notice = document.querySelector('#adapt-status')
const panel = document.querySelector('#adaptive-panel')
const messages = {
  requesting: 'Waiting for motion data…',
  denied: 'Motion sensor access was denied.',
  unavailable: 'Motion sensors are unavailable.',
}

function render() {
  const { displayMode, status } = moada.getSnapshot()
  panel.dataset.displayMode = displayMode
  const message = messages[status] ?? ''
  if (notice.textContent !== message) notice.textContent = message
}

const unsubscribe = moada.subscribe(render)
render()
enable.onclick = () => void moada.start()
disable.onclick = () => moada.stop()

export function disposeMotion() {
  unsubscribe()
  moada.stop()
  enable.onclick = null
  disable.onclick = null
}
```

Serve the app over HTTPS on a supported phone and call `start()` directly from the enable button. The normal display remains usable if access is denied or unavailable. Call `disposeMotion()` when removing this view.

## Adjust sensitivity

The initial RMS thresholds are 0.8 m/s² for walking and 3.4 m/s² for running. Use `moada.setOptions({ walkingThreshold: 0.9 })` to update one threshold, or `moada.resetOptions()` to restore both defaults. Both values must be finite and positive, and the walking threshold must be lower than the running threshold. Invalid values raise `RangeError` before settings are applied.

For coding agents, the package includes [SKILL.md](./SKILL.md). Point the agent to `node_modules/moada-ui/SKILL.md` when asking it to integrate or troubleshoot Moada UI.

## Try the demo

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. To test motion on a phone, run `npm run build` and serve `dist/` over HTTPS.
Select **Enable motion**, grant sensor access if prompted, and check the current physical state and display mode.

To reproduce an interruption without a motion sensor, select **Simulate walking** and wait for the walking display. Select **Pause simulated input** and watch the display return to normal, then select **Resume simulated input** to watch it adapt again.

The live demo calls `createMoada()`, reads `getSnapshot()` on startup, and uses `subscribe()` to update the page when the snapshot changes.
`start()` and `stop()` control sensor acquisition.

## Inspect motion diagnostics

Select **Read diagnostics** in the demo after walking, running, or pausing the simulation.
In your app, call `moada.getDiagnostics()` to read the latest 100 evaluation and display-hold entries, the last issue, and the active settings.
For each evaluation, compare the RMS used for classification, the classified state, the stabilized state, and the display mode.

Times are milliseconds since the latest start attempt. An `ongoing` issue remains unresolved, including while the tab is hidden or after a start fails. A newly accepted valid sample marks the issue `recovered`. Calling `stop()` marks an unresolved issue `stopped`.
An interruption records the sample deadline. When a display hold ends during an evaluation, that evaluation records the RMS and the return to normal. Otherwise, a `hold-ended` entry records the return.
You can still read diagnostics after stopping. A new start clears the diagnostics, and a threshold change clears the evaluation history.

## Use with React

`useMoada(moada)` reads the current snapshot and updates the component when it changes. It uses a normal display during server rendering and the first hydration render. The component that owns the Moada instance decides when to start and stop acquisition.

```jsx
import { useEffect, useState } from 'react'
import { createMoada } from 'moada-ui'
import { useMoada } from 'moada-ui/react'

export function MotionPanel() {
  const [moada] = useState(() => createMoada())
  const { displayMode, status } = useMoada(moada)

  useEffect(() => () => moada.stop(), [moada])

  return (
    <section data-display-mode={displayMode}>
      <button onClick={() => void moada.start()}>Enable motion</button>
      <button onClick={() => moada.stop()}>Disable motion</button>
      <p role="status">{status}</p>
    </section>
  )
}
```
