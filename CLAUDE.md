# Working in this repo

Rules for agents (and people) changing Hecate. What the app does is in `README.md` and `CHANGELOG.md`.

## Before you change a guard

- Read `docs/security-brief.md` before writing or changing any check that decides what an agent may do, run or ship. A new attack goes into `test/attack.test.ts` first, red, then the fix.
- Lists of files that run, or that agents and git obey, live only in `src/shared/runfiles.ts`.

## Checks to run

```sh
npm run typecheck
npm run test:related     # while iterating: only the test files that import or name a changed file
npm test                 # the full node:test suite, to the end, once before a push
app/scripts/check        # SwiftFormat, SwiftLint with SharedUI's rules, the Swift tests
```

- While iterating, run `npm run test:related` (`-- --list` to see the files, `-- --deep` for every test that reaches a changed file through other files, or name files: `npm run test:related -- src/runner/landing.ts`). Run the full `npm test` once before pushing.
- `npm test` runs test files side by side (one per core but one), so every test file must stay independent: its own temp folders and port 0, no fixed names in shared places. `TEST_SHARD=2/4 npm test` runs the second of four parts, as CI does; the parts are balanced by each file's time in `test/timings.json` (`scripts/test.ts`). After adding a slow test file, or making one much slower, rerun `npm test -- --measure` (or take CI's own times: `gh run view <run id> --log | npm test -- --timings-from -`) and commit the new `test/timings.json`. Don't tune it further: run-to-run noise on GitHub's runners (about ±40 s a part) is larger than what a better split saves.
- The landing suite runs as `test/landing-<k>.test.ts`, each a share of `test/landing-suite.ts` (see `test/landing-parts.ts`); new landing tests go in the suite. The end-to-end and checks-user wrapper suites are split the same way (`test/e2e-suite.ts`, `test/checksuser-wrapper-suite.ts`, see `test/suite-parts.ts`): new tests go in the suite file, never in a part.

CI (`.github/workflows/ci.yml`) runs the same on every push and pull request to main, the Node suite in four shards at once.

- Tests use made-up data and temp folders only. `test/preload.ts` points `~/.hecate` and every home-relative setting at a stand-in folder, so no test can read or write the real ones. Never import `src/hub/main.ts` in a test: it opens the real database. Build a hub with `createHub` or `startHub` from `test/helpers.ts` instead.
- When a change adds or removes tests, update the counts in the README's Tests section.

## The README's checks-user section is read by tests

`test/checksuser-setup.test.ts` reads the README for the "verify the digest" clone line and the three `/usr/bin/sudo /bin/sh -c '…'` commands, and checks them against what the dry runs print. `checks-user/setup`, `uninstall` and `run` send people to the README's section "Swift checks as a separate user" by that name. Keep the heading, those four lines byte for byte, and one command per line. The rest of that topic lives in `docs/checks-user.md`.

## Design

Every screen's look comes from [Juice](https://tryjuice.ai), not from scratch: a short brief with real content, two to four directions, the owner picks one, and the SwiftUI screens are built 1:1 from it on SharedUI. The directions, the picks (B1 for iPhone, look A for the Mac) and screenshots of the built apps are in `design/`.

## Nothing personal

The repo is public. No home paths, device ids, tailnet addresses, emails or secrets go into code, tests, docs or commit messages; tests use stand-ins such as `/Users/me/`, `example.com` and made-up project names. The Ship scan refuses most of these, but it is a guard against accidents, not a filter.
