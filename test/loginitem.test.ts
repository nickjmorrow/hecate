// The login item's plist: starts the supervisor from this checkout with a PATH launchd lacks, keeps it alive, and
// carries no secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LABEL, plist } from "../src/loginitem.ts";

test("the login item starts the supervisor, keeps it alive and holds no secret", () => {
  const p = plist("/srv/hecate & co", "/opt/node/bin/node", "/home/kiln");
  assert.match(p, new RegExp(`<key>Label</key><string>${LABEL}</string>`));
  assert.match(p, /<string>\/opt\/node\/bin\/node<\/string><string>\/srv\/hecate &amp; co\/src\/cli\.ts<\/string><string>start<\/string>/);
  assert.match(p, /<key>KeepAlive<\/key><true\/>/);
  assert.match(p, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(p, /<string>\/opt\/node\/bin:\/home\/kiln\/\.local\/bin:/);
  assert.match(p, /\/home\/kiln\/Library\/Logs\/hecate\.log/);
  assert.doesNotMatch(p, /API_KEY|TOKEN|anthropic|oauth|sk-ant/i);
});
