# Hecate and Claude Code: where they differ

Written 2026-12-28 from Hecate's source at the commit this file lands in, and from the benchmark in
[benchmarks/local-vs-claude.md](benchmarks/local-vs-claude.md). Claude Code's side comes from its documented features;
nothing here was measured in Claude Code itself. Sizes: S is under a day, M is a few days, L is a week or more.

Hecate runs every agent through the Claude Agent SDK, which is Claude Code's own engine. On Claude, the tools, the
context compaction and the model calls are therefore the same. The differences are in what Hecate puts around a session:
the sandbox, the inbox, the brief, the independent check and the landing. Some of those are stricter than Claude Code on
purpose. A worker on Local gets much less: see [Local's limits](#locals-limits).

## Where Hecate does more

| What | Hecate | Claude Code |
|---|---|---|
| Independent check | The project's check runs sandboxed after every turn, then a separate read-only verifier gives the verdict, for up to three rounds | The agent judges its own work unless you ask for a review |
| Landing | A turn is frozen as a commit, checked on a fresh checkout and merged as one commit with Undo | Edits land in your folder as they are made |
| Spend | Hard caps per month, task, project and goal; plan first, then the API key | Usage shown; no per-task cap |
| Several agents at once | Up to five chats per project, each in its own clone, with an orchestrator | One session per terminal, worktrees by hand |
| Local model | A task or project can run on your own model ($0, no Claude token), never falling back to Claude silently | Possible with environment variables, with no guard against a silent fallback |

## Local's limits

A worker on Local (`model: "local"`) runs the same engine with a smaller kit, set in `src/runner/session.ts` and
`src/runner/limits.ts`:

| What | Worker on Claude | Worker on Local |
|---|---|---|
| Tools | Claude Code's full set, including subagents (Task), WebSearch, todo lists and plan tools | Six: Read, Edit, Write, Bash, Glob, Grep (plus Hecate's report tool) |
| Turns per session | 200 | 40 |
| Web and simulator | WebSearch, `read_page` for public pages and `run_on_simulator` on Hecate's test iPhone (WebFetch is denied for every worker) | None |
| Subagents | Yes | No |
| His skills, rules and MCP servers | When he turns them on | Never: no settings sources, no skills, no MCP servers |
| Context | Claude's window | 64K tokens, compacted inside it; replies capped at 8,192 tokens |
| Prompt | Hecate's worker prompt | A short prompt of its own |
| Limits | Hecate's work and silence limits | At least 45 min of work and 10 min of silence, as it writes about 35 tokens a second |
| Verifier and orchestrator | Claude | Still Claude (Sonnet for the verifier) |

These are on purpose: a 35B model on a 64K window does worse with more tools and longer prompts. The cost shows in the
benchmark: Local reads with `cat` and `ls` where Claude has dedicated tools, and it has no subagent to search with.

## Gaps, ranked

| # | Gap | What it costs you | Size | Status |
|---|---|---|---|---|
| 1 | **Shell commands Claude Code's parser can't read go to the inbox.** A heredoc, `${var%…}` or a `for` loop in a worker's Bash call stops the task until you answer. The question is Claude Code's own safety check, which Hecate passes to you. | Benchmark: 3 of 6 first-round runs, and every audit run in round 2, stopped once on a harmless command | M | Designed, not built: [design/unparsed-commands.md](design/unparsed-commands.md). Allowing them all would also let through forms that hide `git push` from Hecate's guard, so only an exact list of forms Hecate can read completely would run. |
| 2 | **Web pages and the iPhone simulator.** Workers on Claude get `read_page` (public pages only) and `run_on_simulator` (Hecate's own test iPhone, no window). Workers on Local don't. | — | S | Closed: merged from `web-sim` on 2026-12-29 |
| 3 | **Your rules and skills in workers.** Built, off by default. | Workers don't know your conventions | S | One switch in Settings (yours) |
| 4 | **Swift checks in tasks.** The checks user is set up and ready, but only a chat's clone sends the Swift part of a check to it; a task's check runs it in the normal sandbox, where `swift test` can't write its build files. | Swift tasks fail their check whatever the work: the Swift benchmark row failed on both engines | S | Open: route a task's Swift check through the checks user as chats do (touches the checks user, needs a security review) |
| 5 | **Steering mid-turn.** You can stop a task or send it back, but not type into a worker while it runs; Claude Code takes a message at any point. | A worker heading the wrong way runs to the end of its turn | M | Open |
| 6 | **Plan mode.** No step where the worker proposes a plan for you to approve before editing. The brief plays that part, written by the orchestrator. | Large changes start without your sign-off on the approach | M | Open |
| 7 | **Rewind to a point in a turn.** Undo works per landing, not per edit. | Partial undo needs git by hand | M | Open |
| 8 | **Language servers (LSP)** for go-to-definition and live errors in the worker. | Slower navigation in big codebases | M | Open; depends on SDK support |
| 9 | **IDE integration** (diffs in your editor, selection as context). | Review happens in Hecate's result page instead | L | Not planned; the result page covers review |
| 10 | **Local model quality and speed.** Round 2, on small Python samples through Hecate: Local passed 14 of 15 runs (Claude 14 of 15), three harder tasks included; its one failure is recorded as `fetch failed`, inferred to be a network or hub error. It took 1.7 to 20 times as long uncontended, and up to about 60 times with the model server shared. | Local fits well-specified work that can wait | — | Measured: [benchmarks/local-vs-claude.md](benchmarks/local-vs-claude.md) |
| 11 | **Swift checks have no stand-in in tests.** The landing suite's Swift-hold tests read whether the checks user is installed on the Mac running them, so 8 of them fail on a Mac where it's set up and its profile matches. | `npm test` goes red locally once setup is rerun (CI has no checks user) | S | Closed tonight: under the test preload the Mac's own install counts as not installed |
| 12 | **No retry after a network error.** A worker session that ends with `fetch failed` ends the task as failed, though nothing was wrong with the work. Both cases came seconds after a task was picked up again following an answer, in the same second as the runner's other calls to the hub failing: likely a kept-alive connection to the hub reused after it closed (inferred, not proven). | Two Local runs failed this way, one after its own tests passed | S | Open |

## Closed tonight

- **Swift checks**: a check could not enter its own folder by its full path (`swiftc: unable to set working directory`). Fixed in `checksProfile()`.
- **Local model**: Local as a model choice, with its own short prompt, six tools, a turn cap, a reachability check before start and $0 in Costs; effort left out (llama.cpp refused it), compaction inside the 64K window, replies capped at 8,192 tokens.
- **Tests off the Mac's checks user**: the landing suite no longer depends on whether this Mac's checks user is set up.
- **Send-backs say where**: a changed test file's send-back names the first differing line, or a dropped final newline.
