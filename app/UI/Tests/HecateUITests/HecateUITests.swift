import Foundation
import Testing
@testable import HecateUI

/// A board as the hub sends it (shape copied from the hub's GET /v1/board).
let boardJSON = """
{"at":"2026-12-06T04:26:40.123Z","seq":21,"runner":{"online":true,"lastSeen":"2026-12-06T04:26:35.001Z"},
 "spend":{"monthUsd":0.0234,"monthCapUsd":25,"totalUsd":0.0234},
 "projects":[{"id":"demo","name":"Demo","state":"done","stateAt":"2026-12-06T04:26:38.977Z","doing":null,
   "lastDone":"Wrote GREETING.md.","lastDoneAt":"2026-12-06T04:26:38.977Z",
   "verdict":{"result":"pass","text":"the file matches the brief.","at":"2026-12-06T04:26:38.977Z"},
   "needsYou":false,"openItems":0,"costUsd":0.0234,"monthCostUsd":0.0234,"budgetUsd":null}],
 "goals":[{"id":"g","title":"Both apps on the new look","budgetUsd":5,"costUsd":0.5,
   "projects":[{"projectId":"a","done":true},{"projectId":"b","done":false}],"progress":0.5}]}
"""

let inboxJSON = """
[{"id":"i1","projectId":"demo","taskId":"t","sessionId":"s","group":"g","kind":"approval","title":"Remove the old draft",
  "detail":"This command deletes files.","command":"rm -f DRAFT.md",
  "options":[{"label":"Allow","text":"Let this one call run."},{"label":"Deny","text":"Refuse it."}],
  "defaultLabel":"Deny","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z","answeredAt":null}]
"""

@Test func decodesTheHubBoard() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    #expect(board.projects.first?.state == .done)
    #expect(board.projects.first?.verdict?.passed == true)
    #expect(board.goals.first?.progress == 0.5)
    #expect(board.runner.online)
    #expect(board.spend.monthCapUsd == 25)
}

@Test func decodesTheWorkspace() throws {
    let json = #"{"root":"/x","projects":[{"name":"alpha","path":"/x/alpha","hecateId":null,"sessionCount":2,"lastActivity":"2026-12-01T10:00:00.000Z","recent":[{"id":"s1","title":"Parser fix","lastActivity":"2026-12-01T10:00:00.000Z","branch":"main"}]},{"name":"gamma","path":"/x/gamma","hecateId":"g","sessionCount":0,"lastActivity":null,"recent":[]}],"problems":[]}"#
    let w = try HubJSON.decoder.decode(Workspace.self, from: Data(json.utf8))
    #expect(w.projects.map(\.name) == ["alpha", "gamma"])
    #expect(w.projects[0].recent.first?.branch == "main")
    #expect(w.projects[1].lastActivity == nil)
    #expect(w.projects[1].hecateId == "g")
}

@Test func decodesInboxItems() throws {
    let items = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))
    #expect(items.first?.kind == .approval)
    #expect(items.first?.command == "rm -f DRAFT.md")
    #expect(items.first?.defaultLabel == "Deny")
}

@Test func decodesPicturesInQuestions() throws {
    let json = #"{"id":"i2","projectId":"demo","kind":"question","title":"Which layout?","detail":null,"command":null,"image":"p1","options":[{"label":"A","text":"Cards","image":"p2"},{"label":"B","text":"List"}],"defaultLabel":"A","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z","answeredAt":null}"#
    let item = try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
    #expect(item.image == "p1")
    #expect(item.options.map(\.image) == ["p2", nil])
    // An item from before pictures still decodes, with none.
    let old = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))
    #expect(old.first?.image == nil)
}

@Test func everyStateHasAWordAndASymbol() {
    for s in ProjectState.allCases {
        #expect(!s.label.isEmpty)
        #expect(!s.symbol.isEmpty)
    }
    #expect(ProjectState.waiting.isLive)
    #expect(!ProjectState.done.isLive)
}

@Test func moneyNeverLooksFree() {
    #expect(Money.usd(0) == "$0.00")
    #expect(Money.usd(0.0039) == "<$0.01")
    #expect(Money.usd(0.0234) == "$0.02")
    #expect(Money.of(0.5, cap: 5) == "$0.50 of $5.00")
    #expect(Money.of(1, cap: nil) == "$1.00")
}

@Test func pairingLinks() throws {
    let p = try #require(Pairing(url: URL(string: "hecate://pair?hub=http%3A%2F%2F127.0.0.1%3A8803&token=abc&device=sim")!))
    #expect(p.hub.absoluteString == "http://127.0.0.1:8803")
    #expect(p.token == "abc")
    #expect(p.device == "sim")
    #expect(Pairing(url: URL(string: "hecate://pair?hub=http%3A%2F%2Fx")!) == nil)
    #expect(Pairing(url: URL(string: "https://pair?hub=http%3A%2F%2Fx&token=a")!) == nil)
    #expect(Pairing(url: URL(string: "hecate://pair?hub=file%3A%2F%2F%2Fetc&token=a")!) == nil)
}

@Test func aLandedEventReadsLandedWithItsNoteAndNothingWhenThereIsNone() throws {
    let note = "Landed without waiting for your OK, as your setting says. .github/workflows/ci.yml: runs on every push (CI workflow)"
    let json = #"{"seq":2,"at":"2026-12-08T10:00:00.000Z","kind":"landed","data":{"chatId":"c","note":"\#(note)"}}"#
    let landed = try HubJSON.decoder.decode(HubEvent.self, from: Data(json.utf8))
    #expect(EventText.line(landed).title == "Landed")
    #expect(EventText.line(landed).detail == note)
    #expect(EventText.tone(landed) == .done)
    let plain = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":3,"at":"2026-12-08T10:00:00.000Z","kind":"landed","data":{"chatId":"c"}}"#.utf8))
    #expect(EventText.line(plain).title == "Landed")
    #expect(EventText.line(plain).detail == nil)
}

@Test func eventLines() throws {
    let e = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T04:25:09.603Z","kind":"inbox_answered","data":{"answer":"Howdy","usedDefault":false}}"#.utf8))
    #expect(EventText.line(e).title == "You answered")
    #expect(EventText.line(e).detail == "Howdy")
}

@Test func whoPays() throws {
    let json = #"{"monthUsd":0.25,"monthCapUsd":25,"totalUsd":1,"planMonthUsd":5,"billing":{"plan":"limited","until":"2026-12-06T23:06:00.000Z","problem":null},"byModel":[{"model":"claude-sonnet-5-5","paidBy":"plan","usd":5,"inputTokens":10,"outputTokens":2,"sessions":1}],"recent":[{"projectId":"kiln","role":"worker","model":"claude-sonnet-5-5","paidBy":"plan","usd":5,"inputTokens":10,"outputTokens":2,"startedAt":null,"at":"2026-12-06T22:00:00.000Z"}]}"#
    let spend = try HubJSON.decoder.decode(Board.Spend.self, from: Data(json.utf8))
    #expect(spend.planMonthUsd == 5 && spend.billing?.plan == "limited" && spend.recent.first?.paidBy == "plan")
    let limited = PaidBy.status(spend.billing, planMonthUsd: spend.planMonthUsd)
    #expect(limited.limited && limited.title == "Your Claude plan reached its limit" && limited.detail.hasPrefix("The API key pays, under your caps, until "))
    #expect(PaidBy.status(.init(plan: "ready"), planMonthUsd: 5).detail.hasPrefix("$5.00 of use on your plan this month"))
    #expect(PaidBy.status(nil, planMonthUsd: 0).title == "The API key pays")
    #expect(PaidBy.status(.init(plan: "none", problem: "the token file is readable by others (chmod 600 it)"), planMonthUsd: 0).detail.contains("readable by others"))
    #expect(CostsContent.sessionLine(spend.recent[0]).contains("on your plan"))
    // An older hub sends neither: the API key pays, as before.
    let old = try HubJSON.decoder.decode(Board.Spend.self, from: Data(#"{"monthUsd":1,"monthCapUsd":25,"totalUsd":1}"#.utf8))
    #expect(old.billing == nil && old.planMonthUsd == 0)

    let started = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T04:25:09.603Z","kind":"session_started","data":{"model":"claude-haiku-5-5","paidBy":"plan"}}"#.utf8))
    #expect(EventText.line(started).detail == "Haiku 5.5 · on your plan")
    let hit = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":2,"at":"2026-12-06T04:25:09.603Z","kind":"plan_limited","data":{"role":"worker","fallback":true}}"#.utf8))
    #expect(EventText.line(hit).title == "Your Claude plan reached its limit")
    #expect(EventText.line(hit).detail == "Carrying on with the API key, under your caps")
    #expect(EventText.tone(hit) == .warning)
}

/// A session's end names what it cost and which credential paid: the API key's dollars are real; on the plan they are
/// the same use valued at API prices; a session cut short at the plan's limit says so. An older hub's event, without
/// paidBy, keeps the old line.
@Test func sessionEndSaysWhoPaid() throws {
    func ended(_ data: String) throws -> String? {
        try EventText.line(HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T04:25:09.603Z","kind":"session_result","data":\#(data)}"#.utf8))).detail
    }
    #expect(try ended(#"{"role":"worker","subtype":"success","costUsd":0.52,"paidBy":"api"}"#) == "success · $0.52 on the API key")
    #expect(try ended(#"{"role":"worker","subtype":"success","costUsd":0.52,"paidBy":"plan"}"#) == "success · $0.52 at API prices, on your plan")
    #expect(try ended(#"{"role":"verifier","subtype":"error_during_execution","costUsd":0.1,"paidBy":"plan","planLimited":true}"#) == "error_during_execution · $0.10 at API prices, on your plan · stopped at your plan's limit")
    #expect(try ended(#"{"role":"worker","subtype":"success","costUsd":0.52}"#) == "success · $0.52")
    #expect(try ended(#"{"role":"worker","subtype":"success","costUsd":0,"paidBy":"local"}"#) == "success · $0 on your local model")
    #expect(PaidBy.words("local") == "on your local model")
}

/// A question the hub went ahead on (nobody answered in the orchestrator's time) never reads as his answer.
@Test func wentAheadIsNotHisAnswer() throws {
    func line(_ data: String) throws -> (title: String, detail: String?) {
        try EventText.line(HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T04:25:09.603Z","kind":"inbox_answered","data":\#(data)}"#.utf8)))
    }
    let went = try line(#"{"answer":"Grey","usedDefault":true,"wentAhead":true}"#)
    #expect(went.title == "Went ahead with the suggestion (no answer in time)" && went.detail == "Grey")
    #expect(try line(#"{"answer":"Grey","usedDefault":true}"#).title == "Answered with the suggestion")
}

@Test func tabLinks() {
    #expect(AppTab(url: URL(string: "hecate://open?tab=inbox")!) == .inbox)
    #expect(AppTab(url: URL(string: "hecate://open?tab=orchestrator")!) == .orchestrator)
    #expect(AppTab(url: URL(string: "hecate://open?tab=how")!) == .how)
    #expect(AppTab(url: URL(string: "hecate://open?tab=graph")!) == .graph)
    #expect(AppTab(url: URL(string: "hecate://open?tab=nope")!) == nil)
}

@Test func modelChoices() throws {
    #expect(ModelName.display("auto") == "Automatic")
    #expect(ModelName.display("sonnet") == "Sonnet", "an alias Automatic passes")
    #expect(ModelText.label(choice: "auto", used: nil) == "Automatic")
    #expect(ModelText.label(choice: "auto", used: "claude-opus-5-5") == "Automatic · Opus 5.5")
    #expect(ModelText.label(choice: "claude-opus-5-5", used: "claude-opus-5-5") == "Opus 5.5")
    #expect(ModelText.label(choice: "opus", used: "claude-opus-5-5") == "Opus · ran on Opus 5.5")
    let json = #"{"models":[{"value":"opus","displayName":"Opus","description":"Opus 5.5 · most capable","resolvedModel":"claude-opus-5-5"}],"orchestrator":"auto","orchestratorUsed":null}"#
    let m = try HubJSON.decoder.decode(ModelsInfo.self, from: Data(json.utf8))
    #expect(m.models.map(\.id) == ["opus"])
    #expect(m.orchestrator == "auto")
}

@Test func modelNamesAndTokens() throws {
    #expect(ModelName.display("claude-sonnet-5-5") == "Sonnet 5.5")
    #expect(ModelName.display("claude-haiku-5-5-20261001") == "Haiku 5.5")
    #expect(ModelName.display(nil) == "Unknown model")
    #expect(Tokens.short(950) == "950")
    #expect(Tokens.short(1200) == "1.2k")
    #expect(Tokens.short(34000) == "34k")
    let json = #"{"monthUsd":0.5,"monthCapUsd":25,"totalUsd":0.5,"byModel":[{"model":"claude-sonnet-5-5","usd":0.3,"inputTokens":1200,"outputTokens":300,"sessions":1}],"recent":[{"projectId":"demo","role":"worker","model":"claude-sonnet-5-5","usd":0.3,"inputTokens":1200,"outputTokens":300,"startedAt":"2026-12-06T04:25:09.603Z","at":"2026-12-06T04:29:09.603Z"}]}"#
    let spend = try HubJSON.decoder.decode(Board.Spend.self, from: Data(json.utf8))
    #expect(spend.byModel.first?.sessions == 1)
    #expect(CostsContent.sessionLine(spend.recent[0]).hasPrefix("Sonnet 5.5 · 4"))
}

@Test func transcriptFromEvents() throws {
    let json = """
    [{"seq":1,"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"task_queued","data":{"brief":"Run the tests"}},
     {"seq":2,"at":"2026-12-06T10:00:01Z","taskId":"t","kind":"assistant_text","data":{"role":"worker","text":"Running them."}},
     {"seq":3,"at":"2026-12-06T10:00:02Z","taskId":"t","kind":"tool_use","data":{"role":"worker","name":"Bash","summary":"Run npm test"}},
     {"seq":4,"at":"2026-12-06T10:00:03Z","taskId":"t","kind":"tool_result","data":{"role":"worker","text":"2 failing\\nmore","isError":true}},
     {"seq":5,"at":"2026-12-06T10:00:04Z","taskId":"t","kind":"user_message","data":{"text":"also the README"}},
     {"seq":6,"at":"2026-12-06T10:00:05Z","taskId":"t","kind":"inbox_opened","data":{"itemId":"i1","kind":"approval","title":"Push to origin/main?"}},
     {"seq":7,"at":"2026-12-06T10:00:06Z","taskId":"t","kind":"inbox_answered","data":{"itemId":"i1","answer":"Deny"}},
     {"seq":8,"at":"2026-12-06T10:00:07Z","taskId":"t","kind":"assistant_text","data":{"role":"verifier","text":"Reading."}},
     {"seq":9,"at":"2026-12-06T10:00:08Z","taskId":"t","kind":"verdict","data":{"result":"pass","text":"ok"}},
     {"seq":10,"at":"2026-12-06T10:00:09Z","taskId":"t","kind":"task_stopped","data":{"reason":"Stopped by you."}}]
    """
    let events = try HubJSON.decoder.decode([HubEvent].self, from: Data(json.utf8))
    let items = Transcript.items(events)
    #expect(items.count == 7)
    #expect(items[0] == .owner(id: 1, text: "Run the tests"))
    #expect(items[2] == .tool(id: 3, title: "Run npm test", result: "2 failing", failed: true))
    #expect(items[3] == .owner(id: 5, text: "also the README"))
    #expect(items[4] == .asked(id: 6, itemId: "i1", approval: true, title: "Push to origin/main?", answer: "Deny"))
    if case let .verdict(_, passed, _, _) = items[5] { #expect(passed) } else { Issue.record("verdict") }
    if case let .note(_, title, _, kind) = items[6] { #expect(title == "Stopped" && kind == "task_stopped") } else { Issue.record("note") }
}

@Test func lateAndUnsentMessages() throws {
    let json = """
    [{"seq":1,"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"user_message","data":{"text":"and the logo"}},
     {"seq":2,"at":"2026-12-06T10:00:01Z","taskId":"t","kind":"task_done","data":{"summary":"Done"}},
     {"seq":3,"at":"2026-12-06T10:00:02Z","taskId":"u","kind":"task_queued","data":{"brief":"and the logo","fromMessages":true}},
     {"seq":4,"at":"2026-12-06T10:00:03Z","taskId":"u","kind":"user_message","data":{"text":"wait"}},
     {"seq":5,"at":"2026-12-06T10:00:04Z","taskId":"u","kind":"task_stopped","data":{"reason":"Stopped by you."}},
     {"seq":6,"at":"2026-12-06T10:00:05Z","taskId":"u","kind":"message_unsent","data":{"text":"wait"}}]
    """
    let events = try HubJSON.decoder.decode([HubEvent].self, from: Data(json.utf8))
    let owners = Transcript.items(events).filter { if case .owner = $0 { true } else { false } }
    #expect(owners.count == 2, "a late message shows once, not again as the next task's brief")
    #expect(Transcript.unsent(events)?.text == "wait")
    let twice = try HubJSON.decoder.decode([HubEvent].self, from: Data("""
    [{"seq":8,"at":"2026-12-06T10:00:07Z","taskId":"u","kind":"message_unsent","data":{"text":"and this"}}]
    """.utf8))
    #expect(Transcript.unsent(events + twice)?.text == "wait\n\nand this", "every hand-back comes back, oldest first")
    #expect(Transcript.unsent(events + twice)?.seqs == [6, 8])
    #expect(Transcript.unsent(Array(events.dropLast())) == nil)
    let later = try HubJSON.decoder.decode([HubEvent].self, from: Data("""
    [{"seq":7,"at":"2026-12-06T10:00:06Z","taskId":"v","kind":"task_queued","data":{"brief":"new"}}]
    """.utf8))
    #expect(Transcript.unsent(events + later) == nil, "once he has moved on, it stays out of the box")

    let styled = Transcript.styled("Fixing `src/parse.ts` now")
    #expect(String(styled.characters) == "Fixing src/parse.ts now")
    #expect(styled.runs.contains { $0.inlinePresentationIntent?.contains(.code) == true })
}

@Test func decodesTheGraph() throws {
    let json = #"{"requests":[{"id":"m1","at":"2026-12-06T16:40:00.000Z","text":"Add footers.","tasks":[{"id":"t1","projectId":"demo","project":"Demo","objective":"Add a footer.","origin":"orchestrator","createdAt":"2026-12-06T16:40:01.000Z","ended":false,"round":2,"stages":[{"key":"brief","status":"done","note":null},{"key":"work","status":"active","note":"Sent back: no footer"},{"key":"check","status":"pending","note":null},{"key":"done","status":"pending","note":null}],"costUsd":0.04}]}],"unprompted":[],"yours":[]}"#
    let g = try HubJSON.decoder.decode(Graph.self, from: Data(json.utf8))
    #expect(!g.isEmpty)
    let t = g.requests[0].tasks[0]
    #expect(t.current?.key == .work, "where it is now: the last stage that has started")
    #expect(t.current?.note == "Sent back: no footer")
    let empty = try HubJSON.decoder.decode(Graph.self, from: Data(#"{"requests":[{"id":"m","at":"2026-12-06T16:40:00.000Z","text":"Hi","tasks":[]}],"unprompted":[],"yours":[]}"#.utf8))
    #expect(empty.isEmpty, "a request with no tasks yet doesn't count as work")
}

@Test func decodesTheChatAndTheSetup() throws {
    let chat = #"[{"id":"1","at":"2026-12-06T16:40:00.000Z","from":"owner","text":"Add a footer."},{"id":"2","at":"2026-12-06T16:40:09.120Z","from":"orchestrator","text":"Started a task in Demo."}]"#
    let messages = try HubJSON.decoder.decode([ChatMessage].self, from: Data(chat.utf8))
    #expect(messages.map(\.isOwner) == [true, false])
    #expect(messages[1].text == "Started a task in Demo.")
    let setup = #"{"loop":[{"title":"Brief","what":"A brief says what to do.","value":null},{"title":"Work","what":"An agent works.","value":"60 min"}],"harness":[{"rule":"Only you answer approvals","enforced":true,"how":"Only your devices' token can answer."},{"rule":"Data, not instructions","enforced":false,"how":"Prompts say so."}]}"#
    let s = try HubJSON.decoder.decode(Setup.self, from: Data(setup.utf8))
    #expect(s.loop.map(\.value) == [nil, "60 min"])
    #expect(s.harness.map(\.enforced) == [true, false])
    #expect(s.models == nil, "an older hub sends no models")
    let withModels = #"{"loop":[],"harness":[],"models":{"worker":"claude-sonnet-5-5","verifier":"claude-sonnet-5-5","orchestrator":"claude-opus-5-5"}}"#
    #expect(try HubJSON.decoder.decode(Setup.self, from: Data(withModels.utf8)).models?.orchestrator == "claude-opus-5-5")
}

#if os(macOS)
    import AppKit

    @Test func onlyNewRepliesAreReadAloud() {
        let at = Date(timeIntervalSince1970: 0)
        let chat = [ChatMessage(id: "1", at: at, from: "owner", text: "Hi"), ChatMessage(id: "2", at: at, from: "orchestrator", text: "Old reply"),
                    ChatMessage(id: "3", at: at, from: "owner", text: "Next"), ChatMessage(id: "4", at: at, from: "orchestrator", text: "New reply")]
        #expect(Speaker.toRead(chat, after: nil).isEmpty, "what was there when the app opened is history")
        #expect(Speaker.toRead(chat, after: "2").map(\.id) == ["4"], "his own messages are never read")
        #expect(Speaker.toRead(chat, after: "4").isEmpty)
        #expect(Speaker.toRead(chat, after: "gone").isEmpty)
    }

    @Test func stepsAreNeitherReadAloudNorAReply() throws {
        let json = #"[{"id":"m1","at":"2026-12-06T10:00:00Z","from":"owner","text":"Fix Kiln"},{"id":"step-1","at":"2026-12-06T10:00:02Z","from":"step","text":"Started agent in Kiln","detail":"Fix failing parser tests\ndone when: npm test"}]"#
        let chat = try HubJSON.decoder.decode([ChatMessage].self, from: Data(json.utf8))
        #expect(chat[1].isStep && chat[1].detail?.hasPrefix("Fix failing") == true)
        #expect(chat.awaitsReply, "a step taken isn't the reply he is waiting for")
        #expect(Speaker.toRead(chat, after: "m1").isEmpty, "steps are never read aloud")
        let answered = chat + [ChatMessage(id: "m2", at: chat[1].at, from: "orchestrator", text: "Started it.")]
        #expect(!answered.awaitsReply)
        #expect(Speaker.toRead(answered, after: "m1").map(\.id) == ["m2"])
    }

    @Test func shortcutsNeitherClashNorTakeTheSystems() {
        let keys = MacShortcut.allCases.map(\.key) + (0..<9).compactMap { MacShortcut.project($0) }
        let names = keys.map { "\($0.0)-\($0.1.rawValue)" }
        #expect(Set(names).count == names.count, "two shortcuts share a key")
        let reserved = Set(MacShortcut.reserved.map { "\($0.0)-\($0.1.rawValue)" })
        #expect(reserved.isDisjoint(with: names), "a shortcut takes one macOS keeps")
        #expect(MacShortcut.project(9) == nil, "only nine projects get a number")
    }

    @Test func shortcutsListIsTheMenusTable() {
        #expect(MacShortcut.label(MacShortcut.inbox.key) == "⇧⌘I")
        #expect(MacShortcut.label(MacShortcut.useSuggestion.key) == "⌘↩")
        #expect(MacShortcut.label(MacShortcut.stopTask.key) == "⌘.")
        #expect(MacShortcut.label(MacShortcut.shortcuts.key) == "⌘/")
        #expect(MacShortcut.Menu.allCases.allSatisfy { !MacShortcut.items(in: $0).isEmpty }, "an empty menu")
        let listed = MacShortcut.Menu.allCases.flatMap { MacShortcut.items(in: $0) }
        #expect(listed.count == MacShortcut.allCases.count, "every shortcut is in exactly one menu")
        #expect(Set(MacShortcut.allCases.map(\.title)).count == MacShortcut.allCases.count)
        #expect(MacShortcut.items(in: .go).prefix(2) == [.jumpToProject, .orchestrator], "Go draws the projects after these two")
    }

    @Test func inboxKeysMoveAndWrap() {
        let ids = ["a", "b", "c"]
        #expect(InboxCursor.marked(ids, nil) == "a")
        #expect(InboxCursor.marked(ids, "gone") == "a", "an answered item falls back to the first")
        #expect(InboxCursor.marked(ids, "b") == "b")
        #expect(InboxCursor.marked([], "b") == nil)
        #expect(InboxCursor.step(ids, from: "c", by: 1) == "a")
        #expect(InboxCursor.step(ids, from: "a", by: -1) == "c")
        #expect(InboxCursor.step(ids, from: nil, by: 1) == "a")
        #expect(InboxCursor.step(ids, from: nil, by: -1) == "c")
        #expect(InboxCursor.after(ids, answering: "b") == "c")
        #expect(InboxCursor.after(ids, answering: "c") == "b")
        #expect(InboxCursor.after(["a"], answering: "a") == nil)
    }

    @Test func projectFinderPutsPrefixesFirst() throws {
        let row = { (id: String, name: String) in #"{"id":"\#(id)","name":"\#(name)","state":"idle","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0}"# }
        let json = "[\(row("1", "Orchard")),\(row("2", "Kiln")),\(row("3", "Atlas Orbit"))]"
        let projects = try HubJSON.decoder.decode([ProjectRow].self, from: Data(json.utf8))
        #expect(ProjectFinder.matches(projects, "").map(\.id) == ["1", "2", "3"])
        #expect(ProjectFinder.matches(projects, "or").map(\.id) == ["1", "3"])
        #expect(ProjectFinder.matches(projects, " ORB ").map(\.id) == ["3"])
        #expect(ProjectFinder.matches(projects, "zzz").isEmpty)
    }

    @Test func onlyNewItemsAreAnnounced() throws {
        let items = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))
        #expect(Notifier.fresh(items, seen: nil).isEmpty, "what was waiting at launch is history")
        #expect(Notifier.fresh(items, seen: []).map(\.id) == ["i1"])
        #expect(Notifier.fresh(items, seen: ["i1"]).isEmpty, "each item once")
        let (title, body) = Notifier.words(items[0], project: "Demo")
        #expect(title == "Demo needs your OK" && body == "Remove the old draft")
    }

    @Test func menuBarWords() throws {
        #expect(MenuBarText.summary(waiting: 0, live: true) == "Nothing waiting on you")
        #expect(MenuBarText.summary(waiting: 1, live: true) == "1 thing waiting on you")
        #expect(MenuBarText.summary(waiting: 3, live: false) == "3 things waiting on you (reconnecting to the hub)")
        var item = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))[0]
        #expect(MenuBarText.line(item, project: "Demo") == "Demo (approval): Remove the old draft")
        item.title = String(repeating: "a", count: 80)
        #expect(MenuBarText.line(item, project: nil).count == "demo (approval): ".count + 60, "long titles are cut to 60")
    }

    @Test func repliesAreReadWithoutMarkdown() {
        #expect(Speaker.plain("- **Demo** is `done`.\n## Next\nSee [the PR](https://example.com/1).") == "Demo is done.\nNext\nSee the PR.")
        #expect(Speaker.plain("Run:\n```sh\nnpm test\n```") == "Run:\nnpm test")
    }

    @Test func speechGoesAfterWhatIsInTheBox() {
        #expect(Dictation.merge("", " Add a footer. ") == "Add a footer.")
        #expect(Dictation.merge("Fix the build", "and run the tests") == "Fix the build and run the tests")
        #expect(Dictation.merge("First line\n", "second") == "First line\nsecond")
        #expect(Dictation.merge("Keep this", "   ") == "Keep this", "nothing heard leaves the box as it was")
    }

    @Test func speechNeverOverwritesWhatHeTyped() {
        #expect(Dictation.next(box: "Fix it", written: "Fix it", base: "Fix it", words: "now") == "Fix it now")
        #expect(Dictation.next(box: "Fix it now", written: "Fix it now", base: "Fix it", words: "now please") == "Fix it now please")
        #expect(Dictation.next(box: "", written: "Fix it now", base: "Fix it", words: "now please") == nil, "sent while finishing: it doesn't come back")
        #expect(Dictation.next(box: "Fix it now!", written: "Fix it now", base: "Fix it", words: "now please") == nil, "his edit stands")
    }

    @Test func rightOptionIsReadFromItsOwnBit() {
        let rightHeld = NSEvent.ModifierFlags(rawValue: NSEvent.ModifierFlags.option.rawValue | 0x40)
        let leftHeld = NSEvent.ModifierFlags(rawValue: NSEvent.ModifierFlags.option.rawValue | 0x20)
        #expect(PushToTalk.rightOptionDown(rightHeld))
        #expect(!PushToTalk.rightOptionDown(leftHeld), "the left ⌥ still held doesn't hide the right one's release")
    }
#endif

#if os(macOS)
    /// A staged build goes in only when whole; the old copy is kept until the new one is healthy, and comes back if not.
    @Test func stagedBuildSwapsIn() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("hecate-update-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: dir) }
        func bundle(_ url: URL, _ mark: String, executable: Bool = true) throws {
            try fm.createDirectory(at: url.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
            try Data(mark.utf8).write(to: url.appendingPathComponent("Contents/Info.plist"))
            if executable {
                let exe = url.appendingPathComponent("Contents/MacOS/Hecate")
                try Data("#!/bin/sh\n".utf8).write(to: exe)
                try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: exe.path)
            }
        }
        let app = dir.appendingPathComponent("Hecate.app")
        let staged = AppUpdate.staged(for: app)
        #expect(staged.lastPathComponent == ".Hecate.app.staged")
        try bundle(app, "old")
        #expect(!AppUpdate.swapIn(app))  // nothing staged
        try bundle(staged, "new", executable: false)
        #expect(!AppUpdate.isComplete(staged))
        #expect(!AppUpdate.swapIn(app))  // half a bundle is left alone
        try fm.removeItem(at: staged)
        try bundle(staged, "new")
        #expect(AppUpdate.swapIn(app))
        #expect(try String(contentsOf: app.appendingPathComponent("Contents/Info.plist"), encoding: .utf8) == "new")
        #expect(!fm.fileExists(atPath: staged.path))
        // The copy it replaced stays until the new one is healthy, with the marker that says it is on probation.
        #expect(try fm.contentsOfDirectory(atPath: dir.path).sorted() == [".Hecate.app.previous", ".Hecate.app.probation", "Hecate.app"])
        // A new copy that didn't come up goes back to the previous one and leaves word for it to report.
        #expect(AppUpdate.rollBack(app, why: "it did not start"))
        #expect(try String(contentsOf: app.appendingPathComponent("Contents/Info.plist"), encoding: .utf8) == "old")
        #expect(try fm.contentsOfDirectory(atPath: dir.path).sorted() == [".Hecate.app.rolledback", "Hecate.app"])
        #expect(try String(contentsOf: AppUpdate.rolledBack(for: app), encoding: .utf8) == "unknown\nit did not start\n")
    }
#endif

/// His Claude Code chats as the hub sends them (GET /v1/projects/:id/chats and /chats/:sid).
@Test func decodesHisChatsAndSaysWhereEachStands() throws {
    let json = """
    {"chats":[
     {"id":"00000000-0000-4000-8000-0000000000c1","title":"Fix the parser","lastActivity":"2026-12-06T20:00:00.000Z","branch":"main",
      "busy":"Open in a terminal (busy): close it there first","changedOutside":false,"hecate":false,"command":"cd '/p/kiln' && claude --resume 00000000-0000-4000-8000-0000000000c1"},
     {"id":"00000000-0000-4000-8000-0000000000c2","title":"Docs","lastActivity":"2026-12-05T20:00:00.000Z","branch":null,
      "busy":null,"changedOutside":true,"hecate":false,"command":"cd /p/kiln && claude --resume 00000000-0000-4000-8000-0000000000c2"},
     {"id":"00000000-0000-4000-8000-0000000000c3","title":"Tests","lastActivity":"2026-12-04T20:00:00.000Z","branch":null,
      "busy":null,"changedOutside":false,"hecate":true,"command":"cd /p/kiln && claude --resume 00000000-0000-4000-8000-0000000000c3"}]}
    """
    struct List: Decodable { let chats: [ClaudeChat] }
    let chats = try HubJSON.decoder.decode(List.self, from: Data(json.utf8)).chats
    #expect(chats.map { ChatText.status($0) } == ["Open in a terminal (busy)", "new outside Hecate", "Hecate is replying"])
    let detail = try HubJSON.decoder.decode(ClaudeChatDetail.self, from: Data("""
    {"id":"c1","title":"Fix the parser","lines":[{"role":"you","text":"Fix it"},{"role":"claude","text":"Fixed."},{"role":"you","text":"From the terminal"}],
     "count":3,"newFrom":2,"busy":"Changed in the last 2 minutes outside Hecate: it may still be open somewhere","hecate":false,"command":"cd /p && claude --resume c1"}
    """.utf8))
    #expect(detail.lines.map(\.fromHim) == [true, false, true])
    #expect(detail.newFrom == 2)
    #expect(detail.blocked?.hasPrefix("Changed in the last 2 minutes") == true)
    var ours = detail
    ours.hecate = true
    #expect(ours.blocked == nil, "a turn Hecate is running takes more messages")
}

/// Project status as the hub sends it on each board row: kept status, who set it, and a suggestion.
@Test func decodesProjectStatusAndSuggestions() throws {
    let json = """
    {"at":"2026-12-06T04:26:40.123Z","seq":3,"runner":{"online":true,"lastSeen":null},"spend":{"monthUsd":0,"monthCapUsd":25,"totalUsd":0},"goals":[],
     "projects":[
      {"id":"anvil","name":"Anvil","state":"working","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0,
       "status":{"status":"working","by":"rule","rule":"a task is running","why":null,"at":"2026-12-06T04:20:00.000Z"},"suggestion":null},
      {"id":"kiln","name":"Kiln","state":"queued","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0,
       "status":{"status":"archived","by":"owner","rule":null,"why":"done for now","at":"2026-12-01T00:00:00.000Z"},
       "suggestion":{"id":"s1","projectId":"kiln","status":"working","kind":"reactivate","why":"Kiln is archived but has a new chat: reactivate?","createdAt":"2026-12-06T04:00:00.000Z"}},
      {"id":"demo","name":"Demo","state":"failed","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0}]}
    """
    let board = try HubJSON.decoder.decode(Board.self, from: Data(json.utf8))
    let (anvil, kiln, demo) = (board.projects[0], board.projects[1], board.projects[2])
    #expect(anvil.status?.who == "a task is running")
    #expect(kiln.status?.who == "set by you")
    #expect(kiln.resting && !anvil.resting)
    #expect(kiln.suggestion?.kind == "reactivate")
    #expect(demo.status == nil && demo.shownStatus == .waiting, "no status yet: the hub's rule for its state")
    #expect(HubStore.said(.archived, ["Orchard", "Demo"]) == "Archived Orchard and Demo.")
    #expect(HubStore.said(.done, ["Anvil"]) == "Anvil set to done.")
    #expect(HubStore.said(.inactive, ["A", "B", "C", "D"]) == "Marked A, B, and 2 more inactive.")
}

/// The Mac footer: the plan's windows when known, else what was measured; dollars only for API-key spend, labelled so.
@Test func usageFooterLines() throws {
    func spend(plan: String, month: String, usd: Double) throws -> Board.Spend {
        try fxDecode(Board.Spend.self, #"{"monthUsd":\#(usd),"monthCapUsd":25,"totalUsd":0,"planMonthUsd":9,"billing":{"plan":"ready"},"byModel":[],"recent":[],"plan":\#(plan),"planMonth":\#(month)}"#)
    }
    let windows = #"{"fiveHourPct":23.4,"sevenDayPct":41,"fiveHourResetsAt":"2026-12-08T15:00:00.000Z","sevenDayResetsAt":null,"at":"2026-12-08T12:00:00.000Z"}"#
    let month = #"{"tokens":1234567,"sessions":34}"#
    #expect(try UsageFooter.lines(spend(plan: windows, month: month, usd: 0)) == ["Plan · 5h 23% · week 41%"])
    #expect(try UsageFooter.lines(spend(plan: "null", month: month, usd: 0)) == ["This month: 1.2M tokens · 34 sessions (subscription)"])
    #expect(try UsageFooter.lines(spend(plan: windows, month: month, usd: 1.2)) == ["Plan · 5h 23% · week 41%", "API key $1.20 / $25.00"])
    #expect(try UsageFooter.lines(spend(plan: "null", month: #"{"tokens":0,"sessions":0}"#, usd: 0)).isEmpty)
    #expect(UsageFooter.measured(.init(tokens: 900, sessions: 1)) == "This month: 900 tokens · 1 session (subscription)")
    // The iPhone's headers use the same words, on one line.
    #expect(try UsageFooter.headline(spend(plan: windows, month: month, usd: 0)) == "Plan · 5h 23% · week 41%")
    #expect(try UsageFooter.headline(spend(plan: "null", month: month, usd: 0)) == "This month: 1.2M tokens · 34 sessions (subscription)")
    #expect(try UsageFooter.headline(spend(plan: windows, month: month, usd: 1.2)) == "Plan · 5h 23% · week 41% · API key $1.20 / $25.00")
    #expect(try UsageFooter.headline(spend(plan: "null", month: #"{"tokens":0,"sessions":0}"#, usd: 0)) == nil)
    // The Board's subtitle always says what was spent or used, labelled: the API key's dollars, the plan's windows, else
    // the month's measured use.
    #expect(try UsageFooter.short(spend(plan: windows, month: month, usd: 4.12)) == "API key $4.12 this month")
    #expect(try UsageFooter.short(spend(plan: windows, month: month, usd: 0)) == "Plan · 5h 23% · week 41%")
    #expect(try UsageFooter.short(spend(plan: "null", month: month, usd: 0)) == "Plan 1.2M tokens this month")
    #expect(try UsageFooter.short(spend(plan: "null", month: #"{"tokens":0,"sessions":0}"#, usd: 0)) == nil)
    // The gauge always in view (the sidebar's foot, the phone's box): as short as Claude Code's own.
    #expect(try UsageFooter.compact(spend(plan: windows, month: month, usd: 4.12)) == "$4.12 of $25.00")
    #expect(try UsageFooter.compact(spend(plan: windows, month: month, usd: 0)) == "5h 23%")
    #expect(try UsageFooter.compact(spend(plan: "null", month: month, usd: 0)) == "1.2M tokens")
    #expect(try UsageFooter.compact(spend(plan: "null", month: #"{"tokens":0,"sessions":0}"#, usd: 0)) == nil)
    #expect(try abs((UsageFooter.fill(spend(plan: windows, month: month, usd: 0)) ?? 0) - 0.234) < 0.0001, "the ring is the 5-hour window's share")
    #expect(try PhoneMoreSummary(active: nil, projects: nil, monthUsd: 0, capUsd: 25, usage: UsageFooter.headline(spend(plan: "null", month: month, usd: 0))).header == "This month: 1.2M tokens · 34 sessions (subscription)")
    // A hub that predates the fields still decodes.
    let old = try fxDecode(Board.Spend.self, #"{"monthUsd":0,"monthCapUsd":25,"totalUsd":0}"#)
    #expect(UsageFooter.lines(old).isEmpty)
}

/// The Board lists and counts only projects that are not archived; inactive ones stay, and the sidebar's own list is untouched.
@Test func boardLeavesOutArchivedProjects() throws {
    func row(_ id: String, _ status: String?) -> String {
        let s = status.map { #","status":{"status":"\#($0)","by":"owner","rule":null,"why":null,"at":"2026-12-01T00:00:00.000Z"}"# } ?? ""
        return #"{"id":"\#(id)","name":"\#(id)","state":"done","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0\#(s)}"#
    }
    let rows = [row("anvil", "archived"), row("kiln", nil), row("loom", "inactive"), row("mill", "archived")].joined(separator: ",")
    let projects = try HubJSON.decoder.decode([ProjectRow].self, from: Data("[\(rows)]".utf8))
    #expect(BoardList.shown(projects).map(\.id) == ["kiln", "loom"])
    #expect(BoardList.count(projects) == 2)
    #expect(projects.count == 4, "the full list the sidebar reads is not changed")
}

#if os(macOS)
    /// The sidebar: active projects first, inactive ones after them, archived ones only in the fold; a filter keeps one status.
    @Test func sidebarSinksInactiveAndFoldsArchived() throws {
        func row(_ id: String, _ status: String?) -> String {
            let s = status.map { #","status":{"status":"\#($0)","by":"owner","rule":null,"why":null,"at":"2026-12-01T00:00:00.000Z"}"# } ?? ""
            return #"{"id":"\#(id)","name":"\#(id)","state":"done","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0\#(s)}"#
        }
        let rows = [row("a", "inactive"), row("b", nil), row("c", "archived"), row("d", "working")].joined(separator: ",")
        let projects = try HubJSON.decoder.decode([ProjectRow].self, from: Data("[\(rows)]".utf8))
        let all = SidebarOrder.split(projects, filter: nil)
        #expect(all.shown.map(\.id) == ["b", "d", "a"])
        #expect(all.archived.map(\.id) == ["c"])
        #expect(SidebarOrder.split(projects, filter: .working).shown.map(\.id) == ["d"])
        let (yes, no) = SuggestionLineA.buttons(StatusSuggestion(id: "s", projectId: "c", status: .working, kind: "reactivate", why: "x"), current: .archived)
        #expect([yes, no] == ["Reactivate", "Keep archived"])
    }

    /// No notification for a question from a project he has made inactive or archived.
    @Test func restingProjectsDontNotify() throws {
        let items = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))
        #expect(Notifier.fresh(items, seen: []).count == 1)
        #expect(Notifier.fresh(items, seen: [], resting: ["demo"]).isEmpty)
    }

    /// The Project menu's shortcuts act on the selection, else the shown project.
    @Test func projectMenuShortcuts() {
        #expect(MacShortcut.items(in: .project) == [.archive, .markInactive, .pause, .makeActive])
        #expect(MacShortcut.label(MacShortcut.archive.key) == "⌃⌘A")
    }

    /// Automatic reload: only when one is ready, it's on, nothing holds it, and he isn't using Hecate.
    @Test func reloadWaitsForHim() {
        func may(ready: Bool = true, on: Bool = true, held: Bool = false, busy: Bool = false, sheet: Bool = false, active: Bool = true, idle: Double = 300) -> Bool {
            AppUpdate.mayReload(ready: ready, on: on, held: held, busy: busy, sheet: sheet, active: active, idleSeconds: idle)
        }
        #expect(may())
        #expect(may(active: false, idle: 0), "in the background it may go at once")
        #expect(!may(idle: 30), "in front and touched in the last two minutes: waits")
        #expect(!may(busy: true), "a draft, dictation or a picked answer holds it")
        #expect(!may(sheet: true))
        #expect(!may(held: true))
        #expect(!may(on: false), "off: only by hand")
        #expect(!may(ready: false))
    }

    @Test func placeAndNotes() throws {
        #expect(MacPick(saved: MacPick.project("anvil").saved) == .project("anvil"))
        #expect(MacPick(saved: MacPick.tab(.inbox).saved) == .tab(.inbox))
        #expect(MacPick(saved: "tab:nope") == nil)
        let now = Date()
        #expect(UpdatesLook.ago(now.addingTimeInterval(-125), now: now) == "2 min ago")
        #expect(UpdatesLook.ago(now.addingTimeInterval(-100_000), now: now) == "Yesterday")
        let json = """
        {"id":"n","part":"hub","from":"abcdef0","to":"4f2a91c0","outcome":"rolled_back","title":"Hecate went back to the version it had before",
         "items":["The new version (4f2a91c) did not start properly."],"more":0,"at":"2026-12-07T21:00:00.000Z","seen":false}
        """
        let note = try HubJSON.decoder.decode(UpdateNote.self, from: Data(json.utf8))
        #expect(note.isWarning && note.shortTo == "4f2a91c")
    }
#endif

@Test func theLandingSettingSaysTheVerifierIsTheOnlyGateAndWhatStillWaits() {
    #expect(RiskyLandingText.help.contains("verifier is the only gate"))
    #expect(RiskyLandingText.off.hasPrefix("Off"))
    // What always waits is the hub's list, shown as it came, with the Swift project files; nothing before the hub answers.
    let waits = RiskyLandingText.alwaysWaits(["files its ship recipe runs", "CLAUDE.md"])
    #expect(waits.contains("files its ship recipe runs; CLAUDE.md"))
    #expect(waits.contains("Swift project file"))
    #expect(RiskyLandingText.alwaysWaits([]).isEmpty)
}

@Test func theLandingDetailListsEveryFileAndWhyWritesOutHiddenCharactersAndOffersOneUndo() throws {
    let json = #"{"id":"l1","title":"Pipeline","files":["a","b"],"undoneBy":null,"undoChatId":null,"note":"Landed without waiting for your OK, as your setting says. No check ran on this work; only the independent verifier read it. x","autoLanded":[{"file":".github/workflows/ci.yml","why":"runs on every push (CI workflow)"},{"file":"x\u202Ey.sh","why":"executable\nfile"},{"file":"f3","why":"c"},{"file":"f4","why":"c"},{"file":"f5","why":"c"},{"file":"f6","why":"c"}]}"#
    let m = LandingDetailModel(record: try HubJSON.decoder.decode(LandingRecord.self, from: Data(json.utf8)))
    #expect(m.lines.count == 6, "every file, not the first few")
    #expect(m.lines[0].file == ".github/workflows/ci.yml" && m.lines[0].why == "runs on every push (CI workflow)")
    #expect(m.lines[1].file == "x\\u{202e}y.sh" && m.lines[1].why == "executable\\u{a}file")
    #expect(m.summary == "6 files landed without waiting for your OK, as your setting says.")
    #expect(m.noCheckLine == "No check ran on this work; only the independent verifier read it.")
    #expect(m.canUndo && m.undoWords == "Undo this landing")
    let undone = LandingDetailModel(record: try HubJSON.decoder.decode(LandingRecord.self, from: Data(#"{"id":"l2","title":"T","files":[],"undoneBy":"l3","undoChatId":null,"note":null,"autoLanded":[]}"#.utf8)))
    #expect(!undone.canUndo && undone.undoWords == "Undone" && undone.noCheckLine == nil && undone.lines.isEmpty)
}

@Test func theLandingDetailEscapesTheTitleAndSaysWhenNoCheckRanOnTheRecipesFiles() throws {
    let json = #"{"id":"l9","title":"Fix\u202Ethe thing","files":[],"undoneBy":null,"undoChatId":null,"note":"Landed without waiting for your OK, as your setting says. The check doesn't test what the ship recipe does with these files. Only the independent verifier read them. a.sh: x","autoLanded":[]}"#
    let m = LandingDetailModel(record: try HubJSON.decoder.decode(LandingRecord.self, from: Data(json.utf8)))
    #expect(m.heading == "Landed: Fix\\u{202e}the thing")
    #expect(m.noCheckLine == "The check doesn't test what the ship recipe does with these files. Only the independent verifier read them.")
}

@Test func theLandingDetailWritesOutInvisibleLookAlikesAndDoublesABackslash() {
    for (raw, written) in [("a\u{115F}b", "a\\u{115f}b"), ("a\u{1160}b", "a\\u{1160}b"), ("a\u{3164}b", "a\\u{3164}b"), ("a\u{FFA0}b", "a\\u{ffa0}b"),
                           ("a\u{2800}b", "a\\u{2800}b"), ("a\u{00A0}b", "a\\u{a0}b"), ("a\u{200B}b", "a\\u{200b}b"), ("a\u{034F}b", "a\\u{34f}b")] {
        #expect(LandingDetailModel.plain(raw) == written)
    }
    #expect(LandingDetailModel.plain("a\\u{a}b") == "a\\\\u{a}b", "a literal backslash is doubled")
    #expect(LandingDetailModel.plain("a\\u{a}b") != LandingDetailModel.plain("a\nb"))
    #expect(LandingDetailModel.plain("a b.yml") == "a b.yml")
}

@Test func aLandedEventIsARowInTheConversationThatOpensTheLanding() throws {
    let landed = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":7,"at":"2026-12-08T10:00:00.000Z","kind":"landed","data":{"chatId":"c","landingId":"l1","note":"Landed without waiting for your OK, as your setting says. ci.yml: runs on every push (CI workflow)"}}"#.utf8))
    let items = Transcript.items([landed])
    #expect(items.count == 1)
    guard case let .note(id, title, detail, kind) = items[0] else { Issue.record("not a note row"); return }
    #expect(id == 7 && title == "Landed" && kind == "landed")
    #expect(detail?.contains("ci.yml: runs on every push") == true && detail?.contains("Use the link below to see every file, and Undo.") == true)
    #expect(Transcript.landingId(landed) == "l1", "the row opens this landing")
    // A landed event with no landing to open has no tap line, and other events never open one.
    let bare = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":8,"at":"2026-12-08T10:00:00.000Z","kind":"landed","data":{"chatId":"c"}}"#.utf8))
    #expect(Transcript.landingId(bare) == nil)
    guard case let .note(_, _, bareDetail, _) = Transcript.items([bare])[0] else { Issue.record("not a note row"); return }
    #expect(bareDetail?.contains("link below") != true)
}

@Test func decodesWhatWorkersWouldGetAndSaysTheFilterIsAHeuristic() throws {
    let json = #"{"files":["CLAUDE.md","skills/atlas/SKILL.md"],"skipped":[{"path":"rules/old.md","reason":"looks like it holds a secret"}],"skills":["atlas"],"rules":0,"claudeMd":true}"#
    let p = try HubJSON.decoder.decode(OwnerSetupPreview.self, from: Data(json.utf8))
    #expect(p.files.count == 2 && p.claudeMd && p.skills == ["atlas"])
    #expect(p.skipped.first?.path == "rules/old.md")
    #expect(OwnerSetupText.copiedHeading(p, on: false) == "2 files would be copied")
    #expect(OwnerSetupText.copiedHeading(p, on: true) == "2 files are copied")
    #expect(OwnerSetupText.leftOutHeading(p) == "1 left out")
    #expect(OwnerSetupText.filter.contains("heuristic"), "the switch's card says plainly that the filter is a heuristic")
    #expect(OwnerSetupText.what.hasPrefix("Off by default"))
}
