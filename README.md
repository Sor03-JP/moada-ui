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
