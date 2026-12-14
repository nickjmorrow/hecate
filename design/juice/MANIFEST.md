# Juice manifest

Which Juice generation each design file in `design/` came from. Checked by downloading each generation's `design.html` and comparing it with the repo file.

- **identical**: the sha256 of the repo file equals the generation's HTML.
- **edited**: the repo file differs from the generation only in names. Project names in the generation were replaced with made-up ones. The method was the smallest `diff` line count against each candidate, then a check after applying the renames.
- **no match**: no generation is close enough. The file may have been hand-made or edited. No file in this set has this result.

| File | Generation | Prompt summary (first sentence) | Match |
|---|---|---|---|
| `design/juice/result-ship.html` | gen_zj85DxryCMvIcpDj2iOGsU5X | Screens for Hecate, a Mac and iPhone app where AI agents do coding tasks and a person reviews the results. | identical |
| `design/juice/updates.html` | gen_L9RmA8KJuHC3aFnQOo8RD8p2 | Hecate Mac app, same look as the reference (dark, look A). | identical |
| `design/juice/status.html` | gen_b6gfA54iCsAuAwue9bBjE1dP | Same Hecate Mac window and look as the reference. | identical |
| `design/juice/sent-back.html` | gen_TVsqziN42uMYbsS7U1XkJKLU | Hecate's task result page (the result-ship design), Mac and iPhone: what it looks like after a task is sent back. | identical |
| `design/juice/work-board-costs.html` | gen_aaGZvG6BHCb5019n-X6SKQsi | Hecate, the same look as the referenced designs (look A), for the screens that don't have it yet, on the Mac and on iPhone. | identical |
| `design/a.html` | gen__IcKrrwKLs1xC9QWyofEFbl- | Hecate: an iPhone app (with a matching Mac app) for watching and steering AI coding agents. | edited (16 changed lines, all names) |
| `design/b.html` | gen_X-6x4v8EapWEzuYfbjMvP8qC | Hecate: an iPhone app (with a matching Mac app) for watching and steering AI coding agents. | edited (14 changed lines, all names) |
| `design/c.html` | gen_0ykLcEU5S4chpG_scx3e5pGk | Hecate: an iPhone app (with a matching Mac app) for watching and steering AI coding agents. | edited (14 changed lines, all names) |
| `design/juice/b1.html` | gen_MiJ3OV-iexh2Mi0ARc7WD8wH | Hecate: an iPhone app (with a matching Mac app) for watching and steering AI coding agents. | edited (16 changed lines, all names) |
| `design/juice/b2.html` | gen_dTxdEMhlHnWOyLxBzUBMaeT0 | Hecate: an iPhone app (with a matching Mac app) for watching and steering AI coding agents. | edited (16 changed lines, all names) |
| `design/juice/b1-mac.html` | gen_uMVkaZPsthcox3qFlMY5p-6D | Hecate: the Mac app for watching and steering AI coding agents. | edited (26 changed lines, all names) |
| `design/juice/b1-mac-talk.html` | gen_xhCEO3yacsS199Y6oznHk2ui | Hecate for Mac, same look as the referenced design (B1 Mac). | edited (30 changed lines; name swaps, with a few other changes not checked line by line) |
| `design/juice/orch-a.html` | gen_WEf5PbjNXlKLi2LIVJMU3pnK | A Mac app window for Hecate, a personal app for running several coding agents at once. | edited (68 changed lines; name swaps, with a few other changes not checked line by line) |
| `design/juice/orch-b.html` | gen_jUy8mUuVEYLu3kbHdi2wj0ha | A Mac app window for Hecate, a personal app for running several coding agents at once. | edited (56 changed lines; name swaps, with a few other changes not checked line by line) |
| `design/juice/orch-c.html` | gen_Be6p6tRLIhHDIwkYPLsqqaGC | A Mac app window for Hecate, a personal app for running several coding agents at once. | edited (52 changed lines; name swaps, with a few other changes not checked line by line) |
| `design/juice/setup-schedules-phone.html` | gen_Rqo6BqquR0aq_OnjbjGHPaJc | More screens for Hecate (Mac and iPhone app where AI agents do coding tasks), in the same look as the references (look A). | edited (8 changed lines, all names) |
| `design/juice/chat-a.html` | gen_S3sZCDVM_YJZ6VCfP4lnItrH | Hecate is a Mac and iPhone app for watching and steering AI coding agents. | identical |
| `design/juice/chat-b.html` | gen_FNnpzy3WYMqgfRuIm1nQ_NJn | Hecate is a Mac and iPhone app for watching and steering AI coding agents. | identical |
| `design/juice/chat-c.html` | gen_n7SXcCQujfB5d3Jab4vJ6aN7 | Hecate is a Mac and iPhone app for watching and steering AI coding agents. | identical |
| `design/juice/window-a.html` | gen_0SRZ7SGy1aHbhI8LD-Kf25vc | Hecate is a Mac app for watching and steering AI coding agents across projects. | identical |
| `design/juice/window-b.html` | gen_Jfwg6zyqPbe0zfzQW8GPxUjQ | Hecate is a Mac app for watching and steering AI coding agents across projects. | identical |

Files a, b and c and the b1/b2 pair share a prompt with other generations, so the match is by text, not by prompt. The text match picks the closest generation only, and the match for a file with a few changed lines is not proof of origin.

## Differences from the design

How it works (work-board-costs.html), built with the hub's real values:

1. Brief and Check card copy is reworded to say what Hecate does: there is no planning phase, and screenshots are taken only when the project has a screenshot command. Work and Done keep the design's text.
2. The design's card footers (Rules & skills, Mode, Reviewer, Auto-ship) have no hub data. They are replaced by the hub's settings: Brief shows Open (the open-task limit), Work shows Limit, Check shows Reviewer, Retries and Rounds (three lines where the design has one), and Done has none.
3. On iPhone each loop row shows one labelled setting: Open, Limit, Rounds, and none for Done.
4. Summaries & titles shows the orchestrator's model, because Hecate runs summaries on it and titles come from Claude Code. The design's "Haiku 4.5" is gone.
5. The Models card's "API key" sub-label is dropped, because setup doesn't report who pays.
6. On iPhone, "Orchestrator & agents" is one row only when both use the same model.
7. Harness rules: the hub's full list is shown (28 on the default config, against the design's 6), and each rule's "how" line opens on hover (Mac) or tap (iPhone).
8. The rules for how Automatic picks a model are a note on the Project agents row, not a block.

## The Mac window (window-a.html, window-b.html), 14 Dec 2026: pick pending

One round, two directions, for polish batch D ("a real Mac window", findings 7, 8, 21, 26, 27, 28): the Mac window shell only, as system chrome with look A's colours (dark only, violet accent `#a893f0`, SF Pro). Brief: a `NavigationSplitView` with a collapsible (⌃⌘S), resizable glass sidebar of list selection rows (Orchestrator, Board, Inbox, Ideas; Projects with a status mark each; Chats hidden when empty except its +; Schedules, Work and How it works as rows in their own section); a toolbar with the page title, subtitle and actions (one model control, no instruction text, no Settings link in Inbox); Board cards as real buttons with a hover lift and Retry as its own button; SF Symbols only, one meaning each; and a Settings window as a grouped `Form` with toggles on the right, short help and the warning as a notice. The current layout was described in text (not sent as an image) and the round referenced gen_S3sZCDVM_YJZ6VCfP4lnItrH (chat-a) for look A's colours. Screens: the Board with the sidebar, the Board with the sidebar collapsed, and the Settings window. Stand-in data only. The conversation and message box are out of scope.

Both generations put two densities in one page behind a switch at the top: roomy (two-line project rows, title over subtitle in the toolbar; the default) and compact (one-line project rows, title and subtitle on one line). The settings help lines and the Recent updates entries were written by Juice and are not Hecate's real copy.
