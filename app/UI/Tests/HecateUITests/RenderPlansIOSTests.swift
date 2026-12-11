// Progress plans on the iPhone, drawn in the iOS Simulator: the chat list (the orchestrator's 3/8, Kiln's 1/4 with a
// worker's 1/2 under it, Orchard's 2/2, nothing on Demo) and the tap view for Kiln's re-planned plan. Runs only when
// HECATE_RENDER_DIR names a folder.
#if os(iOS)
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Test func renderPhonePlans() throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["HECATE_RENDER_DIR"], env["HECATE_RENDER_DEVICE"] == "iphone17" else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxPlansBoard()
        let store = HubStore(board: board, inbox: [])
        try snapshot(PhoneChatsTab(path: .constant([])).environment(store).background(LookA.window), CGSize(width: 393, height: 760), "plans-chats-phone", dir)
        let kiln = try #require(board.projects.first { $0.id == "kiln" })
        let shown = PhonePlanShown(title: kiln.name, plan: try #require(kiln.plan), strain: kiln.strain)
        try snapshot(PhonePlanSheet(shown: shown).background(LookA.window), CGSize(width: 393, height: 520), "plans-tap-phone", dir)
    }
#endif
