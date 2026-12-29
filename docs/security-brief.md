# Security brief: the rules every guard follows

Read this before writing or changing any check that decides what an agent may do, run or ship.

## The rules

1. **Default deny.** Anything the check does not recognise is refused (or, for the quick path, takes the full verifier). An unknown kind, name, path or state is never a pass.
2. **Exact-match allowlists.** Allow by a list of exact names, extensions or literals; never "everything except". A denylist may sit beside one, never instead of it.
3. **One shared list module.** A list of file names that run, or that agents and git obey, lives in `src/shared/runfiles.ts` and nowhere else. Every guard imports it. A new class of file is added there once.
4. **Compare real paths, case-folded.** Resolve links (`realpath`, nearest existing parent for a new file) before comparing, and compare lower-cased: his disk is case-insensitive and a name can hide behind a link.
5. **Write to a temp file, then rename.** A file another process reads (tokens, settings, state) is never written in place.
6. **Fail closed on any check error.** A check that throws, times out, can't read, or can't tell is a failure, never a pass. The only success is an explicit success.

## The eight classes of defect our reviews keep finding

| # | Class | What it is | Tests |
|---|---|---|---|
| 1 | Denylist, then allowlist | Blocking known-bad names and letting the rest through; a new bad name slips by. | `test/attack.test.ts` (class 1, and "live replies": `POST /v1/live` takes only the runner's token, only for a task it has claimed and not ended or an orchestrator turn that is running, with every stream id under its own task or turn; a refused batch keeps nothing and sends nothing; live frames reach only his devices' clients that read that chat); `test/project-orchestrator.test.ts` "an allowlist, fail closed"; `test/risky.test.ts` "every other Bash call is risky" |
| 2 | Unresolved links | A path is judged by its text while a link (or a parent that is one) leads elsewhere. | `test/risky.test.ts` "a link whose target has a dot component", "a link that leaves the project"; `test/guard.test.ts`-area "a folder swapped for a link" |
| 3 | Case and invisible characters | `.NPMRC`, `Package.JSON`, a name with a zero-width or look-alike character matches no rule. | `test/risky.test.ts` "any path component beginning with a dot ... in any case"; ".hecate in any case" |
| 4 | Shell rewriting | A command is judged by its text, then the shell rewrites it (quotes, globs, `$@`, global options, chaining). | `test/guard.test.ts` "git's global options before the command", "a command naming the harness scripts" |
| 5 | Two lists that drift | Two places each list "files that run"; one gets a new entry and the other doesn't. | `test/attack.test.ts` (class 5, and the scan that fails if a second list appears); `test/risky.test.ts` "one list with the ship code" |
| 6 | Races and half-written files | Reading a file while it is written, a time-of-check/time-of-use gap, a FIFO that stalls, a state file torn by two writers. | `test/ship-hardening.test.ts` "a FIFO anywhere git would read"; `test/attack.test.ts` "a lock is released only by its owner" and "four processes issuing tokens at once lose none" (the token list: O_EXCL lock with an owner, temp file then rename); `test/project-orchestrator.test.ts` "a claim that fails in any way is no turn" |
| 7 | Secrets by name, then by content | Only file names are checked, so a secret in an ordinary file goes out; or only content, so a key file is copied. | `test/ship-hardening.test.ts`/`test/hardening.test.ts` "secrets are found by content", "secret-looking names are never copied" |
| 8 | Fail-open on a check error | The check errors, times out or can't read, and the code carries on as if it passed; or the check can be fooled into reading "no change" (same size, time put back, hidden from git status). | `test/attack.test.ts` (class 8: a same-size rewrite with its time put back, assume-unchanged, skip-worktree, a claim that errors); `test/ship-hardening.test.ts` "a warning that can't be made fails closed" |

## The quick-edit switch

`quickEdit` in the hub config is off by default: while it is off, no orchestrator is offered `quick_edit`, the hub refuses the request, `POST /v1/tasks/:id/quick-path` answers "not eligible" and every task gets the full verifier (tests: `test/project-orchestrator.test.ts` "the quick-edit switch is off by default").

## The standing roles' ideas

An idea a role files (`src/hub/roles.ts`) is untrusted text. Only the runner's token files findings, only his devices approve or dismiss (an empty body, 409 for anything not waiting), and the hub checks every piece of evidence itself against the run's commit; a check that errors refuses the whole filing. An approved idea's Start text is the hub's words around its title, never its `why`. `roleRuns` is off by default, so the clock never queues a run unless he turned it on. Tests: the "standing roles" classes in `test/attack.test.ts` and `test/roles.test.ts`.

The runner's side (`src/runner/roles.ts`) is the verifier's scope with less: a role session has Read, Glob and Grep and nothing else (no MCP server, none of his settings or the project's own), works in a read-only snapshot of the run's commit with links left out, and may read only inside it (a PreToolUse hook compares real paths, case-folded, besides the engine's own block); anything else is refused, and its answer is a JSON schema the runner checks again before the hub checks the evidence. Tests: `test/roles-runner.test.ts`.

## A worker on the local model

A worker put on "Local" is the same worker behind the same sandbox and guards, with a different model deciding its calls. Its environment holds no Claude credential (no plan token, no API key, a config folder of its own), the server's address may only be 127.0.0.1 or localhost with a port (`src/hub/config.ts`), it is not added to the sandbox's allowed hosts (the worker's shell can't reach it), and it has six built-in tools and no MCP server of the owner's. Anything in the way (no setting, no answer, a chat of the owner's) ends the session; it never falls back to Claude. Tests: `test/local-model.test.ts`, and `test/attack.test.ts` (class 7, local model).

## The orchestrator's reading

The orchestrator has no built-in tools; it reads through `read_file`, `list_files` and `search_files`, which run in the runner, outside any sandbox, so `src/runner/orchestrator-files.ts` is the whole guard. The folders come from the hub (his projects folder and each project's; a project's own orchestrator only its project's) plus Hecate's running code. A path is judged by its real path, case-folded, and must lie in one of them; everything under the private home paths (`HOME_SECRETS`, `~/.claude.json` and its copies, Hecate's home) is refused, and so is any name that reads as a secret (`SECRETISH`), git's folder, `.keys`, and `*.local.*` at any depth. A folder that is the home folder or above it is never given, nor one inside a private folder, except Hecate's running code (marked `code`). Below a folder, a name with any character outside ASCII is refused: the disk folds case the Unicode way (`ſ` is `s`, `ß` is `ss`), so `ſecrets.yml` would open `secrets.yml` past every name rule. A file is opened, then judged again by what was opened (same real path, same inode), so a folder swapped for a link in between is refused. Listings and searches never follow links and skip hidden entries; a search's file-name pattern is matched without backtracking (a regular expression built from `*a*a*…b` took minutes) and stops at 50,000 entries, 64 MB or 5 s. A line that looks like a secret by its text is hidden when read, and never a search match (a hidden hit would still confirm a guess, one character at a time). Any error is a refusal. Tests: `test/orchestrator-reading.test.ts`.

## How to add an attack

Add the exploit to `test/attack.test.ts` first, in its class's `describe`, and watch it fail. Commit it red. Then fix, and commit it green. The registry at the end of that file fails if a test named here is renamed or removed.
