// Renders the screens the other Render*Tests don't draw (a project's conversation, the orchestrator's chat, the Status
// extras, the sidebar, Settings, Updates, Claude Code chats, and the iPhone's Chats and orchestrator chat) from made-up
// data, to compare with their Juice design on design/proof/index.html. Runs only when HECATE_RENDER_DIR names a folder;
// otherwise it does nothing. The phone is drawn with the Mac's fixed type at the phone's width (360 pt, the drawing's
// screen): the iPhone build uses Dynamic Type.
import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

/// An ISO time this many minutes before now, so "8 min ago" reads the same on every run.
func fxAgo(_ minutes: Double) -> String {
    Date.now.addingTimeInterval(-minutes * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}

func fxDecode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try HubJSON.decoder.decode(type, from: Data(json.utf8))
}

func fxStr(_ s: String?) -> String {
    s.flatMap { try? JSONEncoder().encode($0) }.flatMap { String(data: $0, encoding: .utf8) } ?? "null"
}

func fxProject(_ id: String, _ name: String, _ state: String, doing: String? = nil, last: String? = nil, task: String? = nil, cost: Double = 0.3,
                  needsYou: Bool = false, status: String? = nil, suggestion: (String, String)? = nil, kind: String = "inactive") -> String {
    let sixDaysAgo = Date.now.addingTimeInterval(-6 * 86400).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    let kept = status.map { #"{"status":"\#($0)","by":"owner","rule":null,"why":null,"at":"\#(sixDaysAgo)"}"# } ?? "null"
    let suggest = suggestion.map { #"{"id":"sg-\#(id)","projectId":"\#(id)","status":"\#($0.0)","kind":"\#(kind)","why":"\#($0.1)"}"# } ?? "null"
    return """
    {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":\(fxStr(doing)),"lastDone":\(fxStr(last)),"lastDoneAt":null,
     "verdict":null,"needsYou":\(needsYou),"openItems":\(needsYou ? 1 : 0),"costUsd":\(cost),"monthCostUsd":\(cost),"budgetUsd":null,
     "taskId":\(fxStr(task)),"endReason":null,"status":\(kept),"suggestion":\(suggest)}
    """
}

func fxBoard(_ projects: [String]) throws -> Board {
    try fxDecode(Board.self, """
    {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
     "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
     "projects":[\(projects.joined(separator: ","))],"goals":[]}
    """)
}

func fxApproval(_ id: String, _ project: String, _ title: String, _ command: String, suggested: Bool = true) throws -> InboxItem {
    try fxDecode(InboxItem.self, """
    {"id":"\(id)","projectId":"\(project)","kind":"approval","title":"\(title)","detail":null,"command":"\(command)",
     "options":[{"label":"Deny","text":"Refuse it."},{"label":"Allow","text":"Let this one call run."}],
     "defaultLabel":"\(suggested ? "Deny" : "none")","status":"open","answer":null,"usedDefault":false,"createdAt":"\(fxAgo(8))","answeredAt":null}
    """)
}

/// `ago` is minutes before now, so "2 min ago" reads the same on every run.
func fxChatMessage(_ id: String, _ from: String, _ text: String, _ ago: Int, detail: String? = nil) throws -> ChatMessage {
    let at = Date.now.addingTimeInterval(-Double(ago) * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    return try fxDecode(ChatMessage.self, #"{"id":"\#(id)","at":"\#(at)","from":"\#(from)","text":"\#(text)","detail":\#(fxStr(detail))}"#)
}

func fxEvent(_ seq: Int, _ kind: String, _ data: String, task: String = "t1") throws -> HubEvent {
    try fxDecode(HubEvent.self, #"{"seq":\#(seq),"at":"\#(fxAgo(Double(40 - seq)))","taskId":"\#(task)","kind":"\#(kind)","data":\#(data)}"#)
}

func fxFeed(_ project: String, _ events: [HubEvent]) -> ConversationFeed {
    var f = ConversationFeed()
    f.load(project: project, boardSeq: 1, events: events)
    return f
}

/// Kiln's conversation: working, a message typed mid-task, an approval waiting.
func fxKilnEvents() throws -> [HubEvent] {
    try [
        fxEvent(1, "task_queued", #"{"brief":"Fix failing parser tests"}"#),
        fxEvent(2, "assistant_text", #"{"role":"worker","text":"Three tests in `parse.test.ts` fail on trailing commas. I'll read the parser first."}"#),
        fxEvent(3, "tool_use", #"{"role":"worker","name":"Read","summary":"Read packages/importer/parse.ts"}"#),
        fxEvent(4, "tool_result", #"{"role":"worker","text":"212 lines"}"#),
        fxEvent(5, "tool_use", #"{"role":"worker","name":"Edit","summary":"Edit packages/importer/parse.ts"}"#),
        fxEvent(6, "tool_result", #"{"role":"worker","text":"Applied 1 edit"}"#),
        fxEvent(7, "user_message", #"{"text":"Keep the lexer's public API unchanged."}"#),
        fxEvent(8, "assistant_text", #"{"role":"worker","text":"Understood. The fix stays inside the parser. Running the tests now."}"#),
        fxEvent(9, "inbox_opened", #"{"itemId":"a1","kind":"approval","title":"Run npm test"}"#),
    ]
}

func fxOrchestratorChat() throws -> [ChatMessage] {
    try [
        fxChatMessage("r1", "owner", "Get the parser tests green in Kiln, then update Atlas's README with the new test count", 20),
        fxChatMessage("m2", "step", "Started agent in Kiln", 19, detail: "Fix failing parser tests\ndone when: the parser tests pass"),
        fxChatMessage("m3", "step", "Read Kiln's progress", 19, detail: "working: Fix failing parser tests"),
        fxChatMessage("m4", "orchestrator", "On it. I started Kiln on the parser tests, and Atlas's README update will follow once they pass.", 18),
    ]
}

/// The orchestrator as orch-a.html writes it, with the hub's own step titles (src/hub/orchestrator.ts: "Started agent in X",
/// "Read X's progress"): the first prompt and the reply in the design's words, the steps in its order. Ages are minutes
/// before now.
func fxMacOrchestratorChat() throws -> [ChatMessage] {
    try [
        fxChatMessage("r1", "owner", "Get the parser tests green in Kiln, then update Atlas's README with the new test count.", 4),
        fxChatMessage("m2", "step", "Started agent in Kiln", 3, detail: "Fix failing parser tests; done when npm test -- --filter parser passes"),
        fxChatMessage("m3", "step", "Read Kiln's progress", 3, detail: "working: Fix failing parser tests"),
        fxChatMessage("m4", "orchestrator", "I'll start two agents: Kiln fixes the parser tests, then Atlas updates its README once Kiln's check passes.", 2),
    ]
}

/// Kiln's conversation as orch-a.html's Kiln view has it: what it patched, a tool call with its result, the push it asks to make.
func fxMacKilnEvents() throws -> [HubEvent] {
    try [
        fxEvent(1, "task_queued", #"{"brief":"Fix failing parser tests"}"#),
        fxEvent(2, "assistant_text", #"{"role":"worker","text":"Patched the escaped quote handling in `tokenizer.py`. All 48 parser tests now pass. Ready to push to `origin/main` when approved."}"#),
        fxEvent(3, "tool_use", #"{"role":"worker","name":"Bash","summary":"Ran pytest tests/parser — 48 passed"}"#),
        fxEvent(4, "tool_result", #"{"role":"worker","text":"0 failed, 48 passed · elapsed 1.42s · $0.31"}"#),
    ]
}

/// A store that looks connected (no "Reconnecting to the hub…" in the sidebar).
@MainActor
func fxStore(board: Board?, inbox: [InboxItem], chat: [ChatMessage] = [], graph: Graph? = nil, updates: [UpdateNote] = [],
             pictures: [String: Data] = [:]) -> HubStore {
    HubStore(board: board, inbox: inbox, chat: chat, graph: graph, updates: updates, live: true, pictures: pictures)
}

/// The look's text faces must register, or every render falls back to the system font (and the page would be comparing
/// the wrong type).
@Test func theLookFacesRegister() {
    #expect(LookAFonts.resolves(LookAFonts.interRegular))
    #expect(LookAFonts.resolves(LookAFonts.interMedium))
    #expect(LookAFonts.resolves(LookAFonts.interSemiBold))
    #expect(LookA.face(.regular).postScriptName == "Inter-Regular")
    #expect(LookA.face(.medium).postScriptName == "Inter-Medium")
}

#if os(macOS)
    import AppKit

    /// Draws a view in an offscreen window (it scrolls and has sheets and navigation, which an image renderer cannot draw).
    @MainActor
    func hosted(_ view: some View, _ size: CGSize, _ name: String, _ dir: String, wait: TimeInterval = 0.6) throws {
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(wait))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { Issue.record("no image for \(name)"); return }
        host.cacheDisplay(in: host.bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else { Issue.record("no png for \(name)"); return }
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    private func question(_ id: String, _ project: String, _ title: String, _ detail: String) throws -> InboxItem {
        try fxDecode(InboxItem.self, """
        {"id":"\(id)","projectId":"\(project)","kind":"question","title":"\(title)","detail":"\(detail)","command":null,
         "options":[{"label":"Keep hand-rolled","text":"Stay on the lexer."},{"label":"Use tree-sitter","text":"Switch to tree-sitter."}],
         "defaultLabel":"Use tree-sitter","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-07T11:58:00.000Z","answeredAt":null}
        """)
    }

    @MainActor
    @Test func renderMacConversationsAndSidebar() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fixtureBoard()
        let graph = try fixtureGraph()
        // Orch-a.html's two approvals (Kiln's push, Orchard's migration); Inbox counts them, as the design's sidebar does.
        let push = try fxApproval("a9", "kiln", "Push to origin/main?", "git push origin main")
        // The hub always names a suggested answer, so Orchard's shows "Deny (suggested)" where orch-a.html's has a plain "Deny".
        let migrate = try fxApproval("a2", "orchard", "Run database migration?", "npm run db:migrate -- --env=local")
        let ask = try fxApproval("a1", "kiln", "Run npm test", "npm test -- --filter parser")
        let store = fxStore(board: board, inbox: [ask, try question("q1", "orchard", "Which parser should the importer use?", "Found both tree-sitter and the lexer.")],
                             chat: try fxMacOrchestratorChat(), graph: graph)
        var runningBoard = board
        runningBoard.orchestrator = .init(running: true)  // orch-a.html opens mid-turn, with Stop showing
        runningBoard.projects[0].stateAt = Date.now.addingTimeInterval(-180)  // "working · 3 min"
        var macGraph = graph
        macGraph.requests[0].tasks[0].createdAt = Date.now.addingTimeInterval(-200)
        macGraph.requests[0].tasks[0].claimedAt = Date.now.addingTimeInterval(-180)
        let orchStore = fxStore(board: runningBoard, inbox: [push, migrate], chat: try fxMacOrchestratorChat(), graph: macGraph)
        let size = CGSize(width: 1216, height: 800)
        func window(_ main: some View, pick: MacPick) -> some View {
            HStack(spacing: 0) {
                SidebarA(pick: .constant(pick), selection: .constant([]), onNew: {})
                main
            }
            .environment(store).background(LookA.window)
        }

        // A project's conversation: an agent working, a message typed mid-task, an approval waiting.
        let working = fxFeed("kiln", try fxMacKilnEvents())
        func orchWindow(_ main: some View, pick: MacPick) -> some View {
            HStack(spacing: 0) {
                SidebarA(pick: .constant(pick), selection: .constant([]), onNew: {})
                main
            }
            .environment(orchStore).background(LookA.window)
        }
        try hosted(orchWindow(ConversationPane(projectID: "kiln", feed: working, back: {}), pick: .project("kiln")), size, "talk-mac", dir)

        // The other project views orch-a.html draws: Atlas queued, Orchard waiting on an approval, Abacus failed.
        let atlas = fxFeed("atlas", try [fxEvent(1, "task_queued", #"{"brief":"Update README test count"}"#, task: "t2")])
        try hosted(orchWindow(ConversationPane(projectID: "atlas", feed: atlas, back: {}), pick: .project("atlas")), size, "talk-atlas-mac", dir)
        let orchard = fxFeed("orchard", try [
            fxEvent(1, "task_queued", #"{"brief":"Run the database migration"}"#, task: "t5"),
            fxEvent(2, "assistant_text", #"{"role":"worker","text":"Migration script is ready. Waiting for your approval to run it against the local database."}"#, task: "t5"),
            fxEvent(3, "inbox_opened", #"{"itemId":"a2","kind":"approval","title":"Run database migration?"}"#, task: "t5"),
        ])
        try hosted(orchWindow(ConversationPane(projectID: "orchard", feed: orchard, back: {}), pick: .project("orchard")), size, "talk-orchard-mac", dir)
        let abacus = fxFeed("abacus", try [
            fxEvent(1, "task_queued", #"{"brief":"Run the Stripe webhook tests"}"#, task: "t4"),
            fxEvent(2, "assistant_text", #"{"role":"worker","text":"Stopped with an error: `stripe_webhook_test.go` failed due to a missing local signing secret."}"#, task: "t4"),
            fxEvent(3, "task_failed", #"{"reason":"stripe_webhook_test.go failed: missing local signing secret"}"#, task: "t4"),
        ])
        try hosted(orchWindow(ConversationPane(projectID: "abacus", feed: abacus, back: {}), pick: .project("abacus")), size, "talk-abacus-mac", dir)

        // The design's Inbox view in the orchestrator window: the two approvals waiting.
        try hosted(orchWindow(MacInbox(now: HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now), pick: .tab(.inbox)), size, "orch-inbox-mac", dir)

        // A finished task: the check's verdict and "Open result".
        let done = fxFeed("demo", try [
            fxEvent(1, "task_queued", #"{"brief":"Write GREETING.md in the repo root"}"#, task: "t3"),
            fxEvent(2, "assistant_text", #"{"role":"worker","text":"I'll add a short greeting file."}"#, task: "t3"),
            fxEvent(3, "tool_use", #"{"role":"worker","name":"Write","summary":"Write GREETING.md"}"#, task: "t3"),
            fxEvent(4, "tool_result", #"{"role":"worker","text":"Wrote 3 lines"}"#, task: "t3"),
            fxEvent(5, "verdict", #"{"result":"pass","text":"GREETING.md exists in the repo root and says hello."}"#, task: "t3"),
        ])
        try hosted(window(ConversationPane(projectID: "demo", feed: done), pick: .project("demo")), size, "talk-done-mac", dir)

        // The orchestrator: his request, what it did, the tasks it started.
        try hosted(orchWindow(OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant("")), pick: .tab(.orchestrator)), size, "orchestrator-mac", dir)

        // Status: the orchestrator with Hecate's proposed statuses, beside a sidebar with filters and an archived fold.
        let statusBoard = try fxBoard([
            fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1"),
            fxProject("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0),
            fxProject("orchard", "Orchard", "waiting", doing: "Run database migration", needsYou: true),
            fxProject("demo", "Demo", "done", last: "Wrote GREETING.md", task: "t3"),
            fxProject("quill", "Quill", "idle", last: "Fixed the footer", status: "inactive", suggestion: ("archived", "No activity in 41 days")),
            fxProject("harbor", "Harbor", "idle", last: "Bumped dependencies", suggestion: ("inactive", "Nothing since 3 November")),
            fxProject("lantern", "Lantern", "idle", status: "archived"),
        ])
        // Kiln's task was taken up 3 minutes ago, as the design's rows say.
        var statusGraph = graph
        statusGraph.requests[0].tasks[0].createdAt = Date.now.addingTimeInterval(-200)
        statusGraph.requests[0].tasks[0].claimedAt = Date.now.addingTimeInterval(-180)
        let statusStore = fxStore(board: statusBoard, inbox: [], chat: try fxMacOrchestratorChat(), graph: statusGraph)
        let statusWindow = HStack(spacing: 0) {
            SidebarA(pick: .constant(.tab(.orchestrator)), selection: .constant([]), onNew: {})
            OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant(""))
        }
        .environment(statusStore).background(LookA.window)
        try hosted(statusWindow, size, "status-mac", dir)

        // The Status design's other states on one window: the Reactivate banner under a project's header, two rows selected
        // with the bulk bar, and the undo notice (as MacShell lays it over the page).
        let reactRows = [
            fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1"),
            fxProject("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0),
            fxProject("orchard", "Orchard", "waiting", doing: "Run database migration", needsYou: true),
            fxProject("demo", "Demo", "done", last: "Wrote GREETING.md", task: "t3"),
            fxProject("quill", "Quill", "idle", last: "Fixed the footer", status: "inactive"),
            fxProject("lantern", "Lantern", "idle", last: "Added a lamp icon", status: "archived",
                      suggestion: ("working", "Lantern is archived but has a new chat. Reactivate?"), kind: "reactivate"),
            fxProject("harbor", "Harbor", "idle", status: "archived"),
        ]
        let reactStore = HubStore(board: try fxBoard(reactRows), inbox: [], chat: try fxMacOrchestratorChat(), graph: graph, live: true,
                                  statusUndo: .init(text: "Archived Orchard and Demo.", before: []))
        let lanternFeed = fxFeed("lantern", try [fxEvent(1, "task_queued", #"{"brief":"Add a lamp icon"}"#, task: "t6")])
        let reactWindow = HStack(spacing: 0) {
            SidebarA(pick: .constant(.project("lantern")), selection: .constant(["orchard", "demo"]), onNew: {})
            ConversationPane(projectID: "lantern", feed: lanternFeed)
                .statusToastOverBox()
        }
        .environment(reactStore).background(LookA.window)
        try hosted(reactWindow, size, "status-states-mac", dir)

        // The sidebar alone.
        try hosted(SidebarA(pick: .constant(.tab(.orchestrator)), selection: .constant([]), onNew: {}).environment(orchStore).background(LookA.window),
                   CGSize(width: 240, height: 800), "sidebar-mac", dir)
    }

    private func updateNotes() throws -> [UpdateNote] {
        /// Relative to now, so "12 min ago", "Yesterday" and "4 days ago" read the same on every run.
        func ago(_ seconds: Double) -> String { Date.now.addingTimeInterval(-seconds).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
        return try fxDecode([UpdateNote].self, """
        [{"id":"u1","part":"hub","from":"a1b2c3d","to":"e4f5a6b7c8d9","outcome":"updated","title":"Hecate updated",
          "items":["Costs now shows spend by model","The inbox keeps your place when a task finishes","Schedules can run once at a set time","Faster board refresh"],
          "more":2,"at":"\(ago(12 * 60))","seen":false},
         {"id":"u2","part":"app","from":"1a2b3c4","to":"9f8e7d6c5b4a","outcome":"rolled_back","title":"Went back to the last version",
          "items":["Version 9f8e7d6 did not start, so Hecate went back to 1a2b3c4"],"more":0,"at":"\(ago(30 * 3600))","seen":false},
         {"id":"u3","part":"hub","from":"0f1e2d3","to":"1a2b3c4d5e6f","outcome":"updated","title":"Hecate updated",
          "items":["Ship recipe can run a privacy check first","Result page shows changed files outside the brief"],"more":0,"at":"\(ago(4 * 86400))","seen":true}]
        """)
    }

    /// A question with a picture for each answer (made-up palettes): the pictures are the answers.
    @MainActor
    @Test func renderMacPictureQuestion() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        func swatch(_ colors: [NSColor]) throws -> Data {
            let image = NSImage(size: NSSize(width: 360, height: 220))
            image.lockFocus()
            for (i, c) in colors.enumerated() {
                c.setFill()
                NSRect(x: CGFloat(i) * 360 / CGFloat(colors.count), y: 0, width: 360 / CGFloat(colors.count) + 1, height: 220).fill()
            }
            image.unlockFocus()
            return try #require(image.tiffRepresentation.flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) })
        }
        let pictures = try [
            "p1": swatch([NSColor(red: 0.12, green: 0.2, blue: 0.35, alpha: 1), NSColor(red: 0.3, green: 0.5, blue: 0.8, alpha: 1), NSColor(red: 0.9, green: 0.9, blue: 0.95, alpha: 1)]),
            "p2": swatch([NSColor(red: 0.2, green: 0.1, blue: 0.1, alpha: 1), NSColor(red: 0.8, green: 0.4, blue: 0.2, alpha: 1), NSColor(red: 0.98, green: 0.9, blue: 0.7, alpha: 1)]),
        ]
        let item = try fxDecode(InboxItem.self, """
        {"id":"q9","projectId":"kiln","kind":"question","title":"Which palette for the settings panel?","detail":null,"command":null,
         "options":[{"label":"Cool","text":"Blues on a dark ground.","image":"p1"},{"label":"Warm","text":"Ambers on a dark ground.","image":"p2"}],
         "defaultLabel":"Cool","status":"open","answer":null,"usedDefault":false,"createdAt":"\(fxAgo(8))","answeredAt":null,"image":null}
        """)
        let store = fxStore(board: try fxBoard([fxProject("kiln", "Kiln", "waiting", needsYou: true)]), inbox: [item], pictures: pictures)
        try hosted(InboxCardA(item: item, source: "Kiln").padding(24).background(LookA.window).environment(store), CGSize(width: 640, height: 320), "picture-question-mac", dir)
    }

    @MainActor
    @Test func renderMacSettingsUpdatesAndChats() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fixtureBoard()
        let notes = try updateNotes()
        let now = HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now

        // Settings (⌘,): the automatic reload switch and the recent updates.
        let settings = fxStore(board: board, inbox: [], updates: notes)
        try hosted(UpdatesSettingsA().background(LookA.window).environment(settings), CGSize(width: 440, height: 520), "settings-mac", dir)

        // Updates: the notes at the top of the Inbox, above the questions.
        let withNotes = fxStore(board: board, inbox: [try question("q1", "kiln", "Which parser should the importer use?", "Found both tree-sitter and the lexer.")], updates: notes)
        let r = ImageRenderer(content: MacInbox(scrolls: false, now: now).environment(withNotes).background(LookA.window)
            .frame(width: 880, height: 1000).environment(\.colorScheme, .dark))
        r.scale = 2
        if let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("updates-mac.png"))
        } else { Issue.record("no image for updates-mac") }

        // Claude Code chats in a project: the list, and one chat with the line where outside changes begin.
        let chats = try fxDecode([ClaudeChat].self, """
        [{"id":"c1","title":"Why the importer drops trailing commas","lastActivity":"\(fxAgo(30))","branch":"main","busy":null,"changedOutside":true,"hecate":false,"command":"cd ~/Projects/kiln && claude --resume c1"},
         {"id":"c2","title":"Plan the settings panel","lastActivity":"\(fxAgo(20 * 60))","branch":"main","busy":"Open in another terminal","changedOutside":false,"hecate":false,"command":"cd ~/Projects/kiln && claude --resume c2"},
         {"id":"c3","title":"Rename the config keys","lastActivity":"\(fxAgo(9 * 1440))","branch":null,"busy":null,"changedOutside":false,"hecate":true,"command":"cd ~/Projects/kiln && claude --resume c3"}]
        """)
        let store = fxStore(board: board, inbox: [])
        try hosted(ChatListA(chats: chats, problem: nil) { _ in }.environment(store), CGSize(width: 420, height: 230), "chats-list-mac", dir)
        let detail = try fxDecode(ClaudeChatDetail.self, """
        {"id":"c1","title":"Why the importer drops trailing commas","lines":[
          {"role":"you","text":"Why does the importer drop trailing commas?"},
          {"role":"claude","text":"The lexer treats a comma before a closing bracket as a separator and discards it. Changing it means touching `lex.ts`."},
          {"role":"you","text":"Add a failing test for it first."},
          {"role":"claude","text":"Added `trailing-comma.test.ts`; it fails as expected."}],
         "newFrom":2,"busy":null,"hecate":false,"command":"cd ~/Projects/kiln && claude --resume c1"}
        """)
        try hosted(ChatSheetA(projectID: "kiln", chat: chats[0], detail: detail).environment(store), CGSize(width: 720, height: 640), "chat-sheet-mac", dir)
    }
#endif
