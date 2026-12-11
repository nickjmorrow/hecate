// Several workers in one project, on the screens: each worker's state and note, the project's one quiet count, the sidebar
// that stays folded until something waits, and the Inbox's information kind (never counted, safe to decode). JSON is the
// hub's, with made-up names.
import Foundation
import Testing
@testable import HecateUI

/// One chat of a project as GET /v1/projects/:id/agents and the board's `agents` send it.
func fxWorker(_ id: String, _ title: String, state: String = "working", chat: String = "open", queued: Bool = false, note: String? = nil, owns: [String]? = nil, kind: String = "build") throws -> ChatAgent {
    let noteJSON = note.map { "\"\($0)\"" } ?? "null"
    let ownsJSON = owns.map { "[\($0.map { "\"\($0)\"" }.joined(separator: ","))]" }
    let json = """
    {"chatId":"\(id)","projectId":"kiln","title":"\(title)","kind":"\(kind)","state":"\(state)","queued":\(queued),"chatState":"\(chat)","inPlace":false,
     "startedBy":"orchestrator","task":{"id":"t-\(id)","brief":"\(title)"},"lastActiveAt":"2026-12-07T11:50:00.000Z","context":null,
     "landNote":\(noteJSON)\(ownsJSON.map { ",\"owns\":\($0)" } ?? "")}
    """
    return try fxDecode(ChatAgent.self, json)
}

private func item(_ id: String, _ kind: String, project: String? = "kiln") throws -> InboxItem {
    let p = project.map { "\"projectId\":\"\($0)\"," } ?? ""
    let command = kind == "approval" ? "\"command\":\"ls\"," : ""
    return try fxDecode(InboxItem.self, """
    {"id":"\(id)",\(p)\(command)"kind":"\(kind)","title":"Title \(id)","detail":"More.\\n\\nNothing to answer.","options":[],"defaultLabel":"OK",
     "status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z","answeredAt":null}
    """)
}

// MARK: Worker rows

@Test func aWorkerReadsAsOneOfSixStatesByWhatTheHubSays() throws {
    #expect(try fxWorker("a", "A").workerState == .working)
    #expect(try fxWorker("b", "B", queued: true).workerState == .working, "queued with nothing holding it is just about to run")
    #expect(try fxWorker("c", "C", queued: true, note: "Waiting for A · both change a.ts").workerState == .waiting)
    #expect(try fxWorker("d", "D", chat: "ready").workerState == .ready)
    #expect(try fxWorker("e", "E", chat: "landing").workerState == .landing)
    #expect(try fxWorker("f", "F", chat: "catching_up", note: "Merging with A: both changed a.ts").workerState == .catchingUp)
    #expect(try fxWorker("g", "G", state: "waiting").workerState == .needsYou)
    // He is asked something while it was ready: the question comes first.
    #expect(try fxWorker("h", "H", state: "waiting", chat: "ready").workerState == .needsYou)
    #expect(WorkerState.allCases.map(\.word) == ["working", "waiting", "ready", "landing", "catching up", "needs you"])
}

@Test func aWorkersNoteIsTheHubsWordsAndAWaitingOneNamesTheTask() throws {
    #expect(try fxWorker("a", "A").workerNote() == nil)
    #expect(try fxWorker("c", "C", queued: true, note: "Waiting for A · both change a.ts").workerNote() == "Waiting for A · both change a.ts")
    #expect(try fxWorker("f", "F", chat: "catching_up", note: "Merging with A: both changed a.ts").workerNote() == "Merging with A: both changed a.ts")
    // A worker waiting on him names the question, never its own title (the row already shows that).
    let asking = try fxWorker("g", "Rename the glaze", state: "waiting")
    #expect(asking.workerNote(asking: "Keep the old glaze name?") == "waiting for your answer on \"Keep the old glaze name?\"")
    #expect(asking.workerNote() == "waiting for your answer", "no question known: no repeated title")
    #expect(asking.workerNote(asking: "  ") == "waiting for your answer")
    #expect(try fxWorker("g", "Rename the glaze", state: "waiting", note: "Ready to land, waiting for your OK").workerNote(asking: "Q?") == "Ready to land, waiting for your OK")
    #expect(try fxWorker("x", "X", note: "   ").workerNote() == nil, "a blank note says nothing")
}

@Test func twoWaitingWorkersEachNameTheirOwnQuestion() throws {
    func ask(_ id: String, task: String?, title: String) throws -> InboxItem {
        try fxDecode(InboxItem.self, """
        {"id":"\(id)","projectId":"kiln","kind":"question","title":"\(title)","options":[],"defaultLabel":"none","status":"open",
         "usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z"\(task.map { #","taskId":"\#($0)""# } ?? "")}
        """)
    }
    let a = try fxWorker("a", "Glaze", state: "waiting")
    let b = try fxWorker("b", "Door", state: "waiting")
    let inbox = try [ask("q1", task: "t-b", title: "Keep the old hinge?"), ask("q2", task: "t-a", title: "Rename the glaze?")]
    #expect(a.question(in: inbox) == "Rename the glaze?")
    #expect(b.question(in: inbox) == "Keep the old hinge?")
    #expect(a.workerNote(asking: a.question(in: inbox)) == "waiting for your answer on \"Rename the glaze?\"")
    #expect(b.workerNote(asking: b.question(in: inbox)) == "waiting for your answer on \"Keep the old hinge?\"")
    // A question of no known task (an older hub) is no worker's: nothing is guessed.
    #expect(try a.question(in: [ask("q3", task: nil, title: "Whose?")]) == nil)
    // An answered one is not waited on.
    var done = inbox[1]
    done.status = .answered
    #expect(a.question(in: [done]) == nil)
}

@Test func aReadyWorkersNoteDoesNotRepeatTheWordReady() throws {
    let w = try fxWorker("r", "Readme", chat: "ready", note: "Ready to land · waiting for your folder (your Claude Code chat is active there)")
    #expect(w.workerNote() == "waiting for your folder (your Claude Code chat is active there)")
    #expect(try fxWorker("r", "Readme", chat: "ready", note: "Ready to land").workerNote() == nil)
    // Another state keeps its note whole.
    #expect(try fxWorker("r", "Readme", queued: true, note: "Ready to land · queued").workerNote() == "Ready to land · queued")
}

@Test func anOlderHubSendsNoOwnsOrNoteAndStillDecodes() throws {
    let a = try fxDecode(ChatAgent.self, """
    {"chatId":"c1","projectId":"kiln","title":"Fix","kind":"build","state":"working","queued":false,"chatState":"open","inPlace":false,
     "startedBy":"owner","task":null,"lastActiveAt":"2026-12-07T11:50:00.000Z","context":null}
    """)
    #expect(a.owns == nil)
    #expect(a.landNote == nil)
    #expect(a.workerState == .working)
    let b = try fxWorker("b", "B", owns: ["src/a.ts", "docs/"])
    #expect(b.owns == ["src/a.ts", "docs/"])
}

// MARK: The project's count

@Test func theCountReadsWorkingThenWaitingAndSaysNothingWithNoWorkers() throws {
    let three = try [fxWorker("a", "A"), fxWorker("b", "B", chat: "landing"), fxWorker("c", "C", chat: "ready"),
                     fxWorker("d", "D", queued: true, note: "Waiting for A · both change a.ts")]
    #expect(WorkerSummary(three).text == "3 working · 1 waiting")
    #expect(WorkerSummary(Array(three.prefix(3))).text == "3 working")
    #expect(try WorkerSummary([fxWorker("g", "G", state: "waiting")]).text == "1 waiting")
    #expect(WorkerSummary([]).text == nil)
    // A worker catching up is moving: it counts as working, not waiting.
    #expect(try WorkerSummary([fxWorker("f", "F", chat: "catching_up")]).text == "1 working")
}

@Test func theWorkersStayFoldedUntilSomethingWaitsAndHisChoiceStands() throws {
    let quiet = try WorkerSummary([fxWorker("a", "A"), fxWorker("b", "B", chat: "landing")])
    #expect(quiet.openByDefault == false)
    #expect(quiet.isOpen(chosen: nil, holdingPick: false) == false, "folded when nothing is waiting")
    #expect(quiet.isOpen(chosen: true, holdingPick: false) == true, "his tap opens it")
    let busy = try WorkerSummary([fxWorker("a", "A"), fxWorker("g", "G", state: "waiting")])
    #expect(busy.isOpen(chosen: nil, holdingPick: false) == true, "open when one waits")
    #expect(busy.isOpen(chosen: false, holdingPick: false) == false, "and his tap folds it")
    // A fold he made stays whatever waiting does later: a worker starting to wait does not reopen it.
    #expect(quiet.isOpen(chosen: false, holdingPick: false) == false)
    #expect(busy.isOpen(chosen: false, holdingPick: false) == false, "folded by him, one now waits: still folded")
    // The chat he has open on screen never hides under a fold.
    #expect(quiet.isOpen(chosen: nil, holdingPick: true) == true)
    #expect(quiet.isOpen(chosen: false, holdingPick: true) == true)
}

@Test func theBoardsProjectRowCarriesItsWorkers() throws {
    let board = try fxDecode(Board.self, """
    {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
     "spend":{"monthUsd":1,"monthCapUsd":25,"totalUsd":2},
     "projects":[{"id":"kiln","name":"Kiln","state":"working","stateAt":null,"doing":null,"lastDone":null,"lastDoneAt":null,"verdict":null,
       "needsYou":false,"openItems":0,"costUsd":0.1,"monthCostUsd":0.1,"budgetUsd":null,
       "agents":[{"chatId":"c1","projectId":"kiln","title":"Fix the glaze","kind":"build","state":"working","queued":true,"chatState":"open","inPlace":false,
         "startedBy":"orchestrator","task":null,"lastActiveAt":"2026-12-07T11:50:00.000Z","context":null,
         "landNote":"Waiting for Mend the kiln door · both change glaze.ts","owns":["glaze.ts"]}]}],"goals":[]}
    """)
    let worker = try #require(board.projects.first?.agents?.first)
    #expect(worker.workerState == .waiting)
    #expect(worker.owns == ["glaze.ts"])
    #expect(WorkerSummary(board.projects[0].agents ?? []).text == "1 waiting")
}

// MARK: The Inbox's information kind

@Test func anInformationItemDecodesAndAKindThisBuildDoesNotKnowIsLeftOut() throws {
    let all = try [item("q", "question"), item("i", "information"), item("a", "approval"), item("z", "something-new")]
    #expect(all.map(\.kind) == [.question, .information, .approval, .other])
    let (asking, notices) = InboxItem.split(all)
    #expect(asking.map(\.id) == ["q", "a"])
    #expect(notices.map(\.id) == ["i"])
    #expect(InboxItem.shown(all).map(\.id) == ["q", "i", "a"], "a kind it doesn't know is dropped, the rest stay")
}

@Test func anInformationItemFromNoProjectDecodes() throws {
    let note = try item("n", "information", project: nil)
    #expect(note.projectId == "")
    #expect(note.fallbackName == "")
    let nullProject = try fxDecode(InboxItem.self, """
    {"id":"n2","projectId":null,"chatId":null,"kind":"information","title":"Hecate is failing at handing out the next task","options":[],"defaultLabel":"OK",
     "status":"open","usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z"}
    """)
    #expect(nullProject.kind == .information)
    #expect(nullProject.options.isEmpty)
}

@MainActor @Test func informationIsNeverInTheBadgeOrTheCounts() throws {
    let board = try fxBoard([fxProject("kiln", "Kiln", "working")])
    let store = try HubStore(board: board, inbox: [item("q", "question"), item("i", "information"), item("a", "approval")])
    #expect(store.inbox.map(\.id) == ["q", "a"], "everything the badge, the menu bar and the notifications read")
    #expect(store.inbox.count == 2)
    #expect(store.notices.map(\.id) == ["i"])
    let onlyInfo = try HubStore(board: board, inbox: [], notices: [item("i2", "information")])
    #expect(onlyInfo.inbox.count == 0)
    #expect(onlyInfo.inbox.isEmpty, "nothing waits, so no badge")
    #expect(onlyInfo.notices.count == 1)
    #expect(PhoneMoreSummary(active: nil, projects: nil, monthUsd: nil, capUsd: nil, inbox: onlyInfo.inbox.count).inboxDetail == nil)
}

@MainActor @Test func oneTapDismissesAnInformationItemAtOnce() async throws {
    let store = try HubStore(board: fxBoard([fxProject("kiln", "Kiln", "working")]), inbox: [], notices: [item("i", "information"), item("j", "information")])
    await store.dismiss(store.notices[0]) // no hub to ask: the item still goes from the screen at once
    #expect(store.notices.map(\.id) == ["j"])
}
