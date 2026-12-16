import { act } from "react"

export const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0))
  })
}

export function row(host: ParentNode, label: string): HTMLElement {
  const found = [...host.querySelectorAll<HTMLElement>(".settings-row")].find(
    (r) => r.querySelector(".settings-row__label")?.textContent === label,
  )
  if (found === undefined) throw new Error(`no row "${label}"`)
  return found
}

export function switchIn(host: ParentNode, label: string): HTMLElement {
  const s = row(host, label).querySelector<HTMLElement>('[role="switch"]')
  if (s === null) throw new Error(`no switch in "${label}"`)
  return s
}

export const checked = (el: HTMLElement): boolean =>
  el.getAttribute("aria-checked") === "true"

export const statusOf = (host: ParentNode, label: string): string =>
  row(host, label).querySelector(".save-status")?.textContent ?? ""

export const problemOf = (host: ParentNode, label: string): string =>
  row(host, label).querySelector(".problem-note")?.textContent ?? ""

export function button(host: ParentNode, name: string): HTMLButtonElement {
  const b = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (x) => x.textContent === name || x.getAttribute("aria-label") === name,
  )
  if (b === undefined) throw new Error(`no button "${name}"`)
  return b
}

export async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click()
    await Promise.resolve()
  })
  await settle()
}

export async function press(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    )
    el.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, button: 0 }),
    )
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }))
    await Promise.resolve()
  })
  await settle()
}

export const tabNamed = (host: ParentNode, name: string): HTMLElement => {
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (x) => x.textContent === name,
  )
  if (tab === undefined) throw new Error(`no tab "${name}"`)
  return tab
}

export const selectedTab = (host: ParentNode): string =>
  host.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? ""
