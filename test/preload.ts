// Loaded before every test file (npm test: node --import ./test/preload.ts). Points every home-relative setting at
// a stand-in folder, so no test can read or write the real ~/.hecate or his home dotfiles (~/.claude.json, ~/.ssh ...).
// A test that needs its own folder sets these itself, as before.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const standIn = mkdtempSync(join(tmpdir(), "hecate-testhome-"));
mkdirSync(join(standIn, "home"));
process.env.HECATE_USER_HOME ||= join(standIn, "home");
// ~ resolves to the stand-in too (os.homedir() reads HOME), for this process and every child it starts.
process.env.HOME = process.env.HECATE_USER_HOME;
process.env.HECATE_HOME ||= join(standIn, "hecate");
process.env.HECATE_CLAUDE_SOURCE ||= join(standIn, "claude");
process.env.HECATE_CLAUDE_JSON ||= join(standIn, "claude.json");
// The seams that exist only for tests (see shipHooks in src/hub/ship.ts) are switched on here and nowhere else.
process.env.HECATE_TEST_HOOKS = "1";
process.on("exit", () => rmSync(standIn, { recursive: true, force: true }));
