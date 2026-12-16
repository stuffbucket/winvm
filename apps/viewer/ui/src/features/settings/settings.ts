import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import { cliError, errorMessage, outputText, winvm } from "../../backend"
import {
  cliFailure,
  failure,
  type Problem,
} from "../../components/settings/save"
import { t } from "../../i18n"

const Settings = z.object({
  "viewer.pauseOverlay": z.boolean(),
  "notifications.agentAccess": z.boolean(),
  "notifications.updates": z.boolean(),
})
export type ViewerSettings = z.infer<typeof Settings>
export type SettingKey = keyof ViewerSettings

export function parseSettings(stdout: string): ViewerSettings | null {
  try {
    return Settings.safeParse(JSON.parse(stdout)).data ?? null
  } catch {
    return null
  }
}

export const settingArgs = (key: SettingKey, on: boolean): string[] => [
  "settings",
  `${key}=${String(on)}`,
  "--json",
]

export interface SettingsView {
  readonly settings: ViewerSettings | null
  readonly problem: Problem | null
  readonly reload: () => void
  readonly write: (key: SettingKey, on: boolean) => Promise<void>
}

export function useViewerSettings(): SettingsView {
  const [settings, setSettings] = useState<ViewerSettings | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [reads, setReads] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads is the count reload raises to read the settings again
  useEffect(() => {
    let gone = false
    setProblem(null)
    winvm("settings", "--json").then(
      (out) => {
        if (gone) return
        const got = out.code === 0 ? parseSettings(out.stdout) : null
        if (got !== null) setSettings(got)
        else
          setProblem({
            tone: "error",
            message: t("settings.loadFailed"),
            detail: cliError(out) || null,
          })
      },
      (e: unknown) => {
        if (!gone)
          setProblem({
            tone: "error",
            message: t("settings.loadFailed"),
            detail: errorMessage(e) || null,
          })
      },
    )
    return () => {
      gone = true
    }
  }, [reads])
  const reload = useCallback(() => {
    setReads((n) => n + 1)
  }, [])
  const write = useCallback(
    async (key: SettingKey, on: boolean): Promise<void> => {
      const out = await winvm(...settingArgs(key, on))
      if (out.code !== 0) throw cliFailure(t("settings.failed"), out)
      const got = parseSettings(out.stdout)
      if (got === null) throw failure(t("settings.failed"), outputText(out))
      if (alive.current) {
        setSettings(got)
        setProblem(null)
      }
    },
    [],
  )
  return { settings, problem, reload, write }
}
