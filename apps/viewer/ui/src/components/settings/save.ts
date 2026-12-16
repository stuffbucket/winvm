import { useCallback, useEffect, useRef, useState } from "react"

import { cliError, errorMessage, type Output } from "../../backend"

const SAVED_MS = 2000

export interface Problem {
  readonly tone: "error" | "notice"
  readonly message: string
  readonly detail: string | null
}

export type SaveState =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | { readonly kind: "confirming" }
  | { readonly kind: "saved" }
  | { readonly kind: "failed"; readonly problem: Problem }

export class SaveFailure extends Error {
  readonly problem: Problem

  constructor(problem: Problem) {
    super(problem.message)
    this.problem = problem
  }
}

export const failure = (message: string, detail: string | null = null) =>
  new SaveFailure({ tone: "error", message, detail: detail || null })

export const cliFailure = (message: string, out: Output): SaveFailure =>
  failure(message, cliError(out))

export interface Save {
  readonly state: SaveState
  readonly busy: boolean
  run(
    task: (confirming: () => void) => Promise<void>,
    message: string,
  ): Promise<boolean>
}

const IDLE: SaveState = { kind: "idle" }

export function useSave(): Save {
  const [state, setState] = useState<SaveState>(IDLE)
  const running = useRef(false)
  const alive = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(timer.current)
    }
  }, [])
  const run = useCallback(
    async (
      task: (confirming: () => void) => Promise<void>,
      message: string,
    ): Promise<boolean> => {
      if (running.current) return false
      running.current = true
      clearTimeout(timer.current)
      setState({ kind: "saving" })
      try {
        await task(() => {
          if (alive.current) setState({ kind: "confirming" })
        })
        if (!alive.current) return true
        setState({ kind: "saved" })
        timer.current = setTimeout(() => {
          setState(IDLE)
        }, SAVED_MS)
        return true
      } catch (e: unknown) {
        if (alive.current)
          setState({
            kind: "failed",
            problem:
              e instanceof SaveFailure
                ? e.problem
                : { tone: "error", message, detail: errorMessage(e) || null },
          })
        return false
      } finally {
        running.current = false
      }
    },
    [],
  )
  return {
    state,
    busy: state.kind === "saving" || state.kind === "confirming",
    run,
  }
}
