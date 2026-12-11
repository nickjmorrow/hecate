// Live replies on the iPhone, drawn in the iOS Simulator from made-up data: a reply mid-stream, the thinking row, and the
// finished reply with a code block, a list and a table. Runs only when HECATE_RENDER_DIR names a folder.
#if os(iOS)
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Test func renderLiveRepliesOnTheIPhone() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let size = CGSize(width: 393, height: 852)
        func chat(_ store: HubStore) -> some View { PushedForRender { PhoneOrchestratorChat() }.background(LookA.window).environment(store) }
        try snapshot(chat(liveOrchestratorStore(text: midStreamText)), size, "live-midstream-iphone", dir)
        try snapshot(chat(liveOrchestratorStore(text: "", kind: "thinking")), size, "live-thinking-iphone", dir)
        try snapshot(chat(liveOrchestratorStore(text: nil, storedReply: markdownFixture)), size, "live-finished-iphone", dir)
    }
#endif
