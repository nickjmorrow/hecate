// Several workers in one project, drawn from made-up data: the Mac sidebar (a project with workers in every state, and a
// quiet one that stays folded), the Mac Board, the phone's Board cards and the Inbox with information items. The phone's
// chat list is drawn in the simulator (RenderWorkersIOSTests). Runs only when HECATE_RENDER_DIR names a folder; the checks
// that need no picture are in WorkersTests.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor private func png(_ view: some View, width: CGFloat, height: CGFloat, to dir: String, _ name: String) throws {
        // The frame is filled with the window colour, so a view shorter than the frame leaves no white band.
        let framed = view.frame(width: width, height: height, alignment: .top).background(LookA.window)
        let host = NSHostingView(rootView: framed.environment(\.colorScheme, .dark))
        host.frame = NSRect(x: 0, y: 0, width: width, height: height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { Issue.record("no image for \(name)"); return }
        host.cacheDisplay(in: host.bounds, to: rep)
        guard let data = rep.representation(using: .png, properties: [:]) else { Issue.record("no png for \(name)"); return }
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    @MainActor
    @Test func renderWorkersOnEveryMacScreen() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxWorkersBoard()
        let store = HubStore(board: board, inbox: [])
        // The Mac sidebar: Kiln open (a worker waits), Orchard folded to its quiet count.
        try png(SidebarA(pick: .constant(.project("kiln")), selection: .constant([]), onNew: {}).environment(store).background(LookA.window),
                width: 260, height: 760, to: dir, "workers-sidebar-mac")
        // The Mac Board: each project card lists its workers.
        try png(BoardSections(board: board, selection: .constant(nil), compact: false).environment(store).background(LookA.window),
                width: 940, height: 1100, to: dir, "workers-board-mac")        // The phone's Board cards, drawn at the phone's width.
        // Kiln's one open question is in the store, as it is in the app (the card's "1 item for you" and the Questions
        // section read the same inbox), so the Board never says nothing is waiting beside it.
        let (hub, wait, conflict) = try fxInformationItems()
        let phoneStore = HubStore(board: board, inbox: [conflict])
        #expect(PhoneBoard.sections(inbox: phoneStore.inbox, projects: board.projects).questions.map(\.id) == ["q1"])
        try png(PhoneBoardSections(board: board).environment(phoneStore).background(LookA.window), width: 360, height: 1100, to: dir, "workers-board-phone")
        // The Inbox: information beside a question; no badge for it.
        let inboxStore = HubStore(board: board, inbox: [conflict], notices: [hub, wait])
        try png(InboxScreen(compact: false, scrolls: false).environment(inboxStore), width: 640, height: 640, to: dir, "workers-inbox-mac")
        try png(InboxScreen(compact: true, scrolls: false).environment(inboxStore), width: 360, height: 800, to: dir, "workers-inbox-phone")
    }
#endif
