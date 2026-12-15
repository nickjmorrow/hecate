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
| `juice/orch-a.html`, `orch-b.html`, `orch-c.html` and `hecate-orch-a.png`, `-b`, `-c` | Three directions for the redesign around one orchestrator chat, with a sidebar, transcript and input closer to Claude Code's (6 Dec 2026), on stand-in data. The owner picked A; the Mac's sidebar, orchestrator, conversation and message box are built from it 1:1 (`LookA.swift`, its differences listed at the top) |
| `juice/chat-a.html`, `chat-b.html`, `chat-c.html` and `hecate-chat-a.jpg`, `-b`, `-c` | Three directions for the conversation message and the chat input, Mac and iPhone (13 Dec 2026), on stand-in data, briefed with `juice/chat-before-mac.jpg` and `chat-before-iphone.jpg` (the app as built that day). The owner picked A: the outlined bubble with its file chips, the reply's type and code block, the tool rows, the thinking line and the message box on both platforms are built from it (differences below) |
| `juice/window-a.html`, `window-b.html` | Two directions for the Mac window as system chrome (14 Dec 2026, polish batch D): a glass `NavigationSplitView` sidebar of list rows that collapses with ⌃⌘S, a toolbar with the page title, subtitle and one model control, Board cards as buttons, and Settings as a grouped form, in look A's colours on stand-in data. Each has a roomy and a compact density behind a switch at the top. B picked, with two-line project rows |
| `juice/conversation-1.html`, `-2`, `-3` and `juice/composer-before-*.jpg`, `conversation-before-*.jpg` | One Juice round for the whole conversation and message box (14 Dec 2026), on stand-in data: three directions (A floating capsule, B inset field in a toolbar, C card with a tool row) in each generation, with the box's states and a motion spec. A picked (generation 1, `conversation-1.html`); details in `juice/MANIFEST.md` |
| `proof/index.html` | One page to sign off the design pass: each screen's Juice design beside the built app. Rebuilt by `node design/proof/make.ts` (the built renders come from the Render*Tests; the iPhone Chats list and orchestrator chat from RenderPhoneIOSTests in an iOS Simulator) |
| `hecate-icon-512.png` | The app icon: an engraved plate (a key under a crescent) in the same family as the owner's other app icons |

Built from B1 (iPhone) and B1 Mac on SharedUI's tokens, with these deliberate differences: B1's blue selection is the `.hecate` violet accent, the primary button is SharedUI's (violet) rather than white, the greys are the system's, and the iPhone tab bar is the system one. Juice drew no Mac Costs, so the Mac's Costs is the iPhone B1 Costs in the same sidebar shell. Everything specific to B1 sits in `app/UI/Sources/HecateUI/Look.swift`, so building another direction means changing that file and the screens' bodies.

## Juice generations

The `juice/` HTML files and `a.html`, `b.html`, `c.html` come from Juice generations. Which generation each file came from, and how it matched (identical or edited), is in [`juice/MANIFEST.md`](juice/MANIFEST.md). Files: `a.html`, `b.html`, `c.html`, and everything in `juice/*.html`.

## The message and the message box (chat-a.html): differences from the drawing

Built on the theme's roles (`field`, `line`, `raised`, `accent`, `onAccent`, `faint`) and look A's existing extras; nothing new is defined in the app.

1. Colours the theme doesn't have yet are drawn with the nearest existing one until SharedUI carries them: the focused box's outline is the accent (the drawing's is a dimmer violet, `#534386`, with `#6855B0` inside); the code block and its outline are look A's task card (`#111312` and `#1E201F`; the drawing has `#141615` and `#222524`).
2. A code block's output is not green: a reply's fenced block doesn't say which lines are output. Its header shows the language only (the drawing also names the project).
3. Inline code has no outline (an attributed run can't draw one); it keeps its fill.
4. A reply being written has no accent caret after its last word.
5. Listening keeps the text field in view, since the words appear in it as he talks: the microphone becomes the drawing's ring, the box takes the focus outline and "Listening…" shows under it. The drawing swaps the field for a waveform and a Cancel pill.
6. Send is the dimmed circle whenever there is nothing to send, on iPhone too (the drawing's iPhone shows it lit over an empty field; its own "Empty" state dims it).
7. On iPhone, Stop is a round button the size of Send: alone while a task runs and nothing is typed, beside Send once he types (the drawing's iPhone shows Send only).
8. A picture attached on the Mac keeps its thumbnail in the chip.
9. The task list and the approval card in the drawing are not built in this pass: they are shared with the Inbox and keep look A's drawing.
