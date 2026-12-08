# Design

The app's look comes from Juice (see the design rule in the top-level README).

| File | What |
|---|---|
| `a.html`, `hecate-a.jpg` | Direction A, "Night console" |
| `b.html`, `hecate-b.jpg` | Direction B, "Plain iOS": the owner's pick (6 Dec 2026) |
| `c.html`, `hecate-c.jpg` | Direction C, "Light with ink" |
| `juice/b1.html`, `hecate-b1.jpg` | B taken further with the owner's note (polished, Apple-like, minimal, tasteful colour): tinted state pills, coloured activity dots, usage by model and session. The one built |
| `juice/b2.html`, `hecate-b2.jpg` | The same round, plainer: coloured state words, a two-column summary on the project page |
| `juice/b1-mac.html`, `hecate-b1-mac.png` | B1 laid out for the Mac: a sidebar, Board as a list beside the picked project's page, Inbox as a centred column. The Mac app is built from it |
| `juice/b1-mac-talk.html`, `hecate-b1-mac-talk.png` | The conversation pane for B1 Mac: the picked project's transcript (your messages, the agent's replies and steps, questions and approvals inline) with a message box and Stop or Retry. Built 1:1 |
| `built-mac-talk.png`, `built-mac-talk-done.png` | The conversation pane as built, on stand-in data: an agent waiting on an approval with a message typed mid-task, and a finished task |
| `juice/orch-a.html`, `orch-b.html`, `orch-c.html` and `hecate-orch-a.png`, `-b`, `-c` | Three directions for the redesign around one orchestrator chat, with a sidebar, transcript and input closer to Claude Code's (6 Dec 2026), on stand-in data. The owner picked A; the Mac's sidebar, orchestrator, conversation and message box are built from it 1:1 (`LookA.swift`, its differences listed at the top) |
| `hecate-icon-512.png` | The app icon: an engraved plate (a key under a crescent) in the same family as the owner's other app icons |
| `built-mac-orch-a.png` | The orchestrator screen as built from look A, on made-up data (the drawing's own projects, request and steps), to set beside `hecate-orch-a.png` |
| `built-mac-pictures.png` | A question with a picture for each answer (made-up palettes), as built on the Mac; a click on a picture answers with it |
| `built-mac-board.png`, `built-mac-inbox.png`, `built-mac-costs.png` | The Mac app as built from B1 Mac, on stand-in data |
| `built-iphone-*.png` | The iPhone app as built from B1, on the stand-in model |

Built from B1 (iPhone) and B1 Mac on SharedUI's tokens, with these deliberate differences: B1's blue selection is the `.hecate` violet accent, the primary button is SharedUI's (violet) rather than white, the greys are the system's, and the iPhone tab bar is the system one. Juice drew no Mac Costs, so the Mac's Costs is the iPhone B1 Costs in the same sidebar shell. Everything specific to B1 sits in `app/UI/Sources/HecateUI/Look.swift`, so building another direction means changing that file and the screens' bodies.

## Juice generations

The `juice/` HTML files and `a.html`, `b.html`, `c.html` come from Juice generations. Which generation each file came from, and how it matched (identical or edited), is in [`juice/MANIFEST.md`](juice/MANIFEST.md). Files: `a.html`, `b.html`, `c.html`, and everything in `juice/*.html`.
