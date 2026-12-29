# Hecate and Claude Code: where they differ

Written 2026-12-28 from Hecate's source at the commit this file lands in, and from the benchmark in
[benchmarks/local-vs-claude.md](benchmarks/local-vs-claude.md). Claude Code's side comes from its documented features;
nothing here was measured in Claude Code itself. Sizes: S is under a day, M is a few days, L is a week or more.

Hecate runs every agent through the Claude Agent SDK, which is Claude Code's own engine. The tools, the context
compaction and the model calls are therefore the same. The differences are in what Hecate puts around a session: the
sandbox, the inbox, the brief, the independent check and the landing. Some of those are stricter than Claude Code on
purpose.

## Where Hecate does more

| What | Hecate | Claude Code |
|---|---|---|
| Independent check | The project's check runs sandboxed after every turn, then a separate read-only verifier gives the verdict, for up to three rounds | The agent judges its own work unless you ask for a review |
| Landing | A turn is frozen as a commit, checked on a fresh checkout and merged as one commit with Undo | Edits land in your folder as they are made |
| Spend | Hard caps per month, task, project and goal; plan first, then the API key | Usage shown; no per-task cap |
| Several agents at once | Up to five chats per project, each in its own clone, with an orchestrator | One session per terminal, worktrees by hand |
| Local model | A task or project can run on your own model ($0, no Claude token), never falling back to Claude silently | Possible with environment variables, with no guard against a silent fallback |

## Gaps, ranked

| # | Gap | What it costs you | Size | Status |
|---|---|---|---|---|
| 1 | **Shell commands the parser can't read go to the inbox.** A heredoc, `${var%…}` or a long pipeline in a worker's Bash call stops the task until you answer. Claude Code runs them in its sandbox. | Benchmark: 3 of 6 runs stopped once on a question about a harmless command (a heredoc, a `for` loop with `${d%/}`) | M | Open. The sandbox already confines every command, so most of these could run without asking; that changes a guard and needs its own security review. |
| 2 | **Web pages and the iPhone simulator.** Workers have no `WebFetch` (denied on purpose) and no browser or simulator tool. | A UI change can't be looked at by the worker | S | Built on the `web-sim` branch (`read_page`, `run_on_simulator`), reviewed twice, waiting for your yes to merge |
| 3 | **Your rules and skills in workers.** Built, off by default. | Workers don't know your conventions | S | One switch in Settings (yours) |
| 4 | **Swift and Xcode checks** need the checks user, set up once with sudo. | Swift projects can't be checked until it's set up | S | Profile fixes on main; one more Set up run from you |
| 5 | **Steering mid-turn.** You can stop a task or send it back, but not type into a worker while it runs; Claude Code takes a message at any point. | A worker heading the wrong way runs to the end of its turn | M | Open |
| 6 | **Plan mode.** No step where the worker proposes a plan for you to approve before editing. The brief plays that part, written by the orchestrator. | Large changes start without your sign-off on the approach | M | Open |
| 7 | **Rewind to a point in a turn.** Undo works per landing, not per edit. | Partial undo needs git by hand | M | Open |
| 8 | **Language servers (LSP)** for go-to-definition and live errors in the worker. | Slower navigation in big codebases | M | Open; depends on SDK support |
| 9 | **IDE integration** (diffs in your editor, selection as context). | Review happens in Hecate's result page instead | L | Not planned; the result page covers review |
| 10 | **Local model quality.** Local passed 3 of 3 small Python tasks once send-backs said where (2 of 3 before; Claude 3 of 3), 1.04 to 2.6 times slower. | Local fits small, well-specified tasks | — | A limit of the model; repeat runs and larger tasks still to measure |
| 11 | **Swift checks have no stand-in in tests.** The landing suite's Swift-hold tests read whether the checks user is installed on the Mac running them, so 8 of them fail on a Mac where it's set up and its profile matches. | `npm test` goes red locally once setup is rerun (CI has no checks user) | S | Closed tonight: under the test preload the Mac's own install counts as not installed |

## Closed tonight

- **Swift checks**: a check could not enter its own folder by its full path (`swiftc: unable to set working directory`). Fixed in `checksProfile()`.
- **Local model**: Local as a model choice, with its own short prompt, six tools, a turn cap, a reachability check before start and $0 in Costs; effort left out (llama.cpp refused it), compaction inside the 64K window, replies capped at 8,192 tokens.
- **Tests off the Mac's checks user**: the landing suite no longer depends on whether this Mac's checks user is set up.
- **Send-backs say where**: a changed test file's send-back names the first differing line, or a dropped final newline.
