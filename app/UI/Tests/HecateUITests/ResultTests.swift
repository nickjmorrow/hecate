import Foundation
import Testing
@testable import HecateUI

// The task result page and ship (Results.swift): the hub's JSON, the diff cut into lines, the words for ship events.

let resultJSON = #"""
{"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle","state":"passed","finishedAt":"2026-12-06T10:00:00.000Z","commit":"3f9c2ab1d4e5f60718293a4b5c6d7e8f90a1b2c3","branch":"hecate/t1","merged":false},
 "verdict":{"pass":true,"reasons":["The toggle is wired in."],"checked":["Switches theme","Persists after relaunch"]},
 "checks":[{"name":"npm test","command":"npm test","passed":true,"tail":"92 passed"},{"name":"Acceptance","command":"node accept.js","passed":false,"tail":"boom"}],
 "files":[{"path":"src/theme.ts","added":46,"removed":6,"outsideOwned":false},{"path":"README.md","added":3,"removed":2,"outsideOwned":true,"hadOwnerEdits":true},{"path":"logo.png","added":null,"removed":null,"outsideOwned":false}],
 "diff":{"base":"9a18e02","text":"diff --git a/x b/x\n","truncated":true},
 "screenshots":[{"picture":"p1","name":"Settings, light"},{"picture":"p2","name":"Settings, dark"}],"screenshotNote":"One of three screens did not load.",
 "comments":[{"id":"c1","on":"diff","file":"src/theme.ts","line":15,"side":"new","text":"Use the system setting","createdAt":"2026-12-06T10:30:00.000Z"},{"id":7,"on":"screenshot","picture":"p1","text":"Too wide"},{"id":"c3","on":"task","text":"Also update the docs"}]}
"""#

@Test func decodesATaskResult() throws {
    let r = try HubJSON.decoder.decode(TaskResult.self, from: Data(resultJSON.utf8))
    #expect(r.task.state == "passed")
    #expect(r.task.passed)
    #expect(r.task.shortCommit == "3f9c2ab")
    #expect(r.task.merged == false)
    #expect(r.verdict?.pass == true)
    #expect(r.verdict?.checked.count == 2)
    #expect(r.checks.map(\.passed) == [true, false])
    // hadOwnerEdits may be absent (no), and a binary file has no counts.
    #expect(r.files.map(\.hadEdits) == [false, true, false])
    #expect(r.files[2].added == nil)
    #expect(r.totals.added == 49 && r.totals.removed == 8)
    #expect(r.diff?.truncated == true)
    #expect(r.screenshots.map(\.picture) == ["p1", "p2"])
    #expect(r.screenshots.map(\.name) == ["Settings, light", "Settings, dark"])
    #expect(r.screenshotNote == "One of three screens did not load.")
    #expect(r.comments.map(\.on) == ["diff", "screenshot", "task"])
    #expect(r.comments[0].line == 15 && r.comments[0].side == "new" && r.comments[0].file == "src/theme.ts")
    #expect(r.comments[1].id == "7" && r.comments[1].picture == "p1")
}

@Test func aResultWithoutAVerdictDiffOrPicturesDecodes() throws {
    let json = #"{"task":{"id":"t","projectId":"p","projectName":"Atlas","brief":"b","state":"running","finishedAt":null,"commit":null,"branch":null,"merged":null},"verdict":null,"checks":[],"files":[],"diff":null}"#
    let r = try HubJSON.decoder.decode(TaskResult.self, from: Data(json.utf8))
    #expect(r.verdict == nil && r.diff == nil)
    #expect(r.screenshots.isEmpty)
    #expect(r.task.finishedAt == nil && r.task.shortCommit == nil)
}

let shipJSON = #"""
{"id":"s1","taskId":"t1","projectId":"kiln","trigger":"button","state":"passed","plan":["npm test","npm run build","git push"],
 "steps":[{"run":"npm test","exit":0,"tail":"ok","ms":4100},{"run":"npm run build","exit":0,"tail":"","ms":28400},{"run":"git push","exit":0,"tail":"main -> main","ms":6500}],
 "note":null,"createdAt":"2026-12-05T10:00:00.000Z","startedAt":"2026-12-05T10:00:01.000Z","finishedAt":"2026-12-05T10:02:11.000Z"}
"""#

@Test func decodesShipsAndTheRecipe() throws {
    let ship = try HubJSON.decoder.decode(Ship.self, from: Data(shipJSON.utf8))
    #expect(ship.steps.map(\.passed) == [true, true, true])
    #expect(ship.took == "2m 10s")
    #expect(!ship.isActive)
    #expect(ShipText.summary(ship) == "Shipped by you · 3 steps · passed in 2m 10s")
    let recipe = try HubJSON.decoder.decode(ShipRecipe.self, from: Data(#"{"steps":["npm test"],"autoShip":true,"privacyCheck":null,"updatedAt":null,"ships":[\#(shipJSON)]}"#.utf8))
    #expect(recipe.steps == ["npm test"] && recipe.autoShip && recipe.privacyCheck == nil && recipe.updatedAt == nil)
    #expect(recipe.ships.count == 1)
    let queued = try HubJSON.decoder.decode(Ship.self, from: Data(#"{"id":"s2","taskId":"t","projectId":"p","trigger":"auto","state":"queued","plan":["a"],"steps":[],"note":null,"createdAt":"2026-12-05T10:00:00Z","startedAt":null,"finishedAt":null}"#.utf8))
    #expect(queued.isActive && queued.steps.isEmpty)
    #expect(ShipText.summary(queued) == "Waiting to ship · 1 step")
}

@Test func theRecipesListsAndTheShipWarning() throws {
    let json = #"{"steps":[],"autoShip":false,"privacyCheck":null,"passEnv":["NPM_TOKEN"],"allowEmails":["@acme.org"],"updatedAt":null,"ships":[]}"#
    let recipe = try HubJSON.decoder.decode(ShipRecipe.self, from: Data(json.utf8))
    #expect(recipe.passEnv == ["NPM_TOKEN"] && recipe.allowEmails == ["@acme.org"])
    #expect(ShipText.words(" NPM_TOKEN, GH_HOST\nX ") == ["NPM_TOKEN", "GH_HOST", "X"])
    let warning = try HubJSON.decoder.decode([ShipWarningFile].self, from: Data(#"[{"file":"bin/run","why":"executable"}]"#.utf8))
    #expect(warning == [ShipWarningFile(file: "bin/run", why: "executable")])
}

@Test func shipSendsBackExactlyTheAutoLandedEntriesItShowed() throws {
    let json = #"[{"file":"bin/run","why":"executable"},{"file":"ci.yml","why":"landed without your OK","autoLanded":{"landing":"L1","digest":"file:abc"}},{"file":"ci.yml","why":"landed without your OK","autoLanded":{"landing":"L2","digest":"file:def"}}]"#
    let shown = try HubJSON.decoder.decode([ShipWarningFile].self, from: Data(json.utf8))
    #expect(shown[1].autoLanded == ShipWarningFile.AutoLandedRef(landing: "L1", digest: "file:abc"))
    // The same path from two landings is two entries; the plain warned file isn't one.
    #expect(ShipWarningFile.seen(shown) == [["file": "ci.yml", "landing": "L1", "digest": "file:abc"], ["file": "ci.yml", "landing": "L2", "digest": "file:def"]])
    #expect(ShipWarningFile.seen([shown[0]]).isEmpty)
}

/// Ship fails closed: if the warning can't be read, it shows why and ships nothing.
@MainActor @Test func shipDoesNotRunWhenTheWarningCantBeRead() async throws {
    let model = ResultModel()
    let client = try HubClient(baseURL: #require(URL(string: "http://127.0.0.1:9")), token: "t")
    let asked = await model.ship(client, task: "t1")
    #expect(!asked && model.ships.isEmpty && model.shipError != nil)
}

@Test func shipDurationsAndTheReasonShipIsOff() {
    #expect(ShipText.duration(ms: 4100) == "4.1s")
    #expect(ShipText.duration(ms: 91000) == "1m 31s")
    #expect(ShipText.duration(ms: 120) == "120ms")
    #expect(ShipText.blocked(state: "passed", active: false) == nil)
    #expect(ShipText.blocked(state: "failed", active: false) != nil)
    #expect(ShipText.blocked(state: "passed", active: true) != nil)
}

@Test func shipErrorsShowTheHubsWords() {
    #expect(HubClient.Failure.http(409, "Only a task that passed can be shipped.").plainWords == "Only a task that passed can be shipped.")
}

let diffText = """
diff --git a/src/theme.ts b/src/theme.ts
index 111..222 100644
--- a/src/theme.ts
+++ b/src/theme.ts
@@ -12,3 +12,5 @@ export type ThemeMode
 const KEY = 'kiln.theme';
-export function load() { return 'light'; }
+export function load() {
+  return 'dark';
\u{20}
+}
\\ No newline at end of file
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-old
+new
@@ -40,2 +40,2 @@
 keep
-gone
+here

"""

@Test func parsesADiffIntoFilesHunksAndNumberedLines() {
    let files = DiffParser.parse(diffText)
    #expect(files.map(\.path) == ["src/theme.ts", "README.md"])
    let first = files[0].hunks[0]
    #expect(first.header == "@@ -12,3 +12,5 @@ export type ThemeMode")
    #expect(first.lines.map(\.kind) == [.context, .del, .add, .add, .context, .add])
    #expect(first.lines.map(\.old) == [12, 13, nil, nil, 14, nil])
    #expect(first.lines.map(\.new) == [12, nil, 13, 14, 15, 16])
    #expect(first.lines[2].text == "+export function load() {")
    #expect(files[0].added == 3 && files[0].removed == 1)
    #expect(files[1].hunks.count == 2)
    #expect(files[1].hunks[1].lines.first?.old == 40)
    // The text's last newline is not a line.
    #expect(files[1].hunks[1].lines.count == 3)
}

@Test func anEmptyOrHeaderOnlyDiffHasNoHunks() {
    #expect(DiffParser.parse("").isEmpty)
    #expect(DiffParser.parse("diff --git a/b.bin b/b.bin\nBinary files differ\n").first?.hunks.isEmpty == true)
    let n = DiffParser.hunkNumbers("@@ -0,0 +1 @@")
    #expect(n.old == 0 && n.new == 1)
}

private func shipEvent(_ kind: String, _ data: String) throws -> HubEvent {
    try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"\#(kind)","data":\#(data)}"#.utf8))
}

@Test func shipEventsReadInPlainWords() throws {
    #expect(try EventText.line(shipEvent("ship_started", #"{"trigger":"button"}"#)).title == "Shipping")
    #expect(try EventText.line(shipEvent("ship_started", #"{"trigger":"auto"}"#)).title == "Shipping on its own")
    #expect(try EventText.line(shipEvent("ship_done", "{}")).title == "Shipped")
    #expect(try EventText.line(shipEvent("ship_failed", #"{"note":"npm test failed"}"#)).detail == "npm test failed")
    let refused = try shipEvent("ship_refused", #"{"note":"a home folder path in docs/setup.md:14"}"#)
    #expect(EventText.line(refused).title == "Ship refused")
    #expect(EventText.tone(refused) == .danger)
    // They show in the conversation as notes.
    #expect(Transcript.items([refused]).count == 1)
}

@Test func checkLabelsReadAsTheDesignNamesThem() throws {
    let json = #"[{"name":"project check","command":"npm test","passed":true,"tail":""},{"name":"acceptance","command":"npm run e2e","passed":true,"tail":""}]"#
    let checks = try HubJSON.decoder.decode([TaskResult.Check].self, from: Data(json.utf8))
    #expect(checks.map(\.label) == ["npm test", "Acceptance: npm run e2e"])
    #expect(checks.map(\.isCommand) == [true, false])
}

@Test func theResultPageSaysEditsDuringATaskAreIncludedAndUnmarked() {
    #expect(RL.editsNote == "Edits you make in this project while a task runs are included here and aren't marked.")
}
