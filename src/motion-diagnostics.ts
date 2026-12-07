import type { DeviceMotionNotification } from './device-motion.ts'
import type { defaultThresholds } from './moada-options.ts'
import type { DisplayMode } from './moada.ts'
import { STABLE_DURATION_MS, type PhysicalState } from './physical-state-estimation.ts'

const HISTORY_LIMIT = 100

export interface MoadaDiagnosticEntry {
  readonly type: 'evaluation' | 'hold-ended'
  readonly atMs: number
  readonly rms: number | null
  readonly classifiedState: PhysicalState
  readonly stabilizedState: PhysicalState
  readonly displayMode: DisplayMode
}

export interface MoadaDiagnosticIssue {
  readonly atMs: number
  readonly reason: Extract<DeviceMotionNotification, { type: 'start-failure' }>['reason'] | 'motion-interrupted'
  readonly status: 'ongoing' | 'recovered' | 'stopped'
  readonly errorName?: string
}

export interface MoadaDiagnostics {
  readonly history: readonly MoadaDiagnosticEntry[]
  readonly lastIssue: MoadaDiagnosticIssue | null
  readonly settings: typeof defaultThresholds & { readonly stableDurationMs: number }
}

export function createMotionDiagnostics(startedAtMs = 0) {
  const history: MoadaDiagnosticEntry[] = []
  let lastIssue: MoadaDiagnosticIssue | null = null

  return {
    record(entry: MoadaDiagnosticEntry) {
      if (history.length === HISTORY_LIMIT) history.shift()
      history.push(Object.freeze({ ...entry, atMs: entry.atMs - startedAtMs }))
    },
    clearHistory() { history.length = 0 },
    reportIssue(atMs: number, reason: MoadaDiagnosticIssue['reason'], errorName?: string) {
      if (lastIssue?.status === 'ongoing' && (lastIssue.reason === reason
        || (reason === 'motion-interrupted' && lastIssue.reason === 'invalid-acceleration'))) return

      lastIssue = Object.freeze({
        atMs: atMs - startedAtMs,
        reason,
        status: 'ongoing',
        ...(errorName === undefined ? {} : { errorName }),
      })
    },
    finishIssue(status: 'recovered' | 'stopped') {
      if (lastIssue?.status === 'ongoing') lastIssue = Object.freeze({ ...lastIssue, status })
    },
    read(thresholds: typeof defaultThresholds): MoadaDiagnostics {
      return Object.freeze({
        history: Object.freeze(history.slice()),
        lastIssue,
        settings: Object.freeze({ ...thresholds, stableDurationMs: STABLE_DURATION_MS }),
      })
    },
  }
}
