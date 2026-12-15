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

Built from B1 (iPhone) and B1 Mac on SharedUI's tokens, with these deliberate differences: B1's blue selection is the `.hecate` violet accent, the primary button is SharedUI's (violet) rather than white, the greys are the system's, and the iPhone's tab bar and navigation bars are the system's own (polish batch E, below). Juice drew no Mac Costs, so the Mac's Costs is the iPhone B1 Costs in the same sidebar shell. Everything specific to B1 sits in `app/UI/Sources/HecateUI/Look.swift`, so building another direction means changing that file and the screens' bodies.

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

## The conversation, look A (conversation-1.html, direction A): differences from the drawing

Built on SharedUI's roles and Motion tokens, with the states sheet and the motion spec. The Inbox page keeps its own cards. The window shell (batch D) is unchanged.

1. **Motion** uses SharedUI's tokens, not the spec's milliseconds: arrivals and a group of steps opening take `Motion.standard` (280 ms; the spec says 320 and 240), presses `Motion.press` (150; the spec says 140). A new row comes in 8 pt up with a fade, as the spec has it. Only one to three new rows animate. A conversation opening, or "Show earlier", does not. Under Reduce Motion it is a plain fade, and the waveform holds still.
2. **A folded group of steps says "done", "failed" or "running"**, not "passed": Hecate doesn't know that a step was a test that passed. Groups are folded by default on both platforms. The time beside the badge runs from the first step to the last, and shows only for a second or more.
3. **A message's time** uses the theme's small figures at 11 pt (the theme's floor) in the secondary grey, not the faint one, so it stays readable. A reply that is still being written has no time until it is stored. Its line keeps the time's room, so nothing moves or widens when the time appears.4. **The microphone stays beside Stop and Send while a task runs** (the states sheet drops it there): he talks to running tasks too. On the Mac it reads "Talk" (the drawing has "Mic"). On iPhone it is a round button. Dictation on the iPhone is new: it runs on the device, as on the Mac.
5. **The Mac's box stays below the transcript** rather than floating over it, so the follower's rules for the end of a conversation are unchanged. It has the drawing's shadow.
6. **Attach is the secondary grey**, not the faint one (a control has to be readable). It is still the small 28 pt button.
7. **The iPhone's model menu is in the box** as in the drawing. In a project's chat it sets the project's model for new tasks; the running task's model is in the menu's note.
8. **Workers' chats** (the Mac's chat pane and sheet, the iPhone's worker chat) get the bubbles, the times and Copy. Their tool calls are single slim rows, one per call. They are not folded into groups in this pass: their rows mix stored and live lines.
9. **The box's capsules are drawn circular**, not continuous: a continuous capsule's outline showed short flat marks at its ends.
10. **The suggested answer is the solid violet primary** (the accent fill, its text on-accent), one per decision, as in the Inbox and on the Board, where the drawing has a soft violet button. An approval's usual answer is that same primary; Allow and Deny are not green and red, and Deny is a plain button like any other.

## The iPhone shell (polish batch E): system chrome, look A's colours inside

The owner chose the system's chrome on the iPhone, with look A's colours in it. No new Juice round: the drawings' tab bar and headers are replaced by iOS's own.

1. **The tab bar is the system's**: a `TabView` of `Tab`s, so iOS 26 draws its floating glass bar. The tabs are the drawing's four, in its order (Orchestrator, Board, Chats, More), each with the Mac sidebar's SF Symbol for that place (`AppSymbol`; the orchestrator is `point.3.connected.trianglepath.dotted`, Chats `bubble.left.and.bubble.right`, More `ellipsis.circle`). Board's amber dot is the system's badge with the number of questions waiting, which VoiceOver reads with the tab. Picking the open tab again still takes it back to its first screen, the tab is still kept per scene, and links and notifications open the same tabs and screens.
2. **One header, the navigation bar**: every iPhone screen's title is in the system's inline navigation bar on look A's ground (the window colour, always visible), not drawn in the page under an empty bar. A chat's status symbol and its project's badge sit before the title, the subtitle under it; the project chat's ⋯ menu is the bar's own button. The drawings' right-hand facts (the month's usage, "All time $…", a Result's time and commit) are the bar's subtitle. "Use all suggestions" and New Schedule are bar buttons.
3. **The Result page's brief heads the page**, scrolling with it; the bar holds the project with its state's dot.
4. **The tab bar steps aside under a pushed chat, the Ship recipe, Connected tools and a Result page**, which have their own box or action bar at the bottom. Under the keyboard it is the system's: it stays where it is, under the keyboard.
5. **SF Symbols throughout the iPhone screens**, one meaning each and the Mac's: the More list's rows take the sidebar's symbols in its grey with the system's chevron, menus carry `chevron.down`, a fold `chevron.right`; no Feather icons and no "▾", "›", "→" or "+" drawn as text. The Feather drawings (`FeatherIcon.swift`) are no longer drawn anywhere; they stay in the app, unused.
6. **The phone renders made on the Mac show the old drawn headers**, not what the iPhone shows. The Inbox, Ideas, Schedules, More and Result pages keep their drawn header behind `PhoneChrome.drawsOwnHeader`, which is true only on the Mac, where the phone layout is drawn for the tests (`RenderInboxTests`, `RenderPhoneShellTests`, `RenderResultTests` and the like) and there is no navigation bar. On the iPhone those headers are never drawn; the bar holds the title. The iOS renders (`RenderPhoneIOSTests`, `RenderPhoneWholeTests`, made in the Simulator) show the real bar.

## Motion and charts (polish batch F)

No new Juice round: the motion follows SharedUI's Motion guidance, and the charts sit in look A's cards with its colours.

1. **One pulse**: only the orchestrator's live dot breathes (the sidebar's Orchestrator row, and on the iPhone its row in Chats and its chat's title), 1.6 s each way instead of 1.1. Every other live dot (projects, workers, chats, tasks, the reconnecting line) is steady; its colour and symbol already say it is live. No pulse under Reduce Motion.
2. **Arrivals and exits on Motion**: a new Board card or question, an Inbox item and a sidebar row come in with `.enters()` on `Motion.standard` and leave with a fade, shrinking to 96%, one to three at a time; the first load (until the board has come and the list has shown a row), a filter or a project switch come at once, and the iPhone Board's Inactive fold opens as one. A card that changes state eases across (its pill, edge and lines) and a status symbol swaps in place. In the sidebar the system's list draws the rows' motion (it ignores a row's transition); its selection colour is unchanged. Under Reduce Motion each is SharedUI's short fade.
3. **The Inbox's arrow keys scroll at once**: the marked item is centred without an animation, so a held key never lags.
4. **Small toggles and folds** (switches, the Archived and Inactive folds, the step output on a Result, hover fills) use `Motion.standard` or `Motion.press` instead of their own 120 to 160 ms curves, so a few take 280 ms where they took about 160.
5. **Costs on the Mac** is a full-width grid: This month and Who pays, then Spend by day (the hub's month, the UTC month the cap counts, by the device's local day, grouped from the hub's hours: the UTC month's first evening west of UTC counts in day 1, its last morning east of UTC in the last day, and a footnote under the chart says so when a day is partial; from a hub that sends no hours, by UTC day as before, the subtitle saying so; a bar a day in the accent, the axis naming days 1, 8, 15, 22 and 29, a three-step dollar scale) beside Spend by project (all time, a bar each biggest first, the amount at its end, past eight projects one "Other"), then the By project, By goal and By model cards in as many even columns as there are. The monthly cap is a meter (`Gauge` drawn in look A: grey, amber from 80%, red at the cap); past the cap it says so ("104.0% used", "$1.00 over the cap") where it said "100.0%" and "$0.00 left"; any spend against a $0 cap, which allows nothing, is red. The iPhone's Costs gets the Spend by day card under This month. Charts have no legend or x scale; each bar is read with its project or date and amount, and an empty chart says why. A hub too old to send the days leaves the day chart out.
