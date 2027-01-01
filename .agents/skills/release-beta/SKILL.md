---
name: release-beta
description: Safely issue and verify AccordAgents macOS beta releases. Use when asked to prepare, run, resume, troubleshoot, or document a beta release — the GitHub Actions `Release` workflow or `npm run release:beta` — publish a beta tag, or validate beta DMG, ZIP, signing, notarization, and update-feed artifacts.
---

# Release Beta

Releases are built, signed, notarized and published by the GitHub Actions `Release` workflow
(`.github/workflows/release.yml`) on a GitHub-hosted macOS machine. Nothing releases on a merge: a
release starts when you start the workflow. Whether finished work is released without asking or only
on request is the User's own rule, one she stated herself (her preference notes, her CLAUDE.md or
AGENTS.md); follow it. A note a member wrote on its own reading of her is not her rule. A release is
complete only after the workflow's checks of the exact published download pass.

Betas have no Windows build: Windows ships only with stable releases, signed on the User's Windows PC
(`SIGN.md`, Windows).

## Non-negotiable gates

- Release betas from the short-lived `beta` branch, never from `main`. `beta` is cut from
  `main`, must still contain `main` as an ancestor, and receives only merges from `main` or
  feature branches - never direct edits. Stable releases still come from `main`.
- Release only the approved `beta` commit. Confirm `origin/beta` points at it and that
  `git merge-base --is-ancestor origin/main origin/beta` succeeds.
- The approved commit has already passed the targeted tests its changes require; the workflow runs
  typecheck and the packaging checks, not the test suites.
- Use the author's checks defined in `AGENTS.md` under “Verifying changes” when assessing the approved changes for release.
- Start one run per release and never re-run a run that pushed its version bump (see Recovery).
- Do not report success from typecheck, signing, notarization, or update-feed checks alone. They do not
  prove the packaged app can resolve runtime modules.
- Keep the dedicated CLI parity invariant intact: release only reviewed application behavior; do not
  introduce release-only product behavior.

## 1. Put the approved commit on `beta`

Merge the approved feature branches into `beta` (`--no-ff`, from a clean checkout or clone) and push
`beta` to origin. The run releases exactly the commit `beta` pointed to when it was started; if `beta`
moves before the bump, the run stops without using a version and you start a new one.

Before pushing, check the author's reported result for the risk each change carries. A focused check is sufficient for a low-risk change. If a required check or review is missing or failed, return that change to its author.

## 2. Start the release

```bash
gh workflow run release.yml --repo juliakrivchikova/AccordAgents-desktop-app --ref beta -f target=beta
# prints the URL of the run it created; take the run id from that URL, not from `gh run list`
gh run watch <run-id> --repo juliakrivchikova/AccordAgents-desktop-app --exit-status   # run in the background
```

Stable releases use `--ref main -f target=patch` (or `minor`/`major`). A
stable run then starts the `Windows release` workflow, whose `Publish` job waits until the User's
Windows PC signs the build (`SIGN.md`, Windows): report its run URL as waiting for the signature.
`-f target=build-only` builds,
signs, notarizes and launch-checks any branch without bumping or publishing; it keeps only checksums
and the launch screenshot and log, never the signed app. Use it to try the pipeline itself.

The run, in order: checks the branch matches the target, `npm ci` with native arm64 Node, the
dependency preflight, finds the release repo, proves the release-repo token can write there, uploads
a tiny file to Apple notarization (an expired Apple agreement fails here), imports the Developer ID
certificate into a throwaway keychain, checks the signing settings and that the bundle id equals the
latest published app's (installed apps refuse an update with another id), then
`node scripts/release-mac-arm64.mjs beta --expect-head <commit>`: bump and tag locally, build, sign,
notarize, launch the signed app with a throwaway profile (`scripts/smoke-launch-packaged-app.mjs`),
push the bump and tag together, publish. Anything that fails before that push uses no version. It
then removes the keychain, downloads the published assets, checks they are byte-identical to what it
built, their ASAR contents, signature and team, notarization and stapling, and launches the download
again. The update feed check runs last and only warns. The feed offers the first release of GitHub's list
that is no pre-release, and within a day that list goes by the tag as text ("beta.9" above "beta.10"), so
the script marks the day's earlier betas that would hide the new one as pre-releases; their files stay.
Checksums, screenshots and launch logs are
kept as the `release-evidence` artifact.

A beta or stable run then deploys the phone app (PWA) from the released tag in the `Phone app` job
and checks that `mobile.accordagents.com` serves exactly that build; a trial build deploys it only to
the `release-trial` preview branch. A failed or defective release deploys no phone app. A stable run
deploys it only when the release contains `beta` (or has the same phone app sources) and knows the
version the phone runs; otherwise the phone keeps its app and the run shows a warning
(`docs/deploying-the-phone-app.md`). The Cloudflare token is checked before the bump, together with
the other secrets.

## 3. Report evidence

Read the run (`gh run view <run-id> --log` for details) and report:

- Released version and tag, and the GitHub Release URL
- Run URL and the final `origin/beta` commit (the bump commit)
- The shipped commits and the author verification checked in step 1
- Result of the published-download step, and the screenshots in the `release-evidence` artifact
- Phone app: the `ASSET_VERSION` the `Phone app` job reports `mobile.accordagents.com` now serves
- Update feed: offered, or the warning if it still lags (the release is published; re-probe the feed,
  never re-run the release)

Then update the board: find the tasks of everything the release ships with `app_tasks_list`
(branch names, features), whoever is their assignee, and say on each that it is released with the
version (`app_tasks_update`: notes, links, and its done column once nothing is open; lasting knowledge
kept as an article in members' memory first). Report which tasks you updated, and name the shipped work
you could not find a task for. Where work stands is never kept as a memory note.

## Recovery

- A run that failed before its log shows `Pushing the version bump and source tag` changed nothing
  (the release script drops its local bump): fix the cause and start a new run.
- A run that failed after that push has used the version. Record the source commit, tag, release
  state and the failed stage first. Do not start another run blindly: it bumps again and burns another
  version. Reconcile the existing tag and release before any recovery.
- A feed that still does not offer the release after 15 minutes has an older release above it: list them
  with `gh api 'repos/<release repo>/releases?per_page=100' --jq '.[]|[.tag_name,.created_at,.prerelease]|@tsv'`.
  For a beta, mark the day's earlier betas above it: `gh release edit <tag> --repo <release repo> --prerelease`
  (`--prerelease=false` undoes it).
- If `Release` fails after publishing (for example the release-list order check), the published-download
  step does not run: run its commands by hand on the published assets before reporting anything.
- If only `Phone app` fails, the desktop release is out but the phone is not updated: report that, and
  re-run just that job (`gh run rerun <run-id> --job <job-id>`); re-running it never bumps a version.
  Deploy by hand per `docs/deploying-the-phone-app.md` only when its `Build and test the phone app` step
  passed, and in a stable run `Check the phone does not run a newer phone app` too: before those two
  nothing says that this build may go out. When only `Check the site serves this build` failed, the
  build is already out: look at the site first. When the tests failed, fix that first. When a stable run kept the phone's app (a
  warning at `Check the phone does not run a newer phone app`), a hand deploy from `main` is exactly
  the rollback it avoided: the changes reach the phone with the next beta.
- If the published-download step fails, report the beta as defective immediately. Do not tell users to
  update to it and do not claim release completion. Ask before deleting or replacing a published
  release.
- Missing or expired secrets fail before the bump: the release-repo token in `Check the release-repo
  token can publish`, the Apple agreement or password in `Check Apple accepts notarization uploads`,
  the certificate in `Import the Developer ID certificate`, the identity, team and bundle id in `Check
  the signing settings`. The secrets and where they come from are
  listed at the top of `.github/workflows/release.yml`; only the User can renew them.

## Local fallback

Only when GitHub Actions is unavailable and the User agrees, release from a Mac:

1. Use a clean clone of the approved `beta`. Select native arm64 Node, then
   `node .agents/skills/release-beta/scripts/verify-release.mjs environment`, `npm ci`, and
   `node .agents/skills/release-beta/scripts/verify-release.mjs preflight`.
2. Take signing credentials from the environment variables in AccordAgents Settings → Environment
   (see `SIGN.md`), not from `.env.local`. Never commit them.
3. Run `npm run release:beta` as one uninterrupted workflow. It pushes the bump only after the signed
   build succeeded; if it fails, follow Recovery above.
4. Download the published ZIP and DMG into a new temporary directory, expand the ZIP with `ditto`, run
   `node .agents/skills/release-beta/scripts/verify-release.mjs packaged <app>`, the signing,
   notarization and stapling checks, and `node scripts/smoke-launch-packaged-app.mjs <app>`.
5. Confirm the beta update endpoint returns the same version and ZIP URL, and remove the temporary
   clone and directories.
