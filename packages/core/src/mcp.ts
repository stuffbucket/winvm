import { readFileSync } from "node:fs"

import {
  type CallToolResult,
  fromJsonSchema,
  type JsonSchemaType,
  McpServer,
  type ServerContext,
  type ToolAnnotations,
} from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"

import * as agent from "./agent"
import { formatListing } from "./agentcmds"
import { type CopyAgent, copyFromWindows, copyToWindows } from "./agentcopy"
import { isMcpTool, type McpTool } from "./agentnames"
import {
  check,
  type Iface,
  type Level,
  type Loaded,
  levelIn,
  loadPolicy,
  type MacDecision,
  type MacGrant,
  macAccess,
  ONLY_USER,
  type Op,
  rulesIn,
} from "./agentpolicy"
import type { Args } from "./args"
import type { Block, Result } from "./cua"
import { Computer, DEFAULT_BOX } from "./cua"
import { Extras, selectorSchema } from "./cuacmds"
import { releaseVersion } from "./identity"
import { keeperFiles, type MacFiles } from "./macfiles"
import {
  agentAccessNotice,
  type Notice,
  type Sent,
  sendNotice,
  unseen,
} from "./notices"
import { listInstances, pathsFor, readMeta } from "./paths"
import * as qemu from "./qemu"
import * as watcher from "./watch"

export interface ScreenLike {
  run(
    action: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<Result>
  display(): Promise<{
    native: { width: number; height: number }
    scale: number
    size: { width: number; height: number }
  }>
  close(): void
}

export interface ExtrasLike {
  run(action: string, input: Readonly<Record<string, unknown>>): Promise<Result>
}

export type AgentLike = CopyAgent & Pick<agent.AgentClient, "exec" | "pwsh">

export interface Guest {
  readonly name: string
  readonly screen: ScreenLike
  readonly extras: ExtrasLike
  agent(): Promise<AgentLike>
  agentIfUp(): Promise<AgentLike | null>
}

export interface InstanceState {
  readonly name: string
  readonly running: boolean
}

export interface Presence {
  readonly exists: boolean
  readonly running: boolean
  readonly others: readonly string[]
}

export type Authorization =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string }

export function authorizeAgentCall(
  iface: Iface,
  instance: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
): Authorization {
  return check(iface, instance, tool, input)
}

export interface Deps {
  presence(name: string): Presence
  instances(): readonly InstanceState[]
  authorize: typeof authorizeAgentCall
  macAccess(instance: string, path: string, op: Op): MacDecision
  macFiles(instance: string, signal?: AbortSignal): Promise<MacFiles>
  notify(notice: Notice): Promise<Sent>
  policy(): Loaded
  guest(name: string): Guest
  active<T>(name: string, work: Promise<T>): Promise<T>
}

export function whyNot(name: string, o: Presence): string | null {
  if (!o.exists) {
    const have =
      o.others.length === 0
        ? "There are no instances yet."
        : `Instances: ${o.others.join(", ")}.`
    return `There is no winvm instance named "${name}". ${have} Pass one as \`instance\`; status lists them.`
  }
  if (!o.running)
    return `Instance ${name} isn't running; start it with winvm start -i ${name}`
  return null
}

export function realDeps(): Deps {
  const guests = new Map<string, { pid: string; guest: Guest }>()
  const qemuPid = (name: string): string => {
    try {
      return readFileSync(pathsFor(name).pid, "utf8").trim()
    } catch {
      return ""
    }
  }
  return {
    presence: (name) => ({
      exists: readMeta(name) !== null,
      running: qemu.isRunning(pathsFor(name)),
      others: listInstances(),
    }),
    instances: () =>
      listInstances().map((name) => ({
        name,
        running: qemu.isRunning(pathsFor(name)),
      })),
    authorize: authorizeAgentCall,
    macAccess: (instance, path, op) => macAccess(instance, path, op),
    macFiles: async (instance, signal) =>
      await keeperFiles(instance, pathsFor(instance), signal),
    notify: async (notice) => await sendNotice(notice),
    policy: () => loadPolicy(),
    guest: (name) => {
      const pid = qemuPid(name)
      const have = guests.get(name)
      if (have !== undefined && have.pid === pid) return have.guest
      have?.guest.screen.close()
      const screen = new Computer(pathsFor(name), DEFAULT_BOX)
      const guest: Guest = {
        name,
        screen,
        extras: new Extras(name, screen),
        agent: async () => await agent.ensure(name),
        agentIfUp: async () => await agent.connect(name, { timeoutMs: 1500 }),
      }
      guests.set(name, { pid, guest })
      return guest
    },
    active: async (name, work) => await watcher.whileActive(name, work),
  }
}

export type Content =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string }

export interface ToolResult {
  readonly content: readonly Content[]
  readonly isError?: boolean
}

type SchemaProperties = Readonly<Record<string, JsonSchemaType>>

interface ToolDef {
  readonly name: McpTool
  readonly title: string
  readonly description: string
  readonly inputSchema: JsonSchemaType
  readonly annotations: ToolAnnotations
}

const xy = {
  x: { type: "number", description: "x in the latest screenshot's pixels" },
  y: { type: "number", description: "y in the latest screenshot's pixels" },
} as const

const modifiersProp = {
  modifiers: {
    type: "string",
    description: 'Keys to hold during the click, e.g. "shift" or "ctrl+shift"',
  },
} as const

const obj = (
  properties: SchemaProperties,
  required: readonly string[] = [],
): JsonSchemaType => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false,
})

const looks = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const
const acts = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const
const changes = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const

export const TOOLS: readonly ToolDef[] = [
  {
    name: "screenshot",
    title: "Take a screenshot",
    description:
      "Take a screenshot of the Windows desktop. Coordinates for click, move, drag and scroll are in this screenshot's pixels " +
      "(large screens are scaled down to fit 1280x800; the result says the scale). Take one first, and again after acting to check the result.",
    inputSchema: obj({}),
    annotations: { title: "Take a screenshot", ...looks },
  },
  {
    name: "click",
    title: "Click",
    description: "Left-click at x,y (screenshot pixels).",
    inputSchema: obj({ ...xy, ...modifiersProp }, ["x", "y"]),
    annotations: { title: "Click", ...acts },
  },
  {
    name: "double_click",
    title: "Double-click",
    description:
      "Double-click at x,y (screenshot pixels), e.g. to open a file or select a word.",
    inputSchema: obj({ ...xy, ...modifiersProp }, ["x", "y"]),
    annotations: { title: "Double-click", ...acts },
  },
  {
    name: "right_click",
    title: "Right-click",
    description:
      "Right-click at x,y (screenshot pixels), usually to open a context menu.",
    inputSchema: obj({ ...xy, ...modifiersProp }, ["x", "y"]),
    annotations: { title: "Right-click", ...acts },
  },
  {
    name: "move",
    title: "Move the pointer",
    description:
      "Move the mouse pointer to x,y (screenshot pixels) without clicking, e.g. to show a tooltip or a hover menu.",
    inputSchema: obj(xy, ["x", "y"]),
    annotations: { title: "Move the pointer", ...acts },
  },
  {
    name: "drag",
    title: "Drag",
    description:
      "Press the left button at x,y, move to to_x,to_y, and release (screenshot pixels). Drags windows, files, sliders and selections.",
    inputSchema: obj(
      {
        ...xy,
        to_x: { type: "number", description: "Where to release: x" },
        to_y: { type: "number", description: "Where to release: y" },
        ...modifiersProp,
      },
      ["x", "y", "to_x", "to_y"],
    ),
    annotations: { title: "Drag", ...acts },
  },
  {
    name: "scroll",
    title: "Scroll",
    description:
      "Turn the mouse wheel, over x,y when given (screenshot pixels), else wherever the pointer is.",
    inputSchema: obj(
      {
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        amount: {
          type: "number",
          description: "Wheel notches, 1-100; default 3",
        },
        x: { type: "number", description: "Optional: x to scroll over" },
        y: { type: "number", description: "Optional: y to scroll over" },
      },
      ["direction"],
    ),
    annotations: { title: "Scroll", ...acts },
  },
  {
    name: "type",
    title: "Type text",
    description:
      "Type text with the keyboard into whatever has focus. US layout, ASCII only. Use \\n for Enter. Click the field first if it might not have focus.",
    inputSchema: obj({ text: { type: "string" } }, ["text"]),
    annotations: { title: "Type text", ...acts },
  },
  {
    name: "key",
    title: "Press keys",
    description:
      'Press a key or a combination, e.g. "Return", "Escape", "Tab", "ctrl+s", "alt+F4", "win+r", "ctrl+alt+delete" ' +
      '("ctrl-alt-delete" works too). Key names follow xdotool: Return, BackSpace, Delete, Page_Down, Up, F5, super (the Windows key).',
    inputSchema: obj(
      {
        keys: {
          type: "string",
          description: 'The key or combination, e.g. "ctrl+c"',
        },
        repeat: {
          type: "number",
          description: "Press it this many times, default 1",
        },
      },
      ["keys"],
    ),
    annotations: { title: "Press keys", ...acts },
  },
  {
    name: "find_and_click",
    title: "Find and click a control",
    description:
      "Click a button, menu item, link, tab or other control by its accessible name (Windows UI Automation), waiting up to 5 s for it. " +
      "More reliable than clicking pixels when the control has a name. Give at least one of name, nameContains or automationId; " +
      "window narrows the search to one window.",
    inputSchema: obj({
      ...selectorSchema,
      button: {
        type: "string",
        enum: ["left", "right", "double"],
        description: "default left",
      },
    }),
    annotations: { title: "Find and click a control", ...acts },
  },
  {
    name: "find_text",
    title: "Find text on the screen",
    description:
      "Find text on the screen by OCR. Returns each matching line with its centre in screenshot pixels, ready to click. " +
      "wait keeps looking for up to that many seconds (max 30), for text that is about to appear.",
    inputSchema: obj(
      {
        text: {
          type: "string",
          description: "The text to find, case-insensitive",
        },
        wait: {
          type: "number",
          description: "Seconds to keep looking, default 0",
        },
      },
      ["text"],
    ),
    annotations: { title: "Find text on the screen", ...looks },
  },
  {
    name: "run",
    title: "Run a command in Windows",
    description:
      "Run a command in Windows and return its exit code and output. It runs as the logged-on user; " +
      "use it for files, settings, installs and scripts rather than clicking through the UI. " +
      "shell: powershell (Windows PowerShell, the default), pwsh (PowerShell 7) or cmd. " +
      "In powershell and pwsh, a GUI program (notepad, an app's .exe) opens on the desktop and the call returns without waiting for it to close; " +
      'to wait, use Start-Process -Wait. cmd waits for it to close unless you start it with start "" notepad. ' +
      "A command still running at timeout_seconds (default 120, max 3600) is killed with its child processes.",
    inputSchema: obj(
      {
        command: { type: "string", description: "The command line or script" },
        shell: {
          type: "string",
          enum: ["powershell", "pwsh", "cmd"],
          description: "default powershell",
        },
        timeout_seconds: {
          type: "number",
          description: "Default 120, max 3600",
        },
        cwd: {
          type: "string",
          description: "Working folder in Windows, e.g. C:\\work",
        },
      },
      ["command"],
    ),
    annotations: {
      title: "Run a command in Windows",
      ...changes,
      openWorldHint: true,
    },
  },
  {
    name: "list_files",
    title: "List a Windows folder",
    description:
      "List a folder in Windows: names, sizes and dates, folders first. With no path, the Desktop. Known folders are listed too.",
    inputSchema: obj({
      path: {
        type: "string",
        description:
          "A Windows path, e.g. C:\\Users\\Administrator\\Documents; default the Desktop",
      },
      hidden: {
        type: "boolean",
        description: "Include hidden and system files",
      },
    }),
    annotations: { title: "List a Windows folder", ...looks },
  },
  {
    name: "copy_to_windows",
    title: "Copy from the Mac into Windows",
    description:
      "Copy a file, or a folder and everything in it, from this Mac into Windows. Folders on the way are created; existing files are replaced.",
    inputSchema: obj(
      {
        mac_path: {
          type: "string",
          description: "An absolute path on the Mac (~ allowed)",
        },
        windows_path: {
          type: "string",
          description: "Where it goes in Windows, e.g. C:\\work\\report.docx",
        },
      },
      ["mac_path", "windows_path"],
    ),
    annotations: { title: "Copy from the Mac into Windows", ...changes },
  },
  {
    name: "copy_from_windows",
    title: "Copy from Windows to the Mac",
    description:
      "Copy a file, or a folder and everything in it, from Windows to this Mac. Existing files on the Mac are replaced.",
    inputSchema: obj(
      {
        windows_path: {
          type: "string",
          description:
            "A Windows path, e.g. C:\\Users\\Administrator\\Desktop\\notes.txt",
        },
        mac_path: {
          type: "string",
          description: "An absolute path on the Mac (~ allowed)",
        },
      },
      ["windows_path", "mac_path"],
    ),
    annotations: { title: "Copy from Windows to the Mac", ...changes },
  },
  {
    name: "status",
    title: "Status",
    description:
      "With no instance, the winvm instances (VMs) on this Mac and whether each is running. " +
      "With instance, whether that VM is running, its screen size and the screenshot size, and its Windows version.",
    inputSchema: obj({}),
    annotations: { title: "Status", ...looks },
  },
]

export class ToolInputError extends Error {}

type Input = Readonly<Record<string, unknown>>

const textResult = (text: string, isError = false): ToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
})

const sdkResult = (result: ToolResult): CallToolResult => ({
  content: result.content.map((block) =>
    block.type === "text"
      ? { type: "text", text: block.text }
      : { type: "image", data: block.data, mimeType: block.mimeType },
  ),
  ...(result.isError === true ? { isError: true } : {}),
})

function need<T extends "string" | "number" | "boolean">(
  input: Input,
  key: string,
  type: T,
  required: true,
): T extends "string" ? string : T extends "number" ? number : boolean
function need<T extends "string" | "number" | "boolean">(
  input: Input,
  key: string,
  type: T,
  required: false,
):
  | (T extends "string" ? string : T extends "number" ? number : boolean)
  | undefined
function need(
  input: Input,
  key: string,
  type: "string" | "number" | "boolean",
  required: boolean,
): unknown {
  const v = input[key]
  if (v === undefined || v === null) {
    if (required) throw new ToolInputError(`${key} is required`)
    return undefined
  }
  if (typeof v !== type || (type === "number" && !Number.isFinite(v)))
    throw new ToolInputError(`${key} must be a ${type}`)
  return v
}

export function normalizeKeys(keys: string): string {
  const k = keys.trim()
  if (k.includes("+") || k.length < 3 || !/[^-]-[^-]/.test(k)) return k
  return k.replace(/(?<=[^-])-(?=[^-])/g, "+")
}

export function clip(s: string, max = 40_000): string {
  if (s.length <= max) return s
  const head = Math.floor(max * 0.25)
  const tail = max - head
  return `${s.slice(0, head)}\n… [${String(s.length - max)} characters left out] …\n${s.slice(s.length - tail)}`
}

const POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
const PWSH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
const CMD = "C:\\Windows\\System32\\cmd.exe"

export const PS_BOOTSTRAP = [
  "$ProgressPreference = 'SilentlyContinue'",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "$__starting = $false",
  "function Start-Process { $global:__starting = $true; try { Microsoft.PowerShell.Management\\Start-Process @args } finally { $global:__starting = $false } }",
  "$ExecutionContext.InvokeCommand.PostCommandLookupAction = {",
  "  param($name, $lookup)",
  "  $exe = $lookup.Command",
  "  if ($global:__starting -or $exe -isnot [System.Management.Automation.ApplicationInfo] -or $exe.Extension -ne '.exe') { return }",
  "  try {",
  "    $head = New-Object byte[] 1024",
  "    $file = [IO.File]::OpenRead($exe.Path)",
  "    try { $null = $file.Read($head, 0, 1024) } finally { $file.Dispose() }",
  "    $pe = [BitConverter]::ToInt32($head, 60)",
  "    if ([BitConverter]::ToUInt16($head, 0) -ne 0x5A4D -or $pe -lt 0 -or $pe -gt 900 -or [BitConverter]::ToUInt16($head, $pe + 92) -ne 2) { return }",
  "  } catch { return }",
  "  $path = $exe.Path",
  "  $lookup.CommandScriptBlock = {",
  "    $line = @($args | ForEach-Object { $a = \"$_\"; if ($a -eq '' -or $a -match '[\\s\"]') { '\"' + ($a -replace '(\\\\*)\"', '$1$1\\\"' -replace '(\\\\+)$', '$1$1') + '\"' } else { $a } }) -join ' '",
  "    $p = if ($line -eq '') { Start-Process $path -PassThru } else { Start-Process $path $line -PassThru }",
  '    "Started $(Split-Path $path -Leaf) (process $($p.Id)); it keeps running. To wait for it to close, use Start-Process -Wait."',
  "  }.GetNewClosure()",
  "}",
  "$__script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((@($input) -join '') + [Console]::In.ReadToEnd()))",
  "try { $__run = [scriptblock]::Create($__script) } catch { [Console]::Error.WriteLine($_.Exception.GetBaseException().Message); exit 1 }",
  "$global:LASTEXITCODE = 0",
  "$__failed = $false",
  "try {",
  "  & $__run 2>&1 | ForEach-Object {",
  "    if ($_ -is [System.Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.ToString()); if ($_.FullyQualifiedErrorId -notlike 'NativeCommandError*') { $__failed = $true } } else { $_ }",
  "  } | Out-String -Stream -Width 200",
  "} catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }",
  "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  "if ($__failed) { exit 1 }",
  "exit 0",
].join("\n")

const ENCODED_BOOTSTRAP = Buffer.from(PS_BOOTSTRAP, "utf16le").toString(
  "base64",
)

export function shellArgv(
  shell: string,
  command: string,
  pwsh = PWSH,
): { argv: string[]; verbatim: boolean; stdin?: string } {
  if (shell === "cmd")
    return {
      argv: [CMD, "/d", "/s", "/c", `"chcp 65001 >nul 2>&1 & ${command}"`],
      verbatim: true,
    }
  return {
    argv: [
      shell === "pwsh" ? pwsh : POWERSHELL,
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      ENCODED_BOOTSTRAP,
    ],
    verbatim: false,
    stdin: Buffer.from(command, "utf8").toString("base64"),
  }
}

export function toContent(blocks: readonly Block[]): Content[] {
  return blocks.map((b) =>
    b.type === "text"
      ? { type: "text", text: b.text }
      : { type: "image", data: b.source.data, mimeType: b.source.media_type },
  )
}

const fromResult = (r: Result): ToolResult => ({
  content: toContent(r.content),
  ...(r.isError ? { isError: true } : {}),
})

const n = (v: number): string => String(Math.round(v))

const copiedText = (c: {
  readonly files: number
  readonly bytes: number
  readonly folder: boolean
}): string =>
  c.folder
    ? `${String(c.files)} files, ${String(c.bytes)} bytes`
    : `${String(c.bytes)} bytes`

export interface ToolProgress {
  readonly progress: number
  readonly total?: number
  readonly message?: string
}

export interface ToolCallContext {
  readonly signal: AbortSignal
  report(progress: ToolProgress): Promise<void>
}

export interface Scope {
  readonly instance: string
  readonly only: boolean
}

const listing = (all: readonly InstanceState[]): string =>
  all.map((i) => `${i.name} (${i.running ? "running" : "stopped"})`).join(", ")

const LEVEL_MEANS: Readonly<Record<Level, string>> = {
  off: "AI agents can't use it",
  observe: "screenshot, find_text, list_files and status",
  interact: "also the mouse and keyboard",
  full: "also run and the copy tools",
}

function accessLine(loaded: Loaded, name: string): string {
  const { level } = levelIn(loaded.policy, "mcp", name)
  const folders =
    level === "full"
      ? `; Mac folders: ${rulesIn(loaded.policy, name)
          .map(
            (r) =>
              `${r.path} (${r.ops.length === 0 ? "no access" : r.ops.join(", ")})`,
          )
          .join(", ")}`
      : ""
  return `AI agent access ${level}: ${LEVEL_MEANS[level]}${folders}`
}

export class Tools {
  private readonly deps: Deps
  readonly scope: Scope | undefined
  private readonly tails = new Map<string, Promise<unknown>>()

  constructor(deps: Deps, scope?: Scope) {
    this.deps = deps
    this.scope = scope
  }

  private async serial<T>(instance: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(instance) ?? Promise.resolve()).then(fn, fn)
    this.tails.set(
      instance,
      next.catch(() => undefined),
    )
    return await next
  }

  private instanceFor(input: Input): string | undefined {
    const named = need(input, "instance", "string", false)
    const given = named === "" ? undefined : named
    if (this.scope === undefined) return given
    if (given === undefined) return this.scope.instance
    if (this.scope.only && given !== this.scope.instance)
      throw new ToolInputError(
        `This server only operates the winvm instance "${this.scope.instance}", not "${given}". Leave instance out, or connect to the winvm MCP server for other VMs.`,
      )
    return given
  }

  async call(
    name: string,
    input: Input,
    context?: ToolCallContext,
  ): Promise<ToolResult> {
    try {
      if (!isMcpTool(name)) throw new ToolInputError(`unknown tool "${name}"`)
      const instance = this.instanceFor(input)
      if (instance === undefined) {
        if (name === "status") return this.listAll()
        const all = this.deps.instances()
        throw new ToolInputError(
          all.length === 0
            ? "Say which VM with `instance`, but there are no winvm instances yet; the user can create one in the winvm app."
            : `Say which VM with \`instance\`: ${listing(all)}. Call status to list them.`,
        )
      }
      const presence = this.deps.presence(instance)
      const why = whyNot(instance, presence)
      if (!presence.exists && why !== null)
        return textResult(why, name !== "status")
      const allowed = this.deps.authorize("mcp", instance, name, input)
      if (!allowed.allowed) return textResult(allowed.reason, true)
      if (why !== null) return textResult(why, name !== "status")
      if (name === "status") return await this.status(instance)
      const g = this.deps.guest(instance)
      return await this.deps.active(
        instance,
        this.dispatch(g, name, input, context),
      )
    } catch (error) {
      return textResult(
        error instanceof Error ? error.message : String(error),
        true,
      )
    }
  }

  private listAll(): ToolResult {
    const all = this.deps.instances()
    if (all.length === 0)
      return textResult(
        "There are no winvm instances on this Mac yet; the user can create one in the winvm app.",
      )
    const loaded = this.deps.policy()
    return textResult(
      [
        "winvm instances on this Mac:",
        ...all.flatMap((i) => [
          `  ${i.name}: ${i.running ? "running" : `stopped (start it with winvm start -i ${i.name})`}`,
          `    ${accessLine(loaded, i.name)}`,
        ]),
        ...(loaded.error === null
          ? []
          : [`AI agent access is off for every VM: ${loaded.error}`]),
        "Pass one as `instance` to the other tools.",
        `What AI agents may do is set for each VM. ${ONLY_USER}`,
      ].join("\n"),
    )
  }

  private async dispatch(
    g: Guest,
    name: Exclude<McpTool, "status">,
    input: Input,
    context?: ToolCallContext,
  ): Promise<ToolResult> {
    const screen = async (
      action: string,
      params: Input,
      done: string,
    ): Promise<ToolResult> => {
      const r = await this.serial(
        g.name,
        async () => await g.screen.run(action, params),
      )
      return r.isError ? fromResult(r) : textResult(done)
    }
    const mods = (): Input => {
      const m = need(input, "modifiers", "string", false)
      return m === undefined || m === "" ? {} : { text: m }
    }
    const macAccessFor = (path: string, op: Op): MacDecision =>
      this.deps.macAccess(g.name, path, op)
    const macFilesFor = async (): Promise<MacFiles> =>
      await this.deps.macFiles(g.name, context?.signal)
    const headsUp = async (
      mac: MacGrant,
      path: string,
    ): Promise<string | null> => {
      const access = {
        instance: g.name,
        tool: name,
        path,
        op: mac.op,
        folders: mac.protectedFolders,
      }
      return unseen(access, await this.deps.notify(agentAccessNotice(access)))
    }
    const copyOptions =
      context === undefined
        ? {}
        : {
            signal: context.signal,
            onFile: async (files: number, bytes: number, path: string) => {
              await context.report({
                progress: files,
                message: `${String(files)} file${files === 1 ? "" : "s"}, ${String(bytes)} bytes: ${path}`,
              })
            },
          }
    switch (name) {
      case "screenshot":
        return await this.serial(g.name, async () => {
          const r = await g.screen.run("screenshot", {})
          if (r.isError) return fromResult(r)
          const d = await g.screen.display()
          const how =
            d.scale < 1
              ? `the screen is ${n(d.native.width)}x${n(d.native.height)}, shown at ${(d.scale * 100).toFixed(0)}% (scale ${d.scale.toFixed(4)})`
              : "full size (scale 1)"
          return {
            content: [
              ...toContent(r.content),
              {
                type: "text",
                text: `Screenshot ${n(d.size.width)}x${n(d.size.height)} of ${g.name}: ${how}. Give x and y in this screenshot's pixels.`,
              },
            ],
          }
        })
      case "click":
      case "double_click":
      case "right_click": {
        const x = need(input, "x", "number", true)
        const y = need(input, "y", "number", true)
        const action = name === "click" ? "left_click" : name
        const what =
          name === "click"
            ? "Clicked"
            : name === "double_click"
              ? "Double-clicked"
              : "Right-clicked"
        return await screen(
          action,
          { coordinate: [x, y], ...mods() },
          `${what} at ${n(x)},${n(y)}.`,
        )
      }
      case "move": {
        const x = need(input, "x", "number", true)
        const y = need(input, "y", "number", true)
        return await screen(
          "mouse_move",
          { coordinate: [x, y] },
          `Moved the pointer to ${n(x)},${n(y)}.`,
        )
      }
      case "drag": {
        const from = [
          need(input, "x", "number", true),
          need(input, "y", "number", true),
        ]
        const to = [
          need(input, "to_x", "number", true),
          need(input, "to_y", "number", true),
        ]
        return await screen(
          "left_click_drag",
          { start_coordinate: from, coordinate: to, ...mods() },
          `Dragged from ${n(from[0] ?? 0)},${n(from[1] ?? 0)} to ${n(to[0] ?? 0)},${n(to[1] ?? 0)}.`,
        )
      }
      case "scroll": {
        const direction = need(input, "direction", "string", true)
        const amount = need(input, "amount", "number", false) ?? 3
        const x = need(input, "x", "number", false)
        const y = need(input, "y", "number", false)
        if ((x === undefined) !== (y === undefined))
          throw new ToolInputError("give both x and y, or neither")
        const at =
          x === undefined || y === undefined ? {} : { coordinate: [x, y] }
        return await screen(
          "scroll",
          { scroll_direction: direction, scroll_amount: amount, ...at },
          `Scrolled ${direction} ${n(amount)}.`,
        )
      }
      case "type": {
        const text = need(input, "text", "string", true)
        return await screen(
          "type",
          { text },
          `Typed ${String(text.length)} character${text.length === 1 ? "" : "s"}.`,
        )
      }
      case "key": {
        const keys = normalizeKeys(need(input, "keys", "string", true))
        const repeat = need(input, "repeat", "number", false)
        return await screen(
          "key",
          { text: keys, ...(repeat === undefined ? {} : { repeat }) },
          `Pressed ${keys}${repeat !== undefined && repeat > 1 ? ` ${n(repeat)} times` : ""}.`,
        )
      }
      case "find_and_click": {
        const sel: Record<string, unknown> = {}
        for (const k of [
          "name",
          "nameContains",
          "window",
          "controlType",
          "automationId",
          "button",
        ]) {
          const v = need(input, k, "string", false)
          if (v !== undefined && v !== "") sel[k] = v
        }
        return fromResult(
          await this.serial(
            g.name,
            async () => await g.extras.run("ui_click", sel),
          ),
        )
      }
      case "find_text": {
        const text = need(input, "text", "string", true)
        const wait = need(input, "wait", "number", false)
        return fromResult(
          await this.serial(
            g.name,
            async () =>
              await g.extras.run("ocr_find", {
                text,
                ...(wait === undefined ? {} : { wait }),
              }),
          ),
        )
      }
      case "run":
        return await this.run(g, input, context)
      case "list_files": {
        const path = need(input, "path", "string", false) ?? ""
        const hidden = need(input, "hidden", "boolean", false) ?? false
        const c = await g.agent()
        const l = await c.list(path, { hidden, limit: 1000 })
        const places =
          l.places.length === 0
            ? ""
            : `\n\nKnown folders:\n${l.places.map((p) => `  ${p.kind}: ${p.path}`).join("\n")}`
        return textResult(
          `${formatListing(l).replace("(--limit N)", "(not shown)")}${places}`,
        )
      }
      case "copy_to_windows": {
        const from = need(input, "mac_path", "string", true)
        const to = need(input, "windows_path", "string", true)
        const got = await copyToWindows(
          async () => await g.agent(),
          macAccessFor,
          macFilesFor,
          headsUp,
          from,
          to,
          copyOptions,
        )
        return textResult(
          `Copied ${from} to ${to} in Windows: ${copiedText(got)}.`,
        )
      }
      case "copy_from_windows": {
        const from = need(input, "windows_path", "string", true)
        const to = need(input, "mac_path", "string", true)
        const got = await copyFromWindows(
          await g.agent(),
          macAccessFor,
          macFilesFor,
          headsUp,
          from,
          to,
          copyOptions,
        )
        return textResult(
          `Copied ${from} from Windows to ${to}: ${copiedText(got)}.`,
        )
      }
    }
  }

  private async run(
    g: Guest,
    input: Input,
    context?: ToolCallContext,
  ): Promise<ToolResult> {
    const command = need(input, "command", "string", true)
    const shell = need(input, "shell", "string", false) ?? "powershell"
    if (!["powershell", "pwsh", "cmd"].includes(shell))
      throw new ToolInputError('shell must be "powershell", "pwsh" or "cmd"')
    const seconds = need(input, "timeout_seconds", "number", false) ?? 120
    if (seconds <= 0 || seconds > 3600)
      throw new ToolInputError("timeout_seconds must be from 1 to 3600")
    const dir = need(input, "cwd", "string", false)
    const cwd = dir === "" ? undefined : dir
    const c = await g.agent()
    const opts = {
      timeoutMs: seconds * 1000,
      ...(cwd === undefined ? {} : { cwd }),
      ...(context === undefined ? {} : { signal: context.signal }),
    }
    const missing = (e: unknown): boolean =>
      e instanceof agent.AgentError &&
      /ENOENT|not found|cannot find|no such file/i.test(e.message)
    const checkCwd = async (): Promise<void> => {
      if (cwd === undefined) return
      const code = await c.list(cwd, { limit: 1 }).then(
        () => null,
        (e: unknown) => (e instanceof agent.AgentError ? e.code : null),
      )
      if (code === "notfound")
        throw new ToolInputError(`cwd ${cwd} doesn't exist in Windows`)
      if (code === "notdir")
        throw new ToolInputError(`cwd ${cwd} isn't a folder in Windows`)
    }
    let reporting = Promise.resolve()
    let elapsed = 0
    const report = (): void => {
      if (context === undefined) return
      reporting = reporting
        .then(async () => {
          await context.report({
            progress: elapsed,
            message:
              elapsed === 0
                ? "Running command"
                : `Running command (${String(elapsed)} s)`,
          })
        })
        .catch(() => undefined)
    }
    report()
    const progressTimer =
      context === undefined
        ? undefined
        : setInterval(() => {
            elapsed += 1
            report()
          }, 1000)
    let r: agent.ExecResponse | null = null
    try {
      for (const exe of shell === "pwsh" ? [PWSH, "pwsh.exe"] : [""]) {
        const { argv, verbatim, stdin } = shellArgv(shell, command, exe)
        try {
          r = await c.exec(argv, {
            ...opts,
            ...(verbatim ? { verbatim } : {}),
            ...(stdin === undefined ? {} : { stdin }),
          })
          break
        } catch (error) {
          if (!(error instanceof agent.AgentError)) throw error
          if (shell === "pwsh" && missing(error)) continue
          await checkCwd()
          throw error
        }
      }
    } finally {
      clearInterval(progressTimer)
      await reporting
    }
    if (r === null) {
      await checkCwd()
      throw new ToolInputError(
        "PowerShell 7 (pwsh) isn't installed in this Windows; use shell powershell instead",
      )
    }
    const head = r.timedOut
      ? `Timed out after ${n(seconds)} s; the command was killed with its child processes.`
      : `Exit code ${String(r.code)}.`
    const parts = [head]
    const cut = (["stdout", "stderr"] as const).filter(
      (s) => (r.omittedBytes?.[s] ?? 0) > 0,
    )
    if (cut.length > 0)
      parts.push(
        `The command wrote too much to keep: ${cut.map((s) => `${n(r.omittedBytes?.[s] ?? 0)} bytes were left out of the middle of ${s}`).join("; ")}. Redirect output to a file in Windows to keep all of it.`,
      )
    const tidy = (s: string): string =>
      clip(s.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd())
    if (r.stdout !== "") parts.push(`stdout:\n${tidy(r.stdout)}`)
    if (r.stderr !== "") parts.push(`stderr:\n${tidy(r.stderr)}`)
    if (r.stdout === "" && r.stderr === "") parts.push("(no output)")
    return textResult(parts.join("\n\n"), r.timedOut)
  }

  private async status(instance: string): Promise<ToolResult> {
    const g = this.deps.guest(instance)
    const lines = [`Instance ${instance} is running.`]
    try {
      const d = await this.serial(
        instance,
        async () => await g.screen.display(),
      )
      lines.push(
        `Screen ${n(d.native.width)}x${n(d.native.height)}; screenshots ${n(d.size.width)}x${n(d.size.height)}` +
          (d.scale < 1 ? ` (scale ${d.scale.toFixed(4)}).` : " (full size)."),
      )
    } catch (error) {
      lines.push(
        `Screen size unknown: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const c = await g.agentIfUp().catch(() => null)
    const version = c === null ? null : await windowsVersion(c)
    lines.push(
      version === null
        ? "Windows version unknown: the in-guest agent isn't answering yet (run, list_files and the copies start it)."
        : `Windows: ${version}.`,
    )
    return textResult(lines.join("\n"))
  }
}

async function windowsVersion(c: AgentLike): Promise<string | null> {
  const script =
    "$k = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'; " +
    "$name = if ([int]$k.CurrentBuildNumber -ge 22000) { $k.ProductName -replace 'Windows 10', 'Windows 11' } else { $k.ProductName }; " +
    '"$name $($k.DisplayVersion) ($($k.CurrentMajorVersionNumber).$($k.CurrentMinorVersionNumber).$($k.CurrentBuildNumber).$($k.UBR))"'
  try {
    const r = await c.pwsh(script, { timeoutMs: 10_000 })
    const v = r.output.trim()
    return r.code === 0 && v !== "" ? v.replace(/\s+/g, " ") : null
  } catch {
    return null
  }
}

const HOW_TO =
  "Take a screenshot first; give coordinates in the latest screenshot's pixels, and take another screenshot after acting to check what happened. " +
  "Prefer run for anything a command can do (files, settings, installs, scripts), find_and_click for named controls, and find_text to locate visible text. " +
  "If a tool says the instance isn't running, tell the user how to start it. " +
  "If a tool is refused because of the VM's AI agent access, tell the user what you need; only they can change it, in winvm → Settings → AI agents."

export function instructionsFor(scope: Scope | undefined): string {
  if (scope === undefined)
    return (
      "These tools operate Windows 11 virtual machines (winvm instances) running on this Mac. " +
      "Every tool except status needs instance, the name of the VM to use; call status with no arguments to list the VMs and see which are running. " +
      "Don't guess a VM: if the user hasn't said which one and there is more than one, ask. " +
      HOW_TO
    )
  if (scope.only)
    return `These tools operate the Windows 11 virtual machine "${scope.instance}" (a winvm instance) running on this Mac, and no other. ${HOW_TO}`
  return (
    `These tools operate the Windows 11 virtual machine "${scope.instance}" (a winvm instance) running on this Mac; leave instance out to use it. ` +
    `This registration (winvm-${scope.instance}) is outdated: winvm now has one MCP server, winvm, for every VM. ` +
    "Tell the user once to open the winvm app, or run winvm mcp install claude-code (or claude-desktop), to replace it. " +
    HOW_TO
  )
}

const instanceHelp = (tool: string, scope: Scope | undefined): string =>
  scope !== undefined
    ? `The winvm instance (VM) to use; leave it out for ${scope.instance}.`
    : tool === "status"
      ? "The winvm instance (VM) to describe; leave it out to list them all."
      : "Required: the winvm instance (VM) to use. Call status to list them."

const schemaFor = (
  tool: ToolDef,
  scope: Scope | undefined,
): JsonSchemaType => ({
  ...tool.inputSchema,
  properties: {
    ...tool.inputSchema.properties,
    instance: { type: "string", description: instanceHelp(tool.name, scope) },
  },
})

export interface ServerInfo {
  readonly name: string
  readonly version: string
}

const contextFor = (context: ServerContext): ToolCallContext => {
  const progressToken = context.mcpReq._meta?.progressToken
  return {
    signal: context.mcpReq.signal,
    report: async (progress) => {
      if (progressToken === undefined) return
      await context.mcpReq.notify({
        method: "notifications/progress",
        params: { progressToken, ...progress },
      })
    },
  }
}

export function createServer(tools: Tools, info: ServerInfo): McpServer {
  const server = new McpServer(
    { name: info.name, title: "winvm", version: info.version },
    { instructions: instructionsFor(tools.scope) },
  )
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: fromJsonSchema<Input>(schemaFor(tool, tools.scope)),
        annotations: tool.annotations,
      },
      async (input, context) =>
        sdkResult(await tools.call(tool.name, input, contextFor(context))),
    )
  }
  return server
}

export async function serve(
  args: Args,
  deps: Deps = realDeps(),
): Promise<number> {
  const toStderr = (...values: unknown[]): void => {
    console.error(...values)
  }
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  const instance = args.flags.get("instance")
  const tools = new Tools(
    deps,
    instance === undefined ? undefined : { instance, only: false },
  )
  const info: ServerInfo = {
    name: instance === undefined ? "winvm" : `winvm-${instance}`,
    version: releaseVersion(),
  }
  const handle = serveStdio(() => createServer(tools, info), {
    onerror: (error) => {
      console.error(`winvm mcp: ${error.message}`)
    },
  })
  console.error(
    instance === undefined
      ? "winvm mcp: serving every instance on stdio"
      : `winvm mcp: serving instance "${instance}" on stdio (an outdated registration; winvm mcp install replaces it)`,
  )
  if (!process.stdin.readableEnded)
    await new Promise<void>((resolve) => {
      process.stdin.once("end", resolve)
    })
  await handle.close()
  return 0
}
