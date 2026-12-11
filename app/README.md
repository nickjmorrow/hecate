# Hecate app

SwiftUI app for Mac and iPhone (macOS 15, iOS 18) on [SharedUI](https://github.com/nickjmorrow/shared-ui) with its `.hecate` system theme. The Mac app is a sidebar shell (`MacShell.swift`); the iPhone app has four tabs (`PhoneShellA.swift`): Orchestrator (first, and what a cold launch opens; the tab is kept per scene with `@SceneStorage`), Board (open questions, in progress, done, then a folded Inactive), Chats and More (Inbox, Schedules, Work, Costs, How it works).

- **Board:** every project with its state (worked out by the hub from events), what it is doing now, its last change and when, its verdict and cost. A "Live" chip shows the hub's stream is open. Tap a project for its activity as it happens.
- **Inbox:** every question and approval from every project. Each shows its options with the suggested answer selected; approvals show the exact command, with Allow first. The usual answer is the primary button; on a risky item (the hub's `risky`) none is. "Use all suggestions" answers questions only, never approvals.
- **Now and Next:** under each project, what it is on (or did last); on its page or at the top of its chat, at most three next steps from the hub, each with where it came from, Start and dismiss. Never a count or badge; with none, nothing shows (`NowNextA.swift`).
- **Costs:** this month's estimated spend against the hard cap, all time, per project and per goal.

The app holds no state of its own: it reads the hub and sends answers. It refreshes whenever the hub's `/v1/stream` says something changed, and retries every few seconds when the stream drops. Replies show as they are written: the stream asks for the conversations on screen (`?live=`), and each `event: live` frame changes only its own row (`LiveReplies.swift`, `LiveViews.swift`).

## Pairing

Each install has its own app token. On the hub's Mac:

```sh
bin/hecate pair <device-name> [--hub http://<address>:<port>]
```

prints a `hecate://pair?...` link; opening it on the device stores the hub address and token (Keychain on iPhone; a mode-600 file in `~/.hecate` on the Mac, the folder agent sessions may not read). `hecate://open?tab=inbox|board|costs` opens a tab (on iPhone `orchestrator` and `board` are tabs; `inbox`, `schedules`, `graph`, `costs` and `how` open their page inside More).

## Build

Requirements: Xcode 16 or later, XcodeGen, SwiftFormat and SwiftLint.

```sh
scripts/check                            # format, lint (with SharedUI's rules), UI tests
scripts/build-mac.sh                     # builds and installs /Applications/Hecate.app
scripts/build-ios.sh sim                 # simulator build
scripts/build-ios.sh device <device-id>  # signed build installed with devicectl
```

Device builds read `DEVELOPMENT_TEAM` from `app/.env` (gitignored; copy `app/.env.example`).
