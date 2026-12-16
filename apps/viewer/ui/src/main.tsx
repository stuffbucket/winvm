import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { App } from "./App"
import { fixtureLabel, migrateMcpServers, showWindow } from "./backend"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { SHOW_WINDOW_DELAY_MS } from "./constants"
import { t } from "./i18n"
import { osKind } from "./platform"

document.documentElement.dataset.os = osKind()

async function bootstrap(): Promise<void> {
  const root = document.getElementById("root")
  if (root === null) throw new Error("index.html has no #root")
  const label = await fixtureLabel().catch(() => null)
  if (label === null) void migrateMcpServers()
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary title={t("error.crash")}>
        <App fixtureLabel={label} />
      </ErrorBoundary>
    </StrictMode>,
  )
  setTimeout(showWindow, SHOW_WINDOW_DELAY_MS)
}

void bootstrap()
