# moada-ui
Headless UI library for motion-adaptive web interfaces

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
