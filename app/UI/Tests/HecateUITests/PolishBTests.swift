import Foundation
import Testing
@testable import HecateUI

@Test func ideaSizeBadgeReadsInWords() {
    #expect(IdeasText.sizeWord("S") == "Small")
    #expect(IdeasText.sizeWord("M") == "Medium")
    #expect(IdeasText.sizeWord("L") == "Large")
    #expect(IdeasText.sizeWord("XL") == "XL")
}

@Test func scheduleTimeRoundTripsThroughThePicker() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "UTC")!
    let day = Date(timeIntervalSince1970: 1_800_000_000)
    for text in ["09:00", "00:05", "23:59", "14:30"] {
        let date = ScheduleDraft.date(fromTime: text, calendar: cal, on: day)
        #expect(ScheduleDraft.timeText(date, calendar: cal) == text)
    }
    // Text that is not a time opens the picker at 09:00.
    #expect(ScheduleDraft.timeText(ScheduleDraft.date(fromTime: "late", calendar: cal, on: day), calendar: cal) == "09:00")
    #expect(ScheduleDraft.timeText(ScheduleDraft.date(fromTime: "25:00", calendar: cal, on: day), calendar: cal) == "09:00")
}

@Test func scheduleDraftTimeDateSetsTheText() {
    var draft = ScheduleDraft()
    draft.timeDate = ScheduleDraft.date(fromTime: "07:45")
    #expect(draft.time == "07:45" && draft.timeValid)
}

@Test func failedStepIsRedOnlyOnce() {
    typealias S = GraphTask.Stage
    let stages = [S(key: .brief, status: .done), S(key: .work, status: .done), S(key: .check, status: .failed), S(key: .done, status: .failed)]
    let shown = LoopStepperA.shown(stages).map(\.status)
    #expect(shown == [.done, .done, .failed, .pending])
}

#if os(macOS)
    @Test func boardBadgeSaysQuestions() {
        #expect(SidebarText.questionBadge(1) == "1 question")
        #expect(SidebarText.questionBadge(4) == "4 questions")
    }
#endif

private func askEvent(_ seq: Int, _ kind: String, _ data: String) throws -> HubEvent {
    try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":\#(seq),"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"\#(kind)","data":\#(data)}"#.utf8))
}

@Test func askingAQuestionIsNotShownAsAnErrorOrARefusal() throws {
    let events = try [
        askEvent(1, "tool_use", #"{"role":"worker","name":"AskUserQuestion","summary":"Use AskUserQuestion"}"#),
        askEvent(2, "tool_result", #"{"role":"worker","text":"PreToolUse:AskUserQuestion hook error: Hecate has put this to the owner.","isError":true}"#),
        askEvent(3, "inbox_opened", #"{"itemId":"i1","kind":"question","title":"Which greeting?"}"#),
        askEvent(4, "tool_denied", #"{"role":"worker","name":"AskUserQuestion"}"#),
    ]
    let items = Transcript.items(events)
    #expect(items.count == 1)
    guard case .asked = items[0] else { Issue.record("the question row stays"); return }
    // Another tool's result still lands on its own call; another refusal still shows.
    let more = try [
        askEvent(1, "tool_use", #"{"role":"worker","name":"AskUserQuestion","summary":"Use AskUserQuestion"}"#),
        askEvent(2, "tool_result", #"{"role":"worker","text":"hook error","isError":true}"#),
        askEvent(3, "tool_use", #"{"role":"worker","name":"Bash","summary":"Ran ls"}"#),
        askEvent(4, "tool_result", #"{"role":"worker","text":"a.txt","isError":false}"#),
        askEvent(5, "tool_denied", #"{"role":"worker","name":"Bash"}"#),
    ]
    let rows = Transcript.items(more)
    #expect(rows.count == 2)
    if case let .tool(_, title, result, failed) = rows[0] { #expect(title == "Ran ls" && result == "a.txt" && !failed) } else { Issue.record("tool row") }
    // In activity lists a question put to him is calm, a refused tool is red.
    #expect(EventText.line(events[3]).title == "Asked you a question")
    #expect(EventText.tone(events[3]) == .warning)
    #expect(EventText.tone(more[4]) == .danger)
}

private func inboxItem(_ id: String) throws -> InboxItem {
    let json = #"{"id":"\#(id)","projectId":"p","kind":"question","title":"Which greeting?","options":[],"defaultLabel":"","status":"open","usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z"}"#
    return try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
}

@Test func anOpenQuestionShowsOnceInTheConversation() throws {
    let shown = Transcript.items(try [askEvent(1, "inbox_opened", #"{"itemId":"i1","kind":"question","title":"Which greeting?"}"#)])
    let open = try [inboxItem("i1"), inboxItem("i2")]
    // i1 is already a card in the transcript; i2 has no row there and still shows below.
    #expect(Transcript.unlisted(open, shown: shown).map(\.id) == ["i2"])
    #expect(Transcript.unlisted(open, shown: []).map(\.id) == ["i1", "i2"])
    // An answered row is not a card, so a question open again (not answered) is not hidden by it.
    let answered = Transcript.items(try [
        askEvent(1, "inbox_opened", #"{"itemId":"i1","kind":"question","title":"t"}"#),
        askEvent(2, "inbox_answered", #"{"itemId":"i1","answer":"Hello"}"#),
    ])
    #expect(Transcript.unlisted(open, shown: answered).map(\.id) == ["i1", "i2"])
}

@Test func suggestedAnswerIsMarkedOnce() {
    #expect(AnswerLabel.shown("Hello (Recommended)", suggested: true) == "Hello (suggested)")
    #expect(AnswerLabel.shown("Hello (Recommended)", suggested: false) == "Hello")
    #expect(AnswerLabel.shown("Hello", suggested: true) == "Hello (suggested)")
    #expect(AnswerLabel.shown("Howdy", suggested: false) == "Howdy")
    #expect(AnswerLabel.shown("(Recommended)", suggested: false) == "(Recommended)")
}
