// Live replies on the Mac, drawn from made-up data: a reply mid-stream (a fence closed, a table half written), the
// thinking row, and the finished reply with a code block, a list and a table. It also checks that the stored reply draws
// exactly as its finished live row did, but for its time (no layout jump when one takes the other's place): that check
// runs every time; the pictures only when HECATE_RENDER_DIR names a folder. The iPhone's are drawn in the iOS Simulator
// (RenderLiveIOSTests).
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

    /// The bubbles' time slots a render reported (`MetaSlotKey`), in points from the top left.
    @MainActor private final class Slots {
        var frames: [CGRect] = []
    }

    @MainActor private func bitmap(_ view: some View, _ size: CGSize, slots: Slots? = nil) -> NSBitmapImageRep? {
        let reported = view.onPreferenceChange(MetaSlotKey.self) { frames in MainActor.assumeIsolated { slots?.frames = frames } }
        let host = NSHostingView(rootView: reported.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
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
    }

    /// Runs on every check (it draws, but writes no files).
    @MainActor
    @Test func aStoredReplyChangesNothingButItsTime() throws {
        SharedTheme.appDefault = .hecate
        let size = CGSize(width: 900, height: 900)
        func pane(_ store: HubStore) -> some View {
            // The diagrams behind are held still: they move between the two pictures, and this compares the reply.
            OrchestratorA(pick: .constant(.tab(.orchestrator)), draft: .constant("")).environment(store).environment(\.diagramsStill, true)
                .background(LookA.window)
        }
        // The finished live row and the stored reply that takes its place draw the same pixels below the header (the
        // header's dot differs: a turn is running in one), but for the stored reply's time, which appears in the slot
        // already kept for it: every differing pixel lies inside the last bubble's time slot, so nothing moved. A long
        // reply and a short one (whose bubble would widen if the slot weren't kept while it is written).
        for (name, reply) in [("long", markdownFixture), ("short", "Yes, they pass.")] {
            try expectOnlyTheTimeDiffers(name, pane(liveOrchestratorStore(text: reply)),
                                         pane(liveOrchestratorStore(text: reply, storedReply: reply)), size)
        }
    }

    @MainActor private func expectOnlyTheTimeDiffers(_ name: String, _ livePane: some View, _ storedPane: some View, _ size: CGSize) {
        let slots = Slots()
        guard let live = bitmap(livePane, size), let stored = bitmap(storedPane, size, slots: slots),
              let a = live.bitmapData, let b = stored.bitmapData else { Issue.record("no bitmaps (\(name))"); return }
        #expect(live.bytesPerRow == stored.bytesPerRow && live.pixelsHigh == stored.pixelsHigh)
        let scale = live.pixelsHigh / Int(size.height), bytesPerPixel = live.bytesPerRow / live.pixelsWide
        let top = 60 * scale
        var box: (minX: Int, maxX: Int, minY: Int, maxY: Int)?
        for y in top..<live.pixelsHigh {
            for x in 0..<live.bytesPerRow where a[y * live.bytesPerRow + x] != b[y * live.bytesPerRow + x] {
                let px = x / bytesPerPixel
                box = box.map { (min($0.minX, px), max($0.maxX, px), min($0.minY, y), max($0.maxY, y)) } ?? (px, px, y, y)
            }
        }
        guard let box else { Issue.record("the stored \(name) reply shows no time"); return }
        // The last bubble's time slot, in pixels, with a point of slack for anti-aliasing.
        guard let slot = slots.frames.max(by: { $0.minY < $1.minY }) else { Issue.record("no time slot reported (\(name))"); return }
        let s = CGFloat(scale)
        let allowed = CGRect(x: slot.minX * s, y: slot.minY * s, width: slot.width * s, height: slot.height * s).insetBy(dx: -s, dy: -s)
        let differing = CGRect(x: CGFloat(box.minX), y: CGFloat(box.minY), width: CGFloat(box.maxX - box.minX + 1), height: CGFloat(box.maxY - box.minY + 1))
        #expect(allowed.contains(differing), "\(name): only the time differs, inside its slot (\(differing) differs; the slot is \(allowed))")
    }
#endif
