# winvm release: reference

Companion to [SKILL.md](SKILL.md). Old-pipeline facts were checked 2026-11-03 against v0.1.0-v0.1.3. The current pipeline passed a full private rehearsal and shipped v0.1.5 on 2026-12-09 as its first successful real one-run release.

## What the restructure changed, and why

| Old (v0.1.0-v0.1.3) | New |
|---|---|
| `release-please.yml` on every push to main: hand-written tag step (reads the manifest, pushes an annotated tag), a label step that failed on every release (`autorelease: tagged` did not exist; `gh pr edit` validates labels), `gh workflow run release.yml`, `gh workflow run ci.yml`; release PR via `bunx release-please@17.11.2 release-pr` | One `release.yml`: `googleapis/release-please-action@v5.0.0` (SHA-pinned) creates the tag (`force-tag-creation`) and the draft (`draft: true`) and manages labels itself. Only `ci.yml` is still dispatched, for the release PR. |
| `release.yml` on a `v*` tag (dispatched): `release` job (check, SBOM, draft via changelogithub), then `macos-dmg` (start builder, poll the release for assets up to 50 min), then `publish` | Same run: `check` and `build` in parallel, then `publish`. `build` waits on the builder run itself (id from the dispatch response), not on assets. |
| `finish-release.yml` (manual) for a builder run that finished after `macos-dmg` stopped waiting | Deleted. Recovery is Re-run failed jobs on the same run. |
| `release-assets.sh TAG WAIT`: poll, rename `winvm.dmg`, `latest.json` | `release-assets.sh TAG SBOM`: no polling; `latest.json`, SBOM and the signed keeper; asserts the exact 9-asset set. The rename is gone because the config sets `dmg_name`. |
| No check that `sign_nested` matches the runtime or the builder's policy before the tag | `scripts/preflight-signing.ts`, run by `ci.yml` as the `Signing preflight` step of `check`. |
| `release` environment admitted only `v*` tags | Must admit `main` (the run starts on a push to main). Setting changed by hand. |
| Runbook claimed: PR `check` required, assets immutable by setting, `macos-dmg` only prints a command | Rewritten. Facts: rulesets `Protect main` (deletion, non_fast_forward) and `Require PR` (pull_request, 0 approvals) have no `required_status_checks`; `immutable: false` on all releases; `can_approve_pull_request_reviews: true` (Actions may create PRs). |

## Current-pipeline evidence

- A full private rehearsal before v0.1.5 confirmed the release environment, app token, builder run-id dispatch, signed and notarized output names, the nine-asset assertion, and `check`. As designed, it did not publish or ask release-please to create the real tag and draft.
- v0.1.5 on 2026-12-09 was the first successful real one-run release. It confirmed release-please's tag, draft and label handling, the builder's configured asset names, final publication, and the post-publish version check.
- Recovery exposed an attempt-scoped artifact detail. A failed-job rerun of the finalizer could not download the SBOM uploaded by `check` in the prior attempt. Rerunning `check` and its dependent `publish` together recreated the SBOM and recovered the existing draft on the same release run. Do the same when a dependent rerun cannot see an earlier attempt's artifact.

## Failure at v0.1.3, and what the new run does with it (UTC, 2026-11-03)

| Time | Event | Evidence |
|---|---|---|
| 16:13 | Release PR #25 merged; tag v0.1.3 pushed; `Release` dispatched | PR #25 events; run 41672018952 (`workflow_dispatch`) |
| 16:13 | Release Please run 41671952130 red at "Mark tagged release PRs" (`'autorelease: tagged' not found`) | run log |
| 16:15 | macos-dmg starts builder (run 41672255204); fails ~25 s later at "Enforce per-repo policy": `sign_nested '...' is not permitted by policy` (policy had 24 entries, config 26 after `virtiofsd` + `libjpeg.8.dylib` from winvm-runtime 11.1.2-2) | builder run log; winvm commit 140f07b |
| 17:01 | Build-config issue #34 opened; labeled `needs-triage`, never `approved` | macos-builder #34 |
| 17:05 | macos-dmg times out after 50 min; `publish` skipped | run 41672018952 |
| 22:48 | macos-builder PR #35 merged (policy edited by hand) | PR #35 |
| 22:51-22:55 | Builder rerun green (run 41734374384) | builder run |
| 23:07 | `finish-release` run 41736597750 green; v0.1.3 published | winvm runs |

New pipeline: a maintainer's local `bun scripts/preflight-signing.ts` catches it before the merge (CI checks only the runtime half); otherwise `build` fails ~30 s after the merge with the builder's error in the job summary (`scripts/release-builder.test.ts` replays this log shape); after the policy PR merges, one Re-run failed jobs finishes the release on the same run.

Earlier pattern: v0.1.0 and v0.1.1 shipped only dmg + sha256 + SBOM (pre-updater); v0.1.2 and v0.1.3 shipped 7 assets; from v0.1.4 the keeper and its `.sha256` make 9. Release Please run 40642984921 (first PR attempt) failed at "GitHub Actions is not permitted to create or approve pull requests" (a repo setting, now on).

## Other facts worth knowing

- Builder: `workflow_dispatch` only (inputs `repo`, `ref`; `ref` must match `^v?[0-9][0-9A-Za-z.+~_-]{0,99}$`), runs on one self-hosted runner `macos-builder` registered to the builder repo (so no reusable-workflow call from winvm), run name "macOS build (dispatched)" (a proposal to name runs is in `proposals/`), concurrency `macos-build-<repo>-<ref>` with no cancel, 90 min timeout. It reads the policy from macos-builder `main` at build time, so a merged policy PR takes effect immediately.
- The dispatch endpoint returns 200 with `workflow_run_id`, `run_url`, `html_url` when the request has `return_run_details: true` (GitHub changelog 2026-02-19; `gh workflow run` prints the URL since v2.87). Without it: 204 and no id. `release-builder.sh` fails rather than guess a run if there is no id.
- `gh run watch` is not used: it reads check-runs, which the app token (Actions only) may not. `release-builder.sh` polls `GET /actions/runs/{id}` and, on failure, `GET /actions/runs/{id}/jobs` and `GET /actions/jobs/{id}/logs`; all Actions-read.
- Draft releases do not create their git tag until published, so the config sets `force-tag-creation` (release-please makes the ref via the git API) because the builder needs the tag to exist and to descend from main.
- Builder knobs for naming: `dmg_name` and `updater_name` accept `{tag}`/`{version}`; names must match `[A-Za-z0-9._-]` and end in `.dmg` / the updater's suffix. The `.sha256` beside each takes the artifact's name. Release asset names are decided in `.macos-builder/config` and asserted in `scripts/release-assets.sh`; they must agree.
- Updater: `requireSignedVersion: true`; the `.sig` trusted comment carries `version:X.Y.Z`; key id `E4167998E5A196BB`; endpoint `https://github.com/stuffbucket/winvm/releases/latest/download/latest.json`; the manifest has only `darwin-aarch64`. The private key lives in macos-builder's `signing` environment and is backed up outside GitHub. Losing it strands installed apps.
- Pre-release tags (`vX.Y.Z-rc.1`): `publish` uses `--prerelease` (no `--latest`), so `latest.json` is not moved, and the post-publish check reads `latest.json` from the tag's own download URL. The rehearsal exercised a pre-release draft and every step before publish; publishing a real pre-release remains `[unverified]`.
- Policy gate fields (macos-builder build.yml "Enforce per-repo policy"): bundle id (exact), entitlements membership (including each `sign_nested` profile), every artifact in `artifact_allowed`, volname and app_path if pinned, `sign_nested` exact string. Unknown policy keys are rejected. `scripts/preflight-signing.ts` mirrors this.
- Security: with the key in an environment that admits `main`, any code merged to main can mint an app-repoman token. main requires a PR. The token still only runs workflows on macos-builder.
- Release PR branch name: `release-please--branches--main` or `...--components--winvm-workspace` (old runs used the latter); `scripts/release-please-ci.ts` names it (`RELEASE_PR_BRANCH`) and reads its head with `git ls-remote`.

## One-time release configuration

- The `release` environment must admit `main`, because the workflow starts on a push to main. It holds `APP_ID` and `APP_PRIVATE_KEY` for app-repoman.
- app-repoman needs Actions read/write access only on `stuffbucket/macos-builder`. The release job mints a one-hour token scoped to that repository.
- GitHub Actions must be allowed to create pull requests so release-please can maintain the release PR. Main still requires a PR. The current rulesets do not require a status check, so the operator checklist requires checking the release PR's dispatched `check` run.
- macos-builder must allow `stuffbucket/winvm` and its policy must permit the bundle id, entitlement profiles, `dmg` and `updater` artifacts, names and exact sorted `sign_nested` list used by `.macos-builder/config`.

## Runtime and provisioning pin acceptance

A runtime pin change is more than a checksum update. Record the runtime release and acceptance host in the PR, then check all of these before the release PR merges:

1. Run winvm-runtime's `scripts/check.sh` against the release tarball. It checks standalone binaries, the websocket and PNG path, image operations, save formats, snapshots, port forwards and virtio-gpu paths under TCG.
2. Run `scripts/accept-runtime.sh <instance>` against a fresh disposable instance with `WINVM_RUNTIME` pointing at the unpacked release. It covers HVF, guest reboots after saves, and crash reports from QEMU, swtpm and zstd. Inspect a failed guest before stopping it.
3. Run the cage check used by the runtime acceptance process.
4. Run `bun scripts/preflight-signing.ts`. Its runtime half checks `.macos-builder/config`; its policy half needs a local `gh` login that can read macos-builder. Update `sign_nested` and get the builder policy merged before the release PR if the runtime's Mach-O set changed.

A QEMU version or patch-set change invalidates existing saves, so rebuild golden and baseline saves. Guest-tools pins are separate from the runtime: review a new UTM guest-tools build, then update `TOOLS_URL` and `TOOLS_SHA256` together in `packages/core/src/host.ts`.

## Pinning the signed keeper

CLI-only installs read `packages/core/keeper.json`. A release cannot pin its own keeper because the signed bytes do not exist until macos-builder finishes. After a release that changed `native/keeper`, open a PR that sets `version` to the release tag, `url` to that release's `winvm-keeper-vX.Y.Z-darwin-arm64` asset, and `sha256` to the hash in its `.sha256` asset.

From a source checkout without the app and without `WINVM_KEEPER`, verify that `winvm setup` downloads the asset and `winvm doctor` reports the keeper from the cache. With all three fields set to `null`, setup downloads nothing and doctor reports no keeper. The app always uses its bundled `Contents/MacOS/winvm-keeper`.
