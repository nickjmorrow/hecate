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

func fxDecode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try HubJSON.decoder.decode(type, from: Data(json.utf8))
}

func fxStr(_ s: String?) -> String { s.map { "\"\($0)\"" } ?? "null" }

func fxProject(_ id: String, _ name: String, _ state: String, doing: String? = nil, last: String? = nil, task: String? = nil, cost: Double = 0.3,
                  needsYou: Bool = false, status: String? = nil, suggestion: (String, String)? = nil) -> String {
    let kept = status.map { #"{"status":"\#($0)","by":"owner","rule":null,"why":null,"at":"2026-12-01T10:00:00.000Z"}"# } ?? "null"
    let suggest = suggestion.map { #"{"id":"sg-\#(id)","projectId":"\#(id)","status":"\#($0.0)","kind":"inactive","why":"\#($0.1)"}"# } ?? "null"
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

func fxApproval(_ id: String, _ project: String, _ title: String, _ command: String) throws -> InboxItem {
    try fxDecode(InboxItem.self, """
    {"id":"\(id)","projectId":"\(project)","kind":"approval","title":"\(title)","detail":null,"command":"\(command)",
     "options":[{"label":"Allow","text":"Let this one call run."},{"label":"Deny","text":"Refuse it."}],
     "defaultLabel":"Deny","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-07T11:52:00.000Z","answeredAt":null}
    """)
}

func fxChatMessage(_ id: String, _ from: String, _ text: String, _ minute: Int, detail: String? = nil) throws -> ChatMessage {
    try fxDecode(ChatMessage.self, #"{"id":"\#(id)","at":"2026-12-07T11:\#(String(format: "%02d", minute)):00Z","from":"\#(from)","text":"\#(text)","detail":\#(fxStr(detail))}"#)
}

func fxOrchestratorChat() throws -> [ChatMessage] {
    try [
        fxChatMessage("r1", "owner", "Get the parser tests green in Kiln, then update Atlas's README with the new test count", 40),
        fxChatMessage("m2", "step", "Read Kiln", 41, detail: "Parser tests failing: 3 of 42"),
        fxChatMessage("m3", "step", "Started a task in Kiln", 41, detail: "Fix failing parser tests"),
        fxChatMessage("m4", "orchestrator", "On it. I started Kiln on the parser tests, and Atlas's README update will follow once they pass.", 42),
    ]
}

#if os(macOS)
    import AppKit

    private func event(_ seq: Int, _ kind: String, _ data: String, task: String = "t1") throws -> HubEvent {
        try fxDecode(HubEvent.self, #"{"seq":\#(seq),"at":"2026-12-07T11:\#(String(format: "%02d", seq)):00Z","taskId":"\#(task)","kind":"\#(kind)","data":\#(data)}"#)
    }

    private func feed(_ project: String, _ events: [HubEvent]) -> ConversationFeed {
        var f = ConversationFeed()
        f.load(project: project, boardSeq: 1, events: events)
        return f
    }

    /// Draws a view in an offscreen window (it scrolls and has sheets and navigation, which an image renderer cannot draw).
    @MainActor
    private func hosted(_ view: some View, _ size: CGSize, _ name: String, _ dir: String, wait: TimeInterval = 0.6) throws {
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
        let ask = try fxApproval("a1", "kiln", "Run npm test", "npm test -- --filter parser")
        let store = HubStore(board: board, inbox: [ask, try question("q1", "orchard", "Which parser should the importer use?", "Found both tree-sitter and the lexer.")],
                             chat: try fxOrchestratorChat(), graph: graph)
        let size = CGSize(width: 1216, height: 800)
        func window(_ main: some View, pick: MacPick) -> some View {
            HStack(spacing: 0) {
                SidebarA(pick: .constant(pick), selection: .constant([]), onNew: {})
                main
            }
            .environment(store).background(LookA.window)
        }

        // A project's conversation: an agent working, a message typed mid-task, an approval waiting.
        let working = feed("kiln", try [
            event(1, "task_queued", #"{"brief":"Fix failing parser tests"}"#),
            event(2, "assistant_text", #"{"role":"worker","text":"Three tests in `parse.test.ts` fail on trailing commas. I'll read the parser first."}"#),
            event(3, "tool_use", #"{"role":"worker","name":"Read","summary":"Read packages/importer/parse.ts"}"#),
            event(4, "tool_result", #"{"role":"worker","text":"212 lines"}"#),
            event(5, "tool_use", #"{"role":"worker","name":"Edit","summary":"Edit packages/importer/parse.ts"}"#),
            event(6, "tool_result", #"{"role":"worker","text":"Applied 1 edit"}"#),
            event(7, "user_message", #"{"text":"Keep the lexer's public API unchanged."}"#),
            event(8, "assistant_text", #"{"role":"worker","text":"Understood. The fix stays inside the parser. Running the tests now."}"#),
            event(9, "inbox_opened", #"{"itemId":"a1","kind":"approval","title":"Run npm test"}"#),
        ])
        try hosted(window(ConversationPane(projectID: "kiln", feed: working), pick: .project("kiln")), size, "talk-mac", dir)

        // A finished task: the check's verdict and "Open result".
        let done = feed("demo", try [
            event(1, "task_queued", #"{"brief":"Write GREETING.md in the repo root"}"#, task: "t3"),
            event(2, "assistant_text", #"{"role":"worker","text":"I'll add a short greeting file."}"#, task: "t3"),
            event(3, "tool_use", #"{"role":"worker","name":"Write","summary":"Write GREETING.md"}"#, task: "t3"),
            event(4, "tool_result", #"{"role":"worker","text":"Wrote 3 lines"}"#, task: "t3"),
            event(5, "verdict", #"{"result":"pass","text":"GREETING.md exists in the repo root and says hello."}"#, task: "t3"),
        ])
        try hosted(window(ConversationPane(projectID: "demo", feed: done), pick: .project("demo")), size, "talk-done-mac", dir)

        // The orchestrator: his request, what it did, the tasks it started.
        try hosted(window(OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant("")), pick: .tab(.orchestrator)), size, "orchestrator-mac", dir)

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
        let statusStore = HubStore(board: statusBoard, inbox: [], chat: try fxOrchestratorChat(), graph: graph)
        let statusWindow = HStack(spacing: 0) {
            SidebarA(pick: .constant(.tab(.orchestrator)), selection: .constant([]), onNew: {})
            OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant(""))
        }
        .environment(statusStore).background(LookA.window)
        try hosted(statusWindow, size, "status-mac", dir)

        // The sidebar alone.
        try hosted(SidebarA(pick: .constant(.project("kiln")), selection: .constant([]), onNew: {}).environment(store).background(LookA.window),
                   CGSize(width: 240, height: 800), "sidebar-mac", dir)
    }

    private func updateNotes() throws -> [UpdateNote] {
        try fxDecode([UpdateNote].self, """
        [{"id":"u1","part":"hub","from":"a1b2c3d","to":"e4f5a6b7c8d9","outcome":"updated","title":"Hecate updated",
          "items":["Costs now shows spend by model","The inbox keeps your place when a task finishes","Schedules can run once at a set time","Faster board refresh"],
          "more":2,"at":"2026-12-07T11:48:00Z","seen":false},
         {"id":"u2","part":"app","from":"1a2b3c4","to":"9f8e7d6c5b4a","outcome":"rolled_back","title":"Went back to the last version",
          "items":["Version 9f8e7d6 did not start, so Hecate went back to 1a2b3c4"],"more":0,"at":"2026-12-06T09:00:00Z","seen":false},
         {"id":"u3","part":"hub","from":"0f1e2d3","to":"1a2b3c4d5e6f","outcome":"updated","title":"Hecate updated",
          "items":["Ship recipe can run a privacy check first","Result page shows changed files outside the brief"],"more":0,"at":"2026-12-03T15:00:00Z","seen":true}]
        """)
    }

    @MainActor
    @Test func renderMacSettingsUpdatesAndChats() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fixtureBoard()
        let notes = try updateNotes()
        let now = HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now

        // Settings (⌘,): the automatic reload switch and the recent updates.
        let settings = HubStore(board: board, inbox: [], updates: notes)
        try hosted(UpdatesSettingsA().environment(settings), CGSize(width: 440, height: 520), "settings-mac", dir)

        // Updates: the notes at the top of the Inbox, above the questions.
        let withNotes = HubStore(board: board, inbox: [try question("q1", "kiln", "Which parser should the importer use?", "Found both tree-sitter and the lexer.")], updates: notes)
        let r = ImageRenderer(content: MacInbox(scrolls: false, now: now).environment(withNotes).background(LookA.window)
            .frame(width: 880, height: 1000).environment(\.colorScheme, .dark))
        r.scale = 2
        if let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("updates-mac.png"))
        } else { Issue.record("no image for updates-mac") }

        // Claude Code chats in a project: the list, and one chat with the line where outside changes begin.
        let chats = try fxDecode([ClaudeChat].self, """
        [{"id":"c1","title":"Why the importer drops trailing commas","lastActivity":"2026-12-07T11:30:00Z","branch":"main","busy":null,"changedOutside":true,"hecate":false,"command":"cd ~/Projects/kiln && claude --resume c1"},
         {"id":"c2","title":"Plan the settings panel","lastActivity":"2026-12-06T16:00:00Z","branch":"main","busy":"Open in another terminal","changedOutside":false,"hecate":false,"command":"cd ~/Projects/kiln && claude --resume c2"},
         {"id":"c3","title":"Rename the config keys","lastActivity":"2026-11-28T10:00:00Z","branch":null,"busy":null,"changedOutside":false,"hecate":true,"command":"cd ~/Projects/kiln && claude --resume c3"}]
        """)
        let store = HubStore(board: board, inbox: [])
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
