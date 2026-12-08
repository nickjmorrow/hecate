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
    private func snapshot(_ view: some View, _ size: CGSize, _ name: String, _ dir: String) throws {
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

    @MainActor
    @Test func renderPhoneChatsAndOrchestrator() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxBoard([
            fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1"),
            fxProject("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0),
            fxProject("orchard", "Orchard", "waiting", doing: "Run database migration", needsYou: true),
            fxProject("demo", "Demo", "done", last: "Wrote GREETING.md", task: "t3"),
            fxProject("abacus", "Abacus", "failed", task: "t4"),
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
        let chats = VStack(spacing: 0) {
            PhoneChatsTab(path: .constant([]))
            PhoneTabBarA(selection: .chats, inboxCount: 1, select: { _ in }).padding(.bottom, 14)
        }
        .background(LookA.window).environment(store)
        try snapshot(chats, size, "chats-iphone", dir)
        let kiln = try fxFeed("kiln", fxKilnEvents())
        let kilnStore = try fxStore(board: board, inbox: [fxApproval("a1", "kiln", "Run npm test", "npm test -- --filter parser")], chat: fxOrchestratorChat(), graph: graph)
        try snapshot(NavigationStack { PhoneProjectChat(projectID: "kiln", feed: kiln) }.background(LookA.window).environment(kilnStore), size, "project-chat-iphone", dir)
        try snapshot(NavigationStack { PhoneOrchestratorChat(open: { _ in }) }.background(LookA.window).environment(store), size, "orchestrator-iphone", dir)
    }
#endif
