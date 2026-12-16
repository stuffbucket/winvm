import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { cliError, errorMessage, winvm } from "../../backend"
import { cliFailure } from "../../components/settings/save"
import { t } from "../../i18n"
import type { Phase } from "../../model"
import {
  infoArgs,
  type MachineInfo,
  parseMachineInfo,
  type Size,
  sizeArgs,
} from "./info"

export interface MachineInfoView {
  readonly info: MachineInfo | null
  readonly error: string | null
  readonly working: boolean
  readonly setSize: (change: Partial<Size>) => Promise<void>
}

export function useMachineInfo(
  instance: string | null,
  phase: Phase | null,
  guestReady: boolean,
  active: boolean,
): MachineInfoView {
  const [info, setInfo] = useState<MachineInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  const shown = useRef(instance)
  shown.current = instance
  const reads = useRef(0)
  const infoFor = useRef(instance)

  useEffect(() => {
    if (infoFor.current === instance) return
    infoFor.current = instance
    setInfo(null)
    setError(null)
  }, [instance])

  const read = useCallback(async (name: string): Promise<void> => {
    const n = ++reads.current
    try {
      const out = await winvm(...infoArgs(name))
      if (n !== reads.current || shown.current !== name) return
      const got = out.code === 0 ? parseMachineInfo(out.stdout) : null
      if (got !== null) setInfo(got)
      setError(got === null ? cliError(out) || t("hardware.readError") : null)
    } catch (e: unknown) {
      if (n !== reads.current || shown.current !== name) return
      setError(errorMessage(e) || t("hardware.readError"))
    }
  }, [])

  const query = useMemo(
    () =>
      active && instance !== null ? { instance, phase, guestReady } : null,
    [active, instance, phase, guestReady],
  )
  useEffect(() => {
    if (query !== null) void read(query.instance)
  }, [query, read])

  const setSize = useCallback(
    async (change: Partial<Size>): Promise<void> => {
      const name = shown.current
      if (name === null) return
      setWorking(name)
      reads.current++
      try {
        const out = await winvm(...sizeArgs(name, change))
        if (shown.current === name) await read(name)
        if (out.code !== 0) throw cliFailure(t("hardware.changeError"), out)
      } finally {
        setWorking((w) => (w === name ? null : w))
      }
    },
    [read],
  )

  return {
    info,
    error,
    working: working !== null && working === instance,
    setSize,
  }
}
