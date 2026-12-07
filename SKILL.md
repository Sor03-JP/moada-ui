---
name: moada-ui
description: Integrate Moada UI into vanilla JavaScript, TypeScript, or React apps that adapt their display to device motion. Use when adding motion controls, tuning sensitivity, or diagnosing a display that fails to adapt.
---

# Integrate Moada UI

Read the installed package's `README.md` for the HTML, CSS, and React examples. Use `createMoada()` from `moada-ui`. In React 18 or 19, pass the stable instance to `useMoada(moada)` from `moada-ui/react`. The app owns the layout and CSS.

## Start and stop

- Call `start()` directly from a user gesture in a secure browser context so the browser can request motion access. Show feedback for `requesting`, `denied`, and `unavailable`. Keep the normal display usable if access fails.
- Set `data-display-mode` to `getSnapshot().displayMode` and match `normal`, `walking`, and `running` in CSS. The public mode already accounts for stabilization, interruptions, and fallback timing.
- In JavaScript, render the initial snapshot and use the cleanup returned by `subscribe(listener)` when the view is removed. In React, the hook handles registration and cleanup. The owner calls `stop()` when the user disables motion or the owner is removed.

## Tune or inspect

- Begin with the defaults or pass initial thresholds to `createMoada({ walkingThreshold: 0.9 })`. Use `moada.setOptions()` with either threshold or both, such as `moada.setOptions({ walkingThreshold: 0.9, runningThreshold: 3.6 })`.
- Thresholds are measured in m/s². Both must be finite and positive, with the walking threshold below the running threshold. Use `moada.resetOptions()` to restore both defaults.
- Read `getDiagnostics()` after trying the controls. Check `lastIssue` for acquisition problems. In `history`, compare the classification RMS, classified state, stabilized state, and display mode in that order. If the display mode changed, inspect the app's CSS and rendering.
