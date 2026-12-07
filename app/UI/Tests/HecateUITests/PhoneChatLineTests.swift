import Foundation
import Testing
@testable import HecateUI

private func project(_ state: ProjectState, doing: String? = nil, lastDone: String? = nil, verdict: String? = nil, endReason: String? = nil) throws -> ProjectRow {
    var v = ""
    if let verdict { v = #","verdict":{"result":"\#(verdict)","text":"the check said so.","at":"2026-12-06T04:26:38.977Z"}"# }
    let json = """
    {"id":"p","name":"Sample","state":"\(state.rawValue)","stateAt":"2026-12-06T04:26:38.977Z",
     "doing":\(doing.map { "\"\($0)\"" } ?? "null"),"lastDone":\(lastDone.map { "\"\($0)\"" } ?? "null"),
     "endReason":\(endReason.map { "\"\($0)\"" } ?? "null"),
     "needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0,"budgetUsd":null\(v)}
    """
    return try HubJSON.decoder.decode(ProjectRow.self, from: Data(json.utf8))
}

private func question(_ title: String) throws -> InboxItem {
    let json = """
    {"id":"i","projectId":"p","kind":"question","title":"\(title)","options":[],"defaultLabel":"","status":"open",
     "usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z"}
    """
    return try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
}

@Test func anOpenQuestionLeadsTheLine() throws {
    let p = try project(.waiting, doing: "Writing tests")
    #expect(try PhoneChatLine.preview(p, asking: question("Use the system setting?")) == "Asks: Use the system setting?")
}

@Test func theLineSaysWhereEachStateStands() throws {
    #expect(try PhoneChatLine.preview(project(.failed, endReason: "missing secret"), asking: nil) == "Failed: missing secret")
    #expect(try PhoneChatLine.preview(project(.failed, lastDone: "Built it"), asking: nil) == "Failed: Built it")
    #expect(try PhoneChatLine.preview(project(.queued, doing: "Update the notes"), asking: nil) == "Queued · Update the notes")
    #expect(try PhoneChatLine.preview(project(.queued), asking: nil) == "Queued")
    #expect(try PhoneChatLine.preview(project(.working, doing: "Fixing the parser"), asking: nil) == "Fixing the parser")
    #expect(try PhoneChatLine.preview(project(.checking, doing: "Reading the diff"), asking: nil) == "Checking · Reading the diff")
    #expect(try PhoneChatLine.preview(project(.stopped), asking: nil) == "Stopped")
    #expect(try PhoneChatLine.preview(project(.waiting), asking: nil) == "Waiting on you")
}

@Test func aFinishedProjectShowsItsVerdict() throws {
    #expect(try PhoneChatLine.preview(project(.done, verdict: "pass"), asking: nil) == "Verdict passed · Ready to ship")
    #expect(try PhoneChatLine.preview(project(.done, verdict: "fail"), asking: nil) == "Verdict failed: the check said so.")
    #expect(try PhoneChatLine.preview(project(.done, lastDone: "Wrote the notes"), asking: nil) == "Wrote the notes")
    #expect(try PhoneChatLine.preview(project(.idle), asking: nil) == "No conversation yet")
}

@Test func timesAreShort() {
    let now = Date(timeIntervalSince1970: 1_000_000)
    #expect(PhoneChatLine.short(now.addingTimeInterval(-20), now: now) == "now")
    #expect(PhoneChatLine.short(now.addingTimeInterval(-120), now: now) == "2m")
    #expect(PhoneChatLine.short(now.addingTimeInterval(-3 * 3600), now: now) == "3h")
    #expect(PhoneChatLine.short(now.addingTimeInterval(-2 * 86400), now: now) == "2d")
    #expect(PhoneChatLine.short(now.addingTimeInterval(-15 * 86400), now: now) == "2w")
}

@Test func theHeaderAndOrchestratorLines() {
    #expect(PhoneChatLine.spend(month: 4.12, cap: 25) == "$4.12 / $25")
    #expect(PhoneChatLine.spend(month: 4.12, cap: 25.5) == "$4.12 / $25.50")
    #expect(PhoneChatLine.activeTasks(0) == nil)
    #expect(PhoneChatLine.activeTasks(1) == "1 active task")
    #expect(PhoneChatLine.activeTasks(2) == "2 active tasks")
    let chat = [ChatMessage(id: "1", at: .now, from: "owner", text: "Hi"),
                ChatMessage(id: "2", at: .now, from: "orchestrator", text: "On it.\nMore."),
                ChatMessage(id: "3", at: .now, from: "step", text: "Started agent")]
    #expect(PhoneChatLine.orchestratorPreview(chat) == "On it.")
    #expect(PhoneChatLine.orchestratorPreview([]) == "Ask for anything")
}
