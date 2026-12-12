# Working in this repo

Rules for agents (and people) changing Hecate. What the app does is in `README.md` and `CHANGELOG.md`.

## Before you change a guard

- Read `docs/security-brief.md` before writing or changing any check that decides what an agent may do, run or ship. A new attack goes into `test/attack.test.ts` first, red, then the fix.
- Lists of files that run, or that agents and git obey, live only in `src/shared/runfiles.ts`.

## Checks to run

```sh
npm run typecheck
npm test                 # the full node:test suite, to the end
app/scripts/check        # SwiftFormat, SwiftLint with SharedUI's rules, the Swift tests
```

CI (`.github/workflows/ci.yml`) runs the same on every push and pull request to main.

- Tests use made-up data and temp folders only. `test/preload.ts` points `~/.hecate` and every home-relative setting at a stand-in folder, so no test can read or write the real ones. Never import `src/hub/main.ts` in a test: it opens the real database. Build a hub with `createHub` or `startHub` from `test/helpers.ts` instead.
- When a change adds or removes tests, update the counts in the README's Tests section.

## The README's checks-user section is read by tests

`test/checksuser-setup.test.ts` reads the README for the "verify the digest" clone line and the three `/usr/bin/sudo /bin/sh -c '…'` commands, and checks them against what the dry runs print. `checks-user/setup`, `uninstall` and `run` send people to the README's section "Swift checks as a separate user" by that name. Keep the heading, those four lines byte for byte, and one command per line. The rest of that topic lives in `docs/checks-user.md`.

## Design

Every screen's look comes from [Juice](https://tryjuice.ai), not from scratch: a short brief with real content, two to four directions, the owner picks one, and the SwiftUI screens are built 1:1 from it on SharedUI. The directions, the picks (B1 for iPhone, look A for the Mac) and screenshots of the built apps are in `design/`.

## Nothing personal

The repo is public. No home paths, device ids, tailnet addresses, emails or secrets go into code, tests, docs or commit messages; tests use stand-ins such as `/Users/me/`, `example.com` and made-up project names. The Ship scan refuses most of these, but it is a guard against accidents, not a filter.
