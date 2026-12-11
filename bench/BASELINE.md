# Frontend performance baseline

Measured before any performance fix, on main at 3a53917. Nothing in the app or the hub was changed to take these numbers.

## How to rerun

```sh
bench/run [throwaway folder] [port]    # defaults: $TMPDIR/hecate-bench, 8815 (8803, the real hub's port, is refused)
```

It uses Node and SwiftPM only; nothing is installed and nothing outside the folder is written:

1. `bench/hub-bench.ts` makes `<folder>/home` (HOME and HECATE_HOME for the hub it starts, `config.json` with the port), writes 300 made-up Claude Code chats there, starts `src/hub/main.ts` from this checkout on 127.0.0.1, seeds it through the hub's own API (as the app and a stand-in runner), times the endpoints, plays the runner for two stream scenarios, and writes the responses to `<folder>/fixtures/`.
2. While that hub is still up, `--then` runs the Swift perf tests in release (`app/UI/Tests/HecateUITests/PerfTests.swift`), which read the fixtures and call the hub with `HubClient`.
3. The hub is stopped by its PID and the port is checked free. Results: `<folder>/results.md` (hub side) and `<folder>/swift.md` (app side).

The Swift perf tests do nothing unless `HECATE_PERF_FIXTURES` is set, so `app/scripts/check` stays as fast as before. To run only the app side on fixtures you already have: `HECATE_PERF_FIXTURES=<folder>/fixtures swift test --package-path app/UI -c release -Xswiftc -enable-testing --filter perfBaseline`.

## Dataset

| What | Size |
|---|---|
| Projects | 20 (Kiln, Atlas, Orchard, Demo, Abacus, Anvil, Lantern, Quill, Harbor, then "Kiln 2" …) |
| Claude Code chats | 300 (60 in Kiln, the list shows 50); one Kiln chat of 400 messages |
| Kiln's conversation | 660 events over 6 tasks (the app shows the latest 300: 193 transcript rows, 91 of them agent text) |
| Other projects | 2 finished tasks each (~40 events), 8 projects with a task waiting on an open question |
| Result page | one Kiln task: 3000 diff lines in 200 files (231 KB response) |
| Inbox | 150 answered, 8 open |
| Schedules | 12 |
| Orchestrator chat | 60 messages |
| Costs | 200 rows |

Machine for the numbers below: an Apple silicon Mac, macOS 27, Node 26.10, Swift tests in release. Absolute times move with the machine; the ratios and counts are the point.

## Hub side (20 runs each, sequential, warm)

| Endpoint | p50 ms | p95 ms | KB |
|---|---:|---:|---:|
| board | 5.43 | 6.34 | 16.2 |
| inbox open | 0.29 | 0.35 | 5.0 |
| inbox answered | 0.80 | 0.93 | 66.9 |
| orchestrator chat | 0.36 | 0.53 | 15.2 |
| schedules | 0.38 | 0.52 | 5.7 |
| updates | 0.23 | 0.26 | 0.0 |
| graph | 1.08 | 1.48 | 9.1 |
| models | 0.22 | 0.27 | 0.1 |
| setup | 0.27 | 0.31 | 9.3 |
| costs | 5.21 | 6.36 | 3.7 |
| workspace | 48.80 | 51.85 | 18.1 |
| Kiln events latest 300 | 0.94 | 1.15 | 110.0 |
| Kiln events (all, BoardView) | 1.17 | 1.43 | 174.7 |
| Kiln Claude Code chats | 10.31 | 12.05 | 16.4 |
| one chat (400 messages) | 10.66 | 11.23 | 44.3 |
| result (3000-line diff) | 0.87 | 1.32 | 231.0 |
| ships | 0.27 | 0.41 | 0.0 |

| Screen (as the app fetches it) | requests | p50 ms | p95 ms | KB |
|---|---:|---:|---:|---:|
| launch / every refresh (HubStore.refresh) | 6 | 6.94 | 8.13 | 109.0 |
| open a project conversation | 1 | 0.93 | 1.21 | 110.0 |
| open a result page | 2 | 1.01 | 1.15 | 231.0 |

### What the stream makes the app do (10 s each)

The app runs a full `HubStore.refresh()` (6 requests) for every `data:` line on `/v1/stream`, one after another, and an open project conversation reads its latest 300 events again whenever `board.seq` moves. The hub sends a line after every non-GET request.

| Scenario | notifications | refreshes | conversation re-reads | app requests/s | app KB/s | board changed | board changed ignoring `at`/`lastSeen` |
|---|---:|---:|---:|---:|---:|---:|---:|
| idle runner (claims work and ships every 1 s, beats every 10 s) | 21 | 21 | 0 | 12.5 | 228 | 21 | 0 |
| an agent working in Atlas (4 events/s) while Kiln's conversation is open | 59 | 59 | 39 | 39.3 | 1071 | 59 | 39 |

## App side (release, 10 runs, median)

| Measure | median ms |
|---|---:|
| decode board | 23.01 |
| decode inbox answered (150 items; the app keeps 20) | 75.17 |
| decode inbox open | 2.03 |
| decode orchestrator chat | 15.02 |
| decode schedules | 9.07 |
| **decode, one whole refresh** | **124.29** |
| decode Kiln events (300) | 77.88 |
| decode result (3000-line diff) | 1.42 |
| what-if: Kiln events with one kept date formatter | 20.20 |
| what-if: inbox answered with one kept date formatter | 18.21 |
| what-if: board with one kept date formatter | 5.61 |
| board differs from the board 1 s later | always (1) |
| … equal once `at` and `runner.lastSeen` are ignored | yes (1) |
| Transcript.items (300 events) | 0.32 |
| Transcript.styled, every agent row (91) | 3.88 |
| DiffParser.parse (3000 lines, 200 files) | 3.67 |
| **result page first layout, 200 files / 3000 lines** | **1189.76** |
| result page first layout, first 5 files only | 33.48 |
| **result page: open and close one line's comment box (2 updates)** | **694.22** |
| **result page: add one draft comment (1 update)** | **313.57** |
| conversation first layout (300 events, LazyVStack stand-in) | 11.70 |
| conversation: one refresh that re-runs its body | 2.72 |

| Screen load, end to end over HTTP (HubClient, decode included) | median ms |
|---|---:|
| launch: one HubStore.refresh (6 requests) | 114.6 |
| board alone | 29.5 |
| inbox answered alone | 77.8 |
| open a conversation (latest 300 events) | 80.3 |
| open a result page (result + ships; layout not included) | 3.5 |

## What these numbers do not cover

- Body-evaluation counts inside the app's own private views (`TranscriptRow`, `DiffLineView`) can't be read without instrumenting them; the conversation is measured with a stand-in built from the same LookA rows and the same `Transcript` calls, and the diff's update cost is measured on the real `TaskResultPage` in an offscreen `NSHostingView`.
- Scrolling frame times: the layouts are timed headless, not frame by frame on screen. No simulator or Instruments run was made.
- Process start to first frame of the real app, and the iPhone (the iPhone shares the decode and the stream refreshes; its rows are drawn by PhoneChatsA).
- The phone's network: every byte above crosses the network there, so the KB columns matter more on the phone than the localhost times suggest.

## Hotspots, by what he feels, and the proposed fixes (none changes what is drawn)

1. **The result page lays out the whole diff at once.** 1.19 s to open with 3000 lines (33 ms with 5 files), then about 350 ms for every comment box opened or closed and 314 ms per draft added: the diff sits in a plain VStack inside the page's ScrollView, `ViewThatFits` builds each file's rows twice, and every `DiffLineView` reads `model.composing`, `model.drafts` and `model.sentComments` (a filter each), so any change re-runs all 3000 lines. Fix: a LazyVStack for the diff's files and lines when the page scrolls (keep the VStack for `scrolls: false`, the image renders); index drafts and sent comments by `LineKey` once in `ResultModel` and hand each line plain values (its drafts, its sent comments, whether it is composing) so only the touched line changes; decide fits-or-scrolls once per file from its longest line instead of `ViewThatFits`. Expected: open about 40-60 ms, a comment action under 10 ms. Files: `ResultA.swift` (diff section), `ResultCommentsA.swift` (`DiffFileCard`, `DiffLineView`), `Results.swift` (`ResultModel`).
2. **An idle runner makes the app refresh twice a second.** The runner's 1 s polls (`POST /v1/tasks/claim`, `POST /v1/ships/claim`) and its heartbeat are POSTs, and the hub notifies the stream after every non-GET request, so with nothing happening the app makes 12.5 requests/s, moves 228 KB/s and spends about 124 ms decoding per refresh (about a quarter of a core, all the time). Fix: the hub notifies only when something changed (the event seq moved, or a handler says so; a claim that found nothing and a heartbeat that doesn't flip the runner online or offline stay quiet). Expected: idle traffic to about zero. Files: `src/hub/server.ts` (notify), `src/hub/ship.ts` and the claim route if they need to say "changed".
3. **The board is never equal to the last one, so every refresh re-renders every view that reads it.** `Board.at` (the hub's clock) and `runner.lastSeen` differ on each read; ignoring them, 0 of 21 idle refreshes changed anything. Fix: in `HubStore.refresh()` assign the board only when it differs apart from those two (neither is drawn anywhere), and coalesce stream lines so a burst runs one trailing refresh rather than one per line. Relative times ("2 min ago") that now tick only because of these re-renders need their own minute tick (a TimelineView) so they look the same. Files: `HubStore.swift` (and `HubClient.swift` for the stream coalescing).
4. **Dates are decoded with a new formatter each.** `HubJSON.parse` makes one or two `ISO8601DateFormatter`s per date: decoding one refresh takes 124 ms and the time to the first screen's data is 115 ms end to end, of which the hub is 7 ms. With one kept formatter the same decodes are 3.7-4.1x faster (events 78 to 20 ms, answered inbox 75 to 18, board 23 to 5.6). The app also fetches all 150 answered items to keep 20. Fix: parse with a kept formatter or `Date.ISO8601FormatStyle` (Sendable); ask the hub for 20 answered items (a `limit` on `GET /v1/inbox`). Expected: first-screen data about 35 ms, refresh decode about 30 ms. Files: `Models.swift` (`HubJSON`), `HubClient.swift` + `HubStore.swift` (limit), `src/hub/server.ts` (inbox limit).
5. **An open conversation re-reads its 300 events whenever any project has an event.** Its `.task` is keyed on the board's global `seq`, so an agent busy in another project makes the open Kiln conversation fetch and decode 110 KB (78 ms) about 4 times a second (39 reads in 10 s, with the refreshes about 1 MB/s), and each refresh re-runs its body (`Transcript.items` plus markdown for every agent row, 2.7 ms). Fix: fetch only what is new (`?after=<last seq>`, which the hub already serves) and append, or key the reload on that project's own last seq; keep the transcript items and their styled text in state, rebuilt only when the events change. Files: `ConversationPane.swift`, `PhoneChatsA.swift` (`PhoneProjectChat`), `Transcript.swift`; optionally a per-project `lastSeq` in `src/hub/board.ts`.

Smaller: `GET /v1/workspace` takes 49 ms and the chat endpoints about 10 ms each, which go through the Agent SDK's session listing over 300 transcripts (not profiled further); they are read only when those screens open.

## After fix 5 (open conversation keeps its events)

`ConversationPane` and `PhoneProjectChat` hold a `ConversationFeed` (Transcript.swift): the first read is the latest 300, later ones ask `?after=<last seq>` and append (cap 300; a different project or a board seq that went backwards reads the latest 300 again). Items and styled text are kept, rebuilt only when events arrive. `BENCH_CONVO=latest` replays the old behaviour in the stream scenario.

| Agent busy in another project, 10 s | before | after |
|---|---:|---:|
| conversation requests | 39 | 39 (each `[]`) |
| conversation reads that brought events | 39 (all 300 again) | 0 |
| conversation bytes | 4,393,974 | 78 |
| conversation decode | 39 x 78 ms | none |
| app KB/s | 1071 | 643 |
| body per refresh (items + styling) | 2.72 ms | 0.28 ms |
| Transcript.items + styled per refresh | 4.2 ms | 0.00 ms |

## After the speed pass (all five fixes, main at 25da21a)

Same dataset, machine and command (`bench/run`, port 8816). Before is the baseline above.

| Measure | before | after |
|---|---:|---:|
| idle runner: app requests/s | 12.5 | 0 |
| idle runner: app KB/s | 228 | 0 |
| idle runner: refreshes in 10 s | 21 | 0 |
| decode, one whole refresh | 124.29 ms | 1.64 ms |
| decode Kiln events (300) | 77.88 ms | 2.59 ms |
| launch: one HubStore.refresh over HTTP | 114.6 ms | 10.0 ms |
| open a conversation (latest 300 events) over HTTP | 80.3 ms | 4.4 ms |
| result page first layout, 200 files / 3000 lines | 1189.76 ms | 90.59 ms |
| result page: open and close a comment box | 694.22 ms | 7.39 ms |
| result page: add a draft comment | 313.57 ms | 5.28 ms |
| agent busy in another project: conversation bytes in 10 s | 4,393,974 | 78 |
| conversation: one refresh that re-runs its body | 2.72 ms | 0.26 ms |

Still as before: with an agent busy in another project the board does change, so the app refreshes once per event (39 in 10 s, 425 KB/s, down from 1071); each conversation read in that case is an empty `?after` (a per-project `lastSeq` on the board would drop those).

New since the baseline, from the Ship gate, not the speed pass: `GET /v1/tasks/:id/ships` reads the project's `.git` settings and hooks to show the Ship warning, 14 ms at p50 (0.27 before), synchronously on the hub, every 2 s while a result page is open. Caching that read was tried and dropped: he could then confirm a list that no longer matches and get a 409. The fix left for later is reading `.git` off the hub's thread.

## Time to first text (live replies)

`node --import ./test/preload.ts bench/ttft-bench.ts --runs 10` (before: `--src` a checkout of a6ee2a5, same stand-in). A real hub and runner in one process on throwaway folders; the stand-in streams like a real model, 400 ms to the first token then 60 tokens a second, a 304-token reply (`STUB:long`). Timed from the hub taking the task to what a client can show; it includes the runner's claim poll (200 ms here) and the SDK's start. No real-model turn was measured: that needs his key, which lives under `~/.hecate`, off limits to this work.

| From the task to | before p50 / p95 ms | after p50 / p95 ms |
|---|---:|---:|
| first text, old client (stored `assistant_text`) | 6029 / 6075 | 6048 / 6081 |
| first text, live client (`?live=`) | n/a | 1097 / 1133 |
| whole reply, live client (last frame) | n/a | 6043 / 6076 |

The first text now shows about 4.9 s sooner on this reply; an old client is unchanged (within noise). The live text finishes about when the stored row lands, which then takes its place.
