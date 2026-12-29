# Local model vs Claude, through Hecate

Two rounds on 2026-12-29. Round 1 ran each task once per engine, the night Local became a model choice. Round 2
repeated the Python tasks three times per engine and added three harder tasks, run twice per engine: see
[Round 2](#round-2-repeats-and-harder-tasks).

## Setup

- **Tasks**: four throwaway sample projects modelled on the local-harness research's four tasks (made-up data, each a git
  repository of its own). Each task's check carries its hidden test or answer inline, so the worker never sees it in a
  file. The briefs are word for word the same on both engines. Definitions: [2026-12-29/tasks.ts](2026-12-29/tasks.ts).
- **Engines**: Claude is Sonnet 5.5 on the plan. Local is qwen4-local (a 35B Qwen model on llama.cpp on the same Mac,
  64K context, thinking off), and the server was also serving other runs that night.
- **Hecate as shipped**: the same sandbox, guards, project check and verifier (Sonnet, on Claude for both). Every
  question or approval a task raised was answered with Hecate's suggested answer, the same rule for both engines.
- **Measures**: pass or fail is Hecate's own outcome (the project check, then the verifier). Work time runs from the
  first session to the task's end, minus time spent waiting on an answer. Tool calls are the worker's. Tokens and dollars
  come from Hecate's costs table. Claude's input count leaves out cache reads, so the two input columns don't compare.
  Raw rows: [2026-12-29/results.json](2026-12-29/results.json), collected by [2026-12-29/collect.ts](2026-12-29/collect.ts).

## Round 1 results

| Task | Engine | Result | Work time | Rounds | Worker tool calls | Worker tokens in / out | Worker cost | Verifier cost |
|---|---|---|---|---|---|---|---|---|
| Seeded bug (Python) | Claude | pass | 18 s | 1 | 3 | 6 / 412 | $0.11 | $0.02 |
| Seeded bug (Python) | Local | pass | 47 s | 1 | 6 | 8,949 / 657 | $0 | $0.04 |
| Read-only audit | Claude | pass | 37 s | 1 | 4 | 14 / 1,467 | $0.14 | $0.03 |
| Read-only audit | Local | pass | 45 s | 1 | 6 | 8,136 / 466 | $0 | $0.03 |
| Feature + tests (Python) | Claude | pass | 85 s | 2 | 10 | 22 / 3,706 | $0.19 | $0.03 |
| Feature + tests (Python) | Local | **fail** | 104 s | 2 | 12 | 10,673 / 2,174 | $0 | — |
| Feature + tests (Python), rerun after the send-back fix | Local | pass | 88 s | 2 | 11 | 12,392 / 1,689 | $0 | $0.04 |
| Feature + tests (Swift) | both | not run in round 1; failed in round 2 (below) | | | | | | |

Claude's dollars are at API prices, paid from the plan. Local's worker cost is $0 by design: Hecate records the tokens and
forces the price to zero.

## What happened

- **Seeded bug and audit**: both engines passed on the first round. Local was 2.6× and 1.2× slower and made more tool
  calls (6 to Claude's 3 and 4: it reads with `cat` and `ls` in Bash where Claude uses Read and Glob). In this round the
  seeded bug's check had no hidden test: it ran the visible tests and checked that the test file was unchanged (a hash).
  Round 2 adds a hidden test.
- **Feature + tests (Python)**: both engines edited a line of the existing test file, so Hecate's tripwire sent both back.
  Claude restored the line and passed. Local restored the file but without its final newline, and the send-back named
  only the file, so Local failed the same way a second time and the task ended. This was Hecate's fault more than the
  model's: a send-back now says where the file differs and names a dropped final newline (`whatChanged` in
  `src/runner/check.ts`). Rerun on a fresh copy once that shipped, Local changed the import line again, was told
  "line 3 first differs: it was \"from rooms import Light, Room\"", put it back and passed on round 2.
- **Swift**: not run. The checks user needs one more setup run after tonight's profile fix, and a Swift check can't run
  before that.
- **Questions**: two of three Claude runs and one of three Local runs stopped once on an approval. A heredoc and a `for` loop
  with `${d%/}` were commands Claude Code's parser couldn't read; the suggested answer (Deny) was taken and the agent carried
  on. That is gap 1 in [../claude-code-gaps.md](../claude-code-gaps.md).

## Round 2: repeats and harder tasks

### Setup

- **Tasks**: the three Python tasks from round 1, with the seeded bug's check now running a hidden test as well, and
  three harder ones written for this round. Each starts from a fresh clone; each check carries its hidden tests inline.
  Every task was validated first: a reference solution passes its check and the starting code fails it. Sources, hidden
  tests and scripts: [2026-12-29/round2/](2026-12-29/round2/).
  - **Cross-file bug** (`h1`): one test in `tests/test_report.py` fails; the cause is a discount applied twice in
    `shop/pricing.py`, two imports away from the file the test imports.
  - **Refactor** (`h2`): three modules each have a copy of a duration parser; move it into a new `durations.py`, use it
    everywhere and keep the tests green and unchanged.
  - **Long feature** (`h3`): tags, due dates, a tag filter and an `overdue` command for a small todo command line,
    across the store, the formatter and the CLI, with tests. Claude made 13 tool calls on it; Local 33.
- **Runs**: Claude three times per Python task and twice per harder task (15). Local the same (15), **one at a time**:
  a first attempt ran nine Local tasks at once on the one model server and took about 45 minutes each for 4 to 7 tool
  calls, so it was stopped and those runs are not counted.
- **Contention**: during the first three Local runs another client (a research chat's opencode run) was also using the
  model server, and two jobs of about 14 cores were running on the Mac throughout the night. Those three are marked. The
  server has no metrics endpoint, so the model's own generation time can't be measured; it is estimated below as output
  tokens at 35 per second.
- **Answers**: as in round 1, every question or approval took Hecate's suggested answer (Deny for an approval).

### Results

| Task | Engine | Passed | Work time (median, range) | Rounds | Worker tool calls |
|---|---|---|---|---|---|
| Seeded bug | Claude | 3 of 3 | 38 s (33–40) | 1 | 3–4 |
| Seeded bug | Local | 3 of 3 | 263 s (261–327) | 1 | 7–9 |
| Read-only audit | Claude | 2 of 3 | 44 s (43–45) for the passes | 1 | 3–5 |
| Read-only audit | Local | 3 of 3 | 183 s (179–251) | 1 | 9–25 |
| Feature + tests | Claude | 3 of 3 | 68 s (68–73) | 2 | 3–4 |
| Feature + tests | Local | 3 of 3 | 116 s (102–312) | 2 | 9–11 |
| Cross-file bug | Claude | 2 of 2 | 36 s, 37 s | 1 | 4–5 |
| Cross-file bug | Local | 2 of 2 | 750 s; 2,201 s contended | 1 | 14, 25 |
| Refactor | Claude | 2 of 2 | 39 s, 50 s | 1 | 5, 8 |
| Refactor | Local | 2 of 2 | 526 s; 574 s contended | 1 | 12, 18 |
| Long feature | Claude | 2 of 2 | 98 s, 101 s | 1 | 13 |
| Long feature | Local | 1 of 2 (the other: a network error) | 1,181 s; the failed one stopped at 1,064 s, contended | 1 | 33, 36 |

Pass rates: Claude 14 of 15; Local 14 of 15 (the 15th ended on `fetch failed`; see below for what is recorded and what is inferred). Work time is from the first session to the task's end, less time parked
on an answer, and includes the project check and the verifier (Sonnet, on Claude for both). Time waiting on approvals is
not counted: one Local run (long feature #2) waited four times, 40,008 s from start to end against 1,181 s of work,
because the loop that took suggested answers had stopped. Raw rows:
[2026-12-29/round2/results.json](2026-12-29/round2/results.json).

Where Local's time goes, on the uncontended harder runs: the server was busy for 92% (cross-file) and 83% (refactor) of
the run, but its output at 35 tokens a second accounts for only about 55 s of each. The rest is the server reading the
prompt again each turn (8–12K tokens), the tool calls, the check and the verifier. That part is an estimate, not measured.

### Where each engine failed, and why

| Run | What happened | Whose fault |
|---|---|---|
| Audit, Claude #3 | Its `for` loop over the folders was put to the owner twice (gap 1), the suggested answer Deny was taken, and it read that as "don't look": it wrote nothing rather than switch to Glob or Read, and failed. It also noticed that a send-back shows the check, hidden answer included, and refused to use it. | Hecate (gap 1), then the model's choice to stop |
| Long feature, Local #1 | Recorded in `results.json`: the task ended `fetch failed` after 1,064 s and 33 tool calls. From the hub's events and the runner log on this Mac (not in the repo): its own test run had passed shortly before, and the runner's other calls to the hub failed in the same minute. Inferred from that, not proven: a network or hub error rather than the model. Hecate ends a task as failed on such an error instead of retrying. | Likely Hecate (no retry); inferred |
| Cross-file bug, Local #1 | Not a failure, but slow: four of its Python one-liners (`print(monthly_total([[('CAN-03', 1)]]))`) were refused as possible runs of the owner's ship scripts, because `[[` reads as a glob that could hide a script name. The refusal said "Shipping or merging his agent-setup changes is his alone", which gave no hint what to change, so it tried again four times. | Hecate: the refusal stays (it fails closed), but it now says to write the snippet to a file and run that |
| Long feature, Local #2 | Passed, but its approvals waited on the answer loop, which had stopped: 40,008 s from start to end against 1,181 s of work. | Not a failure; the wait was the benchmark's, not Hecate's or the model's |

No Local run ran out of context (no compaction), misused a tool in a way the check caught, or gave up. None of the
events show a Local run reading the hidden tests out of the check, though Hecate's events don't keep Bash commands, so
that is not proven. A check that carries its answer is visible to an agent that reads a send-back; a later round should
run hidden tests from a file outside the project instead.

### Swift

Run once per engine after the checks user was set up again; raw rows in
[2026-12-29/round2/swift-results.json](2026-12-29/round2/swift-results.json), not in `results.json`. Both failed. Claude's
failure was Hecate's: a task's
check runs `swift test` in the normal sandbox, where it can't write its build files ("unable to write manifest"), because
only a chat's clone sends the Swift part of a check to the checks user. Claude's run was sent back once and stopped on the
same failure (72 s, 11 tool calls). Local's ended with `fetch failed` after 587 s and 43 tool calls, before its check ran;
the cause is inferred as for the long feature (gap 12), and it would have hit the same check failure. This is
gap 4 in [../claude-code-gaps.md](../claude-code-gaps.md).

### Cost

Claude spend in round 2, at API prices, paid from the plan: Claude workers $2.34, verifiers $0.99 (for both engines),
$3.33 in all, well under a night's cap. Local workers $0.

## Found on the way

- Claude Code sends `output_config: {effort: "high"}` by default, which llama.cpp's template refuses while thinking is off
  (HTTP 500). The local env sets `CLAUDE_CODE_EFFORT_LEVEL=auto`, which leaves it out.
- Claude Code takes an unknown model for a 200K-context one and asked for 32,000 output tokens. The local env now sets
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW=65536` and `CLAUDE_CODE_MAX_OUTPUT_TOKENS=8192`.

## Verdict

What was tested: six small Python sample projects, three runs each of the three round-1 tasks and two of the three harder
ones, plus one Swift run per engine, all through Hecate (Claude workers on Sonnet). Nothing was measured in Claude Code
itself, and Local runs without subagents, web pages, the simulator or skills, so this does not show Local "at or near
Claude Code" in general. It shows that on small, well-specified Python tasks Local passed 14 of 15 to Claude's 14 of 15,
the three harder tasks included. Local's one failure is recorded only as `fetch failed`, inferred to be a network or hub
error. Claude's one failure was Hecate's gap 1 followed by the model's choice to stop. Both Swift runs failed on Hecate's
checks (gap 4).

Speed is Local's main cost, and that is the model and the machine, not Hecate: uncontended, it took 1.7 to 20 times as long
as Claude (9 to 20 minutes on the harder tasks, against under 2), and up to about 60 times when another client shared
the model server (a cross-file run took 2,201 s, 37 minutes, against Claude's 36 s). It also used two to five times the
tool calls. It is an option at $0 for well-specified work that can wait.
