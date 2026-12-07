'use client'

import { useSyncExternalStore } from 'react'
import type { Moada, MoadaSnapshot } from './index.ts'

const serverSnapshot: MoadaSnapshot = Object.freeze({
  status: 'idle',
  physicalState: 'unknown',
  displayMode: 'normal',
})
const getServerSnapshot = () => serverSnapshot

export function useMoada(moada: Moada): MoadaSnapshot {
  return useSyncExternalStore(moada.subscribe, moada.getSnapshot, getServerSnapshot)
}
