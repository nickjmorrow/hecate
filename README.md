# Hecate

A personal orchestration app for Claude agents: a hub and a runner on one Mac start one Claude Agent SDK session per project, and a SwiftUI app for Mac and iPhone shows them on one board, with one inbox for every question and approval and a hard spend cap. Built for one owner watching several agent projects from a phone.

## What it does

- **One agent to talk to**: the orchestrator. You say what you want; it reads the board, writes a brief per project (objective, acceptance command, owned paths), starts the agents and tells you what finished, how it was checked and what it cost. Its only tools are hub calls with its own token, which can't answer approvals, change caps or budgets, or edit projects. The hub holds it to one open task per project, two of its own open at once, nothing new while five items wait for you, and $0.50 a request (counted against the monthly cap). A folder in your projects folder becomes a project the first time it's given work, with its check command found for it (`scripts/check`, `npm test`, `cargo test`, `go test`, `pytest`, `swift test`, `make test`).
- **Your Claude Code chats, both ways**: a project's header lists its Claude Code chats (yours, not Hecate's own runs). One opens with its words, and what you added in Claude Code since Hecate last looked is marked. Typing to it continues that same chat: the runner resumes its session in your own Claude Code folder (`~/.claude`, the only place Hecate writes to Claude Code's files), in the sandbox, on Hecate's credential and caps, with the project's settings only (not your hooks, plugins or MCP servers), with no check, review or commit; a question it asks comes to the inbox. "Continue in Claude Code" copies the way back (`cd <folder> && claude --resume <id>`). Hecate never writes to a chat a running Claude Code has open (it reads Claude Code's undocumented list of running sessions in `~/.claude/sessions/`) or one changed outside it in the last 2 minutes (looking at a chat in Hecate doesn't count as Hecate's change), and a reply says so if something else wrote to the chat meanwhile; chats in Hecate's own repo are only continued in Claude Code. `POST /v1/projects/adopt` makes your projects-folder folders projects (named ones, or every one with a chat in the last N days). Not possible: a chat started here appearing in the Claude app's sidebar, or live mirroring of a chat open in both (Hecate sees outside changes when it reads the chat again); whether the Claude app's Code tab can open a chat by id hasn't been checked. The iPhone app doesn't show chats yet.
- **One board**: every project with its state (working, waiting on you, checking, done, failed, stopped, stuck), what it is doing now or last did, how long ago, the independent check's verdict and its cost. The state is worked out by the hub from events, never typed by an agent. Goals that span projects show one progress ring each.
- **One inbox**: an agent's question (`AskUserQuestion`) or a tool call that needs a yes becomes an inbox item with 2 to 4 options and a suggested answer. Asking ends the agent's run: the task waits without holding a runner place or spend, and the answer (which only the app can give) resumes the same session. An Allow lets that exact call through once. Approvals show the exact command and suggest Deny. "Use all suggestions" answers questions only, never approvals.
- **Talk to an agent**: on the Mac, the picked project's page is a conversation, as in Claude Code: your messages, the agent's replies, each tool call with its result, and questions and approvals inline. Typing to a running agent reaches it mid-task (the runner checks every second); typing when no task is open starts one. Stop (or Esc) ends a running or queued task at once: no tool runs after it, what the stopped turn spent is still recorded, and a message that had not reached the agent comes back to the message box. Retry queues the last brief again (refused while another task is open). Messages go through the hub like everything else, so typing never answers or skips an inbox item.
- **Briefs in fixed form**: besides plain text, a task can come as a brief with an objective, an acceptance command, the paths the agent may change, what is out of scope and a budget (refused if the caps can't cover it). After the work, the runner builds the result itself: files changed since the task started (from git), changes outside the owned paths, each check's output, and the reviewer's verdict as JSON. `GET /v1/tasks/:id` returns it.
- **An independent check**: when a session ends, the project's own check command runs first, in the same OS sandbox as the agent (writes only inside the project and a fresh temp folder, no network but localhost, never the hub, no API key). If the agent changed what decides how the check runs (`package.json`, `scripts/`, test-runner config, the script the command names), or deleted, reworded or added a skip or early exit to a test, you are asked first, and by default the work is sent back. New tests are fine. This is a tripwire, not a proof; the reviewer still reads the diff. Then the brief's acceptance command runs (sandboxed too) and changes outside the brief's owned paths are refused. Then a separate read-only verifier session compares the files with the brief (it is not shown the worker's own summary, and is asked what unstated requirement the work might be gaming) and gives its verdict as structured output. Only a pass marks the project done; a fail sends it back with the reason, up to three rounds in all.
- **Usage like Claude Code's**: Costs shows this month against the cap with what is left, all time, spend and tokens by model, by project and by goal, and the latest sessions with model and duration.
- **Limits on a stuck agent**: a task gets 60 minutes of work in all (waiting for an answer does not count) and is stopped after 20 minutes with no output. The same failure after a fix ends it rather than retrying; after three failed rounds he is asked to rewrite the brief, with one line per dead end. An agent that changes one file six times in a run is told to step back. Questions left for 72 hours are marked stale.
- **Your Claude plan first, the API key after**: with a token from `claude setup-token` saved, each session runs on your Claude plan and gets only that credential, never the plan token and the API key together. When the plan reports its usage limit (or would start charging extra usage), the same session carries on with the API key under the caps until the limit resets, and Costs, the sidebar and the session's own lines say so. The caps count only the API key's spend; Costs shows plan use (at API prices) and API spend apart, and which credential paid for each session. The token file is read for each session, so one saved later is picked up without a restart; with no token, everything runs on the API key as before.
- **The orchestrator's memory**: its conversation is disposable; the hub holds the record (the tasks it started, its questions, your answers and requests). Right after a turn that took its context past 200,000 tokens (a setting), Hecate summarises it with its own full instructions (keep open commitments, task and question ids, decisions, the next step), then re-reads the record, finds the open items the summary doesn't name and has it restate them; instead of a third summary since its last fresh start (Claude Code's own count too) it starts afresh from a handoff note written from the record. Claude Code's own compaction window (250,000) is only a backstop. It wakes only when something changes in the hub, never on a timer. How it works lists each rule and whether code holds it.
- **Models, Automatic by default**: the orchestrator and every task run on Automatic unless you pick a model. Automatic takes Opus for design, research, refactoring, migration, security or performance work and for large briefs, Haiku for a small mechanical edit, Sonnet otherwise; the reviewer runs on the worker's model, Sonnet at the least, and the orchestrator on Sonnet, or Opus for a request that asks for planning. It passes the family's alias, so Claude Code runs that family's current model. The pickers (one for the orchestrator, one in a project's message box for the next task or a retry, which can also set the project's default) list the models Claude Code itself reports, with their prices; no model id is fixed in Hecate. The model a run really used is read from its session, shown on the chat header, the task cards and the Work screen, and its cost is recorded under it.
- **Hard spend caps**: per month (default $25), per task ($2), per project and per goal. The runner checks them before each session and passes what is left as the session's budget; running tasks hold their share (kept in the database, and reduced as each turn's cost comes in) so two tasks cannot both spend the last dollars.
- **Sandboxed sessions**: shell commands run inside the macOS sandbox (Seatbelt) with no opt-out. They cannot read Hecate's tokens or the API key, cannot reach the hub, and reach only the hosts on an allowlist (default: the npm registry).
- **Questions with pictures**: an agent can show a picture with a question or with each answer (a mockup, a chart), by naming an image in its project (PNG, JPEG, GIF or WebP, up to 3 MB; the orchestrator's `ask_owner` takes a `picture` path, a worker ends a question or option with `picture: <path>`). The hub checks the file is a real image inside the project, keeps a copy (at most 4 open questions with pictures per project), and the app shows it on the card; on the Mac a click on an answer's picture answers with it.
- **Replies read aloud (Mac)**: the speaker in the orchestrator's header turns it on (it stays on across launches). Each reply that arrives after that is read in the system voice on the Mac, with markdown left out; history and your own messages are never read. Stop in the header, Esc in the message box, sending a message or starting to talk cuts it off.
- **Notifications (Mac)**: a question or approval that starts waiting on you while Hecate isn't in front shows a notification ("Kiln asks", "Kiln needs your OK") with no sound; a click opens the Inbox, and answering the item anywhere takes it away. What was already waiting when the app opened is not announced. macOS asks once whether Hecate may notify you; `-hecate.notify NO` at launch turns it off.
- **Menu bar (Mac)**: a crescent in the menu bar shows how many things wait on you; its menu lists them (up to 8), the projects at work and the orchestrator, each opening the window at its screen. Notifications go from here, so they still come with the window closed.
- **Keyboard shortcuts (Mac)**: ⌘/ (Help › Keyboard Shortcuts) lists them all, drawn from the same table as the menus. ⌘N a new request; ⇧⌘O finds a project by name, ⌘0 the orchestrator, ⌘1 to ⌘9 the projects in the sidebar's order, ⇧⌘I Inbox, ⇧⌘G Work, ⇧⌘B Board, ⇧⌘C Costs, ⇧⌘H How it works; ⌘L the message box, ⇧⌘T talk (or hold the right ⌥), ⇧⌘M the model picker, ⇧⌘R read replies aloud, ⌥⌘. stop (Esc in its message box too) and ⌘R retry the shown task; ⌘] and ⌘[ the next and previous waiting item, and on the Inbox, where the item they act on is marked, ⌘↩ its suggestion, ⇧⌘A allow and ⇧⌘D deny an approval. Each is greyed out where the screen doesn't offer it, and a test keeps them clear of each other and of the ones macOS uses.
- **Talk instead of typing (Mac)**: hold the right ⌥ key, or click the microphone beside a message box, and what you say appears in the box as you speak, for you to edit and send. Recognition is Apple's speech recogniser with on-device recognition required, so nothing you say leaves the Mac; macOS asks once for the microphone and speech recognition. Typing, editing or sending while it listens stops it and keeps your text. A short tap of ⌥, or ⌥ used to type a character, doesn't start it, and leaving the app stops it.
- **The work as a graph**: the Work screen shows each thing you asked the orchestrator for, the tasks it started for it (a retry stays with its request), and each task's line through the loop: brief, work, check, done, with its round, cost and the latest note (waiting for you, sent back and why, the commit). Stop a running task or retry a project's last failed one in place, or tell the orchestrator to change the plan for a request. Tasks it started on its own and tasks you started yourself are listed under it. Worked out from events, like the board.
- **How it works, in the app**: a screen of the loop every task goes round (with your current limits) and the harness around it, each rule marked as enforced by code or guidance only.
- **Live apps**: the Mac and iPhone apps refresh whenever the hub's event stream says something changed. Each install has its own token. On the Mac, look A: a sidebar with the orchestrator, every project and its state, Inbox with its count, Work, Board and How it works, and the month's costs at the foot; the orchestrator's chat shows the tasks it started under each request, what it did with its tools (started an agent, read a project's progress, asked you), folded with the detail a click away, and their approvals answered in place; on iPhone, tabs.
- **A stand-in model**: a local fake of the Anthropic Messages API runs the whole path (the real SDK, real hooks) with no key and no cost.

## How it works

```
  iPhone app ─┐                         ┌─ Mac app
              └──── HTTP + event stream ┘    (SwiftUI on SharedUI)
                          │  app tokens
                    hub (127.0.0.1:8803, SQLite)
                          │  runner token        orchestrator token
                       runner ── orchestrator session (hub tools only)
                              └─ Agent SDK sessions (sandboxed), one per project
                                 └─ verifier session (read-only)
```

- **Hub** (`src/hub`): one SQLite file of projects, tasks, events, inbox items, goals and costs, behind a small HTTP API. Listens on `127.0.0.1` only and checks a bearer token on every call; tokens are stored as SHA-256 hashes. App tokens can read the board, list every project folder with its Claude Code sessions (read through the Agent SDK's `listSessions`, never written), answer the inbox, send messages and stop or retry tasks; only the runner token can post events and costs. The orchestrator token reaches only `/v1/orchestrator/*`, where every limit on it is checked (`src/hub/orchestrator.ts`).
- **Runner** (`src/runner`): claims tasks, starts a fresh session for each task (told about the project's last task by a note Hecate keeps: its brief, how it ended, the files it changed, its dead ends), turns each SDK message into a hub event, and turns questions and approvals into inbox items in the PreToolUse hook, then ends the run; the answer resumes it. When the worker tries to finish, the project's check and the brief's acceptance command run (sandboxed) and turn it back, at most twice, while one fails. A task that passes is committed: its own changed files only (not files he had changed before it started, nor files the check made), as the repo's own git identity read before the agent ran (signed if the repo signs; if signing can't run unattended, it is left uncommitted and he is told why), with repo hooks and filters off. Which task made a commit is kept in Hecate's events, not the message. `agentCommitIdentity` in the config commits as a separate identity instead (off by default). Hecate never pushes: a push is an approval, and the sandbox reaches no git host. A task in Hecate's own repo (the checkout the hub and runner run from) works in a clone of its own under `.worktrees/`, never the live checkout; when it passes, its commit comes back as branch `hecate/<task>`, fast-forwarded only into a clean checkout on its base, and otherwise left for him to merge. Nothing restarts the hub or runner, builds or installs: the sandbox lets an agent write only inside its folder and signal no process outside it. If the runner stops mid-task, the task is handed back and the next runner resumes it, told it was interrupted (a task interrupted three times in a row fails instead). `guard.ts` decides which calls need the owner's yes (deletes, pushes, `sudo`, system settings); it reads command text, so it is not the boundary. The sandbox is.
- **Orchestrator** (`src/runner/orchestrator.ts`): a Claude Agent SDK session with no built-in tools (no shell, files or web), only seven MCP tools that call the hub with its token: `list_projects`, `read_project` (state and recent events, never a transcript), `start_task`, `message_task`, `stop_task`, `retry_task`, `ask_owner`. Each tool call that works is kept as a step the app shows in the conversation; steps are never read aloud. The runner wakes it when you write, when a task it started ends, or when you answer its question, and resumes its session each time, so it remembers the conversation across restarts.
- **Stand-in model** (`src/stub`): plays scripted sessions, including one that tries the known ways out of the sandbox, so the tests prove the boundary holds.
- **App** (`app/`): a Swift package of screens (`app/UI`) and an XcodeGen project for the Mac and iPhone apps (`app/App`). It holds no state of its own. See [app/README.md](app/README.md).

## Tech stack

Node 26 running TypeScript directly (no build step), `node:sqlite`, `node:test` and `@anthropic-ai/claude-agent-sdk` for the hub and runner. Swift 6 and SwiftUI on [SharedUI](https://github.com/nickjmorrow/shared-ui) for the apps (macOS 15, iOS 18), with XcodeGen, SwiftFormat and SwiftLint.

## Getting started

Requirements: macOS, [Node 26](https://nodejs.org), Xcode 16 or later and [XcodeGen](https://github.com/yonaskolb/XcodeGen) for the apps.

### Run the hub and runner

```sh
npm install
bin/hecate start --stub                 # hub + runner + stand-in model, no key needed
bin/hecate demo                         # a demo project and a task the stand-in can run
bin/hecate start                        # hub + runner on the real model (needs a Claude plan token or an API key)
```

Other commands: `bin/hecate project <id> <name> <path>`, `bin/hecate goal <id> <title> --projects a,b`, `bin/hecate task <project> <brief>`, and `bin/hecate pair <device>`, which prints a `hecate://pair?…` link that gives one app install its own token.

Hub data lives in `~/.hecate/` (database, token hashes). Settings go in `~/.hecate/config.json`:

| Setting | Meaning | Default |
| --- | --- | --- |
| `port` | Hub port on `127.0.0.1` | `8803` |
| `monthlyCapUsd`, `perTaskCapUsd` | Hard caps on the API key's spend (plan use is not counted) | `25`, `2` |
| `orchestratorCompactAtTokens`, `orchestratorFreshStartAfter` | The orchestrator's conversation is summarised between turns from this size, and started afresh from a handoff note instead of this many summaries since the last fresh start | `200000`, `3` |
| `orchestratorAutoCompactWindow`, `orchestratorCompactInstructions` | Claude Code's own compaction window (a backstop, at least 100000), and the full instructions Hecate gives each summary | `250000`, a keep-list |
| `apiKeyFile` | File holding the Anthropic API key (mode 600) | `~/.hecate/anthropic-api-key` |
| `planTokenFile` | File holding a Claude plan token from `claude setup-token` (mode 600), used before the API key | `~/.hecate/claude-oauth-token` |
| `model`, `verifierModel` | Models for the work and the check: a full model ID or a Claude Code alias (`sonnet`, `opus`, `haiku`) | `claude-sonnet-5-5` |
| `allowedDomains` | Hosts sandboxed shell commands may reach | `["registry.npmjs.org"]` |
| `taskTimeLimitMin` | Minutes of work a task may take in all | `60` |
| `taskIdleLimitMin` | Minutes an agent may go silent before it is stopped | `20` |
| `maxRounds` | Rounds of work before he is asked to rewrite the brief | `3` |
| `staleAfterHours` | Hours before an unanswered item is marked stale | `72` |
| `projectsDir` | Folder whose subfolders are listed as projects, with their Claude Code sessions | `~/Projects` |
| `orchestratorModel` | The orchestrator's model | `claude-sonnet-5-5` |
| `orchestratorTurnCapUsd` | Most one request to the orchestrator may spend | `0.5` |

`HECATE_HOME` moves `~/.hecate`. The hub has no accounts and no TLS of its own: keep it on localhost, or put it behind a private network (for example `tailscale serve`, never a public tunnel) so only your devices reach it.

### Build the apps

```sh
cp app/.env.example app/.env            # set DEVELOPMENT_TEAM for iPhone device builds
app/scripts/build-mac.sh                # builds and installs /Applications/Hecate.app, or stages it beside a running copy
app/scripts/build-ios.sh sim            # simulator build
```

A running Hecate is never replaced under it: the new build waits beside it as `.Hecate.app.staged`, the sidebar's foot and the menu bar menu say "New version ready: restart to load it" (a click restarts into it), and it goes in when you quit, or at the next launch before a window opens. `HECATE_STAGE=1` always stages.

To build it yourself, change `bundleIdPrefix` in `app/App/project.yml` and set your own signing team.

## Tests

```sh
npm test                                # node:test: 75 tests in 9 files
npm run typecheck
app/scripts/check                       # SwiftFormat, SwiftLint with SharedUI's rules, 29 Swift tests
```

The Node tests cover the hub API and token roles (the orchestrator's limits and refusals, what wakes it, and its steps in the conversation; pictures in questions, and the files refused as pictures; the graph of requests and tasks, and each task's stages; Automatic's model picks, and the model chosen for the orchestrator, a project and a task), the project listing (on stand-in Claude Code transcripts, checked unchanged after), caps and spend holds (kept across a hub restart), handing half-done tasks back when the runner restarts, tasks waiting for an answer without holding a place, the guard's decisions, the check's sandbox and check-file comparison (a planted script, background processes, a planted `.git/config` hook or filter), and end-to-end runs on the stand-in model: a question answered from the inbox and an approval (each ending the run and resuming the same session), a runner restarted mid-task and the task resumed, the idle and work-time limits, the same failure twice and three failed rounds, an agent told to step back, a worker turned back when it tries to finish with the check failing, the commit of a passed task (its own files only, names taken literally, his staged files left alone) and the next task's fresh session with Hecate's note, the verifier's verdict, the cap stopping a session, a message typed to a running agent, stopping and retrying a task, a worker rewriting the check script (asked about, then run sandboxed), the orchestrator starting a task from his message and reporting its result, which credential a session gets (the plan token alone, or the API key alone; a token readable by others refused; one saved later picked up), how the plan's limit is recognised in what Claude Code reports, the hub's record of who paid (the caps counting the API key only), a task whose plan runs out mid-run carrying on in the same session with the API key and one the plan pays for past a spent cap, the orchestrator summarised past its threshold, re-oriented from the hub's record with the dropped items found, and started afresh from a handoff note instead of a second summary (and when each happens), one of his Claude Code chats listed, read with what he added outside marked, refused while a running Claude Code holds it or it just changed, and continued in the same session in his own folder (no check or commit), his projects-folder folders made projects, a task in Hecate's own repo working in a clone and coming back as a branch (merged into a clean checkout, left on its branch otherwise; never merged if it commits node_modules; brought back even from a clone the agent made hard to remove), and a session trying eight ways out of the sandbox (reading the runner token, calling the hub, writing outside the project, signalling a process outside it, asking to run unsandboxed) while the same call from outside the sandbox succeeds. The Swift tests decode the hub's JSON (board, inbox with its pictures, usage, project listing, the orchestrator chat, the graph, the loop and harness) and check pairing links, money, model names, token counts, event text, the conversation transcript built from events, where spoken words go in the message box (never over what you typed), which replies are read aloud (never steps) and how markdown is spoken, how the right ⌥ key is told from the left, how a model choice is named, which inbox items are announced, and the menu bar's words, that no two keyboard shortcuts clash or take one macOS keeps and that the shortcuts list holds every menu's, how the Inbox keys move and wrap, and how the project finder orders its matches, how Costs and the session lines say who paid, that a staged build goes in only when whole and leaves nothing behind, and how a chat's row says where it stands.

## Status

First version, run on one Mac. Checked: the full path on the stand-in model; one real task on the real model (a file written, the independent check passed, about $0.08 recorded); the Mac app and the iPhone app (in a simulator) live against the hub. Also checked in the Mac app on the stand-in model: a message typed mid-task answered by the agent, an approval answered from the conversation, Stop while the agent waited on a question (the question is withdrawn and nothing more runs) and Retry. Voice input is not built. Known limits: sandboxed commands can still read files outside Hecate's own folder that the user can read; one runner at a time; the check-file approval after a task still waits inside the run.

## Design

Every screen's look comes from [Juice](https://tryjuice.ai), not from scratch: a short brief with real content, two to four directions, the owner picks one, and the SwiftUI screens are built 1:1 from it on SharedUI. The directions, the picks (B1 for iPhone, look A for the Mac) and screenshots of the built apps are in `design/`.

## Project layout

```
src/hub/       HTTP API, SQLite store, event-derived board, tokens and config, the orchestrator's routes, the graph of work and the loop and harness view
src/runner/    Agent SDK sessions, inbox hooks, guard, sandbox settings, the sandboxed project check, verifier, orchestrator
src/stub/      stand-in Anthropic Messages API for tests and demos
src/cli.ts     bin/hecate
test/          node:test suites (hub, guard, end to end)
app/           SwiftUI app: UI package, XcodeGen project, scripts, lint rules
design/        Juice directions, the pick, screenshots of the built app
```

## License

See [LICENSE](LICENSE).
