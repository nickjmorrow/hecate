// Renders the iPhone's Chats list and the orchestrator's chat, which exist only in the iOS build, from made-up data, to
// compare with their Juice design on design/proof/index.html (design/proof/make.ts runs this in the iOS Simulator). These
// are the real iPhone views at the drawing's width (360 pt), at the default Dynamic Type size. Runs only when
// HECATE_RENDER_DIR names a folder; otherwise it does nothing.
#if os(iOS)
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    import UIKit
    @testable import HecateUI

    @MainActor
    func snapshot(_ view: some View, _ size: CGSize, _ name: String, _ dir: String) throws {
        PhoneDot.still = true
        let host = UIHostingController(rootView: view.environment(\.colorScheme, .dark))
        host.overrideUserInterfaceStyle = .dark
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.rootViewController = host
        window.isHidden = false // inside the headless simulator only
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        host.view.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            host.view.layer.render(in: ctx.cgContext)
        }
        guard let png = image.pngData() else { Issue.record("no png for \(name)"); return }
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    /// A fixture project with its state's time `minutes` ago (the shared fixture leaves it empty), so the list shows its time.
    private func aged(_ project: String, minutes: Double) -> String {
        let at = Date.now.addingTimeInterval(-minutes * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        return project.replacingOccurrences(of: #""stateAt":null"#, with: #""stateAt":"\#(at)""#)
    }

    @MainActor
    @Test func renderPhoneChatsAndOrchestrator() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxBoard([
            aged(fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1"), minutes: 2),
            aged(fxProject("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0), minutes: 4),
            aged(fxProject("orchard", "Orchard", "waiting", doing: "Run database migration", needsYou: true), minutes: 12),
            aged(fxProject("demo", "Demo", "done", last: "Wrote GREETING.md", task: "t3"), minutes: 60),
            aged(fxProject("abacus", "Abacus", "failed", task: "t4"), minutes: 180),
        ])
        let at = "2026-12-07T11:40:00.000Z"
        func stages(_ s: [String]) -> String {
            zip(["brief", "work", "check", "done"], s).map { #"{"key":"\#($0)","status":"\#($1)","note":null}"# }.joined(separator: ",")
        }
        func task(_ id: String, _ pid: String, _ name: String, _ what: String, _ s: [String]) -> String {
            """
            {"id":"\(id)","projectId":"\(pid)","project":"\(name)","objective":"\(what)","origin":"orchestrator","createdAt":"\(at)","ended":false,
             "round":1,"stages":[\(stages(s))],"costUsd":0.2,"model":null,"modelUsed":null}
            """
        }
        let graph = try fxDecode(Graph.self, """
        {"requests":[{"id":"r1","at":"\(at)","text":"Get the parser tests green in Kiln, then update Atlas's README with the new test count",
          "tasks":[\(task("t1", "kiln", "Kiln", "Fix failing parser tests", ["done", "active", "pending", "pending"])),
                   \(task("t2", "atlas", "Atlas", "Update README test count", ["active", "pending", "pending", "pending"]))]}],
         "unprompted":[],"yours":[]}
        """)
        let store = try fxStore(board: board, inbox: [fxApproval("a1", "orchard", "Run database migration", "npm run migrate")],
                                 chat: fxOrchestratorChat(), graph: graph)
        let size = CGSize(width: 360, height: 694)
        let chats = TabShellForRender(selection: .chats, boardCount: 1) { PhoneChatsTab(path: .constant([])) }
            .background(LookA.window).environment(store)
        try snapshot(chats, size, "chats-iphone", dir)
        let kiln = try fxFeed("kiln", fxKilnEvents())
        let kilnStore = try fxStore(board: board, inbox: [fxApproval("a1", "kiln", "Run npm test", "npm test -- --filter parser")], chat: fxOrchestratorChat(), graph: graph)
        try snapshot(PushedForRender { PhoneProjectChat(projectID: "kiln", feed: kiln) }.background(LookA.window).environment(kilnStore), size, "project-chat-iphone", dir)
        // The design's Project Settings shows Kiln with a done (green) dot.
        let toolsStore = try fxStore(board: fxBoard([aged(fxProject("kiln", "Kiln", "done", last: "Fixed the parser tests", task: "t1"), minutes: 2)]), inbox: [], chat: [], graph: graph)
        let tools = [ConnectedTool(name: "Linear", type: "http"), ConnectedTool(name: "Notebook", type: "stdio"), ConnectedTool(name: "GitHub", type: "http"), ConnectedTool(name: "Calendar", type: "stdio")]
        let picked = [ToolChoice(name: "Linear", mode: ToolChoice.ask), ToolChoice(name: "Notebook", mode: ToolChoice.ask), ToolChoice(name: "GitHub", mode: ToolChoice.ask)]
        try snapshot(PushedForRender { PhoneConnectedTools(projectID: "kiln", preloaded: (tools, picked)) }.background(LookA.window).environment(toolsStore), size, "tools-iphone", dir)
        // What the hub's dry run can hold: the files it would copy, and its counts derived from them as
        // previewOwnerSetup does (src/runner/setup-sync.ts): CLAUDE.md, a SKILL.md in each of 12 skill folders, no rules.
        let skillNames = ["anvil", "brief", "check", "digest", "draft", "harbor", "lantern", "outline", "quill", "recipe", "review", "sketch"]
        let files = (["CLAUDE.md"] + skillNames.map { "skills/\($0)/SKILL.md" }).sorted()
        let preview = OwnerSetupPreview(
            files: files, skipped: [],
            skills: Set(files.filter { $0.hasPrefix("skills/") && $0.hasSuffix("/SKILL.md") }.map { String($0.split(separator: "/")[1]) }).sorted(),
            rules: files.count(where: { $0.hasPrefix("rules/") && $0.lowercased().hasSuffix(".md") }), claudeMd: files.contains("CLAUDE.md"))
        try snapshot(PhoneMoreScreen(summary: PhoneMoreSummary(store: store), notifications: .constant(true), note: nil, rules: .constant(true),
                                     rulesHelp: PhoneToolsText.rulesHelp(preview), scrolls: false).background(LookA.window).environment(store), size, "more-rules-iphone", dir)
        try snapshot(PushedForRender { PhoneOrchestratorChat() }.background(LookA.window).environment(store), size, "orchestrator-iphone", dir)
    }

    /// The screens with the system's tab bar under them (as RootView's TabView lays them out), at the size of whichever
    /// simulator runs this: the orchestrator's chat pushed from the Chats list, a project chat and a Result page. Each
    /// must end above the bar. The device's name (HECATE_RENDER_DEVICE) is part of the file name.
    @MainActor
    @Test func renderPhoneShellOnDevice() throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["HECATE_RENDER_DIR"], let device = env["HECATE_RENDER_DEVICE"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxBoard([
            aged(fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1"), minutes: 2),
            aged(fxProject("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0), minutes: 12),
        ])
        let at = "2026-12-07T11:40:00.000Z"
        let graph = try fxDecode(Graph.self, """
        {"requests":[{"id":"r1","at":"\(at)","text":"Get the parser tests green in Kiln",
          "tasks":[{"id":"t1","projectId":"kiln","project":"Kiln","objective":"Fix failing parser tests","origin":"orchestrator","createdAt":"\(at)","ended":false,
                    "round":1,"stages":[{"key":"brief","status":"done","note":null},{"key":"work","status":"active","note":null},{"key":"check","status":"pending","note":null},{"key":"done","status":"pending","note":null}],
                    "costUsd":0.2,"model":null,"modelUsed":null}]}],"unprompted":[],"yours":[]}
        """)
        let store = try fxStore(board: board, inbox: [fxApproval("a1", "kiln", "Run npm test", "npm test -- --filter parser")], chat: fxOrchestratorChat(), graph: graph)
        let size = UIScreen.main.bounds.size
        // A pushed chat or Result page has no tab bar under it (`hidesTabBarA`; the design draws none).
        func shell(_ tab: PhoneTab, barHidden: Bool = false, _ content: some View) -> some View {
            TabShellForRender(selection: tab, boardCount: 1, barHidden: barHidden) { content }
                .background(LookA.window).environment(store)
        }
        try snapshot(shell(.chats, barHidden: true, PhoneChatsTab(path: .constant([.orchestrator]))), size, "shell-orchestrator-\(device)", dir)
        let kiln = try fxFeed("kiln", fxKilnEvents())
        try snapshot(shell(.chats, barHidden: true, PushedForRender { PhoneProjectChat(projectID: "kiln", feed: kiln) }), size, "shell-project-\(device)", dir)
        // The design's Project Settings shows Kiln with a done (green) dot.
        let toolsStore = try fxStore(board: fxBoard([aged(fxProject("kiln", "Kiln", "done", last: "Fixed the parser tests", task: "t1"), minutes: 2)]), inbox: [], chat: [], graph: graph)
        let tools = [ConnectedTool(name: "Linear", type: "http"), ConnectedTool(name: "Notebook", type: "stdio"), ConnectedTool(name: "GitHub", type: "http"), ConnectedTool(name: "Calendar", type: "stdio")]
        let picked = [ToolChoice(name: "Linear", mode: ToolChoice.ask), ToolChoice(name: "Notebook", mode: ToolChoice.ask), ToolChoice(name: "GitHub", mode: ToolChoice.ask)]
        try snapshot(shell(.chats, barHidden: true, PushedForRender { PhoneConnectedTools(projectID: "kiln", preloaded: (tools, picked)).environment(toolsStore) }), size, "shell-tools-\(device)", dir)
        let result = try HubJSON.decoder.decode(TaskResult.self, from: Data("""
        {"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle to Kiln's settings",
          "state":"passed","finishedAt":"2026-12-07T20:00:00Z","commit":"3f9c2ab7d1e0","branch":null,"merged":null},
         "verdict":{"pass":true,"reasons":["The toggle is wired into the settings panel."],"checked":["Toggle switches theme"]},
         "checks":[{"name":"project check","command":"npm test","passed":true,"tail":"ok"}],
         "files":[{"path":"src/settings/theme.ts","added":46,"removed":6,"outsideOwned":false}],
         "diff":{"base":"0a1b2c3","truncated":false,"text":"diff a/theme.ts b/theme.ts\\n--- a/theme.ts\\n+++ b/theme.ts\\n@@ -12,1 +12,2 @@\\n-a\\n+b\\n+c\\n"},
         "screenshots":[]}
        """.utf8))
        let model = ResultModel(result: result, ships: [], holdKey: "render")
        try snapshot(shell(.chats, NavigationStack { TaskResultPage(taskId: "t1", compact: true, model: model) }), size, "shell-result-\(device)", dir)
    }

    /// The app's tab bar as RootView draws it (the system's, with Board's badge) with `content` in the picked tab and
    /// nothing in the others; `barHidden` as under a pushed chat.
    struct TabShellForRender<Content: View>: View {
        let selection: PhoneTab
        var boardCount = 0
        var barHidden = false
        @ViewBuilder var content: Content

        var body: some View {
            TabView(selection: .constant(selection)) {
                ForEach(PhoneTab.allCases, id: \.self) { tab in
                    Tab(tab.title, systemImage: tab.symbol, value: tab) {
                        if tab == selection {
                            content.toolbar(barHidden ? .hidden : .automatic, for: .tabBar)
                        } else {
                            Color.clear
                        }
                    }
                    .badge(tab.badge(waiting: boardCount))
                }
            }
        }
    }

    /// A screen already pushed onto a navigation stack (a path that starts with it, so nothing animates in), as the app
    /// shows a chat, so the render has the system's back button.
    struct PushedForRender<Content: View>: View {
        @State private var path = [0]
        @ViewBuilder var content: Content

        var body: some View {
            NavigationStack(path: $path) {
                Color.clear.navigationDestination(for: Int.self) { _ in content }
            }
        }
    }
#endif
