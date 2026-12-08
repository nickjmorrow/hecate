// Renders the Mac sidebar beside a project's conversation header from made-up data, to compare with Juice
// (design/juice/orch-a.html, status.html). Runs only when HECATE_RENDER_DIR names a folder.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    private func row(_ id: String, _ name: String, _ state: String, task: String? = nil, doneAt: String? = nil) -> String {
        """
        {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":null,"lastDone":\(doneAt == nil ? "null" : "\"Added the parser\""),
         "lastDoneAt":\(doneAt.map { "\"\($0)\"" } ?? "null"),"verdict":null,"taskId":\(task.map { "\"\($0)\"" } ?? "null"),
         "needsYou":false,"openItems":0,"costUsd":1.25,"monthCostUsd":1.25,"budgetUsd":null}
        """
    }

    @Test func agoReadsAsJuiceWritesIt() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(AgoA.text(now.addingTimeInterval(-20), now: now) == "Just now")
        #expect(AgoA.text(now.addingTimeInterval(-12 * 60), now: now) == "12 min ago")
        #expect(AgoA.text(now.addingTimeInterval(-3600), now: now) == "1 hour ago")
        #expect(AgoA.text(now.addingTimeInterval(-3 * 3600), now: now) == "3 hours ago")
        #expect(AgoA.text(now.addingTimeInterval(-30 * 3600), now: now) == "Yesterday")
        #expect(AgoA.text(now.addingTimeInterval(-41 * 86400), now: now) == "41 days ago")
    }

    @MainActor
    @Test func renderSidebarAndProjectHeader() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try HubJSON.decoder.decode(Board.self, from: Data("""
        {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
         "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5},
         "projects":[\(row("kiln", "Kiln", "failed", task: "t1", doneAt: "2026-12-07T11:48:00.000Z")),\(row("orchard", "Orchard", "working")),\(row("demo", "Demo", "done", doneAt: "2026-12-04T09:00:00.000Z"))],
         "goals":[]}
        """.utf8))
        let store = HubStore(board: board, inbox: [])
        let view = HStack(spacing: 0) {
            SidebarA(pick: .constant(.project("kiln")), selection: .constant([]), onNew: {})
            ConversationPane(projectID: "kiln")
        }
        .environment(store).background(LookA.window)
        let host = NSHostingView(rootView: view.frame(width: 1216, height: 640).environment(\.colorScheme, .dark))
        host.frame = NSRect(x: 0, y: 0, width: 1216, height: 640)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { Issue.record("no image"); return }
        host.cacheDisplay(in: host.bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else { Issue.record("no png"); return }
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("sidebar-project-mac.png"))
    }
#endif
