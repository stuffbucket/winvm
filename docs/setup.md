# Setting up

## Getting Windows

On first run, choose **Get Windows from Microsoft**. winvm asks Microsoft for
the Windows 11 ARM64 installer in English (United States), downloads and checks
it, then shows the installation steps while it prepares Windows and starts the
first machine. The file does not pass through Downloads.

Use the **Windows 11 ARM64** multi-edition ISO in English (United States).
No sign-in is needed, and Microsoft's generated link expires after 24 hours.
winvm was developed against 25H2 (`Win11_25H2_English_Arm64_v2.iso`). An x64
ISO is rejected.

`build` installs Windows 11 Pro with Microsoft's generic key, so Windows stays
unactivated.

If you already have the installer, choose **Use a copy you already have**.
winvm shows the selected filename and asks before installing. It uses
that file in place and does not copy, move, or delete it. The command-line
versions of that advanced path are:

1. `winvm build --iso <path>`
2. `export WINVM_ISO=<path>`
3. Put it in `~/vm/` or `~/isos/` (or one folder below) with `arm64` in its
   name. `build` uses it if it is the only match.

Avoid keeping a use-in-place ISO in `~/Downloads` or `~/Desktop`. macOS may ask
for permission before a program reads those folders.

## Building an image

```sh
winvm setup                              # guest tools and PowerShell 7 (and, from source, QEMU)
winvm build --iso <path>                 # about 20 minutes, unattended
winvm build --iso <path> --bun 1.3.14    # also put that Bun release in C:\payload
winvm build --iso <path> --payload <dir> # also copy <dir> into C:\payload
```

`setup` downloads UTM's guest tools ISO (virtio drivers and the QEMU guest
agent) and the PowerShell 7 installer. You don't need UTM itself.

The image also gets PowerShell 7, the in-guest agent, and settings that keep
Windows quiet (Windows Update, indexing and telemetry off). The details are in
[How the VM is configured](windows-vm-qemu.md#what-the-image-carries-and-why-it-is-quiet).

The default image is `win11-arm64`. Use `--image <name>` (or `WINVM_IMAGE`)
to build or use another. `build` won't replace an image that exists or that an
instance still uses. `winvm rmi <image>` removes one.

## Instances

An instance is a copy-on-write overlay on an image. It keeps the image it was
created with.

```sh
winvm start -i test               # create and start instance "test"
winvm start --ephemeral           # discard everything when it stops
winvm reset -i test               # discard changes, back to the image
winvm destroy -i test             # remove it and its saves
winvm ls                          # images and instances, with disk use
```

## Processors, memory and network

A new instance gets 4 processors and 8 GB of memory. Instances made before
this keep the 4 GB they always had until you change it. The app shows both
under **Hardware** in the details panel, with the disk's size, and lets you
change them there.

```sh
winvm info -i test                       # processors, memory, disk, network
winvm info -i test --json                # the same, for scripts and the app
winvm config -i test cpus=6 memory=12G   # takes effect the next time Windows boots
```

Processors go from 2 up to the Mac's performance cores; memory from 4 GB up to
half the Mac's memory, in whole GB. A change never resizes a running Windows:
it applies the next time `winvm start` boots it. Restarting from inside
Windows keeps the old size, because QEMU keeps running.

Saves keep working when the size changes. Each save records the size it was
taken at, and loading it (or recalling a stow) runs Windows at that size;
saves from before this were taken at 4 processors and 4 GB. The new size
applies again at the next boot.

The network is QEMU's user-mode NAT. Windows is at 10.0.2.15, its gateway
10.0.2.2 is this Mac, and 10.0.2.3 is the DNS server, which asks the Mac's own.
Windows can reach the internet and services on the Mac at 10.0.2.2. Nothing
can reach Windows except what winvm forwards, each from `127.0.0.1` on the
Mac only: the Finder drives (a port to Windows' 445) and the winvm agent
(a port to 7801). The screen's VNC and WebSocket ports are QEMU's, also on
`127.0.0.1`. `winvm info` lists them all with their ports.

## Screen size

New instances use a resizable display (virtio-gpu). In the app, the Windows
screen follows the window: it is the window's size in real pixels, with
Windows scaling set to match your Mac (200% on a Retina display), so it is
sharp. Nothing to set up.

From the command line, while the instance runs:

```sh
winvm display -i test                    # device, size and scaling now
winvm display -i test 2560x1600          # resize, live, in well under a second
winvm display -i test --scale 200        # Windows display scaling, live
```

Sizes are kept to what the guest can show: up to 5120 wide and 2160 tall, and
at most 30 MiB of picture (3840x2048 fits; a bigger request is shrunk to fit,
keeping its shape). Windows' smallest is 1024x768. In the app, a window bigger
than that, such as full screen on a 5K display, keeps Windows at the largest
size that fits and scales the picture up to fill the window, up to 5K.

**Instances made before this** keep the fixed 800x600 display (ramfb), so
their saves keep loading. To switch one, stop it first:

```sh
winvm stop -i test
winvm display -i test virtio-gpu         # or: winvm display -i test ramfb
winvm start -i test
```

New file saves remember the display they were taken on and restore on it, even
after a switch; loading one leaves the display you configured alone for the next
cold boot. Internal snapshots and file saves from before the display was
recorded still need their original display: winvm says which, keeps them, and
loads them again if you switch back. See [saves](saves.md). A stowed instance
must be started and shut down cleanly before it can switch. The first start on
virtio-gpu comes up at 1024x768 until the app (or `winvm display WxH`) sizes
it.

For developers: how the resize works, and why the size is never on QEMU's
command line, is in [How the VM is configured](windows-vm-qemu.md#the-display).

## Time Machine

The VM disks are large and change all the time. Keep them out of backups:

```sh
winvm timemachine          # report, and offer to exclude each folder
winvm timemachine --yes    # exclude without asking
```

This excludes the state directory and the folder holding the ISO.
`tmutil removeexclusion <path>` undoes it. Local Time Machine snapshots ignore
exclusions and hold on to overwritten disk blocks until macOS removes them,
usually within a day. `winvm timemachine` lists them and shows how to remove
them.

## After updating winvm

Restart anything an older version started: run `winvm web --stop`, and stop
and start any running instance. `winvm status` shows what's running.

## Troubleshooting

Start with `winvm diagnose -i <name>`. It reads the instance's files and
explains what went wrong. The troubleshooting section of
[How the VM is configured](windows-vm-qemu.md) covers more.

If the problem remains, run these commands and include their output in a
[GitHub issue](https://github.com/stuffbucket/winvm/issues):

```sh
winvm version --json
winvm diagnose -i <name>
```

If a running machine stops answering the mouse or keyboard, run
`winvm diagnose -i <name> --input` while it is happening. It asks QEMU
(read-only, nothing is sent to the guest) whether the monitor answers quickly
(it runs on the same loop that reads input), whether the machine is paused,
whether a viewer is connected and whether the pointer is the USB tablet. The
watcher also writes a line to `watch.log` when a viewer connects or drops, and
when QEMU's monitor goes slow or silent. If everything is fine, capture
`sample <qemu pid> 3 -file /tmp/qemu-sample.txt` and `lsof -nP -p <qemu pid>`
before restarting anything.

If the machine freezes for a few seconds and then carries on, run
`winvm diagnose -i <name> --lag` while it happens (`--seconds N`, default 60;
`--json` for the raw samples). Once a second it times QEMU's monitor, the guest
agent's `/health` and QEMU's process (CPU, state, thread priority), prints each
second as it arrives, marks the ones slower than 250 ms, and then says which
layer stopped: the machine was paused (a save), everything stopped together
with the recorder's own timer (the Mac slept or stalled), QEMU stopped (monitor
and agent both), or QEMU answered and only Windows did not. It sends nothing to
the guest and changes nothing, and appends a summary to `watch.log`. With
`--sample`, a monitor that has been silent for half a second also gets macOS's
`sample` run on QEMU for 2 s (once per 30 s at most; the file lands beside
`watch.log` and its path is printed), which shows what each QEMU thread was
blocked on during the stall. The
watcher also logs `host: this tick came N s late` when the whole Mac stood
still for more than a couple of seconds (a brief sleep freezes QEMU and the
guest with it), and an autosave waits while you are using the Mac's keyboard or
mouse, because saving stops the guest for about 1.5 s.

Linaro's guide is the closest upstream match for this setup:
<https://linaro.atlassian.net/wiki/spaces/WOAR/pages/28914909194/windows-arm64+VM+using+qemu-system>
