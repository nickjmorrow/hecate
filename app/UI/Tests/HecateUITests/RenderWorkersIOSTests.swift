// The iPhone's chat list with a project's workers under it (the count, the folded and the open project), drawn in the iOS
// Simulator beside the other phone renders (design/proof/make.ts). Runs only when HECATE_RENDER_DIR names a folder.
#if os(iOS)
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Test func renderPhoneChatsWithWorkers() throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["HECATE_RENDER_DIR"], env["HECATE_RENDER_DEVICE"] == "iphone17" else { return }
        SharedTheme.appDefault = .hecate
        let store = try HubStore(board: fxWorkersBoard(), inbox: [])
        try snapshot(PhoneChatsTab(path: .constant([])).environment(store).background(LookA.window), CGSize(width: 393, height: 1300), "workers-chats-phone", dir)
    }
#endif
