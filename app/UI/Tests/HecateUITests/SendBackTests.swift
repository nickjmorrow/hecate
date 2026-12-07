import Foundation
import Testing
@testable import HecateUI

// Sending a task back with comments (Results.swift): the body built from drafts, and the hold on an automatic reload.

private func fixtureResult() throws -> TaskResult {
    let json = #"{"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"b","state":"passed","finishedAt":null,"commit":null,"branch":null,"merged":null},"verdict":null,"checks":[],"files":[],"diff":null,"screenshots":[{"picture":"p1","name":"Home"}],"screenshotNote":null,"comments":[{"id":"c1","on":"diff","file":"a.ts","line":3,"side":"new","text":"Sent already"}]}"#
    return try HubJSON.decoder.decode(TaskResult.self, from: Data(json.utf8))
}

@Test func sendBackBodyFromDrafts() {
    let drafts = [
        CommentDraft(target: .line(LineKey(file: "src/theme.ts", line: 15, side: "new")), text: "  Use the system setting "),
        CommentDraft(target: .line(LineKey(file: "src/theme.ts", line: 13, side: "old")), text: "Why remove this?"),
        CommentDraft(target: .screenshot("p1"), text: "Too wide"),
        CommentDraft(target: .screenshot("p2"), text: "   "),
    ]
    let body = SendBack.body(drafts: drafts, note: " Also update the docs ")
    #expect(body.count == 4)
    #expect(body[0]["on"] as? String == "diff" && body[0]["file"] as? String == "src/theme.ts")
    #expect(body[0]["line"] as? Int == 15 && body[0]["side"] as? String == "new" && body[0]["text"] as? String == "Use the system setting")
    #expect(body[1]["side"] as? String == "old")
    #expect(body[2]["on"] as? String == "screenshot" && body[2]["picture"] as? String == "p1")
    #expect(body[3]["on"] as? String == "task" && body[3]["text"] as? String == "Also update the docs")
    // It goes to the hub as JSON.
    #expect(JSONSerialization.isValidJSONObject(["comments": body]))
}

@Test func sendBackWithOnlyANoteOrNothing() {
    let note = SendBack.body(drafts: [], note: "Redo the toggle")
    #expect(note.count == 1 && note[0]["on"] as? String == "task")
    #expect(SendBack.body(drafts: [], note: "  ").isEmpty)
}

@Test func aDeletedLineIsCountedOnTheOldSide() {
    let del = DiffLine(kind: .del, old: 13, new: nil, text: "-x")
    let add = DiffLine(kind: .add, old: nil, new: 14, text: "+y")
    let ctx = DiffLine(kind: .context, old: 12, new: 12, text: " z")
    #expect(LineKey(file: "f", del) == LineKey(file: "f", line: 13, side: "old"))
    #expect(LineKey(file: "f", add) == LineKey(file: "f", line: 14, side: "new"))
    #expect(LineKey(file: "f", ctx) == LineKey(file: "f", line: 12, side: "new"))
}

@MainActor
@Test func draftsAreKeptAndHoldTheReload() throws {
    let model = ResultModel(result: try fixtureResult(), ships: [], holdKey: "result-test")
    let key = LineKey(file: "a.ts", line: 3, side: "new")
    #expect(!model.holdsReload)
    #expect(model.sentComments(on: key).map(\.text) == ["Sent already"])
    model.toggleComposer(key)
    #expect(model.composing == key)
    model.composerText = "Rename this"
    #expect(model.holdsReload)
    model.commitComposer()
    #expect(model.composing == nil && model.composerText.isEmpty)
    #expect(model.drafts(on: key).map(\.text) == ["Rename this"])
    #expect(model.holdsReload)
    #if os(macOS)
        #expect(AppActivity.shared.marks.contains("result-test"))
    #endif
    // A comment with no words is not kept.
    model.addDraft(.screenshot("p1"), "  ")
    #expect(model.drafts.count == 1)
    model.removeDraft(model.drafts[0].id)
    #expect(!model.holdsReload)
    #if os(macOS)
        #expect(!AppActivity.shared.marks.contains("result-test"))
    #endif
    model.overallNote = "note"
    #expect(model.holdsReload)
    model.releaseHold()
    #if os(macOS)
        #expect(!AppActivity.shared.marks.contains("result-test"))
    #endif
}

@Test func decodesTheSendBackAnswer() throws {
    let r = try HubJSON.decoder.decode(SendBack.Result.self, from: Data(#"{"taskId":"t2","comments":3}"#.utf8))
    #expect(r.taskId == "t2" && r.comments == 3)
}

@Test func theOlderBareScreenshotIdsStillDecode() throws {
    let json = #"{"task":{"id":"t","projectId":"p","projectName":"Atlas","brief":"b","state":"passed","finishedAt":null,"commit":null,"branch":null,"merged":null},"checks":[],"files":[],"screenshots":["p9"]}"#
    let r = try HubJSON.decoder.decode(TaskResult.self, from: Data(json.utf8))
    #expect(r.screenshots.map(\.picture) == ["p9"] && r.screenshots[0].name.isEmpty)
    #expect(r.comments.isEmpty && r.screenshotNote == nil)
}

@MainActor
@Test func theLineIndexFollowsDraftsAddedAndRemoved() throws {
    let model = ResultModel(result: try fixtureResult(), ships: [], holdKey: "result-test-index")
    let a = LineKey(file: "a.ts", line: 3, side: "new")
    let b = LineKey(file: "a.ts", line: 4, side: "new")
    model.addDraft(.line(a), "one")
    model.addDraft(.line(a), "two")
    model.addDraft(.line(b), "other")
    model.addDraft(.screenshot("p1"), "picture")
    #expect(model.drafts(on: a).map(\.text) == ["one", "two"])
    #expect(model.drafts(on: b).map(\.text) == ["other"])
    #expect(model.draftsByLine.count == 2)
    model.removeDraft(model.drafts(on: a)[0].id)
    #expect(model.drafts(on: a).map(\.text) == ["two"])
    #expect(model.sentComments(on: b).isEmpty)
}

@Test @MainActor func aComposerTakesFocusOnceWhenOpened() throws {
    let model = ResultModel(result: try fixtureResult(), ships: [], holdKey: "result-test-focus")
    let key = LineKey(file: "a.ts", line: 3, side: "new")
    model.toggleComposer(key)
    #expect(model.composerWantsFocus)
    model.toggleComposer(key)
    #expect(!model.composerWantsFocus, "closing it asks for no focus")
}
