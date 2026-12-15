# Changelog

## [0.2.0](https://github.com/stuffbucket/winvm/compare/v0.1.7...v0.2.0) (2026-12-15)


### Features

* **cli:** readable help that fits the terminal ([92bf965](https://github.com/stuffbucket/winvm/commit/92bf9658d741b9c6001d424a342e14cc413755b4))
* **cli:** readable help that fits the terminal ([bfe753c](https://github.com/stuffbucket/winvm/commit/bfe753cf9b80d586523e7f882fcb08af4a211c35))


### Miscellaneous Chores

* make the next release 0.2.0 ([d7a3ec7](https://github.com/stuffbucket/winvm/commit/d7a3ec76ff9be317342cf36d1bab87a32b9a214b))

## [0.1.7](https://github.com/stuffbucket/winvm/compare/v0.1.6...v0.1.7) (2026-12-15)

### Features

* The CLI uses verb-object commands for lists and saves: `winvm list` (instances and images), `list saves`, `list snapshots`, `show save`, `edit save`, `protect save`, `unprotect save` and `delete save`. Objects accept the singular or plural ([4152e2f](https://github.com/stuffbucket/winvm/commit/4152e2fcac5419dde8a278093744ea697a26a777)).
* The app uses the same words as the CLI. Checkpoints are now saves: the Saves button and view, New Save, Load This Save, Protect Save, Save Now in the Machine menu, and automatic saves in Settings. Help topics and their screenshots match ([9bcc0de](https://github.com/stuffbucket/winvm/commit/9bcc0de7cfaa1249c8efb0f4fab06e651ee03ff1)).

### Bug Fixes

* `winvm save` takes at most one name. `winvm save rm before-install` used to create a save named `rm`; it now fails and creates nothing ([4152e2f](https://github.com/stuffbucket/winvm/commit/4152e2fcac5419dde8a278093744ea697a26a777)).
* An unknown command prints usage and exits 2 without doing anything else. A typo used to unmount stale Finder shares on the `default` instance before printing usage ([7113d3a](https://github.com/stuffbucket/winvm/commit/7113d3a5aaf691dfaf0f9c19b48d40ebf6e41529)).

### Compatibility

* `winvm ls`, `winvm saves` (with `rm`, `path`, `protect` and `note`) and `winvm snapshots` are removed, with no aliases. Scripts that call them need the commands above.
* Saves, snapshots, images and instances on disk are unchanged. The pinned QEMU runtime stays at 11.1.2-2.

## [0.1.6](https://github.com/stuffbucket/winvm/compare/v0.1.5...v0.1.6) (2026-12-10)

### Features

* Set up Windows entirely in the app. winvm can obtain the official Windows 11 ARM64 English installer from Microsoft, or use an existing ISO, then validate it, show installation progress, build the image, start the first VM, and reveal its first stable desktop frame. Downloads and raw setup logs stay under winvm's state directory, with specific retry paths for download, validation, build, start, and display failures ([1f8ba2d](https://github.com/stuffbucket/winvm/commit/1f8ba2d34484c721793fa420c745f641731c757e)).
* Replace winvm's hand-written MCP protocol layer with the official SDK. Claude Code and Claude Desktop keep their local stdio integration; local agents can also use authenticated Streamable HTTP at `127.0.0.1:4241`, with progress notifications and cancellation for commands and file copies. The viewer can start and stop that server and shows its bound VM, address, and bearer token ([fd5a003](https://github.com/stuffbucket/winvm/commit/fd5a003e479854058f9030dd6bc03bcb76bba0ee)).

### Improvements and fixes

* Keep first-run setup as the only interaction surface until both VM startup and a real desktop frame succeed. Hide installer scratch VMs from normal machine and close flows, retain precise media-validation failures, disable irrelevant machine/input controls during setup, and make every retry state explicit ([1f8ba2d](https://github.com/stuffbucket/winvm/commit/1f8ba2d34484c721793fa420c745f641731c757e)).
* Make HTTP MCP ownership and shutdown deterministic: one server owns the state, unexpected exits clear the viewer, Stop waits for process and lock cleanup, switching VMs cannot leave an agent targeting the previous guest, and cancellation kills the Windows process tree or stops folder copies between files ([fd5a003](https://github.com/stuffbucket/winvm/commit/fd5a003e479854058f9030dd6bc03bcb76bba0ee), [d32f2a8](https://github.com/stuffbucket/winvm/commit/d32f2a8e1038c3230cccf8edb3ae60f5b3dcad15)).
* Publish a focused Pages guide set for setup and daily use. Contributor, architecture, and release-operator material now stays in the repository, and broken public links fail the Pages build ([9c11353](https://github.com/stuffbucket/winvm/commit/9c11353c3e82ecd26e85fbedc6e85cf4af4c61b3)).

### Compatibility and operations

* Existing images, instances, saves, and checkpoints remain compatible. The pinned QEMU/runtime stays at 11.1.2-2.
* The native viewer moves to Tauri 2.12.7 and Wry 0.57.4. This is a patch-level app dependency update; it does not change virtual hardware or saved-state compatibility.
* Local MCP stdio entries keep the same command shape. Optional Streamable HTTP is loopback-only, bearer-authenticated, uses modern MCP `2026-07-28`, and defaults to fixed port 4241 unless `--port` is given.

## [0.1.5](https://github.com/stuffbucket/winvm/compare/v0.1.4...v0.1.5) (2026-12-09)

### Features

* Run lifecycle commands in each VM's keeper-supervised service, with durable operation IDs, serialized and cancellable work, safe stale-service handoff, and app-close recovery ([aa073bb](https://github.com/stuffbucket/winvm/commit/aa073bb6122f45a6daaed3f30a56647b88e163b6)).
* Fold autosave, idle stow, clock sync, and watcher handoff into the control service, with safe shutdown and drive-remount recovery ([7e8eb9e](https://github.com/stuffbucket/winvm/commit/7e8eb9e9c878c9a96421a241e66291cace7ad5af)).
* Require the keeper for every VM while preserving upgrade recovery for VMs started by older releases; `doctor` now identifies unshielded VMs and explains how to protect them ([7b50127](https://github.com/stuffbucket/winvm/commit/7b501277b17f93a6bb9cec1249cca0fa00a2f09b)).
* Protect checkpoints from rotation, replacement, destroy, and prune. Removing a protected checkpoint now requires an explicit force option ([84eccda](https://github.com/stuffbucket/winvm/commit/84eccda07bd23b9a58b53e7bd924e5715c8788c0)).
* Refresh the viewer with a full-screen checkpoint canvas, draggable cards and sections, editable details, restore and Finder actions, native Machine and View menus, Settings, machine notes, help, and host resource meters. Input routing, keep-awake, and diagnostics are also expanded ([68fc27c](https://github.com/stuffbucket/winvm/commit/68fc27cf85239bb0014977b3d705f93af0615353)).
* Add a custom About window and `winvm version --json` output for the app version, build identity, CLI installation, VM count, and pinned runtime ([0f972aa](https://github.com/stuffbucket/winvm/commit/0f972aae7cf75f42f994cc11256730f57831d213), [6c7f649](https://github.com/stuffbucket/winvm/commit/6c7f649697348a58c941d2dccbb50bb5816bb43a), [57c6d14](https://github.com/stuffbucket/winvm/commit/57c6d14a0e01bee43e94339bd8a4f473583d43ba), [e18041c](https://github.com/stuffbucket/winvm/commit/e18041c51ebb5debf0a5d5d78b430784fdfa58f9), [ba3d02f](https://github.com/stuffbucket/winvm/commit/ba3d02fb86d3506d1386f9ef0bcc9ad888857de4)).
* Send supported macOS system shortcuts to Windows through a Quartz event tap. The app asks for Accessibility permission and releases every captured key when capture ends ([7564054](https://github.com/stuffbucket/winvm/commit/75640544c944ed162b3c2b158bd2c1e9a87c5316), [36c8568](https://github.com/stuffbucket/winvm/commit/36c8568efceec12728587d208305a7c645a26438), [446302c](https://github.com/stuffbucket/winvm/commit/446302c3214ee1b36b9a6e8db26a94bcf57456de)).
* Show exact normalized guest geometry during live resize and add exact guest screen-size presets to View > Screen Size ([896aada](https://github.com/stuffbucket/winvm/commit/896aada86676507986e07a478cdf4f99b0f96ff8)).

### Bug fixes

* Report remount outcomes correctly, stop remounting when macOS begins shutting down, and explain waits for an autosave or idle stow already in progress ([0f05e86](https://github.com/stuffbucket/winvm/commit/0f05e868f05dbbbfe1be2fda44eca14224fce121)).
* Make guest-to-Mac and Mac-to-guest transfers atomic, harden recursive copies, and preserve clipboard ordering; the guest agent is now v14 so older guests receive the transfer and supervisor fixes ([b6b529e](https://github.com/stuffbucket/winvm/commit/b6b529ede3e1a8109aa9999feab0d1d18902c063), [c54f846](https://github.com/stuffbucket/winvm/commit/c54f8467e9c77e26e43bf919c88a8c8a307e3253), [8c464a8](https://github.com/stuffbucket/winvm/commit/8c464a81eae3f1a352eb840acf45f4a1045ece33)).
* Let CLI-only and source installs download the signed v0.1.4 keeper instead of reporting that no keeper is installed ([e9e87f2](https://github.com/stuffbucket/winvm/commit/e9e87f2cf7b3dc088eee69a653a4f03647dbe090)).
* Fix long-running VMs so an open viewer no longer blocks idle saves, short host sleeps trigger timely clock checks, failed clock syncs retry, logs rotate while running, and stale guest agents are reported ([6ce1396](https://github.com/stuffbucket/winvm/commit/6ce139667e549359a816372b179c0939a8d4a878), [05bfef2](https://github.com/stuffbucket/winvm/commit/05bfef28b13a992ec77e5b84a38501081796ed82)).
* Switch machines without flashing the overview or painting the desktop tile by tile, and hold a stable frame through resize until its replacement arrives ([203ac83](https://github.com/stuffbucket/winvm/commit/203ac833c3559fcc8f3c3b5946b60ce1e895fcb3), [a5025e1](https://github.com/stuffbucket/winvm/commit/a5025e1cf76b28e55495b2cc02ff2d5c641ad14e), [c628b4a](https://github.com/stuffbucket/winvm/commit/c628b4abc838ea574e87742d249de2aa1c62c6dd), [7e76e79](https://github.com/stuffbucket/winvm/commit/7e76e79f87dbb3e28f180954e12cd15d9eff9d21), [3aa64da](https://github.com/stuffbucket/winvm/commit/3aa64da7a5ad65c86a312fab558263a512fb5d2f)).
* Update Rust dependencies for RUSTSEC-2026-0592, RUSTSEC-2026-0594, and three serde_json advisories including RUSTSEC-2026-0650. Replace the yanked `pin-project-lite` 0.2.17 ([fcb7451](https://github.com/stuffbucket/winvm/commit/fcb7451230ee55d6d530467963921d912be3a51e), [9a09485](https://github.com/stuffbucket/winvm/commit/9a094850a9d3d974204af270944699eaaa554ca8), [2867595](https://github.com/stuffbucket/winvm/commit/286759562cdfcbad0f3c5d6b7f328b0a4ae8370d), [d5d4f73](https://github.com/stuffbucket/winvm/commit/d5d4f7373c5d288ba2e1e341ff92e5e21f40faa3)).
* Show the "Opening ... in Finder" notice when it is the only notice ([333b849](https://github.com/stuffbucket/winvm/commit/333b84981def2c0f8bf014f8b6d34837027ada11)).

### Compatibility and operations

* Every VM now requires winvm's keeper. Existing VMs started by older releases retain stop, stow, kill, and adoption recovery paths; `WINVM_KEEPER=off` and detached keeper-less launches are no longer supported.
* `winvm watch` now enables watching and returns immediately; the old blocking `--interval` behavior is no longer supported.
* The guest agent moves from v11 to v14. `winvm agent status` and `winvm diagnose` report an older agent and the command that updates it.
* Save protection is additive metadata; existing saves remain compatible and read as unprotected.
* Sending macOS system shortcuts to Windows requires Accessibility permission. A Developer ID-signed update keeps the existing grant.
* The pinned QEMU/runtime version remains 11.1.2-2; there is no saved-state compatibility bump in this release.

### Developer and release tooling

* Add Storybook coverage for the viewer and canvas, an enforced contrast audit, and light/dark screenshots for release review ([111a9bf](https://github.com/stuffbucket/winvm/commit/111a9bff1d710d62349c120047b8bf75d5f7d61b)).
* Replace the old multi-workflow release with one run that creates the tag and draft, waits for the exact signed builder run, checks the nine-asset set, and publishes last. The pipeline passed a full private rehearsal before this release ([4d3ee91](https://github.com/stuffbucket/winvm/commit/4d3ee9181ab1a80afd0af42937c86ace539819e4), [c2de945](https://github.com/stuffbucket/winvm/commit/c2de94581d818dd934ff9c246e1a28bb2b51c63b), [df42c9f](https://github.com/stuffbucket/winvm/commit/df42c9ff1cc89c9e6221b72ead6e42b34b4d8280)).

## [0.1.4](https://github.com/stuffbucket/winvm/compare/v0.1.3...v0.1.4) (2026-11-18)


### Features

* **cli:** send the short verbs to winvm's service and follow them in the record ([b6dde08](https://github.com/stuffbucket/winvm/commit/b6dde08fa54fccc81c24f1a5958eb9ee27d505a1))
* **cli:** stream the instances' event records with winvm events ([7e64560](https://github.com/stuffbucket/winvm/commit/7e64560fcba112e7a0a41ef2380434227bf3eadc))
* **core:** add a typed, bounded reader and writer for the event record ([8b71b2d](https://github.com/stuffbucket/winvm/commit/8b71b2dc181e6a60e49ca4e4d4994f4344cc5daf))
* **core:** adopt a VM an older winvm started, in place ([3ab9d52](https://github.com/stuffbucket/winvm/commit/3ab9d5240c530b9328b9e968853456a523aaaa53))
* **core:** count a reboot only after QEMU records Windows' reset ([6062499](https://github.com/stuffbucket/winvm/commit/6062499a4167ec1ad0a063e980f5f14c01a054f9))
* **core:** find, install and launch the keeper as a launchd job ([c3279c3](https://github.com/stuffbucket/winvm/commit/c3279c301eb37abd4c0a2db9e3094ddb63bef65d))
* **core:** hand back the match's cursor and any gap from waitForEvent ([18b9235](https://github.com/stuffbucket/winvm/commit/18b923565e64cfc47a4f5dad54486e03d8b4a9f5))
* **core:** kill and retire a kept QEMU through its keeper ([b6a2e33](https://github.com/stuffbucket/winvm/commit/b6a2e33235882ec450f90583b00c2a464ec3beb1))
* **core:** launch a build's installer under its scratch instance's lease ([7b2a1e1](https://github.com/stuffbucket/winvm/commit/7b2a1e161e028d8eeb3894c137fb63bfc5aa9939))
* **core:** launch QEMU and its sidecars through the keeper ([3a7504a](https://github.com/stuffbucket/winvm/commit/3a7504a3f6d328bb6a630b3beb7efeb37d9f82fc))
* **core:** make the service's event log the lifecycle record ([24790bc](https://github.com/stuffbucket/winvm/commit/24790bc965a38b8044bbbaf92089f7086b08d4ef))
* **core:** record each lifecycle operation's lease and outcome ([d608a3f](https://github.com/stuffbucket/winvm/commit/d608a3f58436b762b93ca7c46b02f33711207726))
* **core:** run ops in the control service, one at a time under the lease ([35abd7c](https://github.com/stuffbucket/winvm/commit/35abd7c8436f190928e88fcb807c433e0f3596f8))
* **core:** run the control service as the keeper's child ([d49ec87](https://github.com/stuffbucket/winvm/commit/d49ec877b35b83e921a947481506477b91589502))
* **core:** run the short verbs as ops in the control service ([f561adf](https://github.com/stuffbucket/winvm/commit/f561adf6fa83e83f4bedd41c74f394af8f249ecb))
* **core:** say in status and doctor whether the keeper protects a VM ([290aab2](https://github.com/stuffbucket/winvm/commit/290aab24927b30a786cad1c3703151a8443f8b70))
* **core:** say in status whether a stow at shutdown finished, fell back or was cut off ([3664378](https://github.com/stuffbucket/winvm/commit/3664378729a0e8415601f1d27785c30d05bde85e))
* **core:** start a keeper only with the instance's held lease ([fe7e920](https://github.com/stuffbucket/winvm/commit/fe7e920a4207f9401243b76fd9dca75cf805f60f))
* **core:** start QEMU detached, with a warning, when the keeper cannot start ([40ff134](https://github.com/stuffbucket/winvm/commit/40ff1347be5cbba39d788e913df49954b50a5b2f))
* **core:** status names a stop that did not finish until it is resolved ([2d1dad0](https://github.com/stuffbucket/winvm/commit/2d1dad0088a2f15c7726d6deac7833f86154be65))
* **core:** stow Windows when the Mac shuts down, through the service ([a23fe9b](https://github.com/stuffbucket/winvm/commit/a23fe9b458b55745e040a631c949192c32858528))
* **core:** tell a QMP request QEMU never received from one it may have ([40c8bc3](https://github.com/stuffbucket/winvm/commit/40c8bc335310cde00aa53b88d2f2e6b0c2c10b37))
* **core:** tell whether QEMU runs from its pidfile lock ([f80328c](https://github.com/stuffbucket/winvm/commit/f80328c3dd061a571c71a8efc0dbb95704cbec7e))
* **keeper:** add the native per-instance keeper crate ([3b7bcb0](https://github.com/stuffbucket/winvm/commit/3b7bcb0f5f5c585edbdaf2367436e4620cce7e44))
* **keeper:** add the per-VM launchd keeper ([af2f782](https://github.com/stuffbucket/winvm/commit/af2f782f380a7f69f40a3f93abdcc2ab1b56bc0d))
* **keeper:** keep sidecars and power a kept QEMU down through its own monitor ([701710a](https://github.com/stuffbucket/winvm/commit/701710a44cddcba38606803c0e79c350ca1e900b))
* **keeper:** launch and power down QEMU through the keeper ([7fa3322](https://github.com/stuffbucket/winvm/commit/7fa33228335ddf83648021223ba0d37a7d5e8ae7))
* **keeper:** stow at Mac shutdown with the service under the keeper ([98f001b](https://github.com/stuffbucket/winvm/commit/98f001b8702671b25ab013d8beb826e0214dfb88))
* **keeper:** supervise the control service and hand it the host end (protocol 3) ([a4bed4f](https://github.com/stuffbucket/winvm/commit/a4bed4f42270e740d036044f222a33ebd860b159))
* **service:** record whole QMP events and QEMU's run state on every connect ([ac9801d](https://github.com/stuffbucket/winvm/commit/ac9801d4fb785b562e708e38ce7202cf22c9e4d2))
* **service:** record why the monitor connection was lost ([6e1ae2d](https://github.com/stuffbucket/winvm/commit/6e1ae2d03c8c28f928975ffc9f0ab8e6cfaceda2))
* **tooling:** apply the comment policy to PowerShell and C# ([c3ec40e](https://github.com/stuffbucket/winvm/commit/c3ec40e6ed60518b6e6aa9f8668db1fe1d2c792d))
* **tooling:** check tracked text for double-encoded characters ([15e131f](https://github.com/stuffbucket/winvm/commit/15e131fdb17d92a72dc912a3cf2400ff814a6138))
* **tooling:** detect double-encoded text in every tracked text file ([1fd9f8f](https://github.com/stuffbucket/winvm/commit/1fd9f8f1b8ca39e6e551939ba78096451bc71e06))
* **tooling:** let the comment check remove what it rejects ([dcf0860](https://github.com/stuffbucket/winvm/commit/dcf0860d1ee31b6bf357b1272e2b783c4c49880a))
* **viewer:** follow the event records instead of polling, and make status a pure read ([38b7d2d](https://github.com/stuffbucket/winvm/commit/38b7d2da3aa13a5d4677ed7d71a8887a091fa3d6))
* **viewer:** follow the event records through one long-lived sidecar ([bc6ddc6](https://github.com/stuffbucket/winvm/commit/bc6ddc6fcd3c1bb762da0d96e95ffe6828e30e31))
* **viewer:** offer Protect now for a VM an older winvm started ([54aba02](https://github.com/stuffbucket/winvm/commit/54aba0228f1b2d3227c0784071407871520adacf))
* **viewer:** update from the event stream instead of polling status ([27028a8](https://github.com/stuffbucket/winvm/commit/27028a87fe80dad0c07f3487d5677b98ad3312cc))


### Bug Fixes

* adopt strict TypeScript and pedantic clippy, clear Rust advisories ([ec4a925](https://github.com/stuffbucket/winvm/commit/ec4a9258277f3540ea8d15ec949a017b45963aec))
* **ci:** dispatch release PR checks from ref changes ([e481d03](https://github.com/stuffbucket/winvm/commit/e481d03420fcfe67fbcec1d36a421b64f366848a))
* clear every Biome lint finding by hand ([760be9c](https://github.com/stuffbucket/winvm/commit/760be9cb2fb6c60c8aa5ccf95e42e0cb2dc3ef58))
* **cli:** winvm status no longer repairs; run winvm reconcile instead ([d3ce606](https://github.com/stuffbucket/winvm/commit/d3ce6065e12fda6b5cf8ac0c257a86e08a064144))
* **core:** admit undefined in the stream reader shape and test fixture under exactOptionalPropertyTypes ([6de6530](https://github.com/stuffbucket/winvm/commit/6de65305130a62718389e2e84480bb616c30eecf))
* **core:** answer at once when an op can't take the lease, and look once more before calling the service gone ([2f31215](https://github.com/stuffbucket/winvm/commit/2f312150e24d61162306295fe9b66947ca3d048a))
* **core:** answer hostEnding during host end even once the service is stopping ([91e1554](https://github.com/stuffbucket/winvm/commit/91e1554c6c009b0349846e3e18d4984ca0ec7054))
* **core:** await stdin writes so a write failure is observed ([f42f219](https://github.com/stuffbucket/winvm/commit/f42f219d14b8c634c58c35d8fbee3a64a3763961))
* **core:** bound each read of the record and never throw from a rotation check ([1b1f370](https://github.com/stuffbucket/winvm/commit/1b1f3701e4cc1e0938aeeab517601819ede659d2))
* **core:** call a host-end stow cut off when QEMU quit for it but the save never finished ([18cbdaa](https://github.com/stuffbucket/winvm/commit/18cbdaa5a2a8892d98a43f03c5fb95ac22b1e300))
* **core:** cancel only what was asked, end queued ops as never begun, and refuse ops that can't be recorded ([2540d4a](https://github.com/stuffbucket/winvm/commit/2540d4a310aef999f8532ba988d60f80f03a5054))
* **core:** check an op is still running just before each QMP or guest agent command is written ([ddd6b7a](https://github.com/stuffbucket/winvm/commit/ddd6b7a3034eac43153fd515a6ddfdd75cfef886))
* **core:** count a reboot by Windows' new boot even when the record misses the RESET, and stop when QEMU exits ([77a94a6](https://github.com/stuffbucket/winvm/commit/77a94a68ac9a3ffb9c152dba28d52bb9c4446145))
* **core:** end resume's and wake's wait for the guest when QEMU exits, and end queued ops once QEMU is gone ([c357ad7](https://github.com/stuffbucket/winvm/commit/c357ad726c459b737423197afb3578d8d7ae6839))
* **core:** follow an op only when its service names a pid that could be it ([f8236f7](https://github.com/stuffbucket/winvm/commit/f8236f743c54b30321de48c2f1c70850ec12f2f9))
* **core:** follow the record's cursor and QEMU's own monitor close in stop ([1d115a7](https://github.com/stuffbucket/winvm/commit/1d115a7f3d45225a96298449ef4ba576325da794))
* **core:** free a lease only when its holder fails the identity check ([d447fcd](https://github.com/stuffbucket/winvm/commit/d447fcdbbf5aeec1bac6fd285c3ed3219ae4839b))
* **core:** give host end priority over the ops the service runs ([12ae9fc](https://github.com/stuffbucket/winvm/commit/12ae9fc51915d990b4f98967f88dcec123951a5f))
* **core:** hand an adopted service over at the next reconcile, so its shield returns during a session ([1312b4c](https://github.com/stuffbucket/winvm/commit/1312b4c2a9a73b14d8c74d023032fecfac0160c3))
* **core:** hand an adopted service over to restore its shield, and leave it alone at host end ([7d32d48](https://github.com/stuffbucket/winvm/commit/7d32d484c28cc3e8dc8479069f95561475de6470))
* **core:** hold the lifecycle lease in run and test's own steps ([703214b](https://github.com/stuffbucket/winvm/commit/703214b9f6634ba239970dc82e9d2fba01fad583))
* **core:** identify each record file by a generation line, not its inode ([362e21b](https://github.com/stuffbucket/winvm/commit/362e21bab84bde714f2e01f4ffbda364e33561b4))
* **core:** keep a failing power-button step from aborting the agent install ([e6272a3](https://github.com/stuffbucket/winvm/commit/e6272a3f05bb576308ae6c37c557e4f241b128e4))
* **core:** keep kill off a starting machine and say when it cannot read QEMU ([d3bd565](https://github.com/stuffbucket/winvm/commit/d3bd5651ab791dcd52430e8342c53d2eae930ff7))
* **core:** kill QEMU directly only while its lock names it, and leave a held build scratch alone ([e5f2ac3](https://github.com/stuffbucket/winvm/commit/e5f2ac3131ab06bf8f378358873849a27eb38ff1))
* **core:** kill the mount listing too when it outlasts the host-end unmount budget ([fb768f1](https://github.com/stuffbucket/winvm/commit/fb768f1517250a57a2b5a45fda9def92031d867c))
* **core:** let a kill succeed when another kill already ended QEMU ([c7fb8a1](https://github.com/stuffbucket/winvm/commit/c7fb8a1dc941dd708137ca6b96f90f3eb96e3dfc))
* **core:** let winvm kill end a QEMU of the instance that no longer holds qemu.pid ([6f0fa8e](https://github.com/stuffbucket/winvm/commit/6f0fa8eeab8611a96b6de0122b6ed135cdf7d7e2))
* **core:** make kept launches, kills and notes honest at their edges ([7dc23c4](https://github.com/stuffbucket/winvm/commit/7dc23c4aa70d470a77928f375d2db6ec4cdb2540))
* **core:** make lifecycle verbs exclusive with one per-instance lease ([a38f4a5](https://github.com/stuffbucket/winvm/commit/a38f4a51f3f4c0416dd217b60a7276a039b66508))
* **core:** make lifecycle verbs exclusive with one per-instance lease ([58075cb](https://github.com/stuffbucket/winvm/commit/58075cb61ce55de657ab3190ac9539578121ba93))
* **core:** make status a pure read and repair management on explicit triggers ([f01bf7c](https://github.com/stuffbucket/winvm/commit/f01bf7c1bc74e292377f8bad6568be2d106dde83))
* **core:** make the guest's power button shut Windows down, on new and existing guests ([1ff8ed2](https://github.com/stuffbucket/winvm/commit/1ff8ed2e85da969d0ee66e25d7f58b26aaa329c0))
* **core:** mount the guest's drives again in the client that follows an op, not in the service ([8a660ab](https://github.com/stuffbucket/winvm/commit/8a660ab5cd66779c8fd19a88ee04b89fa8dd7553))
* **core:** name --boot when a recall fails, so start is never stuck on a stow ([27e85d3](https://github.com/stuffbucket/winvm/commit/27e85d3db4f921589c292c519e2e6129a82a2248))
* **core:** never boot out a live keeper, and harden the keeper helpers ([71cb804](https://github.com/stuffbucket/winvm/commit/71cb80432c213518c034313a5c56da5c1085f33d))
* **core:** never read from before the cursor when the record rotates mid-read ([be9a928](https://github.com/stuffbucket/winvm/commit/be9a928431f4205361ff31854a241b0985dd4821))
* **core:** never take a keeper's refusal as a kill, and never start beside a running QEMU ([02b0736](https://github.com/stuffbucket/winvm/commit/02b0736d6acc04747185c19e086aed96a003d00c))
* **core:** never take or signal a pid of 1 or less from a lock or a pidfile ([f628fbf](https://github.com/stuffbucket/winvm/commit/f628fbf9053a66392fb13716bf359b421dc5889c))
* **core:** never touch the ISO's volume when reading status ([e4e4efc](https://github.com/stuffbucket/winvm/commit/e4e4efcd20810a3e2005c14712df79766f5e0088))
* **core:** pass kept children a short list of the caller's variables ([f452ca9](https://github.com/stuffbucket/winvm/commit/f452ca9d0fb1b2f18ebf4d9982286594298652f3))
* **core:** print keeper entries in winvm events ([6a76aa4](https://github.com/stuffbucket/winvm/commit/6a76aa463e6fc4fc41036adf624be8aab28d7f92))
* **core:** read lines written into the archive after the cursor moved on ([7769eb7](https://github.com/stuffbucket/winvm/commit/7769eb75cb3fd373b519d6bac6e7ace2744e0516))
* **core:** read only an op's begin and end lines for the host-end stow ([ceef73d](https://github.com/stuffbucket/winvm/commit/ceef73dd350e32f19cfd14a9205afc8aecf09598))
* **core:** read pidfile locks with each platform's fcntl, so core tests pass on Linux ([94c33be](https://github.com/stuffbucket/winvm/commit/94c33beb8560427477a5f8f648f93364a5b8d254))
* **core:** record a failed reconcile as failed ([dc7dca7](https://github.com/stuffbucket/winvm/commit/dc7dca7a4cb45ac1967c341d7178e0661b09c75c))
* **core:** record an idle stow that winvm refuses once, and stop retrying it ([d9384bf](https://github.com/stuffbucket/winvm/commit/d9384bf62da59d66313f2994f7e58fc0a55b5c4c))
* **core:** refuse, not fall back, when a lease names another instance's keeper ([a1179ae](https://github.com/stuffbucket/winvm/commit/a1179aed8829926c2dca2beebd87035ccee9d649))
* **core:** remount the guest's drives under the instance's lease, and never during host end ([7a3184e](https://github.com/stuffbucket/winvm/commit/7a3184e0213c17ee0f460d6e5390184eb29144ae))
* **core:** report an op host end ended as such, and keep late output out of its record ([4aaae44](https://github.com/stuffbucket/winvm/commit/4aaae441206af919f6ec9a8ec82d1d7abdcf1742))
* **core:** report which host-end path ran, without blaming a stow on a choice or a success ([3a4c78a](https://github.com/stuffbucket/winvm/commit/3a4c78a684b7b2c7b5449622c13278ffe3e2f085))
* **core:** retire a lingering protocol 2 keeper instead of launching QEMU detached ([b1e32b3](https://github.com/stuffbucket/winvm/commit/b1e32b33125b431f28fd116b485f475432688c5f))
* **core:** retry the reconcile lock at once after taking it over from a dead holder ([60d7c83](https://github.com/stuffbucket/winvm/commit/60d7c83f85740b69069a0c7117a6a893e7c91098))
* **core:** retry the reconcile lock at once after taking it over from a dead holder ([4614868](https://github.com/stuffbucket/winvm/commit/46148681faddef906d641badd55193fa130ea255))
* **core:** say how the keeper ended Windows when the Mac shut down ([09693b2](https://github.com/stuffbucket/winvm/commit/09693b2667a1d0dd69be64624f2c15a9cab1794e))
* **core:** say in status when a stow of a VM could not be recalled, and recognise an override runtime ([e41c995](https://github.com/stuffbucket/winvm/commit/e41c9950f8beab7438a6d36896cce83582b04905))
* **core:** say what a timed-out stop leaves running and how to get it back ([e97d564](https://github.com/stuffbucket/winvm/commit/e97d5645cd0ddd9fb205ce742fdd1befbcf352bd))
* **core:** stop the service once its kill is recorded, and name a detached queued op ([cf310e3](https://github.com/stuffbucket/winvm/commit/cf310e312bbef3e8174feb79377fdf49c6c8d307))
* **core:** stop Windows with the ACPI power button and undo nothing after asking ([a6e8e79](https://github.com/stuffbucket/winvm/commit/a6e8e791fa624c334e61425180eb424aa7a297a8))
* **core:** stop Windows with the ACPI power button and undo nothing after asking ([8204859](https://github.com/stuffbucket/winvm/commit/8204859d99cc87131a5c7a281399a82a581a19b0))
* **core:** stow at host end only what the installed runtime will recall ([8c8d258](https://github.com/stuffbucket/winvm/commit/8c8d258055c5a7ec140a85183a9b7d6fbd20d05b))
* **core:** surface guest-shutdown error replies for reboot too ([3796c05](https://github.com/stuffbucket/winvm/commit/3796c05047418826f8f553cd59fa7eef54b5da60))
* **core:** surface guest-shutdown error replies instead of swallowing them ([0704ab9](https://github.com/stuffbucket/winvm/commit/0704ab9c641873572fb6d08d9c2715ae7bc775a9))
* **core:** tie a keeper's host end to its own QEMU and say what it really did ([fad9d7f](https://github.com/stuffbucket/winvm/commit/fad9d7f6a1f85fe37098429e4e65452b8af1c7ef))
* **core:** tie startKeeper to its lease's keeper, and keep fresh versions ([1d864da](https://github.com/stuffbucket/winvm/commit/1d864dacb34093d5dcd7e1689b11f0df40cc439e))
* **core:** verify a pid is the instance's QEMU before killing it ([bab7fe8](https://github.com/stuffbucket/winvm/commit/bab7fe8eabefd9428f3b641d9c8ab880f58edde2))
* **core:** wait out the answer before a Ctrl-C, check the service by its start time, and let --wait wait ([c68539a](https://github.com/stuffbucket/winvm/commit/c68539a7921c0ea915274daeaf24ae71d0d055f3))
* **core:** warn when test teardown leaves a pool member running ([0939683](https://github.com/stuffbucket/winvm/commit/09396839b5640bb9cde65e26a612d7dfba0b8fb7))
* **core:** winvm start on a running instance mounts the guest's drives again ([d8383ca](https://github.com/stuffbucket/winvm/commit/d8383cab08673df293461462023ad5f6e7ffa32d))
* **deps:** update plist and tokio past their advisories ([bd9dd67](https://github.com/stuffbucket/winvm/commit/bd9dd6730c53154c08422f64fcbcd940619ff19f))
* **keeper:** answer hello from newer clients, cap a request as it arrives ([accf6f8](https://github.com/stuffbucket/winvm/commit/accf6f87630b5699eff666ca16d91240992a0050))
* **keeper:** count a service already ending as acting, and never press the button under a live lease ([eb818f9](https://github.com/stuffbucket/winvm/commit/eb818f967f295c6ebb2b766a3a3e84c37b35edf0))
* **keeper:** give every child an explicit signal mask ([e3a5a7f](https://github.com/stuffbucket/winvm/commit/e3a5a7f178758d330295a91fd61272f3678cce59))
* **keeper:** give kept children the umask of the command that launched them ([9d41369](https://github.com/stuffbucket/winvm/commit/9d413691865cf1fde70818e86664ab6f6e2c9afa))
* **keeper:** give the service 5 s after QEMU quits to finish writing its stow ([465662b](https://github.com/stuffbucket/winvm/commit/465662b53547bd275c95958e01e6b9095421d6e0))
* **keeper:** hand the host end off in two phases, so the guest never gets two actions ([8ce98a6](https://github.com/stuffbucket/winvm/commit/8ce98a6a4aec241dbbc089ddf5db0afa4392dd6f))
* **keeper:** ignore a hand-back once the keeper has taken the host end over ([c46c904](https://github.com/stuffbucket/winvm/commit/c46c904bf0e4fa698b5360ac5884bd984a38f62c))
* **keeper:** keep a launch's sidecars, quit a stopped guest at once ([3691e5c](https://github.com/stuffbucket/winvm/commit/3691e5c41c35d78514fd6bdfb2eb7750927d0992))
* **keeper:** launch past a stale state, park on a bad spec, never stall on a client ([509d93f](https://github.com/stuffbucket/winvm/commit/509d93f9f59eb8a1f1c25cde61f6e4bd6e2e12a5))
* **keeper:** never adopt or signal a pid of 1 or less ([8bdb52f](https://github.com/stuffbucket/winvm/commit/8bdb52fe2f3865f1afbde32654bb8b648772b36f))
* **keeper:** reap a child that exits right after launch ([2a2155c](https://github.com/stuffbucket/winvm/commit/2a2155ca895dbe493175477d1613cbcfefa8bea6))
* **keeper:** tell sessions apart by boot UUID and fail safe at start ([0de8f68](https://github.com/stuffbucket/winvm/commit/0de8f68c72c03c9a9748b3bf4f9baf83f39c2e15))
* **keeper:** wait on a lease only while its holder is the process that took it ([024d48e](https://github.com/stuffbucket/winvm/commit/024d48e8c7bc157fba558431355bc353dd3cef69))
* **lifecycle:** resolve every VM before viewer exit ([#37](https://github.com/stuffbucket/winvm/issues/37)) ([1cbf8aa](https://github.com/stuffbucket/winvm/commit/1cbf8aae38b3faf3d2bd8060ea05f8fd13f2ec0b))
* make the checkpoint look a modal, expose the meter note, and remove three timing-dependent tests ([a9980fb](https://github.com/stuffbucket/winvm/commit/a9980fb3f1e51125f73c65f43c26b87df184c1f9))
* **savecmds:** decide a stow's recall before winvm stow stops the watcher, and restart the watcher a failed stow stopped ([d026edc](https://github.com/stuffbucket/winvm/commit/d026edc5f2d3198554d2dcf2156ab5bcb869b75e))
* **savecmds:** let a load of a stow-kind aside supersede the real stow too ([7cdf9c1](https://github.com/stuffbucket/winvm/commit/7cdf9c1a661094f60b693d5c32e975e55250bd96))
* **savecmds:** refuse an unrecallable stow before taking the lease, and record it as a refusal ([2ead55c](https://github.com/stuffbucket/winvm/commit/2ead55c0a9dd05f987e9050941933055318ac73d))
* **savecmds:** restart a stopped watcher only when QEMU says it runs a guest ([1c1dc30](https://github.com/stuffbucket/winvm/commit/1c1dc30ce845d2a79a7975447102acf96a36b577))
* **saves:** label a save with the QEMU that produced it, and refuse a recall no QEMU here can take ([ecf1876](https://github.com/stuffbucket/winvm/commit/ecf1876e33bc6ebc92b44c906a0c755da4e122df))
* **saves:** move a stow aside when its QEMU will not quit, so start never recalls it ([105ff78](https://github.com/stuffbucket/winvm/commit/105ff78db857169b15b6b6abec3fef3162eeb666))
* **saves:** refuse a stow whose QEMU did not say its version as undecided, so the watcher tries again ([cff06e8](https://github.com/stuffbucket/winvm/commit/cff06e8928153556ab13474c79536b2ade4d0076))
* **saves:** refuse in createSave any stow the installed runtime could not recall ([df2a237](https://github.com/stuffbucket/winvm/commit/df2a2372847424d8bc61d2b6fe9f65ac0c8469e6))
* **saves:** refuse saves a restore could not replay, and keep launch and runner cleanup honest ([2cfa706](https://github.com/stuffbucket/winvm/commit/2cfa7064db1ba3c311d78374bf2504db834dcc61))
* **saves:** restore the captured display configuration ([f32cb4c](https://github.com/stuffbucket/winvm/commit/f32cb4cc5d9a1ed71c9d0bbd4d4bafd782dcb10b))
* **saves:** set an unfinished stow aside as what it is, or delete it, never leave it to be recalled ([84cd4a5](https://github.com/stuffbucket/winvm/commit/84cd4a5644ededf087276126ee853e1e3fa5d21d))
* **saves:** set an unfinished stow aside by renaming it first, and mark it rather than delete it when it can't move ([e419663](https://github.com/stuffbucket/winvm/commit/e4196634311f656aa2adf7a93df340cdba8f6a9e))
* **saves:** stamp a save with the runtime its QEMU was launched from ([50f4ab0](https://github.com/stuffbucket/winvm/commit/50f4ab06465e87c011ed8c1829c11e65b6816db8))
* **saves:** unmount the Finder drives before a host-end stow, within 3 s, and write the stow before quitting ([654d3af](https://github.com/stuffbucket/winvm/commit/654d3af2fe5b29a47406e61742c38218b2cf970d))
* **saves:** use up a stow once QEMU has loaded it, however long Windows takes to answer ([9cfcc70](https://github.com/stuffbucket/winvm/commit/9cfcc70377cedf41a03dd83fafda36a86306675f))
* **scripts:** check indexed access and option values instead of assuming they exist ([6965025](https://github.com/stuffbucket/winvm/commit/6965025a3f6b02d8523806e5331b9de6ba303fef))
* **scripts:** drop a fallback the compiler now knows is dead ([b4e92df](https://github.com/stuffbucket/winvm/commit/b4e92dfd655e3b083baa3c5e0da8e5006d9772c8))
* **scripts:** make accept-keeper.sh safe to rerun and its report total ([423125b](https://github.com/stuffbucket/winvm/commit/423125b9d3ad7fe49d0a954e05034f5036a78397))
* **scripts:** make the saved-display acceptance runner startable and interruptible ([b76567e](https://github.com/stuffbucket/winvm/commit/b76567ed72987a3af4f7eb6fd68d294bd4d17c0a))
* **scripts:** report a failed rust input build instead of failing inside cargo ([63c00f9](https://github.com/stuffbucket/winvm/commit/63c00f95c250ca2770091bd943be6815c77d18d2))
* **stop:** report a stop interrupted after the request, and say when the host powered Windows off ([c6a7487](https://github.com/stuffbucket/winvm/commit/c6a7487aebe138d9ee6a73bc8bc572370de5f08b))
* **stop:** report a stop interrupted after the request, and say when the host powered Windows off ([21dcadf](https://github.com/stuffbucket/winvm/commit/21dcadfa4cd46e75d19be5a8b8b47e4995927925))
* **stop:** roll back on an interrupt before the request, and report a killed or settled stop correctly ([26773b9](https://github.com/stuffbucket/winvm/commit/26773b9c550464ff0e63b10352f5d4eb48dbf4c8))
* **terminal:** renew the focus lease for the session the view shows now ([4a74cfc](https://github.com/stuffbucket/winvm/commit/4a74cfce40b77c9a82e6d1bd545a7c41c85f09e4))
* **tooling:** count clippy findings from its summary lines so cached runs still report them ([7b5feb5](https://github.com/stuffbucket/winvm/commit/7b5feb5177ce3e6f6856f97013b319429fd1fdea))
* **tooling:** reject every eslint directive and any oxlint form but the reasoned line one ([9536702](https://github.com/stuffbucket/winvm/commit/9536702c17165b0c844ccb1d5ea8b4a916888a65))
* **types:** keep argument types on async bun:test matchers ([6c1e30d](https://github.com/stuffbucket/winvm/commit/6c1e30dd8335e281ea8e530acaab74b1140aef4b))
* undo the biome autofixes that change behavior ([ba80552](https://github.com/stuffbucket/winvm/commit/ba805526128166872fd84ff7dd806eb0d0487d02))
* **viewer-rust:** keep clippy clean after rustfmt reflow ([3835fc3](https://github.com/stuffbucket/winvm/commit/3835fc343270aa7c4e55b5bf16dba06fc4bec1ab))
* **viewer:** ask again soon for a screen it could not reach ([6a6dd2a](https://github.com/stuffbucket/winvm/commit/6a6dd2a6bbb41cd0dc7500fe00d6cedd216c5248))
* **viewer:** decide a logout off the main thread against one deadline ([7a0d19e](https://github.com/stuffbucket/winvm/commit/7a0d19ee70ec03e5010caf47ed396cef52e4d677))
* **viewer:** describe each resource meter with its note instead of nesting the note inside it ([1b96569](https://github.com/stuffbucket/winvm/commit/1b96569febb4127f3ffe8c81572fcddd3858fd8b))
* **viewer:** emit tokens.css without comments ([a528b86](https://github.com/stuffbucket/winvm/commit/a528b867e1af976d37c2f66f80430139925397e4))
* **viewer:** generate tokens.css in the shape the formatter leaves it ([22fb9b6](https://github.com/stuffbucket/winvm/commit/22fb9b66881e31f8d9139e4e94aa7633b9a73c5b))
* **viewer:** head the file list with a real table header row ([42b00d5](https://github.com/stuffbucket/winvm/commit/42b00d56a89c91477dea88bf0ed7586426f87c04))
* **viewer:** make the checkpoint look a modal dialog that takes and returns focus ([e11e336](https://github.com/stuffbucket/winvm/commit/e11e336daef52f44fec38e05031558390efcc7de))
* **viewer:** never leave a close-owned command recorded once its task ends ([6cae3aa](https://github.com/stuffbucket/winvm/commit/6cae3aa84abb74e08bd89c5af0543eaa39b5789a))
* **viewer:** offer Protect now only when the stow could be recalled ([ab3b745](https://github.com/stuffbucket/winvm/commit/ab3b745ed1cfab6b3ac8bdf951380eaa37f93aec))
* **viewer:** re-read an instance at an op's begin and end, not at each line it prints ([1ef2c75](https://github.com/stuffbucket/winvm/commit/1ef2c7510305d5bd302520cd66123c4a95511b2f))
* **viewer:** read a single machine's status at logout, and only wait on live machines ([e67e6bf](https://github.com/stuffbucket/winvm/commit/e67e6bf3f55290b24fb8a22ae2eb7b9ec71783dc))
* **viewer:** route every app exit through the close flow ([f4110e6](https://github.com/stuffbucket/winvm/commit/f4110e65bf6feedeaac19e26b996a2822fe2cc13))
* **viewer:** route every exit through the close flow and keep the close recoverable ([7c8bb95](https://github.com/stuffbucket/winvm/commit/7c8bb952137f77ba27934c6494a46618cea8d426))
* **viewer:** run one repair at a time and back off only after a failed one ([937547a](https://github.com/stuffbucket/winvm/commit/937547a61e65e705e3dc3f99c149019e8ed9acac))
* **viewer:** run without the quit hook in a release build that cannot install it ([d62a913](https://github.com/stuffbucket/winvm/commit/d62a913912240dc45424c018808346d02c867754))
* **viewer:** satisfy pedantic clippy in the close, drag-out, usage and entry code ([579509d](https://github.com/stuffbucket/winvm/commit/579509dda77f21a51b8c89854bba0c4d2c186659))
* **viewer:** say why Protect now is offered when the keeper could not start ([7f908ea](https://github.com/stuffbucket/winvm/commit/7f908eaf2e0759ffee2ddc934cdcffd51cd05487))
* **viewer:** signal the event stream before closing its stdin ([7d39d71](https://github.com/stuffbucket/winvm/commit/7d39d71abb83fb882a73f49e1a78985a85c7b3c5))
* **viewer:** spell the menu ellipses as one character ([ca13747](https://github.com/stuffbucket/winvm/commit/ca13747f65c71ec96c019998d33305fbaae9acb8))
* **viewer:** start the event stream from the end when its cursor is refused ([e277d85](https://github.com/stuffbucket/winvm/commit/e277d85be66d7b162f535955e2d2bea097906889))
* **viewer:** state the look overlay's real keyboard path in its suppression ([670a7a6](https://github.com/stuffbucket/winvm/commit/670a7a641d4aee9dfc8f134cccda2f01b89b29ff))
* **viewer:** write a pending note to the checkpoint it was typed for when the selection changes ([57ee713](https://github.com/stuffbucket/winvm/commit/57ee713add44d73652c002f385594969d63e0cec))
* **watch:** mark the watcher's own stow with --automatic instead of an inherited WINVM_AUTOMATIC ([779ef61](https://github.com/stuffbucket/winvm/commit/779ef61adb60dd37f09fa7ddfc3e63827df7ef2a))
* **watch:** publish idle stow as off, with why, while a refusal holds it off, and show it in status ([35d5c9e](https://github.com/stuffbucket/winvm/commit/35d5c9e7e3cca09f49e4295c1aed3b59699537d4))

## [0.1.3](https://github.com/stuffbucket/winvm/compare/v0.1.2...v0.1.3) (2026-11-03)


### Features

* **agent:** keep the display helper running, and report memory and C: ([74bcc3a](https://github.com/stuffbucket/winvm/commit/74bcc3a34d8aef4993f7d72ec12ab50bb7a383a8))
* **agent:** list guest folders, and copy folders out with get ([d60ffe7](https://github.com/stuffbucket/winvm/commit/d60ffe7c5a0fccad8a2581bdf3232f6acb5a28fb))
* **agent:** terminals over a WebSocket on GET /term ([832de3c](https://github.com/stuffbucket/winvm/commit/832de3c3a54f734e20d8d2bb1e1235fd3dc82770))
* **app:** a Terminal window with tabs of shells in Windows ([539f004](https://github.com/stuffbucket/winvm/commit/539f00497e041fb53445f97ab394650e2c0c9548))
* **app:** call a machine's agent directly, through winvm agent connect ([98e309f](https://github.com/stuffbucket/winvm/commit/98e309f39b71f313353bb7109b337d5304fc8c3e))
* **app:** rename Terminal tabs and the window, per instance ([d1ee3fc](https://github.com/stuffbucket/winvm/commit/d1ee3fceabb5e7e85dae7df4a92ddd9194499781))
* **app:** smooth live resize, Resources in the panel, a Windows machines menu ([579bb74](https://github.com/stuffbucket/winvm/commit/579bb749e32b5df8a4fb577e60b1b5b2748e9bc2))
* **app:** Terminal offers only installed shells, tabs in the title bar ([cb9765f](https://github.com/stuffbucket/winvm/commit/cb9765fc9bd9640d6ad8b2792623f458d32bcba1))
* **canvas:** vendor monimal's spatial canvas as @winvm/canvas ([f296a08](https://github.com/stuffbucket/winvm/commit/f296a08caaf905e8653959acef98cc29fc1c149b))
* **cli:** put copies a folder and everything in it ([9596ea7](https://github.com/stuffbucket/winvm/commit/9596ea7a308178033098804d1bb01a960868ca6a))
* **cli:** winvm create, ls --json, and plain names for new instances ([9ff0b6d](https://github.com/stuffbucket/winvm/commit/9ff0b6d6e24be1908ed5479bc54c906ce087d408))
* **cli:** winvm terminal --shells says which shells the guest has ([4fdfcf0](https://github.com/stuffbucket/winvm/commit/4fdfcf0f5aeeb5de666f408522d88789cde4044d))
* **cli:** winvm terminal, a guest shell in this terminal ([2dc6b75](https://github.com/stuffbucket/winvm/commit/2dc6b7567225ea904d8f88f12dd7efc3a09630e9))
* **core:** a screenshot with every save, and notes in the XDG data dir ([002e0f6](https://github.com/stuffbucket/winvm/commit/002e0f6bcbe22781fc7ed830d8ac4deeca3ecebe))
* **core:** agent 11 says how busy Windows' processors are in GET /stats ([9bda0b0](https://github.com/stuffbucket/winvm/commit/9bda0b0ede174cf575b5fcf6f40205fe387d419b))
* **core:** agent version 10, with both /smb/setup and /fs/touch ([da1d717](https://github.com/stuffbucket/winvm/commit/da1d717f29e0d6f512151a1e74ab7da87680a94e))
* **core:** an instance title, kept in config.json and shown in status ([97a3696](https://github.com/stuffbucket/winvm/commit/97a3696d3eab10c8e031e62926606efa2d14225e))
* **core:** forward the guest's SMB port and set up file sharing through the agent ([c27a1b6](https://github.com/stuffbucket/winvm/commit/c27a1b63d8f948d4d634cab66a89f0c86fdaa3d6))
* **core:** let QEMU's VNC server send JPEG to clients that ask (lossy=on) ([06cffb8](https://github.com/stuffbucket/winvm/commit/06cffb8c56fbb8d42849e34bbc278abfc64a7e2f))
* **core:** make, rename, move, copy and recycle guest files (agent v7) ([95eb873](https://github.com/stuffbucket/winvm/commit/95eb87354e182a1b352f17afeff241fe80d6d8ed))
* **core:** mount the guest's drives in Finder with winvm files ([a5e6dec](https://github.com/stuffbucket/winvm/commit/a5e6decedd5bfee4d9f6e4f2a06db0acf7b5f5be))
* **core:** resize virtio-gpu guests live and make it the default display ([ee1493a](https://github.com/stuffbucket/winvm/commit/ee1493a93652ccb687b93a5e8f76f9648d7f084f))
* **core:** serve the guest to Claude Code and Claude Desktop over MCP ([34133fc](https://github.com/stuffbucket/winvm/commit/34133fcf0788fcf110d8b47651f0976d1091f00b))
* **core:** share a Mac folder with Windows over virtio-fs, and carry the clipboard ([f382f41](https://github.com/stuffbucket/winvm/commit/f382f412ad18e94aadbedc874d96241eba254388))
* **core:** sleep, wake and lock verbs, and user settings in XDG config ([70f5a9f](https://github.com/stuffbucket/winvm/commit/70f5a9f57efd86af4c2f3e5e0cf962cad99df0c2))
* **core:** winvm agent connect prints the agent's address and token ([00036a2](https://github.com/stuffbucket/winvm/commit/00036a28322b218c55212e4fb496eddca562a079))
* pin winvm-runtime 11.1.2-2, with the shared folder and clipboard ([140f07b](https://github.com/stuffbucket/winvm/commit/140f07b4d8cff122d4335700f71ffd78d6fa39db))
* set a machine's processors and memory, and show its network ([ec63393](https://github.com/stuffbucket/winvm/commit/ec63393b016aae1abd8be747367085a9e974180d))
* **terminal:** bring xterm's stylesheet and keep the grid while hidden ([924a26b](https://github.com/stuffbucket/winvm/commit/924a26bc37f5aed48f1b83ac0beb73376b830495))
* **terminal:** vendor monimal's terminal renderer as @winvm/terminal ([e4a70da](https://github.com/stuffbucket/winvm/commit/e4a70da6af15545235a31559fe8a45c519f77a06))
* **viewer:** a Files window in place of the Files sheet ([0654a5a](https://github.com/stuffbucket/winvm/commit/0654a5a71c1fb4fc05e7f3caf90517f72bfb4f6c))
* **viewer:** a Shared folder section, and the clipboard with the Mac ([7bd8154](https://github.com/stuffbucket/winvm/commit/7bd8154f3007b2a6c19a308ed8eca5279927ddb0))
* **viewer:** browse the guest's files and copy with native panels ([315459f](https://github.com/stuffbucket/winvm/commit/315459fac096281f0bb87690ab770d8e90f562a7))
* **viewer:** Checkpoints, every checkpoint on a full-window canvas ([90582e1](https://github.com/stuffbucket/winvm/commit/90582e1e9e22582a0ad78d312c5041d6a229a567))
* **viewer:** drag guest files out to Finder as file promises ([4331db0](https://github.com/stuffbucket/winvm/commit/4331db088395e72500be37146738963b0a6e9da9))
* **viewer:** make a virtio-gpu guest's screen follow the window, pixel for pixel ([64487e8](https://github.com/stuffbucket/winvm/commit/64487e8b3eb92f686fbd4002cadef3bd83dac0e7))
* **viewer:** open Windows' home folder and C:\ in Finder ([6222920](https://github.com/stuffbucket/winvm/commit/6222920d1921bf453bc174fe8d5738880ebff658))
* **viewer:** Option-click on Files in Windows offers places to open ([155af58](https://github.com/stuffbucket/winvm/commit/155af5856153fad2ce3aa5267d315db270ea6300))
* **viewer:** scale the screen up to fill a window past the guest's limits ([aa2c718](https://github.com/stuffbucket/winvm/commit/aa2c718e341a9d45e383ab6ddaaa17119c802a6a))
* **viewer:** turn "Share with an agent" into "Use with Claude" ([056510e](https://github.com/stuffbucket/winvm/commit/056510ea2c07bc43dea8ab2a99bfee070d499d68))


### Bug Fixes

* **app:** drop tabs never taken when the Terminal window closes ([7f71c19](https://github.com/stuffbucket/winvm/commit/7f71c19a308d5325069b47a9c557055d15da03e8))
* **app:** fill the window with the guest's screen by default ([2cc63f9](https://github.com/stuffbucket/winvm/commit/2cc63f9841476f49c525acad76209606a307bebf))
* **cli:** winvm terminal in an unsized pty opens at 80x24 ([7a49d05](https://github.com/stuffbucket/winvm/commit/7a49d050d0b754e136eb0dde0bb734428a0374aa))
* **core:** a QEMU pidfile gone mid-read means not running, not an error ([370e15c](https://github.com/stuffbucket/winvm/commit/370e15c44193190e9c8dd36619ff6b29e763e4a1))
* **core:** a save of a running guest shows as running, and Finder's drives refuse a frozen guest ([c64b6c8](https://github.com/stuffbucket/winvm/commit/c64b6c805993fd903dc20e0b461a57d1c8d8b05c))
* **core:** keep a paused guest paused and leave it alone ([9db91b2](https://github.com/stuffbucket/winvm/commit/9db91b2844aa128273eeafec03cbbace8e2b15e5))
* **core:** keep share install --json's stdout to one JSON object ([1bea470](https://github.com/stuffbucket/winvm/commit/1bea47060647bbab0a8dee9caba2cf966f98e8a0))
* **core:** set a screen size Windows refuses at its lock screen once someone signs in ([4cf3ea7](https://github.com/stuffbucket/winvm/commit/4cf3ea78c674f79b6ea1d37ad14f592af34fa57e))
* **core:** work out the firmware directories once per state directory ([76bf896](https://github.com/stuffbucket/winvm/commit/76bf89601fe7dd4c05df99787de4b9d138ef1ed4))
* name stuffbucket as the copyright holder in LICENSE ([ca46a33](https://github.com/stuffbucket/winvm/commit/ca46a33d044e38fe99ac040371c1715ddaa77cde))
* **viewer:** bundle React's production build for both windows ([6a202c7](https://github.com/stuffbucket/winvm/commit/6a202c72b74aededf9944646795c4bd75c45c69f))
* **viewer:** keep a window size Windows can't take yet, and ask again with both steps ([ff1f979](https://github.com/stuffbucket/winvm/commit/ff1f979c20fd02a3f3dcb9ff61b11d21c30b89cf))
* **viewer:** keep one agentFetch in backend.ts ([c95640b](https://github.com/stuffbucket/winvm/commit/c95640b47b166e6731d8e1db97c349ab278ed681))
* **viewer:** keep Pause true to the machine; add Sleep, Lock and a pause overlay ([64b3bd2](https://github.com/stuffbucket/winvm/commit/64b3bd26bf314da064e36b8ab63873f8d2499267))
* **viewer:** keep QEMU's VNC refresh from backing off ([4c6be0c](https://github.com/stuffbucket/winvm/commit/4c6be0ceaceb27ba0ebdd05157cd4fe37fb31e26))
* **viewer:** keys and flights in Checkpoints after a dialog or a load ([f8d811e](https://github.com/stuffbucket/winvm/commit/f8d811e125b0a84ab1d6616bd473eafff50a782b))
* **viewer:** lead the CPU meter with Windows' own figure ([460d03e](https://github.com/stuffbucket/winvm/commit/460d03ec579172167d8ef1b979daabf33c6beb55))
* **viewer:** one writer for settings.json, so the pause overlay and Checkpoints keep each other's keys ([fa125a3](https://github.com/stuffbucket/winvm/commit/fa125a3a6cf5f0a9a920eb8f258b6f6b68448e1b))
* **viewer:** opaque chrome over the Checkpoints canvas, so a card's text never shows through the title ([692f355](https://github.com/stuffbucket/winvm/commit/692f3554d1090687adfe2376b29635627fe2700f))
* **viewer:** plainer power confirmations ([e70ce43](https://github.com/stuffbucket/winvm/commit/e70ce43f29cc4f9ee6d9927462e26db36a8b5029))
* **viewer:** prevent stray Windows key presses ([d3599c3](https://github.com/stuffbucket/winvm/commit/d3599c35b4000aed5891d9adb1eb5bbc6327b4f9))


### Performance Improvements

* **viewer:** the Files window calls the guest's agent directly ([fb053f7](https://github.com/stuffbucket/winvm/commit/fb053f7c4ba9d9a4f86cdae52c5bdb9fe5f0366a))

## [0.1.2](https://github.com/stuffbucket/winvm/compare/v0.1.1...v0.1.2) (2026-10-28)


### Features

* **app:** check for updates and install them in place ([c9b1bba](https://github.com/stuffbucket/winvm/commit/c9b1bba79e18b791fdccd2e35d01a7a37f0d624f))


### Bug Fixes

* **cli:** list ui and --pool in winvm help ([3121e18](https://github.com/stuffbucket/winvm/commit/3121e188ac8d32e3d25a30021d69c304029025ea))

## [0.1.1](https://github.com/stuffbucket/winvm/compare/v0.1.0...v0.1.1) (2026-10-28)


### Bug Fixes

* **qga:** ask the agent who is logged on, and bound each probe ([e57ab03](https://github.com/stuffbucket/winvm/commit/e57ab03c20805284f78c36d74d972d5c96da77c7))
