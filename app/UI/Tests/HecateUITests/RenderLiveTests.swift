// Live replies on the Mac, drawn from made-up data: a reply mid-stream (a fence closed, a table half written), the
// thinking row, and the finished reply with a code block, a list and a table. It also checks that the stored reply draws
// exactly as its finished live row did (no layout jump when one takes the other's place). Runs only when
// HECATE_RENDER_DIR names a folder. The iPhone's are drawn in the iOS Simulator (RenderLiveIOSTests).
import Foundation
import SwiftUI
@testable import HecateUI

private let orchSid = "orch:/msg_7/0"

/// The orchestrator's chat: his question, then its reply as a live stream (`text`, of `kind`), stored, or both.
@MainActor func liveOrchestratorStore(text: String?, kind: String = "text", storedReply: String? = nil) throws -> HubStore {
    let board = try fxBoard([fxProject("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1")])
    var chat = try [fxChatMessage("r1", "owner", "Are Kiln's parser tests green yet? Show me what changed.", 3)]
    if let storedReply { chat.append(ChatMessage(id: orchSid, at: .now, from: "orchestrator", text: storedReply)) }
    let store = fxStore(board: board, inbox: [], chat: chat)
    if let text {
        let quoted = String(decoding: try JSONEncoder().encode(text), as: UTF8.self)
        store.setLiveStreams([try fxDecode(LiveSnapshot.self, #"{"sid":"\#(orchSid)","seq":9,"projectId":null,"taskId":null,"chatId":null,"scope":"","kind":"\#(kind)","name":null,"text":\#(quoted),"bytes":0,"ended":null}"#)])
    }
    return store
}

/// The fixture cut inside its table, with the rule half written.
var midStreamText: String {
    let cut = markdownFixture.range(of: "| parser |")?.lowerBound ?? markdownFixture.endIndex
    return String(markdownFixture[..<cut]) + "| pars"
}

#if os(macOS)
    import AppKit
    import SharedUI
    import Testing

    @MainActor private func bitmap(_ view: some View, _ size: CGSize) -> NSBitmapImageRep? {
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))
        host.layoutSubtreeIfNeeded()
        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return nil }
        host.cacheDisplay(in: host.bounds, to: rep)
        return rep
    }

    @MainActor
    @Test func renderLiveRepliesOnTheMac() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let size = CGSize(width: 900, height: 900)
        func pane(_ store: HubStore) -> some View {
            OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant("")).environment(store).background(LookA.window)
        }
        try hosted(pane(liveOrchestratorStore(text: midStreamText)), size, "live-midstream-mac", dir)
        try hosted(pane(liveOrchestratorStore(text: "", kind: "thinking")), size, "live-thinking-mac", dir)
        try hosted(pane(liveOrchestratorStore(text: nil, storedReply: markdownFixture)), size, "live-finished-mac", dir)

        // The finished live row and the stored reply that takes its place draw the same pixels below the header (the
        // header's dot differs: a turn is running in one).
        guard let live = try bitmap(pane(liveOrchestratorStore(text: markdownFixture)), size),
              let stored = try bitmap(pane(liveOrchestratorStore(text: markdownFixture, storedReply: markdownFixture)), size),
              let a = live.bitmapData, let b = stored.bitmapData else { Issue.record("no bitmaps"); return }
        #expect(live.bytesPerRow == stored.bytesPerRow && live.pixelsHigh == stored.pixelsHigh)
        let top = live.pixelsHigh * 60 / Int(size.height)
        var differing = 0
        for y in top..<live.pixelsHigh {
            for x in 0..<live.bytesPerRow where a[y * live.bytesPerRow + x] != b[y * live.bytesPerRow + x] { differing += 1 }
        }
        #expect(differing == 0, "the stored reply is laid out exactly where the live one was (\(differing) bytes differ)")
    }
#endif
