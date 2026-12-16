#!/usr/bin/env bun
import * as agentcmds from "@winvm/core/agentcmds"
import * as agentpolicy from "@winvm/core/agentpolicy"
import { instanceName, objectOf, parseArgs } from "@winvm/core/args"
import * as commands from "@winvm/core/commands"
import * as cuacmds from "@winvm/core/cuacmds"
import * as finder from "@winvm/core/finder"
import * as follow from "@winvm/core/follow"
import * as goldens from "@winvm/core/golden"
import * as help from "@winvm/core/help"
import {
  ensureCurrent,
  ManagementError,
  serviceUp,
} from "@winvm/core/lifecycle"
import * as machineinfo from "@winvm/core/machineinfo"
import * as machinenote from "@winvm/core/machinenote"
import * as mcpcmds from "@winvm/core/mcpcmds"
import * as mediacmds from "@winvm/core/mediacmds"
import * as ocr from "@winvm/core/ocr"
import * as opclient from "@winvm/core/opclient"
import {
  automaticFrom,
  InstanceBusy,
  operationFor,
  withOperation,
} from "@winvm/core/operation"
import { isOpId, isServiceOp, type ServiceOp } from "@winvm/core/ops"
import {
  bunVersionWarning,
  pathsFor,
  pinnedBunVersion,
  recordCliEntry,
} from "@winvm/core/paths"
import { isRunning as qemuRunning } from "@winvm/core/qemu"
import * as reconcile from "@winvm/core/reconcile"
import * as runcmds from "@winvm/core/runcmds"
import * as savecmds from "@winvm/core/savecmds"
import * as screen from "@winvm/core/screen"
import * as service from "@winvm/core/service"
import * as settings from "@winvm/core/settings"
import * as sharecmds from "@winvm/core/sharecmds"
import * as status from "@winvm/core/status"
import * as termcmds from "@winvm/core/termcmds"
import * as timemachine from "@winvm/core/timemachine"
import * as toasts from "@winvm/core/toasts"
import * as uicmds from "@winvm/core/uicmds"
import * as web from "@winvm/core/web"
import * as webview from "@winvm/core/webview"

recordCliEntry(import.meta.path)
const bunWarning = bunVersionWarning(Bun.version, pinnedBunVersion())
if (bunWarning !== null) console.warn(bunWarning)

const [, , sub, ...rawArgs] = process.argv
const args = parseArgs(rawArgs)
if (sub === undefined || sub === "help" || sub === "--help" || sub === "-h")
  process.exit(
    help.helpCmd(sub === "help" ? args.positional : [], args.flags.has("all")),
  )
if (args.flags.has("help") && sub !== "ui")
  process.exit(help.helpCmd([sub, ...args.positional], false))
if (!commands.COMMANDS.has(sub)) {
  console.error(help.unknownCommand(sub))
  process.exit(2)
}
const object = objectOf(sub, args.positional[0])
if (object !== null && typeof object === "object") {
  console.error(`::error::${object.error}`)
  process.exit(2)
}
const command = object === null ? sub : `${sub} ${object}`

const operation = operationFor(sub, args)
const serviceOp = isServiceOp(operation) ? operation : null
const opId = args.flags.get("op-id")
if (opId !== undefined && !isOpId(opId)) {
  console.error(
    "::error::--op-id wants 8 to 64 letters, digits and dashes, starting with a letter or digit",
  )
  process.exit(1)
}
const leased = async (run: () => number | Promise<number>): Promise<number> => {
  if (operation === null) return await run()
  try {
    return await withOperation(instanceName(args), operation, run, {
      interruptible: true,
      automatic: automaticFrom(args),
      ...(opId === undefined ? {} : { id: opId }),
      ...(serviceOp !== null && args.flags.has("wait")
        ? { queue: true, waitMs: Number.POSITIVE_INFINITY }
        : {}),
    })
  } catch (error) {
    if (!(error instanceof InstanceBusy)) throw error
    console.error(`::error::${error.message}`)
    return 1
  }
}
const viaService = async (
  op: ServiceOp,
  here: () => number | Promise<number>,
): Promise<number> =>
  await opclient.runOp(
    {
      op,
      args,
      argv: rawArgs,
      ...(opId === undefined ? {} : { id: opId }),
    },
    {
      up: serviceUp,
      here: async () => await leased(here),
      running: (name) => qemuRunning(pathsFor(name)),
    },
  )
const sweep = finder.sweepFor(command, args.positional[0])
if (sweep === "later") finder.cleanStaleLater(instanceName(args))
else if (sweep === "now") finder.cleanStale(instanceName(args))

if (
  reconcile.shouldReconcileVerb(command, process.env, instanceName(args)) &&
  !(sub === "files" && args.positional[0]?.startsWith("_") === true)
) {
  const name = instanceName(args)
  try {
    const note = reconcile.reconcileNote(name, await ensureCurrent(name))
    if (note !== null) console.error(note)
  } catch (error) {
    if (!(error instanceof ManagementError)) throw error
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

let exitCode: number
switch (sub) {
  case "doctor":
    exitCode = await commands.doctor(args.flags.has("json"))
    break
  case "version":
  case "--version":
    exitCode = commands.version(args.flags.has("json"))
    break
  case "timemachine":
  case "tm":
    exitCode = timemachine.run(process.argv.includes("--yes"))
    break

  case "list":
    exitCode =
      object === "save"
        ? savecmds.list(args)
        : object === "snapshot"
          ? await commands.snapshots(args)
          : commands.ls(args.flags.has("json"))
    break
  case "show":
    exitCode = savecmds.show(args)
    break
  case "edit":
    exitCode = savecmds.note(args)
    break
  case "protect":
  case "unprotect":
    exitCode = await savecmds.protectCmd(args, sub === "protect")
    break
  case "delete":
    exitCode = await savecmds.removeCmd(args)
    break
  case "create":
    exitCode = commands.create(args)
    break
  case "adopt":
    exitCode = commands.adopt(args)
    break
  case "build":
    exitCode = await commands.build(args)
    break
  case "media":
    exitCode = mediacmds.run(args)
    break
  case "start":
    exitCode = await viaService("start", () => commands.start(args))
    break
  case "stop":
    exitCode = await viaService("stop", () => commands.stop(args))
    break
  case "reboot":
    exitCode = await viaService("reboot", () => commands.reboot(args))
    break
  case "kill":
    exitCode = await viaService("kill", () => commands.kill(args))
    break
  case "cancel":
    exitCode = await opclient.cancelCmd(args)
    break
  case "reset":
    exitCode = await leased(() => commands.reset(args))
    break
  case "destroy":
    exitCode = await leased(() => commands.destroy(args))
    break
  case "exec":
    exitCode = await commands.exec(args)
    break
  case "agent":
    exitCode = await agentcmds.agentCmd(args)
    break
  case "put":
    exitCode = await agentcmds.put(args)
    break
  case "get":
    exitCode = await agentcmds.get(args)
    break
  case "dir":
    exitCode = await agentcmds.dir(args)
    break
  case "mkdir":
    exitCode = await agentcmds.mkdir(args)
    break
  case "mv":
    exitCode = await agentcmds.mv(args)
    break
  case "cp":
    exitCode = await agentcmds.cp(args)
    break
  case "rm":
    exitCode = await agentcmds.rm(args)
    break
  case "files":
    exitCode =
      args.positional[0] === "remount"
        ? await opclient.remountCmd(args)
        : await finder.filesCmd(args)
    break
  case "launch":
    exitCode = await agentcmds.launch(args)
    break
  case "ui":
    exitCode = await uicmds.uiCmd(args)
    break
  case "terminal":
    exitCode = await termcmds.terminal(args)
    break
  case "smoke":
    exitCode = await commands.smoke(args)
    break
  case "snapshot":
    exitCode = await leased(() => commands.snap(args))
    break
  case "rewind":
    exitCode = await viaService("rewind", () => commands.rewind(args))
    break
  case "save":
    exitCode = await viaService("save", () => savecmds.save(args))
    break
  case "load":
    exitCode = await viaService("load", () => savecmds.load(args))
    break
  case "share":
    exitCode = await leased(() => sharecmds.shareCmd(args))
    break
  case "golden":
    exitCode =
      serviceOp === null
        ? await leased(() => goldens.golden(args))
        : await viaService(serviceOp, () => goldens.golden(args))
    break
  case "pause":
    exitCode = await viaService("pause", () => savecmds.pause(args))
    break
  case "resume":
  case "wake":
    exitCode = await viaService(sub === "wake" ? "wake" : "resume", () =>
      savecmds.resume(args),
    )
    break
  case "sleep":
    exitCode = await viaService("sleep", () => savecmds.sleep(args))
    break
  case "lock":
    exitCode = await viaService("lock", () => savecmds.lock(args))
    break
  case "agents":
    exitCode = agentpolicy.agentsCmd(args)
    break
  case "settings":
    exitCode = settings.settingsCmd(args)
    break
  case "note":
    exitCode = machinenote.noteCmd(args)
    break
  case "stow":
    exitCode = await viaService("stow", () => savecmds.stow(args))
    break
  case "clock":
    exitCode = await savecmds.clock(args)
    break
  case "watch":
    exitCode = await commands.watchCmd(args)
    break
  case "serve": {
    const name = instanceName(args)
    const handle = await service.runService(name)
    service.serviceSignals(name, () => void handle.stop())
    await handle.done
    exitCode = 0
    break
  }
  case "reconcile":
    exitCode = await reconcile.reconcileCmd(args)
    break
  case "events":
    exitCode = args.flags.has("op")
      ? await opclient.opEventsCmd(args)
      : await follow.eventsCmd(args)
    break
  case "run":
    exitCode = await runcmds.run(args)
    break
  case "test":
    exitCode = await runcmds.test(args)
    break
  case "config":
    exitCode = commands.configCmd(args)
    break
  case "diagnose":
    exitCode = await commands.diagnoseCmd(args)
    break
  case "setup":
    exitCode = await leased(() => commands.setup(args))
    break
  case "rmi":
    exitCode = commands.rmi(args)
    break
  case "prune":
    exitCode = commands.prune(args)
    break
  case "status":
    exitCode = await status.run({
      instance:
        args.flags.get("instance") ?? process.env.WINVM_INSTANCE ?? null,
      json: args.flags.has("json"),
    })
    break
  case "info":
    exitCode = await machineinfo.infoCmd(args)
    break
  case "open":
    exitCode = await screen.open(args)
    break
  case "web":
    exitCode = await web.run(args)
    break
  case "screenshot":
    exitCode = await screen.screenshot(args)
    break
  case "type":
    exitCode = await screen.type(args)
    break
  case "key":
    exitCode = await screen.key(args)
    break
  case "click":
    exitCode = await screen.click(args)
    break
  case "move":
    exitCode = await screen.move(args)
    break
  case "scroll":
    exitCode = await screen.scroll(args)
    break
  case "display":
    exitCode = await screen.display(args)
    break
  case "webview":
    exitCode = await webview.webview(args)
    break
  case "ocr":
    exitCode = await ocr.ocr(args)
    break
  case "toasts":
    exitCode = await toasts.toasts(args)
    break
  case "cua":
    exitCode = await cuacmds.cua(args)
    break
  case "cua-serve":
    exitCode = await cuacmds.cua(args, "serve")
    break
  case "mcp":
    exitCode = await mcpcmds.mcpCmd(args)
    break
  default:
    console.error(help.unknownCommand(sub))
    exitCode = 2
    break
}
process.exit(exitCode)
