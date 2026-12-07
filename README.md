# moada-ui
Headless UI library for motion-adaptive web interfaces

## Try the demo

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. To test motion on a phone, run `npm run build` and serve `dist/` over HTTPS.
Select **Enable motion**, grant sensor access if prompted, and check the current physical state and display mode.

The demo calls `createMoada()`, reads `getSnapshot()` on startup, and uses `subscribe()` to update the page when the snapshot changes.
`start()` and `stop()` control sensor acquisition.
