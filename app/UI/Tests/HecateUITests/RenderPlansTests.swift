// Progress plans on the Mac, drawn from made-up data: the sidebar (the orchestrator's 3/8, Kiln's re-planned 1/4 with its
// quiet fresh-start mark, a worker's 1/2, Orchard's finished 2/2, no number where there is no plan, and no context
// percentage on any row) and the hover list beside a row. Runs only when HECATE_RENDER_DIR names a folder.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor private func png(_ view: some View, width: CGFloat, height: CGFloat, to dir: String, _ name: String) throws {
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
    @Test func renderPlansOnTheMac() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxPlansBoard()
        let store = HubStore(board: board, inbox: [])
        // Kiln open, so its workers show under it.
        try png(SidebarA(pick: .constant(.project("kiln")), selection: .constant([]), onNew: {}).environment(store).background(LookA.window),
                width: 260, height: 520, to: dir, "plans-sidebar-mac")
        // The hover lists: the orchestrator's, and Kiln's re-planned one with its hint, as the popover shows them.
        let kiln = try #require(board.projects.first { $0.id == "kiln" })
        let orchestratorPlan = try #require(board.orchestrator?.plan)
        let kilnPlan = try #require(kiln.plan)
        let hover = HStack(alignment: .top, spacing: 16) {
            PlanStepsA(plan: orchestratorPlan, title: "Orchestrator").padding(12).frame(width: 260, alignment: .leading)
                .background(LookA.card, in: RoundedRectangle(cornerRadius: 10))
            PlanStepsA(plan: kilnPlan, title: kiln.name, strain: kiln.strain).padding(12).frame(width: 260, alignment: .leading)
                .background(LookA.card, in: RoundedRectangle(cornerRadius: 10))
        }
        .padding(16)
        try png(hover, width: 572, height: 320, to: dir, "plans-hover-mac")
    }
#endif
