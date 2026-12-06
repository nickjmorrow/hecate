# Design

The app's look comes from Juice (see the design rule in the top-level README).

| File | What |
|---|---|
| `a.html`, `hecate-a.jpg` | Direction A, "Night console" |
| `b.html`, `hecate-b.jpg` | Direction B, "Plain iOS": the owner's pick (6 Dec 2026) |
| `c.html`, `hecate-c.jpg` | Direction C, "Light with ink" |
| `juice/b1.html`, `hecate-b1.jpg` | B taken further with the owner's note (polished, Apple-like, minimal, tasteful colour): tinted state pills, coloured activity dots, usage by model and session. The one built |
| `juice/b2.html`, `hecate-b2.jpg` | The same round, plainer: coloured state words, a two-column summary on the project page |
| `built-mac-*.png`, `built-iphone-*.png` | The apps as built from B1, on the stand-in model |

Built from B1 on SharedUI's tokens, with two deliberate differences: B1's blue selection is the `.hecate` violet accent, and the tab bar is the system one. Everything specific to B1 sits in `app/UI/Sources/HecateUI/Look.swift`, so building another direction means changing that file and the screens' bodies.
