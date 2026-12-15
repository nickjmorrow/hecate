# CI on the home server (pilot)

A recipe for running most of CI on a Mac at home (the home server) as a self-hosted GitHub Actions runner, while GitHub's macOS runners keep the tests that touch system tools, every pull request and every branch but `main`. Nothing here is installed by the repository: the owner runs the commands below himself. The workflow is `.github/workflows/ci.yml`; what gets installed on the server is in `.github/home-runner/`.

Claims taken from memory rather than checked against a source are marked **(unverified)**; each has a step in "Pilot tests" that proves or disproves it on the server.

## What runs where

| Run | Where | Jobs |
|---|---|---|
| Pull request (any, forks included) | GitHub | `node` 1/4 to 4/4, `swift` (as before) |
| Push to `ci/**` | GitHub | the same |
| Push to `main`, variable `HOME_RUNNER` not `on` | GitHub | the same |
| Push to `main`, `HOME_RUNNER` = `on` (and the runner online, if the status token is set) | Home server and GitHub at once | `home`: typecheck, every test file except the system-tool ones (five at a time), the Swift checks alongside; `node-system`: the system-tool files on one GitHub macOS runner |

- A small `route` job on GitHub's cheapest runner (Ubuntu, no token permissions) decides first, so nothing is queued for a runner that is off.
- `ci-ok` runs last, always, and passes only if a complete set passed: `node` and `swift`, or `home` and `node-system`. **It is the one check to require on `main`** (Settings → Branches or Rules → require status check "CI ok"). Jobs skipped by an `if` would otherwise count as passed.
- Every test runs somewhere on every push to `main`: `home` takes every `test/**/*.test.ts` not in `SYSTEM_TESTS`, `node-system` takes exactly `SYSTEM_TESTS`, and both fail if a listed file is missing, so a rename cannot drop a file from both. Nothing is skipped, deleted or weakened.
- The runner's labels are `self-hosted` plus `hecate-home`, which only his runner has.
- Only `main` in the pilot: agents push `ci/**` branches, and code nobody has looked at yet should not run on the home server. To widen it later, add `|| [ "$REF" = refs/heads/ci/… ]` to `route`, the same to the `home` job's `if`, and the ref to `REF` in the installed `job-started.sh` (a root-owned file, so it is his change on the server, not a push).

## The test sort

`SYSTEM_TESTS` in `.github/workflows/ci.yml` is the one list. Read for this sort: the seven files the first count named, plus everything that imports `test/checksuser-rig.ts`, plus a scan of the whole suite (and the `src` code the tests reach) for `sandbox-exec`, `chflags`, `launchctl`, `dscl`, `sysadminctl`, `defaults`, `security`, `git config --global`, fixed `/tmp` names, `~/Library`, `homedir()`, `osascript`/`open`, `pkill`/`kill`, `lockf` and network calls.

### Stays on GitHub

| File | Fakes or real? | Why GitHub |
|---|---|---|
| `checksuser-wrapper.test.ts` | Real. Runs the checks user's wrapper as the tester; its tests set `chflags uchg` and deny-delete ACLs (in their temp folders) to prove the wrapper clears them, and start and kill marked processes. | Changes file flags and ACLs; sweeps processes. |
| `checksuser.test.ts` | Real wrapper, stand-in `sudo`; runs `sandbox-exec` with the checks user's profile. | The wrapper it runs clears flags and ACLs and sweeps processes; a mistake there on a shared machine would hit the runner's own processes. |
| `checksuser-setup.test.ts` | Fakes: `dscl`, `xcode-select`, `defaults`, `ps` are stand-ins; setup and uninstall only as `--dry-run`, under a Seatbelt profile that refuses writes outside the test folder, `sudo`, `sysadminctl`, `dseditgroup`, `launchctl` and the network. | No side effect found, but it exercises the scripts that create users and write sudoers; kept with them. |
| `checksuser-umask.test.ts` | Fakes: runs the real text of setup's steps as the tester in a scratch folder, with stand-ins for `visudo`, `chown` and `dscl`. | Same family; no side effect outside its folder found. |
| `checksuser-cwd.test.ts` | Fakes `dscl`, `defaults`, `xcode-select`, `ps`; `chmod 000` on its own folders; runs the wrapper through the rig. | Same family; runs the wrapper. |
| `sandboxrules.test.ts` | Real but read-only: Mach lookups, `sandbox_check`, `launchctl print gui/<uid>`, a C probe built with `cc` in a temp folder, its own `sleep`s killed. | Needs a logged-in macOS session (the `gui/` domain, LaunchServices, the Apple Event server). The runner here is a launchd daemon with no login session, so the "found outside" half would fail for a reason that is not a bug. |

The three "same family" files are safe to move later: they only fake system calls. They stay on GitHub because it costs nothing (they run beside `checksuser-wrapper`, which sets the GitHub side's length on its own, see Timing) and they test the root-side scripts.

### Runs on the home server

`guard.test.ts` (named in the first count) only classifies command strings (`sudo ls`, `launchctl load x.plist`) and runs none of them. It moves.

Everything else checked out clean for a shared machine:

- `loginitem.test.ts` builds the plist text only; `src/loginitem.ts`'s `launchctl bootstrap` is never called by a test.
- `private-paths.test.ts` runs `git config --global --get` (a read) with `HOME` pointed at a fake home.
- Fixed `/tmp/demo`, `/tmp/a`, `/tmp/kiln`… in `hub`, `notify`, `models`, `results`, `tools` and `ship-gate` are project paths stored in a test database, never created (none exist on a Mac that has run the suite).
- `~/Library/...` and `homedir()` in `clones`, `ship-hardening`, `ship-round5` and `private-paths` are strings checked by the code under test, with `HOME` already a stand-in (`test/preload.ts`).
- `lockf` (landing, risky, ship-*, supervisor, project-orchestrator) locks files in temp folders; `supervisor` kills only processes it started.
- Network: every `fetch` and `curl` in a test goes to `127.0.0.1` on port 0; `e2e` and the landing suite run the real Claude Code engine against the stand-in model on localhost.
- `sandbox-exec` reached through `src/runner/check.ts` and friends only applies a profile to a command and leaves nothing behind.
- No test touches the keychain, `defaults write`, `launchctl` beyond the read in `sandboxrules`, or the real git global config.

## Timing

**Estimate: about 4 to 5½ minutes for a push to main, against 6½ today. The 2 to 3 minutes hoped for is not reachable with five test files at once; what would get there is below.**

What was measured (2026-12-14), and where:

| Measure | Where | Result |
|---|---|---|
| Last green run on main, wall | GitHub | 6:25. `swift` step 4:59; `npm test` per shard 3:05, 4:52, 4:59, 5:48; job setup, checkout, `setup-node`, `npm ci` about 25 s; typecheck about 1 s |
| Every test file on its own process, five at a time, all 74 files | a 16-core developer Mac | 285 s wall, 1,341 s of file time, all pass |
| The home server's share (68 files), `--test-concurrency=5`, as the workflow runs it | same Mac | 231 s, all pass |
| The six `SYSTEM_TESTS` files | same Mac, from the per-file run | 254 s of file time; `checksuser-wrapper` 129 s, `checksuser-setup` 62 s, `checksuser` 46 s, the rest 16 s |
| `app/scripts/check` from a cold `.build` | same Mac | 105 s (build about 25 s, `swift test` 78 s, most of it in two tests that wait on a stream) |
| Swift checks in the background, typecheck and the 68 files at five at once, the home job's step | same Mac | 217 s; Swift done at 109 s, unslowed |

The longest single files: `e2e` 173 s, the landing parts 35–95 s each, `checksuser-wrapper` 129 s.

From those to the home server (inferred, not measured there): its cores are an older, slower Apple-silicon generation than the measuring Mac's, and many of these tests wait on timers and child processes rather than compute, so the slowdown is taken as 1.0× to 1.35×:

| Part | Estimate |
|---|---|
| `route` on Ubuntu, then the home runner picking the job up | 15–25 s |
| Setup on the server: the hooks, checkout, Node 26 (downloaded each run, since the hooks clear the tool cache), SwiftFormat/SwiftLint download, `npm ci` from npm's cache | 20–35 s |
| Typecheck, then the 68 files at five at once (Swift alongside, finishing well before) | 217 s × 1.0–1.35 = 3:40–4:55 |
| **Home side** | **about 4:15–5:35** |
| `node-system` on GitHub, in parallel: setup about 25 s, then the six files at once, bounded by `checksuser-wrapper` (129 s here; GitHub's runners took about 1.7× this Mac's time per file on the last run) | **about 3:40–4:10** |

The run takes as long as the slower side, plus `ci-ok` (seconds): about 4 to 5½ minutes.

Why not 2–3 minutes, and what would get there:

1. At five files at once, the home share is 1,087 s of file time here, so 217 s is the floor before anything else, on a faster Mac. Half the cores is the cap that keeps the server usable for its own services. Eight at once would lower that floor to about 136 s.
2. Then `e2e.test.ts` (173 s here, one file, its tests one after another) is the floor. Splitting it into parts the way `test/landing-parts.ts` splits the landing suite would remove it.
3. On GitHub, `checksuser-wrapper.test.ts` (129 s here, about 3½ min there) is the floor of `node-system`; splitting it in two would halve it.

With all three, about 2½–3 minutes looks plausible, still unmeasured on the server. The first runs on the server give the real numbers; this section should be updated from them.

## Falling back when the home server is off

A job that asks for a self-hosted label waits in the queue for up to 24 hours if no runner with it is online, and its `timeout-minutes` does not count queue time. So the choice has to be made before that job is queued. What decides it:

1. **The repository variable `HOME_RUNNER`.** `on` sends pushes to `main` to the home server; anything else (or unset) keeps everything on GitHub. Free, no secret, but manual: if the server goes down while it is `on`, the next push's `home` job waits in the queue.
2. **Optional: the status token.** Listing a repository's runners (`GET /repos/{owner}/{repo}/actions/runners`) needs the **Administration: read** repository permission (GitHub's "permissions required for fine-grained personal access tokens" page; classic tokens: `repo`, admin on the repository). The default `GITHUB_TOKEN` cannot have it: its permission keys have no `administration`. So the automatic check needs a fine-grained personal access token, saved as the secret `HOME_RUNNER_STATUS_TOKEN`. With it, `route` sends the run to the home server only if a runner with the label `hecate-home` reports `online`; offline, an API error or anything else means GitHub, with a warning on the run.

Trade-off: without the token, CI is only as reliable as his memory to flip the variable (a stuck run shows as queued; flip `HOME_RUNNER` off and re-run). With it, a power cut or a sleeping server falls back by itself, at the cost of one more secret: read-only, one repository, but Administration read does let its holder read the repository's settings (not change them). Only the `route` job, on GitHub's Ubuntu runner, ever gets it; no job on the home server can read it. Online is not idle: a run that finds the runner busy with an earlier push waits its turn.

Recommended: the variable only during the pilot; the token once it has run for a week.

## Setting it up

Every command is typed by him in Terminal on the home server, from his own admin account. `hecateci` is the runner account's name throughout (it is also written into the files in `.github/home-runner/`). Order matters: steps 1–2 are required before the runner ever starts.

### 1. Required first: approval for every outside pull request

A fork's pull request runs the workflow file from the pull request, so it can ask for any runner label. The job gate below refuses it, but this setting is the layer before:

Repository → **Settings** → **Actions** → **General** → **Approval for running fork pull request workflows from contributors** → **Require approval for all external contributors** → **Save**.

Every fork's pull request then waits for his click before any job runs (on GitHub's runners too). Before approving one, read its diff of `.github/`. And **merging** an outsider's pull request puts its code on `main`, where the next push runs it on the home server: before merging, read its changes to `package.json`, `package-lock.json` (new or changed dependencies and their sources), `.github/` and the tests.

### 2. Merge the workflow with the home server off

Merge `ci/home-runner` while `HOME_RUNNER` is unset: every run stays on GitHub as before, plus `route` and `ci-ok`. Make "CI ok" the required check (see above). The files the server needs are then on `main`.

### 3. Close his home folder to other accounts

macOS creates home folders readable by every account (`drwxr-xr-x`), and a new account is in the `staff` group like his. So anything in his home folder that is not itself private (a projects folder is usually `drwxr-xr-x`) is readable by the runner account until this step.

First, see what else relies on reading his home folder (nothing changes yet):

```sh
ls -led ~
```
Shows the mode and any ACL. `group:everyone deny delete` is macOS's default; an **allow** line would give someone access whatever the mode is.

```sh
ls -le ~ | grep -B1 allow
```
Lists anything directly in his home with an allow ACL (empty output: none).

```sh
dscl . -list /Users UniqueID | awk '$2 >= 500'
```
Lists the people accounts. Any besides his (and, later, hecateci) may be reading his files today.

```sh
ps -axo user= | sort | uniq -c | sort -rn
```
Which accounts run processes right now. System accounts start with `_`; another plain name is a program that may read his home.

```sh
grep -l "$HOME" /Library/LaunchDaemons/*.plist /Library/LaunchAgents/*.plist 2>/dev/null
```
System-wide services that name his home folder. For each, `/usr/libexec/PlistBuddy -c 'Print :UserName' <file>`: one that runs as another account (not root, not him) would lose access.

```sh
sudo lsof -nP -iTCP -sTCP:LISTEN; sudo lsof -nP -iUDP
```
Every listening service and the account it runs as (needed again in step 9). One running as another account and serving files from his home would lose access.

```sh
ls -la ~/Public ~/Sites 2>/dev/null
```
`~/Public` (its Drop Box) and `~/Sites` are meant for other people; file and web sharing use them. Step A below ends that.

Then one of:

**A (simplest).**
```sh
chmod 700 ~
```
Only he can enter his home folder; the ACL stays; no `sudo` (he owns it).

**B (if something above needs to reach a path inside).**
```sh
chmod 711 ~
find ~ -maxdepth 1 \( -perm -g=r -o -perm -o=r \) -print
chmod go-rwx ~/Projects
```
`711`: others can pass through his home folder to a path they know, but not list it. `find` prints each top-level item others can still read; `chmod go-rwx` closes each one (`~/Projects` is the example; repeat for every path it printed except the one that must stay open).

Check: `ls -led ~` starts with `drwx------` (A) or `drwx--x--x` (B). Undo: `chmod 755 ~`.

### 4. Create the runner account

```sh
sudo sysadminctl -addUser hecateci -fullName "Hecate CI" -shell /usr/bin/false -home /Users/hecateci -password -
```
Makes a standard (not admin) account with no login shell. `-password -` asks for the password instead of taking it on the command line (if this macOS version does not ask, see `sysadminctl -h`; never put the password itself on the line). Type a long random one and do not keep it: nobody ever logs in as this account.

```sh
sudo createhomedir -c -u hecateci
```
Makes its home folder `/Users/hecateci` if `sysadminctl` did not.

```sh
sudo dscl . -create /Users/hecateci IsHidden 1
```
Hides it from the login window and the Users list.

```sh
sudo chmod 700 /Users/hecateci
```
Only that account (and root) can enter its home folder.

```sh
id -u hecateci
```
Prints its user id. **Write it down**: removal (below) looks for leftovers by it.

```sh
dsmemberutil checkmembership -U hecateci -G admin
```
Must print "user is not a member of the group": the account cannot use `sudo` or change settings.

```sh
sudo sysadminctl -secureTokenStatus hecateci
```
Must say the secure token is **DISABLED**: the account cannot unlock FileVault or be made an admin by itself.

```sh
dsmemberutil checkmembership -U hecateci -G com.apple.access_ssh
```
Must print "user is not a member of the group" (or that the group does not exist, if Remote Login is on for all users). It is not added to anything.

```sh
sudo -u hecateci /bin/ls ~
```
Lists his home folder as the runner account. Must fail with "Permission denied" (step 3 A; with B, it must not list the paths he closed).

```sh
sudo -u hecateci -H /usr/bin/swift --version
```
Checks that Xcode's Swift works for the new account (the licence is accepted for the whole Mac). If it asks about the licence: `sudo xcodebuild -license accept`.

### 5. No SSH, no cron for that account

```sh
grep -n '^Include' /etc/ssh/sshd_config
```
Must show `Include /etc/ssh/sshd_config.d/*` (macOS has it near the top). Without it, the next file is ignored: stop and ask.

Get the files (a fresh clone of `main`, read before installing anything from it):

```sh
d=$(mktemp -d) && git clone -q --depth 1 https://github.com/nickjmorrow/hecate.git "$d/hecate" && cd "$d/hecate/.github/home-runner" && git log -1 --oneline && ls
```
Clones the public repository into a temp folder, shows the commit and the files. Read each (`cat job-started.sh` …) before the steps that install it. Stay in this folder for steps 5–8.

```sh
sudo install -m 644 -o root -g wheel 100-hecate-ci.conf /etc/ssh/sshd_config.d/100-hecate-ci.conf
```
Adds `DenyUsers hecateci`: SSH refuses that account, even for a tunnel without a shell (`/usr/bin/false` stops a login shell, not port forwarding).

```sh
sudo sshd -t && sudo sshd -T -C user=hecateci,host=localhost,addr=127.0.0.1 | grep -i denyusers
```
`-t` checks the whole configuration (no output means fine); `-T` prints what sshd would apply: must show `denyusers hecateci`. macOS starts sshd per connection, so new connections use it at once **(unverified)**. **Keep the current SSH session open** and open a second one as himself to confirm he still gets in before closing the first. Do not add or remove anyone from the `com.apple.access_ssh` group to block this account: on a Mac reached only over SSH, a mistake there locks him out.

```sh
echo hecateci | sudo tee -a /var/at/cron.deny /var/at/at.deny >/dev/null
```
The account may not use `crontab` or `at` (`/usr/lib/cron` is a link to `/var/at` on macOS). The hooks also clear its crontab every job.

### 6. Install the runner, root-owned

The runner's `config.sh` refuses to run as root, so it is unpacked and configured as hecateci in its home, then moved to a folder root owns, so a job cannot change the runner, its settings or its hooks.

```sh
sudo -u hecateci -H /bin/sh -c 'mkdir -p ~/actions-runner && cd ~/actions-runner && curl -fsSLO https://github.com/actions/runner/releases/download/v2.339.0/actions-runner-osx-arm64-2.339.0.tar.gz && echo "663c02b9a236af59c56083952e19e0e8a92db6118f6dd6bb57f65bb40085d1a0  actions-runner-osx-arm64-2.339.0.tar.gz" | shasum -a 256 -c - && tar xzf actions-runner-osx-arm64-2.339.0.tar.gz && rm actions-runner-osx-arm64-2.339.0.tar.gz'
```
As hecateci: downloads runner 2.339.0 (the latest, released 2026-12-10) for Apple silicon, stops unless its SHA-256 matches the one on the release page (`663c02b9…d1a0`, under "SHA-256 Checksums" at github.com/actions/runner/releases/tag/v2.339.0), unpacks it and removes the archive.

In the browser: Settings → Actions → Runners → **New self-hosted runner** → macOS, ARM64. Copy only the token from the `./config.sh --url … --token …` line (one use, one hour). Then:

```sh
sudo -u hecateci -H /bin/sh -c 'cd ~/actions-runner && ./config.sh --url https://github.com/nickjmorrow/hecate --name home-server --labels hecate-home --work _work --runnergroup Default --disableupdate'
```
Registers this runner with the repository only, named home-server, with the extra label `hecate-home`, and never updating itself (a root-owned install cannot be updated by the runner; updates are his, below). It asks for the token: paste it there, so it never sits in shell history.

```sh
sudo mkdir -p /usr/local/hecate-ci && sudo mv /Users/hecateci/actions-runner /usr/local/hecate-ci/runner
```
Moves the configured runner out of the account's home into a root-owned folder.

```sh
sudo chown -R root:wheel /usr/local/hecate-ci && sudo chmod -R go-w /usr/local/hecate-ci
```
Root owns all of it; nobody else can write any of it.

```sh
cd /usr/local/hecate-ci/runner && sudo mkdir -p _work _diag && sudo chown hecateci:staff _work _diag && sudo chmod 700 _work _diag
```
The two folders the runner writes to while it runs: jobs' work (`_work`) and its own logs (`_diag`), the account's alone.

```sh
sudo chmod 600 .runner .credentials .credentials_rsaparams && sudo chmod +a "user:hecateci allow read" .runner .credentials .credentials_rsaparams
```
The runner's registration and its key: root's, readable by hecateci (it must read them to connect), writable by nobody else.

```sh
sudo install -m 644 -o root -g wheel "$d/hecate/.github/home-runner/runner.env" .env && sudo chmod 644 .path
```
Replaces the `.env` `config.sh` wrote with one naming both hooks (the runner reads it at start); `.path` (the PATH `config.sh` recorded) stays, root-owned.

```sh
ls -la . && ls -le .runner .credentials .credentials_rsaparams .env .path
```
Check: everything `root wheel`, except `_work` and `_diag` (`hecateci staff`, `drwx------`); the three credential files `-rw-------+` with the `allow read` line.

### 7. The hooks: the job gate and the clean-up

```sh
sudo mkdir -p /usr/local/hecate-ci/hooks && cd "$d/hecate/.github/home-runner" && sudo install -m 755 -o root -g wheel job-started.sh job-completed.sh cleanup.sh /usr/local/hecate-ci/hooks/
```
Installs three root-owned scripts the runner runs, as hecateci, around every job (outside the runner folder, as GitHub's docs on job hooks require):

- `job-started.sh`, the gate: reads the event the runner wrote for the job, `/usr/local/hecate-ci/runner/_work/_temp/_github_workflow/event.json` **(unverified: that path, and that the file exists when the hook runs)**, not the `GITHUB_*` variables a workflow could set itself. Only a push (a `pusher`, no `pull_request`) to `refs/heads/main` of this repository passes; a missing or unreadable file is a refusal. A non-zero exit fails the job before its first step (GitHub's docs). Then it runs the clean-up.
- `job-completed.sh`: the clean-up again after the job.
- `cleanup.sh`: kills every process of hecateci except itself and its ancestors (the runner); removes its crontab; unloads every non-Apple service it loaded into its own launchd domain **(unverified: that a daemon-run account has a `user/<uid>` domain it can list and boot out of)**; removes `~/.gitconfig`, `~/.config`, `~/.npmrc`, `~/.ssh`, `~/.swiftpm`, `~/Library/LaunchAgents`, the runner's tool cache `_work/_tool` and the job's temp folder.

### 8. Start it as a service

The runner's own `svc.sh install` makes a LaunchAgent (its `darwin.svc.sh.template` writes to `~/Library/LaunchAgents`), which runs only while that user is logged in at the screen. Nobody logs in as hecateci, so it runs as a LaunchDaemon:

```sh
sudo mkdir -p /Library/Logs/hecate-ci && sudo chown hecateci:staff /Library/Logs/hecate-ci && sudo chmod 700 /Library/Logs/hecate-ci
```
A log folder outside the account's home, writable by it (launchd opens the log as the job's user **(unverified)**; if the log stays empty, `sudo chown root:wheel` the folder and try again).

```sh
plutil -lint dev.hecate.ci-runner.plist && sudo install -m 644 -o root -g wheel dev.hecate.ci-runner.plist /Library/LaunchDaemons/
```
Checks and installs the service: `runsvc.sh` from `/usr/local/hecate-ci/runner`, as hecateci, at boot, restarted if it crashes, at `Nice 5` (behind his own programs), with both hooks, logging to `/Library/Logs/hecate-ci/runner.log`. Optional: add `<key>LowPriorityIO</key><true/>` to the plist before installing it, so CI's disk use also waits behind his programs (Swift's build uses every core and a lot of disk; the build is `nice 5` in the workflow too).

```sh
sudo launchctl bootstrap system /Library/LaunchDaemons/dev.hecate.ci-runner.plist && sudo launchctl print system/dev.hecate.ci-runner | head -20
```
Starts it now (and at every boot) and shows `state = running`. Settings → Actions → Runners should list home-server as **Idle**.

```sh
cd / && rm -rf "$d"
```
Removes the temp clone.

### 9. Optional: keep CI away from his local services and the LAN

Network access is per machine, so any service on the server, the LAN or the tailnet that trusts a local connection trusts CI too. First the audit:

```sh
sudo lsof -nP -iTCP -sTCP:LISTEN; sudo lsof -nP -iUDP
```
Every listening port, its program and account. For each: does it check a token or password? Listening on `127.0.0.1` is not protection against another account on the same Mac.

Then, to refuse hecateci's connections to private ranges (LAN, link-local, the tailnet's `100.64.0.0/10`, IPv6 ULA) and to his services' ports on loopback (not all of loopback: the tests use random loopback ports) with pf, the Mac's packet filter. pf rules can match the account that owns a socket (`user hecateci`) **(unverified on this macOS version: the refusal test proves it)**. From the clone (step 5; clone again if removed):

1. Edit `pf-anchor`: put his services' ports from the audit in the last rule's braces and remove its `#`.
2. `sudo install -m 644 -o root -g wheel pf-anchor /etc/pf.anchors/hecate-ci`
3. Add these two lines at the end of `/etc/pf.conf` (`sudo nano /etc/pf.conf`):
   ```
   anchor "hecate-ci"
   load anchor "hecate-ci" from "/etc/pf.anchors/hecate-ci"
   ```
4. `sudo pfctl -nf /etc/pf.conf`: parses without loading (no output but a warning about `-f` is fine).
5. `sudo pfctl -E -f /etc/pf.conf`: loads it and turns pf on.
6. At boot: `plutil -lint dev.hecate.ci-pf.plist && sudo install -m 644 -o root -g wheel dev.hecate.ci-pf.plist /Library/LaunchDaemons/ && sudo launchctl bootstrap system /Library/LaunchDaemons/dev.hecate.ci-pf.plist` (runs `pfctl -E -f /etc/pf.conf` at every boot).
7. `sudo pfctl -s info | head -1` (must say `Status: Enabled`) and `sudo pfctl -a hecate-ci -s rules` (shows the rules).

Refusal test (all three must hold; repeat after every macOS update, which can replace `/etc/pf.conf`):
- `sudo -u hecateci /usr/bin/nc -z -G 3 <router's LAN address> 80; echo $?` → non-zero (refused).
- `sudo -u hecateci /usr/bin/nc -z -G 3 127.0.0.1 <one of his ports>; echo $?` → non-zero, while the same without `sudo -u hecateci` → `0`.
- `sudo -u hecateci /usr/bin/curl -sS -o /dev/null -w '%{http_code}\n' https://github.com` → `200` (CI still reaches GitHub; names are resolved by the system's resolver, not by the account, so DNS is not blocked **(unverified)**).

### 10. Pilot tests, then turn it on

With `HOME_RUNNER` still unset:

1. **The gate refuses a spoofed push to another branch.** On a throwaway branch `gate-test`, commit only `.github/workflows/gate-test.yml`:
   ```yaml
   name: gate-test
   on: { push: { branches: [gate-test] } }
   permissions: {}
   jobs:
     spoof:
       runs-on: [self-hosted, hecate-home]
       env: { GITHUB_REF: refs/heads/main, GITHUB_EVENT_NAME: push }
       steps: [{ run: echo SHOULD-NOT-RUN }]
   ```
   Push it. The job must fail before its step, with `hecate-ci gate: refused: ref refs/heads/gate-test` in the job-started hook's log. That proves the event file is there and read, and that `env:` does not get past the gate. If it says `no event file`, the path is wrong: see where the runner put it (`sudo find /usr/local/hecate-ci/runner/_work/_temp -name '*.json'`), fix `EVENT` in the installed `job-started.sh`, repeat. Then delete the branch.
2. **The runner runs from a root-owned folder.** `sudo grep -rliE 'denied|unauthorized|read-only' /usr/local/hecate-ci/runner/_diag /Library/Logs/hecate-ci` must find nothing about its own files after that job; if the runner needs to write a file in its root, it says so there.
3. **The clean-up works.** With the service stopped (`sudo launchctl bootout system/dev.hecate.ci-runner`; never run the clean-up by hand while the runner runs, it would end the runner too): as hecateci, start a stray process, a crontab and a user agent, run `cleanup.sh`, and check all three are gone:
   ```sh
   sudo -u hecateci -H /bin/sh -c 'nohup /bin/sleep 600 >/dev/null 2>&1 & echo "* * * * * /usr/bin/true" | crontab -'
   ```
   (`crontab` should already be refused by `cron.deny`: that is a pass too.) Then `sudo -u hecateci -H /bin/sh /usr/local/hecate-ci/hooks/cleanup.sh`, and `pgrep -U hecateci` prints nothing. For the launchd part, `sudo -u hecateci launchctl print user/$(id -u hecateci)` shows whether that domain exists; if it does not, there is nothing a job can load there. Then `sudo launchctl bootstrap system /Library/LaunchDaemons/dev.hecate.ci-runner.plist`.
4. **The first real run.** Set the variable (Settings → Secrets and variables → Actions → Variables → **New repository variable**: `HOME_RUNNER` = `on`) and push a commit to `main`. `route` says "home"; `home` runs on home-server, its hook log says `a push to refs/heads/main`; `node-system` runs on GitHub; "CI ok" is green. Compare the times with the Timing section and update it.

Optional, later: github.com → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate: only this repository, Repository permissions → **Administration: Read-only**, nothing else, an expiry he will notice. Save it as the repository secret `HOME_RUNNER_STATUS_TOKEN`.

## Running it

- **Pause:** set `HOME_RUNNER` to `off`; everything runs on GitHub. `sudo launchctl bootout system/dev.hecate.ci-runner` stops the service until the next `bootstrap`.
- **Stuck queued run:** `HOME_RUNNER` off, then re-run the workflow.
- **Updates (his job, since the runner cannot update itself):** GitHub stops sending jobs to a runner that is too far behind the latest release (about 30 days **(unverified)**; the Runners page marks it). About monthly, or when it goes idle and stays idle:
  ```sh
  sudo launchctl bootout system/dev.hecate.ci-runner
  d=$(mktemp -d) && cd "$d" && curl -fsSLO https://github.com/actions/runner/releases/download/v<X>/actions-runner-osx-arm64-<X>.tar.gz && echo "<sha256 from the release page>  actions-runner-osx-arm64-<X>.tar.gz" | shasum -a 256 -c -
  sudo tar xzf actions-runner-osx-arm64-<X>.tar.gz -C /usr/local/hecate-ci/runner && sudo chown -R root:wheel /usr/local/hecate-ci/runner && sudo chmod -R go-w /usr/local/hecate-ci/runner
  cd /usr/local/hecate-ci/runner && sudo chown hecateci:staff _work _diag && sudo chmod 700 _work _diag && sudo chmod 600 .runner .credentials .credentials_rsaparams && ls -le .credentials
  sudo launchctl bootstrap system /Library/LaunchDaemons/dev.hecate.ci-runner.plist; cd / && rm -rf "$d"
  ```
  Stops it, downloads and checks the new version, unpacks it over the old one (the registration, `.env` and `.path` are not in the archive, so they stay), puts the ownership back (the ACL on the credentials stays; `ls -le` shows it), starts it.

## Removing it all

```sh
id -u hecateci
```
Its user id, if he did not write it down (needed below; once the account is gone, this no longer works).

In the browser first: set `HOME_RUNNER` to `off` (or delete it), so no new run waits for the home server.

```sh
sudo launchctl bootout system/dev.hecate.ci-runner && sudo rm /Library/LaunchDaemons/dev.hecate.ci-runner.plist
```
Stops the runner and keeps it from coming back at boot.

Unregister. The simplest with a root-owned install: Settings → Actions → Runners → home-server → **Force remove**. Or, to use the runner's own removal: `sudo chown -R hecateci /usr/local/hecate-ci/runner`, then `sudo -u hecateci -H /bin/sh -c 'cd /usr/local/hecate-ci/runner && ./config.sh remove'` and paste the token from the runner's **Remove** page (it deletes `.runner` and the credentials, which it can only do once it owns them).

```sh
sudo rm /etc/ssh/sshd_config.d/100-hecate-ci.conf && sudo sshd -t
```
Removes the SSH rule; `sshd -t` checks what is left.

If step 9 was done: remove the two `hecate-ci` lines from `/etc/pf.conf` (`sudo nano /etc/pf.conf`), then
```sh
sudo launchctl bootout system/dev.hecate.ci-pf; sudo rm -f /Library/LaunchDaemons/dev.hecate.ci-pf.plist /etc/pf.anchors/hecate-ci && sudo pfctl -f /etc/pf.conf
```
Stops the boot-time loader, removes the anchor, reloads the rules without it. If nothing else on the Mac uses pf, `sudo pfctl -d` turns it off.

```sh
sudo sed -i '' '/^hecateci$/d' /var/at/cron.deny /var/at/at.deny
```
Takes the account out of the cron and at deny lists.

```sh
sudo sysadminctl -deleteUser hecateci
```
Deletes the account and its home folder.

```sh
sudo rm -rf /usr/local/hecate-ci /Library/Logs/hecate-ci
```
Removes the runner, its work folder, the hooks and the logs.

```sh
sudo find /System/Volumes/Data -xdev -uid <the id from above> 2>/dev/null
```
Lists anything still owned by that user id (the data volume holds `/Users`, `/usr/local`, `/Library` and the per-user temp folders under `/private/var/folders`). Remove what it prints; it should print nothing.

Last, in the browser: delete the variable `HOME_RUNNER`, and the secret `HOME_RUNNER_STATUS_TOKEN` and the token itself (Developer settings) if they were made. Step 3 (his home folder closed) is worth keeping; `chmod 755 ~` undoes it.

## Security notes

### What a job on the home server can reach

A job runs as hecateci: a standard account, not admin, no `sudo`, no secure token, no login, no SSH, no cron.

| Can't | Why |
|---|---|
| His home folder, `.ssh`, keychain, documents, projects | Step 3 closes his home; his keychain is a file in his own Library. hecateci has its own (empty) keychain. |
| Change the runner, its settings, its credentials or the hooks | All root-owned in `/usr/local/hecate-ci`; only `_work` and `_diag` are its own. |
| Change system settings, install system-wide, load system daemons | Not admin; `/Library`, `/usr/local` and `/Library/LaunchDaemons` are root's. |
| Signal or inspect his processes | macOS refuses signals and task ports across users without root. |
| Leave anything running or scheduled for later | The hooks kill its processes and clear its crontab and launchd agents before and after every job; `cron.deny` and `at.deny` list it. |
| Secrets | The workflow reads none on the home server. `GITHUB_TOKEN` there is `contents: read` on a public repository, and checkout does not keep it (`persist-credentials: false`). The status token goes only to `route` on Ubuntu. |

| Can | So |
|---|---|
| Network services on the Mac, the LAN and the tailnet that do not check who is asking (network access is per machine) | The audit in step 9, and its pf rules if he wants them. Tailnet ACLs apply to the whole machine, so they cannot tell CI from him. |
| World-readable files outside homes: `/Users/Shared` (world-writable), `/Applications`, `/usr/local`, `/opt/homebrew`, `/tmp` | Keep nothing private in `/Users/Shared` or `/tmp`. |
| Read the runner's credentials (`.runner`, `.credentials`, `.credentials_rsaparams`) | It has to, to connect. A job could copy them and pose as the runner elsewhere; that gets nothing secret (no secret is ever sent to this runner) but could take jobs meant for it. Removing and re-registering the runner revokes them. |
| Keep caches in its own home (`~/.npm`, `~/Library/Caches`) | Content-checked downloads only; `npm ci` installs exactly the lockfile. |

Who can start a job: only a push to `main` of this repository, so only people with write access (him, and the pushes of agents working for him). The workflow says so twice (`route` and the `home` job's `if`), and the root-owned gate says so a third time, from the event GitHub sent rather than from variables, outside the repository, where a pull request's copy of the workflow cannot change it. The remaining risk is code that reaches `main`: a compromised npm dependency, a pinned action, or an outsider's pull request he merged (step 1). `npm ci --ignore-scripts` on the server keeps a dependency's install script from running at install time (none has one today); its code still runs inside the tests.

### Leftovers between runs

| What | How it is cleared |
|---|---|
| The checkout | `actions/checkout` with `clean: true`: `git clean -ffdx` and a hard reset every run. |
| Temp files | The job sets `TMPDIR` to a fresh `hecate-ci` folder in the account's own per-user temp area (`getconf DARWIN_USER_TEMP_DIR`, under `/var/folders`, as on GitHub's runners); the hooks remove it before and after every job, flags and modes cleared first. Tests also remove their own (`test/preload.ts`). The runner empties `_work/_temp` itself. |
| Processes | Both hooks kill every process of hecateci except the hook and its ancestors (the runner). Safe because nothing else runs as that account, which is why there is one runner per account. |
| Settings and tools | Both hooks remove `~/.gitconfig`, `~/.config`, `~/.npmrc`, `~/.ssh`, `~/.swiftpm`, `~/Library/LaunchAgents`, the runner's tool cache (Node is downloaded again each run) and the crontab, and unload non-Apple launchd agents. |
| Caches that stay | `~/.npm`, SwiftPM's caches. Speed only. |

It is ephemeral-ish, not ephemeral: a fresh account per run would need root for every run. Everything goes with "Removing it all", so starting over is cheap.

## Differences from GitHub's runners to watch in the pilot

- The home server's macOS and Xcode may be newer than `macos-26`'s: SwiftFormat, SwiftLint and `swift test` may disagree between the two. The first run shows it.
- No login session: anything that needs one (only `sandboxrules` found) fails there; it stays on GitHub.
- `route` and `ci-ok` add two short Ubuntu jobs (seconds each) to every run, pull requests included.
