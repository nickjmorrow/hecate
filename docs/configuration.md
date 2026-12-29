# Configuration, notifications and phone push

Moved from the README. How to start Hecate is in the README's Getting started.

## Settings

Hub data lives in `~/.hecate/` (database, token hashes). Settings go in `~/.hecate/config.json`:

| Setting | Meaning | Default |
| --- | --- | --- |
| `port` | Hub port on `127.0.0.1` | `8803` |
| `monthlyCapUsd`, `perTaskCapUsd` | Hard caps on the API key's spend (plan use is not counted) | `25`, `2` |
| `orchestratorCompactAtTokens`, `orchestratorFreshStartAfter` | The orchestrator's conversation is summarised between turns from this size, and started afresh from a handoff note instead of this many summaries since the last fresh start | `200000`, `3` |
| `orchestratorAutoCompactWindow`, `orchestratorCompactInstructions` | Claude Code's own compaction window (a backstop, at least 100000), and the full instructions Hecate gives each summary | `250000`, a keep-list |
| `apiKeyFile` | File holding the Anthropic API key (mode 600); read again for each new session when it changes | `~/.hecate/anthropic-api-key` |
| `planTokenFile` | File holding a Claude plan token from `claude setup-token` (mode 600), used before the API key | `~/.hecate/claude-oauth-token` |
| `verifierModel` | The reviewer's model: `auto` (the worker's family, Sonnet at the least) or a full model ID or Claude Code alias (`sonnet`, `opus`, `haiku`). Tasks' own models are picked in the app (Automatic by default) | `auto` |
| `effort.worker`, `effort.verifier`, `effort.orchestrator` | Reasoning effort per role (`low`, `medium`, `high`, `xhigh`, `max`, or `null` for the model's default); a model without effort levels ignores it, and your own Claude Code chats keep their own | `high`, `high`, `medium` |
| `allowedDomains` | Hosts sandboxed shell commands may reach | `["registry.npmjs.org"]` |
| `taskTimeLimitMin` | Minutes of work a task may take in all | `60` |
| `taskIdleLimitMin` | Minutes an agent may go silent before it is stopped | `20` |
| `maxRounds` | Rounds of work before he is asked to rewrite the brief | `3` |
| `chatsPerProject` | Build chats with folders of their own open and running at once in a project (Main, in your folder, is always alone) | `5` |
| `askChats` | Ask chats running at once across all projects, outside `chatsPerProject` | `3` |
| `maxConcurrent` | Tasks running at once across all projects (one waiting for your answer doesn't count) | `8` |
| `clonesDir` | Where build chats' clones live: by real path, not `/`, the home folder or above it, and neither inside nor holding Hecate's home, the projects folder or a private folder (`~/.ssh`, `~/.config` and the rest), with no `.hecate` in its path | `~/Library/Application Support/Hecate/clones` |
| `staleAfterHours` | Hours before an unanswered item is marked stale | `72` |
| `projectsDir` | Folder whose subfolders are listed as projects, with their Claude Code sessions | `~/Projects` |
| `orchestratorModel` | The orchestrator's model until you pick one in the app: `auto` or a model ID | `auto` |
| `orchestratorTurnCapUsd` | Most one request to the orchestrator may spend | `0.5` |
| `orchestratorClones` | Several workers per project, on by default (a missing setting means on; anything but `true` or `false` stops the hub from starting): the orchestrator's `start_task` makes a worker in a clone of its own, beside Main and other workers; off, every orchestrator task is a turn of Main, as before | `true` |
| `quickEdit` | The quick-edit switch, off by default: off, no orchestrator is offered `quick_edit`, the hub refuses the request and the light verifier cannot be reached (every task gets the full verifier); on, the quick path is as described under "An orchestrator per project" in `CHANGELOG.md` | `false` |
| `nightlyBackup` | The nightly backup of the hub's database, off by default (a missing setting means off; anything but `true` or `false` stops the hub from starting). On: the hub's schedule tick copies the database once a day from 3:00 local time into `backups/hub-YYYY-MM-DD.sqlite` beside it, keeps the newest 14 and posts one information item per outage if it fails (see the README). Off: nothing is scheduled and nothing is written | `false` |
| `roleRuns` | The standing roles' nightly runs (the lead engineer and the product manager), off by default (a missing setting means off; anything but `true` or `false` stops the hub from starting). On: between 01:00 and 06:00 local time, on an idle hub (no task running, no orchestrator in a turn, no ship under way), the hub's schedule tick queues one read-only look at one project per role per night, each holding up to $1.50 apart from tasks' money, within $5 a week per role (API spend only), only while 40% of the month's cap is left, and not at all when the Ideas page has not been opened for 14 days. Off: the tick never queues anything; the app's "run now" for a project and role still works. Nothing here makes a task: you approve an idea first, then start its Next card | `false` |
| `ownerSetup` | Workers and the reviewer load your Claude Code `CLAUDE.md`, rules and skills, readable by every worker (`PUT /v1/setup` overrides it) | `false` |
| `worker.configAllow` | Folder names under `~/.config` that workers, checks and git may read besides git's settings (everything else there is closed; credential-named entries are refused) | `[]` |
| `push.enabled` | Phone push: send an alert to the iPhone when a question or approval opens (see below) | `false` |
| `push.keyFile`, `push.keyId`, `push.teamId`, `push.topic` | The APNs key (`.p8`, mode 600), its key id, your Apple team id, and the app's bundle id | `~/.hecate/apns-key.p8`, empty, empty, empty |
| `localModel` | Your own model server, offered as "Local" in the model pickers (see below); `null` removes the choice | `{ "url": "http://127.0.0.1:8768", "model": "qwen4-local" }` |
| `harness.reviewUrl` | Where the agent-setup review service listens (http or https); empty turns the feature off, and the `/v1/harness` routes answer 404. A config that still has the older key for it keeps working; `reviewUrl` wins when both are set | empty |
| `harness.pollMinutes` | Minutes between the hub's own looks at that service, which keep the inbox count and its push current (0: off) | `5` |
| `harness.jobSources` | Origin sources (by prefix) that are scheduled jobs, served to the app with the status so its code holds none | `[]` |

### A local model

`localModel` names a server on this Mac that speaks the Anthropic Messages API (llama.cpp does): `url` must be `http://127.0.0.1:<port>` or `http://localhost:<port>`, anything else stops the config from loading, and `model` is an id the server lists at `/v1/models`. The runner adds "Local (<model>)" to the model list, so a task or a project can be put on it from the pickers in both apps.

Only the worker runs there. It gets a short system prompt, the Read, Edit, Write, Bash, Glob and Grep tools and Hecate's report tool, none of your rules, skills or MCP servers, 40 turns, at least 10 minutes of silence and 45 minutes of work, and the same sandbox and guards as any worker. It is given no Claude credential and costs $0. The independent check stays on Claude (Sonnet, or your `verifierModel`), so it still uses your plan or API key, and a task does not start when the caps leave that check nothing. The orchestrator and your own Claude Code chats stay on Claude. If the server does not answer, the task ends saying so; it is never moved to Claude.

### Which credential pays, and what Anthropic's terms say about it

Each session starts on the plan token when one is set and the plan has room, and on the API key otherwise; never both at once. At the plan's limit the session is cut short and carries on with the API key, under the caps. Every session's start and end in a task's history name the credential (`paidBy` on `session_started` and `session_result`), and the end gives its cost: real money on the API key, the same use valued at API prices on the plan.

What Anthropic's pages said on 28 Dec 2026 (read, not remembered):

- [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview): unless previously approved, third-party developers may not offer claude.ai login or rate limits in their products, including agents built on the Agent SDK; they should use API keys.
- [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): the plans' usage limits "assume ordinary, individual usage of Claude Code and the Agent SDK"; OAuth is for Claude Code and Anthropic's own apps; developers building products or services on the Agent SDK should use API keys, and may not route requests through plan credentials on behalf of their users.
- [Authentication](https://code.claude.com/docs/en/authentication): `claude setup-token` makes a one-year token that bills to your plan, meant for scripts and CI.

So: the API key is plainly allowed. Offering plan login to other people, or running their requests on a plan, is plainly not. One owner using their own token for their own copy is not named either way; the safe reading is the API key. Remove the plan token file (`~/.hecate/claude-oauth-token`, or wherever `planTokenFile` points) to have the API key pay for everything: the runner then reports the plan as none and starts every session on the key.

`HECATE_HOME` moves `~/.hecate`; `HECATE_USER_HOME` moves the home folder whose credential files are closed to sessions (the tests set it to a stand-in so none can touch the real one). `HECATE_CLAUDE_SOURCE` and `HECATE_CLAUDE_JSON` point at another `~/.claude` and `~/.claude.json` (the tests use stand-ins). The hub has no accounts and no TLS of its own: keep it on localhost, or put it behind a private network (for example `tailscale serve`, never a public tunnel) so only your devices reach it.

## Notifications and phone push

Both apps show a silent notification for each new question or approval while Hecate isn't in front, with the answers as buttons: an approval has Yes / No / Open, a question of two or three options has one button per option (the default first, and the same order when the item is risky) and Open, anything else has Open only. A button answers through the hub in the background and clears the notification; if it can't, a quiet "Couldn't answer: open Hecate" follows. On the iPhone this runs while iOS lets the app run, with no push needed.

**Phone push** (off by default) also reaches a closed app. The hub sends the alert to Apple (`api.push.apple.com`, or the sandbox host for development builds) over HTTP/2, signed with an ES256 token from your APNs key; nothing is sent, and no connection is made, while `push.enabled` is false. An approval's alert carries the Yes / No / Open buttons; a question's carries Open only, since its options aren't known to the phone ahead of time. To turn it on:

1. In your Apple developer account, enable Push Notifications for the app's ID.
2. Create an APNs key (Keys, Apple Push Notifications service) and download the `.p8`. Note its key id and your team id.
3. Put it on the hub's Mac: `install -m 600 AuthKey_XXXX.p8 ~/.hecate/apns-key.p8`.
4. In `~/.hecate/config.json` set `"push": { "enabled": true, "keyId": "…", "teamId": "…", "topic": "<the app's bundle id>" }`, and restart the hub.
5. Add the `aps-environment` entitlement to the iPhone target in `app/App/project.yml` (an `entitlements` block with `aps-environment: development`, or `production` for a release build), then rebuild with `app/scripts/build-ios.sh device <device-id>`.
6. On the phone, open the More tab and turn on "Phone notifications". Without the entitlement the app says "Push needs setup on the Mac: see README" (the README points here).

The phone registers its token at `POST /v1/devices/push` (`{token, platform: "ios", env: "sandbox"|"production"}`) and `DELETE /v1/devices/push` removes it; both need an app token. The key and the tokens are never logged. The alert names only the project and the kind ("Approval needed in Kiln"), never a title, command or path; the app reads the details from the hub. An alert answered somewhere else stays on a phone whose app is suspended, because the hub sends no clearing push. Answer buttons on the phone need it unlocked.
