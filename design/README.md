# Design

The app's look comes from Juice (see the design rule in the top-level README).

| File | What |
|---|---|
| `a.html`, `hecate-a.jpg` | Direction A, "Night console" |
| `b.html`, `hecate-b.jpg` | Direction B, "Plain iOS": the owner's pick (6 Dec 2026), the one built |
| `c.html`, `hecate-c.jpg` | Direction C, "Light with ink" |
| `built-mac-inbox.png`, `built-mac-costs.png` | The Mac app as built from B, on the stand-in model |

Built from B on SharedUI's tokens, with two deliberate differences: B's blue selection and spend bars are the `.hecate` violet accent, and the tab bar is the system one. Group labels are SharedUI's `SectionLabel`. Everything specific to B sits in `app/UI/Sources/HecateUI/Look.swift`, so building another direction means changing that file and the screens' bodies.

His note with the pick: push it further toward a polished, minimal Apple look, with tasteful colour. That refinement is a new Juice round with B as the reference; it waits on Juice credit.
