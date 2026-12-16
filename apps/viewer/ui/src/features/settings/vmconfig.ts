import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

import { cliError, errorMessage, outputText, winvm } from "../../backend"
import {
  cliFailure,
  failure,
  type Problem,
} from "../../components/settings/save"
import { t } from "../../i18n"

const Config = z.record(
  z.string(),
  z.union([z.boolean(), z.number(), z.string()]),
)
export type VmConfig = z.infer<typeof Config>

export function parseConfig(stdout: string): VmConfig | null {
  try {
    return Config.safeParse(JSON.parse(stdout)).data ?? null
  } catch {
    return null
  }
}

export const configArgs = (
  instance: string,
  ...assignments: readonly string[]
): string[] => ["config", "-i", instance, ...assignments, "--json"]

export interface VmConfigView {
  readonly config: VmConfig | null
  readonly problem: Problem | null
  readonly reload: () => void
  readonly set: (key: string, value: boolean | number) => Promise<void>
}

export function useVmConfig(instance: string | null): VmConfigView {
  const [config, setConfig] = useState<VmConfig | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [reads, setReads] = useState(0)
  const shown = useRef(instance)
  shown.current = instance
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads is the count reload raises to read the settings again
  useEffect(() => {
    let gone = false
    setConfig(null)
    setProblem(null)
    if (instance === null) return
    const failed = (detail: string): void => {
      if (!gone)
        setProblem({
          tone: "error",
          message: t("settings.vmLoadFailed", { vm: instance }),
          detail: detail || null,
        })
    }
    winvm(...configArgs(instance)).then(
      (out) => {
        if (gone) return
        const got = out.code === 0 ? parseConfig(out.stdout) : null
        if (got === null) failed(cliError(out))
        else setConfig(got)
      },
      (e: unknown) => {
        failed(errorMessage(e))
      },
    )
    return () => {
      gone = true
    }
  }, [instance, reads])
  const reload = useCallback(() => {
    setReads((n) => n + 1)
  }, [])
  const set = useCallback(
    async (key: string, value: boolean | number): Promise<void> => {
      if (instance === null) return
      const out = await winvm(
        ...configArgs(instance, `${key}=${String(value)}`),
      )
      if (out.code !== 0) throw cliFailure(t("settings.failed"), out)
      const got = parseConfig(out.stdout)
      if (got === null) throw failure(t("settings.failed"), outputText(out))
      if (shown.current === instance) setConfig(got)
    },
    [instance],
  )
  return { config, problem, reload, set }
}
