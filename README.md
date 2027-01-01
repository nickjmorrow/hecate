# Hecate

A personal orchestration app for Claude agents: a hub and a runner on one Mac start one Claude Agent SDK session per project, and a SwiftUI app for Mac and iPhone shows them on one board, with one inbox for every question and approval and a hard spend cap. Built for one owner watching several agent projects from a phone.

## What it does

Each line is a summary; [CHANGELOG.md](CHANGELOG.md) has every feature in full.

- **One agent to talk to**: the orchestrator reads the board, writes a brief per project, starts the agents and reports what finished, how it was checked and what it cost. Each project has its own orchestrator, and several workers per project each work in a clone of their own ([docs/orchestrator.md](docs/orchestrator.md)).
- **Landing, on its own**: a build chat's turn is frozen as a commit, checked and verified on fresh checkouts of exactly that commit, then merged into your folder as one "Land: <chat title>" commit that never pushes. Undo is one action.
- **One board and project status**: each project's state is worked out by the hub from events, never typed by an agent, with a status history and suggestions only you apply.
- **One inbox**: questions and approvals from every agent, each with 2 to 4 options and a suggested answer. Risky items get no default answer, and the hub decides what is risky, failing closed.
- **Talk to an agent, live**: each project page is a conversation, with replies streamed as they are written. Your own Claude Code chats can be continued from Hecate, and one-off chats sit outside projects.
- **Briefs and an independent check**: a fixed-form brief (objective, acceptance command, owned paths, budget). Then the project's check runs sandboxed, a tripwire catches a weakened check, and a separate read-only verifier gives the verdict, for up to three rounds.
- **Ship it**: a recipe of your own commands, run by the Ship button or by auto-ship (off by default). Before a push to a public remote, a privacy scan and a pre-push guard run. These catch accidents, not a hostile step.
- **Spend, models and schedules**: hard caps per month, task, project and goal; your Claude plan first, then the API key; Costs like Claude Code's usage; models picked automatically unless you choose; briefs started on a schedule (once, daily, weekdays, weekly or every N hours), set only from your app.
- **Web pages and a test iPhone for workers**: `read_page` fetches a public page outside the agent's sandbox and hands back its text; `run_on_simulator` runs a built app on Hecate's own simulator, headless, and hands back a screenshot.
- **Limits on a stuck agent**: work time, silence and turn limits that the agent can see, a **capped** outcome of its own, and a `report_problem` tool that shows as information.
- **Sandboxed sessions**: every shell command runs in the macOS sandbox, with no opt-out, no hub, no tokens, an allow-listed network and your credential files closed.
- **Opt-in extras**: workers can load your Claude Code setup, MCP servers can be turned on one project at a time, tasks can carry files, questions can carry pictures, the hub can relay device-signed reviews of changes to your agent setup, and the hub's database can be backed up nightly (see "Turn on the nightly backup" below).
- **Progress and Now and Next**: plans whose steps only the hub ticks, a one-line Now for each project, and up to three next steps when it is idle.
- **Mac and iPhone apps**: live from the hub's event stream, with notifications, a menu bar crescent, keyboard shortcuts, dictation, replies read aloud, the work as a graph, project icons and a How it works screen. The hub, runner and Mac app move to a newer commit once nothing is mid-turn, and go back from a version that fails.
- **A local model, if you like**: a task or a project can run its worker on your own llama.cpp server ("Local" in the model picker) for $0, with the same sandbox and guards; the independent check stays on Claude ([docs/configuration.md](docs/configuration.md#a-local-model)).
- **A stand-in model**: a local fake of the Messages API that runs the whole path with no key and no cost.

## How it works

```
  iPhone app ─┐                         ┌─ Mac app
              └──── HTTP + event stream ┘    (SwiftUI on SharedUI)
                          │  app tokens
                    hub (127.0.0.1:8803, SQLite)
                          │  runner token        orchestrator token
                       runner ── orchestrator session (hub tools, read-only files)
                              └─ Agent SDK sessions (sandboxed), one per project
                                 └─ verifier session (read-only)
```

- **Hub** (`src/hub`): one SQLite file of projects, chats, tasks, events, inbox items, goals and costs, behind a small HTTP API. Each task is a turn of one of its project's chats. A project's conversation from before chats is its first, Main: it works in your folder and is alone in its project, as every task was, and a task given no chat joins it. Chats with a folder of their own may run beside each other, one task per chat, within the chat settings below; a task waiting for your answer keeps its chat but not its runner place, and ships stay one per project. Once a task in your folder is queued, no new turn of those chats starts in its project, so it goes next instead of waiting behind them (a turn already under way, back from your answer or a restart, still finishes). `POST /v1/projects/:id/chats` with `{kind: "build", title}` (app token only; the orchestrator has no way to it yet) makes a build chat with a folder of its own; tasks join it with `chatId`, and `POST /v1/chats/:id/close` closes it once no task of it is open. `GET /v1/projects/:id/chats` (app token) lists them as `projectChats`, each with its kind, state, model, last activity and open task, beside your Claude Code chats. The first start with chats copies the database to `hub.sqlite.before-chats` (mode 600) and says so in the log: written under a temporary name and given its own only when whole, so a start killed mid-copy leaves none, and a copy already there that doesn't pass SQLite's quick check is moved aside (never deleted) and taken again; the migration only adds (a table, a nullable column, Main rows and their links), so an older version still runs on it. Listens on `127.0.0.1` only and checks a bearer token on every call; tokens are stored as SHA-256 hashes. App tokens can read the board, list every project folder with its Claude Code sessions (read through the Agent SDK's `listSessions`, never written), answer the inbox, send messages and stop or retry tasks; only the runner token can post events and costs. The orchestrator token reaches only `/v1/orchestrator/*`, where every limit on it is checked (`src/hub/orchestrator.ts`).
- **Runner** (`src/runner`): claims tasks, starts a fresh session for each task (told about the project's last task by a note Hecate keeps: its brief, how it ended, the files it changed, its dead ends), turns each SDK message into a hub event, and turns questions and approvals into inbox items in the PreToolUse hook, then ends the run; the answer resumes it. When the worker tries to finish, the project's check and the brief's acceptance command run (sandboxed) and turn it back, at most twice, while one fails. A task that passes is committed: its own changed files only (not files he had changed before it started, nor files the check made), as the repo's own git identity read before the agent ran (signed if the repo signs; if signing can't run unattended, it is left uncommitted and he is told why), with repo hooks and filters off. Which task made a commit is kept in Hecate's events, not the message. `agentCommitIdentity` in the config commits as a separate identity instead (off by default). An agent never pushes: a push is an approval, and the sandbox reaches no git host. Hecate itself builds, installs or pushes only by running the ship recipe you set for a project, after a task passes, on your Ship button or with auto-ship (off by default), and it refuses a push to a public repo when the Ship scan hits (`src/runner/ship.ts`, `ship-rules.ts`, `ship-guard.ts`; see Ship it). A task in Hecate's own repo (the checkout the hub and runner are started from) works in a clone of its own under `.worktrees/`, never the live checkout; when it passes, its commit comes back as branch `hecate/<task>`, fast-forwarded only into a clean checkout on its base, and otherwise left for him to merge. No agent restarts the hub or runner, builds or installs: the sandbox lets an agent write only inside its folder and signal no process outside it. If the runner stops mid-task, the task is handed back and the next runner resumes it, told it was interrupted (a task interrupted three times in a row fails instead). `guard.ts` decides which calls need the owner's yes (deletes, pushes, `sudo`, system settings); it reads command text, so it is not the boundary. The sandbox is.
- **Orchestrator** (`src/runner/orchestrator.ts`): a Claude Agent SDK session with no built-in tools (no shell, no writes, no web). It reads with three tools that run in the runner (`src/runner/orchestrator-files.ts`): `read_file`, `list_files` and `search_files`, inside your projects folder, each project's folder and Hecate's own code, never your logins and keys (private home paths, Hecate's keys, files named like secrets, git's folder, links out), with lines that look like secrets hidden. Its prompt carries a guide to the app's screen (`app/UI/screen-guide.md`, checked against the Swift code by a test), and asks it to answer first and briefly, look things up in the turn, and act on small reversible things rather than ask. The rest are MCP tools that call the hub with its token: `list_projects` (inactive and archived projects only when it asks for all), `read_project` (state and recent events, never a transcript; Main's open task and each worker's), `read_record`, `set_project_status` (recorded as its own, with why; inactive or archived only when your message names the project), `start_task` (a worker in a clone of its own by default, or a turn of Main), `message_task` (names its task), `stop_task`, `close_worker` (a stale worker it started, with nothing running and no checked work waiting to land), `retry_task`, `ask_owner`, `quick_edit` (only while its switch is on) and, for the main orchestrator only, `delegate`. Each tool call that works is kept as a step the app shows in the conversation; steps are never read aloud. The runner wakes it when you write, when a task it started ends, or when you answer its question, and resumes its session each time, so it remembers the conversation across restarts.
- **Supervisor** (`src/supervisor.ts`): what `bin/hecate start` runs. It keeps the hub and runner on a copy of one commit, looks at the checkout every 30 seconds, and moves to a newer descendant commit (or one whose history was rewritten from the running files) only after the runner (asked over IPC) has stopped taking work and says no session is mid-turn. A version that fails its start or dies within a minute is marked bad and the previous copy starts again; notes go to the hub's `/v1/updates`, which writes the words (`src/hub/updates.ts`). The supervisor itself is not reloaded: a change to it needs a restart by hand.
- **Stand-in model** (`src/stub`): plays scripted sessions, including one that tries the known ways out of the sandbox, so the tests prove the boundary holds.
- **App** (`app/`): a Swift package of screens (`app/UI`) and an XcodeGen project for the Mac and iPhone apps (`app/App`). It holds no state of its own. See [app/README.md](app/README.md).

## Tech stack

Node 26 running TypeScript directly (no build step), `node:sqlite`, `node:test` and `@anthropic-ai/claude-agent-sdk` for the hub and runner. Swift 6 and SwiftUI on [SharedUI](https://github.com/nickjmorrow/shared-ui) for the apps (macOS 15, iOS 18), with XcodeGen, SwiftFormat and SwiftLint. GitHub Actions runs the Node and Swift checks on every push and pull request to main (`.github/workflows/ci.yml`).

## Getting started

Requirements: macOS, [Node 26](https://nodejs.org), Xcode 16 or later and [XcodeGen](https://github.com/yonaskolb/XcodeGen) for the apps.

### Run the hub and runner

```sh
npm install
bin/hecate start --stub                 # hub + runner + stand-in model, no key needed
bin/hecate demo                         # a demo project and a task the stand-in can run
bin/hecate start                        # hub + runner on the real model (needs a Claude plan token or an API key)
```

`start` runs a copy of the checkout's current commit and reloads onto newer ones when idle (see Updates without restarts); `--here` runs the folder as it is, uncommitted changes included, with no reloads. `HECATE_RELOAD_POLL_MS` and `HECATE_PROVING_MS` shorten the 30-second look for new commits and the minute a new version must stay up (for tests).

To keep the hub running when no terminal is open, `bin/hecate login-item install` adds a per-user LaunchAgent (`com.hecate.hub`, in `~/Library/LaunchAgents`) that runs `start` at login and starts it again if it stops, logging to `~/Library/Logs/hecate.log`. It refuses while another hub holds the port; `install --replace` first stops a hub that `hecate start` runs (its supervisor, so hub and runner stop together), then installs. The plist holds only the checkout's path and a `PATH`; the hub still reads its key and token files at run time. `bin/hecate login-item status` shows whether it is installed and loaded, and `bin/hecate login-item uninstall` stops the hub and removes the agent.

Other commands: `bin/hecate project <id> <name> <path>`, `bin/hecate goal <id> <title> --projects a,b`, `bin/hecate task <project> <brief>`, and `bin/hecate pair <device>`, which prints a `hecate://pair?…` link that gives one app install its own token.

Hub data lives in `~/.hecate/` (database, token hashes), and settings go in `~/.hecate/config.json`. Every setting, the environment variables, the notifications and how to set up **phone push** are in [docs/configuration.md](docs/configuration.md).

**Turn on the nightly backup** (off by default): set `"nightlyBackup": true` in `~/.hecate/config.json` and restart the hub. The hub's own schedule tick (no launchd or cron) then copies the database once a day from 3:00 into `~/.hecate/backups/hub-YYYY-MM-DD.sqlite`, keeps the newest 14, and posts one information item to the inbox if backups start failing. To restore one, stop the hub, move `hub.sqlite` and its `-wal` and `-shm` files aside, and copy the backup in as `hub.sqlite`.

### Build the apps

```sh
cp app/.env.example app/.env            # set DEVELOPMENT_TEAM for iPhone device builds
app/scripts/build-mac.sh                # builds and installs /Applications/Hecate.app, or stages it beside a running copy
app/scripts/build-ios.sh sim            # simulator build
```

A running Hecate is never replaced under it: the new build waits beside it as `.Hecate.app.staged` and goes in on its own once you're idle (unless automatic reload is off); the sidebar's foot and the menu bar menu say "New version ready: restart to load it" (a click restarts into it), and it also goes in when you quit, or at the next launch before a window opens. The copy it replaced stays as `.Hecate.app.previous` until the new one has run for 8 seconds, and comes back if the new one doesn't get there. A file `.Hecate.app.hold` beside the app holds automatic reload. Builds carry the commit they were made from, for the note on what changed. `HECATE_STAGE=1` always stages.

To build it yourself, change `bundleIdPrefix` in `app/App/project.yml` and set your own signing team.

## Swift checks as a separate user

A check that builds Swift (`swift build`, `swift test`, `xcodebuild`) can't run in the check's own sandbox: SwiftPM and Xcode write to the user's shared temp and cache folders, which the sandbox refuses. Until you install the checks user, such a check ends as "can't run here yet" and the chat is held for your OK of the exact commit, as before. Installing it is optional and changes nothing else. It installs a hidden user `_hecatecheck` (uid and gid 460), a root-owned wrapper and Seatbelt profile in `/usr/local/libexec/hecate-check/`, `/private/var/hecate-check/` and one sudoers file. One script does it, with nothing resident, no daemon and no launchd job. The full list, updating, what setup checks, the modes, removal and what a Swift check can and can't do are in [docs/checks-user.md](docs/checks-user.md).

**Set it up** (read the dry run first: it needs no sudo, changes nothing, and prints every command, both sudoers lines, a digest and the ONE command that does it):

```sh
/bin/sh ~/Projects/hecate/checks-user/setup --dry-run
```

The real run is never started from this repo: your writable folder is not a place for root to run a script from (a shell re-reads a script while it runs, and `install` follows links). The command the dry run prints is one line, all full paths. The dry run prints the git commit the files came from and warns if `checks-user/` has uncommitted changes (what would run as root is what is on disk): but the commit line, "no uncommitted changes" and the digest all come from the files being checked and from git in your folder, which anything that can write there can fake (`git update-index --skip-worktree` hides an edit, `.git/config` can point `origin` anywhere), and the script cannot vouch for itself. So the dry run prints no verification line. To compare the digest it prints with the published files, **verify the digest** with this line, which you read here on GitHub and run yourself. It makes a fresh clone from GitHub outside your folder, with no system or global git config, and hashes the four files exactly the way the digest is made (each file's sha256 with its name, then that list); it must print the same digest as the dry run:

```sh
/bin/zsh -f
d=$(/usr/bin/mktemp -d) && /usr/bin/env -i PATH=/usr/bin:/bin HOME="$d" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null /usr/bin/git clone -q --depth 1 --branch main https://github.com/nickjmorrow/hecate.git "$d/h" && /usr/bin/env -i PATH=/usr/bin:/bin HOME="$d" /bin/sh -c 'cd "$1/h/checks-user" && /usr/bin/shasum -a 256 check.sb run setup uninstall | /usr/bin/shasum -a 256 | /usr/bin/cut -d" " -f1' sh "$d"; /bin/rm -rf "$d"
```

**Take the digest from this line, never from the dry run, and run the commands below, not the ones the dry run prints.** A tampered `setup` can print the published digest on its `digest:` line and still print a sudo command that carries another digest or runs a script directly. So: copy the digest this line prints, put it in place of `<digest>` in the command below, put the folder of this repo's `checks-user` in place of `<repo>` (quote it if it has spaces), and run that command. The dry run prints a command too, and it must be identical to this one with the digest and folder filled in; but the one you run is this one.

A digest that differs from the dry run's means the files in your folder are not the published ones (a newer commit you have not pushed shows up the same way). As root the command sets `umask 077` (sudo's own umask is 022), makes a fresh folder under `/private/var/root` with `mkdir -m 700` (setup and uninstall refuse a copy that is not root's with mode 0700), copies `check.sb`, `run`, `setup` and `uninstall` into it with `cp -P` (a link is copied as a link, never followed; a pipe is read once into a plain file), refuses, before hashing, any copy that is not a plain file (so a link in your folder, to a pipe say, cannot feed the hash one thing and the shell another), hashes each copied file with its name and then that list, and only if the result equals the digest you read does it run the copy's `setup` (which installs from the copy only and refuses a source that is not a plain file, and refuses a real run from anywhere else). It removes the copy afterwards. If a file changed after your dry run, nothing of the copy runs. **What this defends against, and what it assumes.** The digest check protects against something that can write only your checkout (a build, a script, a tampered `checks-user/` or `.git/config`). It assumes nothing else can change what you type: anything that can edit your shell startup files (`~/.zshrc` and the like) or your per-user temp folders can subvert any command you run, this one included. So run the commands from a fresh shell with no startup files, `/bin/zsh -f` (the first line of each block below), and paste the rest into that shell.

The command, word for word (the only blanks are `<digest>`, from the clone line above, and `<repo>`, the folder `checks-user` of your checkout):

```sh
/bin/zsh -f
/usr/bin/sudo /bin/sh -c 'umask 077; d=$(/usr/bin/mktemp -d /private/var/root/hecate-checks-user.XXXXXX) || exit 1; /bin/mkdir -m 700 "$d/c" || { /bin/rm -rf "$d"; exit 1; }; for f in check.sb run setup uninstall; do /bin/cp -P "$1/$f" "$d/c/$f" || { /bin/rm -rf "$d"; exit 1; }; done; for f in check.sb run setup uninstall; do [ -f "$d/c/$f" ] && [ ! -L "$d/c/$f" ] || { /bin/rm -rf "$d"; exit 1; }; done; if [ "$(cd "$d/c" && /usr/bin/shasum -a 256 check.sb run setup uninstall | /usr/bin/shasum -a 256 | /usr/bin/cut -d" " -f1)" = <digest> ]; then /bin/sh "$d/c/setup"; rc=$?; else echo "hecate: the files changed since the dry run; nothing was run" >&2; rc=1; fi; /bin/rm -rf "$d"; exit $rc' sh <repo>
```

The same command for an update (`setup --update`, after reading `setup --dry-run --update`):

```sh
/bin/zsh -f
/usr/bin/sudo /bin/sh -c 'umask 077; d=$(/usr/bin/mktemp -d /private/var/root/hecate-checks-user.XXXXXX) || exit 1; /bin/mkdir -m 700 "$d/c" || { /bin/rm -rf "$d"; exit 1; }; for f in check.sb run setup uninstall; do /bin/cp -P "$1/$f" "$d/c/$f" || { /bin/rm -rf "$d"; exit 1; }; done; for f in check.sb run setup uninstall; do [ -f "$d/c/$f" ] && [ ! -L "$d/c/$f" ] || { /bin/rm -rf "$d"; exit 1; }; done; if [ "$(cd "$d/c" && /usr/bin/shasum -a 256 check.sb run setup uninstall | /usr/bin/shasum -a 256 | /usr/bin/cut -d" " -f1)" = <digest> ]; then /bin/sh "$d/c/setup" --update; rc=$?; else echo "hecate: the files changed since the dry run; nothing was run" >&2; rc=1; fi; /bin/rm -rf "$d"; exit $rc' sh <repo>
```

And to remove it (read `uninstall --dry-run` first; same blanks):

```sh
/bin/zsh -f
/usr/bin/sudo /bin/sh -c 'umask 077; d=$(/usr/bin/mktemp -d /private/var/root/hecate-checks-user.XXXXXX) || exit 1; /bin/mkdir -m 700 "$d/c" || { /bin/rm -rf "$d"; exit 1; }; for f in check.sb run setup uninstall; do /bin/cp -P "$1/$f" "$d/c/$f" || { /bin/rm -rf "$d"; exit 1; }; done; for f in check.sb run setup uninstall; do [ -f "$d/c/$f" ] && [ ! -L "$d/c/$f" ] || { /bin/rm -rf "$d"; exit 1; }; done; if [ "$(cd "$d/c" && /usr/bin/shasum -a 256 check.sb run setup uninstall | /usr/bin/shasum -a 256 | /usr/bin/cut -d" " -f1)" = <digest> ]; then /bin/sh "$d/c/uninstall"; rc=$?; else echo "hecate: the files changed since the dry run; nothing was run" >&2; rc=1; fi; /bin/rm -rf "$d"; exit $rc' sh <repo>
```

A test keeps these three byte-identical to what the dry runs print once the real digest and folder are filled in.

## Tests

```sh
npm test                                # node:test: 1104 tests in 84 files, run side by side
npm run test:related                    # only the test files that import or name a changed file
npm run typecheck
app/scripts/check                       # SwiftFormat, SwiftLint with SharedUI's rules, 519 Swift tests
```

The tests run on made-up data only: `test/preload.ts` points `~/.hecate` and every home-relative setting at a stand-in folder. What each suite covers is listed in [CHANGELOG.md](CHANGELOG.md#what-the-tests-cover), and where the project stands (what was checked by hand, known limits) under its Status.

## Project layout

```
src/hub/       HTTP API, SQLite store, event-derived board, tokens and config, the orchestrator's routes, the graph of work and the loop and harness view, the nightly backup
src/runner/    Agent SDK sessions, inbox hooks, guard, sandbox settings, the sandboxed project check, verifier, orchestrator, chats' clones
src/stub/      stand-in Anthropic Messages API for tests and demos
src/cli.ts     bin/hecate
src/supervisor.ts  runs the hub and runner from a copy of one commit, reloads when idle, goes back on a bad version
checks-user/   the checks user: setup, uninstall, the wrapper and its Seatbelt profile (see "Swift checks as a separate user")
test/          node:test suites (hub, guard, end to end)
app/           SwiftUI app: UI package, XcodeGen project, scripts, lint rules
design/        Juice directions, the pick, screenshots of the built app
docs/          the orchestrator's design, the security brief, configuration, the checks user's details
.github/       CI: typecheck, npm test and app/scripts/check on every push and pull request to main
```

Rules for agents working in this repo are in [CLAUDE.md](CLAUDE.md).

## License

See [LICENSE](LICENSE).

### Fonts

The apps bundle two typefaces, both under the SIL Open Font License 1.1 (the licence files sit beside the fonts in `app/UI/Sources/HecateUI/Resources/Fonts/`):

- [Inter](https://github.com/rsms/inter) 4.1 (Regular, Medium, SemiBold), copyright 2016 The Inter Project Authors: [Inter-OFL.txt](app/UI/Sources/HecateUI/Resources/Fonts/Inter-OFL.txt)
- [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) 2.304 (Regular, Medium), copyright 2020 The JetBrains Mono Project Authors: [JetBrainsMono-OFL.txt](app/UI/Sources/HecateUI/Resources/Fonts/JetBrainsMono-OFL.txt)
