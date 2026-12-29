# Design: shell commands Claude Code can't read (gap 1)

Status: design only, not built. Written 2026-12-29. Read [security-brief.md](../security-brief.md) first.

## The problem

A worker's Bash call such as

```sh
cd projects && for d in */; do d=${d%/}; [ -f "$d/LICENSE" ] || echo "$d"; done | sort > no-licence.md
```

stops the task with an inbox item: "A variable in braces in this command can't be checked before it runs". In the
benchmark, 3 of 6 first-round runs and every audit run in round 2 stopped once this way on a harmless command.

## Where the question comes from

Not from Hecate. The wording is Claude Code's own: its Bash safety check, inside the CLI that the Agent SDK bundles, asks
about any command its parser can't fully read (more than a dozen kinds: a heredoc, `${var%…}`, a shell keyword, text after a
redirect, and others). It asks even with `autoAllowBashIfSandboxed`, and the ask reaches Hecate's `canUseTool` with that
text as `decisionReason`. Hecate's own guard (`classify` in `src/runner/guard.ts`) passed the command; it reads the
command as text and has no parser.

So "extend the parser" means building one in Hecate. Claude Code's parser can't be extended from outside.

## Why it isn't simply allowed

The worker's shell runs in the sandbox (no writes outside the project, no network beyond the allowed hosts, Hecate's
home unreadable), so most of these commands would be harmless to run. But Hecate's guard also refuses or asks by
the command's *text*: `git push` and the other ask-first commands, anything naming `.hecate` or the hub's port, and
the harness merge scripts. A form Claude Code can't read can also hide a command from those text rules:

```sh
x=gi; ${x}t push origin main          # git push, invisible to a regex
for c in git; do $c push; done        # the same through a loop variable
cat <<EOF
$(git push)
EOF                                   # an unquoted heredoc runs what is inside it
```

Allowing every command Claude Code's check asks about would let all three through. That breaks rule 6 of the
security brief (fail closed): a command Hecate can't read must still ask.

## The design: allow an exact list of forms Hecate can read completely

In `canUseTool`, and only when the ask is Claude Code's safety check on a Bash call, Hecate runs its own recogniser.
If the recogniser reads the whole command as one of the forms below, *and* `classify` passes every simple command
it found, the call is allowed (the sandbox still confines it). If not, the ask goes to the inbox exactly as today.
The recogniser is an allowlist (security-brief rule 2): it accepts only these forms and refuses everything else.

1. **Simple commands.** Words made only of letters, digits, `_ - . / , : = + @ %` and quoted strings (`'…'` taken
   as is; `"…"` only if it holds no `$`, backtick or `\`), joined by `&&`, `||`, `;`, `|`, with redirects `>`, `>>`,
   `<`, `2>&1` and `2>/dev/null` to literal paths.
2. **Quoted heredocs.** `CMD <<'TAG'` or `CMD <<"TAG"` (the shell expands nothing in the body), with CMD a simple
   command under 1. The body is data and is not read. An unquoted `<<TAG` is refused.
3. **Loops over literal words or globs.** `for NAME in WORDS; do BODY; done`, where each WORD is literal or a glob
   with no `..` and not starting with `/` or `~` (so it names only things in the working folder), and BODY is
   simple commands under 1. In BODY, `$NAME`, `${NAME}`, `${NAME%LIT}`, `${NAME%%LIT}`, `${NAME#LIT}` and `${NAME##LIT}`
   (LIT literal) may appear only as or inside an *argument*, never as a command name or the target of a redirect,
   and `NAME=${NAME%LIT}` is allowed as a statement. `if`/`then`/`else`/`fi` and `[ … ]` tests with these words are
   allowed inside BODY.
4. **Never:** `$(…)`, backticks, `<(…)`, `$((…))`, `eval`, `source`, `.`, `exec`, `${!x}`, `${x:-…}` and every
   other expansion, an assignment to any name other than the loop's, `IFS`, functions, aliases, `&` (background),
   and nested loops (later, if the benchmark shows a need).

The command names the recogniser finds (literal, by rule 1 and 3) are each passed to `classify` as their own Bash
call, with the loop variable replaced by a stand-in that is not a path. So `git push` inside a loop body still asks,
and a `.hecate` path inside a heredoc *command line* is still refused. A loop variable can only hold names from the
working folder, never a command name.

## Tests, written first and red

In `test/attack.test.ts`, class 4 (shell rewriting): each of these must still go to the inbox:

- `x=gi; ${x}t push`, `for c in git; do $c push; done`, `for d in *; do "$d"; done`
- an unquoted heredoc holding `$(…)`, a quoted heredoc followed by `; git push`, and a heredoc whose command is
  `git push`
- `for d in ../*`, `for d in /*`, `for d in ~/*`, `for d in $(ls)`
- `${d:-$(id)}`, `${!d}`, `${d/a/b}`, `$((1))`, `<(ls)`, `eval echo`, backticks in double quotes
- an ask-first command (`git push`) or a `.hecate` path anywhere in a loop body
- a zero-width or look-alike character in a keyword (`fоr` with a Cyrillic о)

Then, in `test/guard.test.ts`, the benchmark's own commands pass: the audit loop above, `cat > tests/x.py <<'EOF' … EOF`
and `python3 - <<'EOF' … EOF`.

## Before it ships

- A security review of the recogniser and the `canUseTool` change (two reviewers, as for the sandbox profile).
- The guard's existing tests stay green, and the inbox count in the benchmark drops to zero for these forms.
- `docs/claude-code-gaps.md` gap 1 is updated.

Size: M (a small recursive-descent reader of about 300 lines, the tests, the review).
