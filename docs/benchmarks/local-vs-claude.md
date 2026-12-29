# Local model vs Claude, through Hecate

Run on 2026-12-29, the night Local became a model choice. Each task ran once per engine, so these are single runs, not
averages: one Local or Claude run can go better or worse by chance.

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

## Results

| Task | Engine | Result | Work time | Rounds | Worker tool calls | Worker tokens in / out | Worker cost | Verifier cost |
|---|---|---|---|---|---|---|---|---|
| Seeded bug (Python) | Claude | pass | 18 s | 1 | 3 | 6 / 412 | $0.11 | $0.02 |
| Seeded bug (Python) | Local | pass | 47 s | 1 | 6 | 8,949 / 657 | $0 | $0.04 |
| Read-only audit | Claude | pass | 37 s | 1 | 4 | 14 / 1,467 | $0.14 | $0.03 |
| Read-only audit | Local | pass | 45 s | 1 | 6 | 8,136 / 466 | $0 | $0.03 |
| Feature + tests (Python) | Claude | pass | 85 s | 2 | 10 | 22 / 3,706 | $0.19 | $0.03 |
| Feature + tests (Python) | Local | **fail** | 104 s | 2 | 12 | 10,673 / 2,174 | $0 | — |
| Feature + tests (Python), rerun after the send-back fix | Local | pass | 88 s | 2 | 11 | 12,392 / 1,689 | $0 | $0.04 |
| Feature + tests (Swift) | both | not run | | | | | | |

Claude's dollars are at API prices, paid from the plan. Local's worker cost is $0 by design: Hecate records the tokens and
forces the price to zero.

## What happened

- **Seeded bug and audit**: both engines passed on the first round. Local was 2.6× and 1.2× slower and made twice the
  tool calls (it reads with `cat` and `ls` in Bash where Claude uses Read and Glob).
- **Feature + tests (Python)**: both engines edited a line of the existing test file, so Hecate's tripwire sent both back.
  Claude restored the line and passed. Local restored the file but without its final newline, and the send-back named
  only the file, so Local failed the same way a second time and the task ended. This was Hecate's fault more than the
  model's: a send-back now says where the file differs and names a dropped final newline (`whatChanged` in
  `src/runner/check.ts`). Rerun on a fresh copy once that shipped, Local changed the import line again, was told
  "line 3 first differs: it was \"from rooms import Light, Room\"", put it back and passed on round 2.
- **Swift**: not run. The checks user needs one more setup run after tonight's profile fix, and a Swift check can't run
  before that.
- **Questions**: two of three Claude runs and one of three Local runs stopped once on an approval. A heredoc and a `for` loop
  with `${d%/}` were commands Hecate's parser couldn't read; the suggested answer (Deny) was taken and the agent carried
  on. That is gap 1 in [../claude-code-gaps.md](../claude-code-gaps.md).

## Found on the way

- Claude Code sends `output_config: {effort: "high"}` by default, which llama.cpp's template refuses while thinking is off
  (HTTP 500). The local env sets `CLAUDE_CODE_EFFORT_LEVEL=auto`, which leaves it out.
- Claude Code takes an unknown model for a 200K-context one and asked for 32,000 output tokens. The local env now sets
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW=65536` and `CLAUDE_CODE_MAX_OUTPUT_TOKENS=8192`.

## Verdict

On small, well-specified Python tasks, Local passes like Claude (3 of 3 once the send-back fix shipped; 2 of 3
before), at $0 for the worker, 1.04 to 2.6 times slower. Larger tasks, Swift, and repeated runs to measure
variance are still to do.
