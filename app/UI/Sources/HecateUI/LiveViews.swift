import SharedUI
import SwiftUI

/// Where a reply's text comes from: a stored row, or a live stream still being written. One view draws both, so when
/// the stored row takes the live row's place (same id, same spot) nothing is laid out again.
enum ReplySource {
    case fixed(String)
    case live(LiveBox)

    /// Still being written.
    var isLive: Bool {
        if case .live = self { return true }
        return false
    }

    /// Reading a live box's text here is what ties a redraw to that one row.
    @MainActor var text: String {
        switch self {
        case let .fixed(t): t
        case let .live(box): box.text
        }
    }
}

/// An agent's reply text: its Markdown as blocks (a conversation draws it in its bubble, `AgentBubbleA`). The blocks
/// are kept between updates (`MarkdownCache`): as live text comes only the open tail is parsed again, and when the
/// stored reply takes the live row's place the same view (and cache) draws it.
struct ReplyBodyA: View {
    let source: ReplySource
    var phone = false
    /// False in a bubble: the text takes only the width it needs, so a short reply makes a short bubble.
    var fill = true
    @State private var cache = MarkdownCache()

    var body: some View {
        MarkdownBlocksView(blocks: cache.blocks(source.text), phone: phone, fill: fill)
    }

    /// Inline code as A draws it: monospaced with no ligatures, one step under the body (the callout's code size, the
    /// same on both platforms), on the tool row's colour. Links read in the violet accent on both platforms, not the
    /// system blue.
    static func codeSpans(_ text: AttributedString, in environment: EnvironmentValues) -> AttributedString {
        var out = text
        let font = LookA.code(LookA.codeSize(.callout), dynamicType: environment.dynamicTypeSize)
        for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true {
            out[run.range].font = font
            out[run.range].backgroundColor = LookA.tool.resolve(in: environment)
        }
        for run in text.runs where run.link != nil {
            out[run.range].foregroundColor = ThemeColor.accent.resolve(in: environment)
        }
        return out
    }
}

/// A live stream that is not reply text: the model thinking (a quiet line with three dots), or a tool's input being
/// written ("Writing Edit input… 3.2 KB", as a tool row).
struct LiveStatusA: View {
    let row: LiveRow
    var phone = false

    var body: some View {
        switch row.kind {
        case .tool:
            LiveToolRowA(row: row, phone: phone)
        case .thinking, .text:
            ThinkingRowA(phone: phone)
        }
    }
}

/// The tool row while its input is being written: reads the box, so only this row redraws as the size grows.
private struct LiveToolRowA: View {
    let row: LiveRow
    let phone: Bool

    var body: some View {
        ToolRowA(symbol: "circle.dotted", title: LiveText.toolTitle(row.name, bytes: row.box.bytes), detail: nil)
    }
}

/// The words the live rows use, kept apart so tests can read them.
enum LiveText {
    /// "Writing Edit input… 3.2 KB": what a tool row says while the model writes the tool's input.
    static func toolTitle(_ name: String?, bytes: Int) -> String {
        let what = "Writing \(name ?? "tool") input…"
        guard bytes > 0 else { return what }
        return what + " " + (bytes < 1024 ? "\(bytes) B" : String(format: "%.1f KB", Double(bytes) / 1024))
    }
}

/// An orchestrator's reply turn, stored or live: reply text always goes through the same bubble (`AgentBubbleA`), so
/// the stored row replaces the live one in place. A stored reply shows when it came; a live one, nothing yet.
struct TurnReplyA: View {
    let turn: ChatTurn
    var phone = false

    var body: some View {
        if case let .live(row) = turn, row.kind != .text {
            LiveStatusA(row: row, phone: phone)
        } else {
            AgentBubbleA(source: turn.replySource, time: turn.replyTime, phone: phone)
        }
    }
}

extension ChatTurn {
    /// A reply turn's text: a stored reply's, or a live stream's box.
    var replySource: ReplySource {
        switch self {
        case let .live(row): .live(row.box)
        case let .reply(m): .fixed(m.text)
        case let .owner(m): .fixed(m.text)
        // Never drawn as a reply (SuggestionMessageA draws it, plain).
        case .suggestion, .work: .fixed("")
        }
    }

    /// When a stored reply came; nil while it is still being written.
    var replyTime: Date? {
        if case let .reply(m) = self { return m.at }
        return nil
    }
}

/// One line of a chat's transcript (a worker's, or a one-off chat's): a stored item, or a live stream. A line's id is
/// its stream id when it has one, so a stored reply keeps the identity its live row had.
struct TranscriptLine: Identifiable {
    let id: String
    let item: TranscriptItem?
    let live: LiveRow?

    /// The stored items with each one's stream id (a worker's `assistant_text` and `tool_use` carry `data.sid`), then the
    /// live rows whose stored row hasn't come yet, in the order they began.
    static func build(_ items: [TranscriptItem], events: [HubEvent], live: [LiveRow]) -> [TranscriptLine] {
        var sids: [Int: String] = [:]
        for e in events where e.kind == "assistant_text" || e.kind == "tool_use" {
            if let sid = e.data["sid"]?.string { sids[e.seq] = sid }
        }
        var seen = Set<String>()
        var out: [TranscriptLine] = []
        for item in items {
            let sid = sids[item.id]
            // Two rows with one sid (should never be): the later one gets its own id.
            let id = sid.flatMap { seen.insert($0).inserted ? $0 : nil } ?? "e\(item.id)"
            out.append(TranscriptLine(id: id, item: item, live: nil))
        }
        for row in live where !seen.contains(row.sid) {
            out.append(TranscriptLine(id: row.sid, item: nil, live: row))
        }
        return out
    }
}

/// Whether he is at the bottom of a conversation, and whether new text should take the view down with it: only while
/// he is there. Only his own scrolling takes him off the end: a lazy list re-measuring its rows moves the offset and
/// the content's height without him, and that never counts.
enum ScrollFollow {
    struct Geometry: Equatable {
        /// The content's height with its bottom inset (the box riding over it).
        var contentHeight: CGFloat
        /// Where the visible part ends, in the content's coordinates.
        var visibleBottom: CGFloat
        var offset: CGFloat
    }

    /// How far above the end still counts as the end.
    static let slack: CGFloat = 24

    static func atBottom(_ g: Geometry) -> Bool { g.contentHeight - g.visibleBottom <= slack }

    /// At the bottom after a change. While his finger or the trackpad is on it (`scrolling`, or its momentum), where
    /// it is decides. Otherwise the view only moved by itself (text came, a lazy list re-measured, the window
    /// changed), which never takes him off the end; the one exception is a plain upward step with the content's height
    /// unchanged, a mouse wheel's notch that reports no scroll phase.
    static func next(was: Bool, old: Geometry, new: Geometry, scrolling: Bool) -> Bool {
        if scrolling || atBottom(new) { return atBottom(new) }
        guard was else { return false }
        let wheelUp = new.contentHeight == old.contentHeight && new.offset < old.offset - 1
        return !wheelUp
    }

    /// Whether to take the view to the end: he is following it, isn't scrolling himself, and the end is below the view
    /// at all (the slack only decides whether he is at the end; while he is, the end is pinned exactly).
    static func follows(following: Bool, scrolling: Bool, new: Geometry) -> Bool {
        following && !scrolling && new.contentHeight - new.visibleBottom > 0.5
    }
}

/// What `FollowBottom` keeps between geometry changes. A class, so a change redraws nothing (a state per change made
/// SwiftUI warn of several updates in one frame).
/// Every decision `FollowBottom` makes is here, so the tests can play a pane's phases and geometry through it on any OS.
@MainActor final class ScrollFollower {
    var following = true
    var scrolling = false
    var last: ScrollFollow.Geometry?
    /// A move to the end is queued for the next turn of the run loop: at most one a frame.
    var queued = false

    /// His finger or the trackpad is on it, or its momentum.
    static func isHis(_ phase: ScrollPhase) -> Bool { phase == .tracking || phase == .interacting || phase == .decelerating }

    /// The scroll phase changed. Where his scroll came to rest decides whether he follows from now on. Only the end of
    /// his own scroll: the idle phase a pane reports as it opens, before its lazy rows have taken it to the end, is not one.
    func phase(_ phase: ScrollPhase) {
        let was = scrolling
        scrolling = Self.isHis(phase)
        if was, !scrolling, let g = last { following = ScrollFollow.atBottom(g) }
    }

    /// The geometry changed: true when the view should be taken to the end.
    func geometry(old: ScrollFollow.Geometry, new: ScrollFollow.Geometry) -> Bool {
        last = new
        following = ScrollFollow.next(was: following, old: old, new: new, scrolling: scrolling)
        return ScrollFollow.follows(following: following, scrolling: scrolling, new: new)
    }

    /// A queued move to the end runs: true when it should still move (he may have scrolled since it was queued).
    func moveRuns() -> Bool {
        queued = false
        return following && !scrolling
    }
}

/// Follows a conversation's end as it grows, only while he is at the end (Mac and iPhone). `force` changing (his own
/// new message) takes the view to the end wherever he is.
struct FollowBottom<Key: Equatable>: ViewModifier {
    let proxy: ScrollViewProxy
    let anchor: String
    let force: Key
    @State private var follower = ScrollFollower()
    @State private var position = ScrollPosition(edge: .bottom)

    func body(content: Content) -> some View {
        content
            .scrollPosition($position)
            .onScrollPhaseChange { _, phase in follower.phase(phase) }
            .onScrollGeometryChange(for: ScrollFollow.Geometry.self) { g in
                // Whole points: a change of a fraction of a point (a layout settling) is not a change worth an update.
                ScrollFollow.Geometry(contentHeight: (g.contentSize.height + g.contentInsets.bottom).rounded(), visibleBottom: g.visibleRect.maxY.rounded(),
                                      offset: g.contentOffset.y.rounded())
            } action: { old, new in
                if follower.geometry(old: old, new: new) { toEnd() }
            }
            .onChange(of: force) {
                follower.following = true
                toEnd()
            }
    }

    /// The end's bottom pinned to the view's bottom, once a turn of the run loop (a frame) however many changes came
    /// in it. On the run loop itself rather than a task: it runs before the frame is drawn.
    private func toEnd() {
        let f = follower
        guard !f.queued else { return }
        f.queued = true
        let position = $position
        RunLoop.main.perform(inModes: [.common]) {
            MainActor.assumeIsolated {
                guard f.moveRuns() else { return }
                // The content's bottom edge, not a row's id: a lazy list finds an id from estimated heights and
                // creeps towards it; the edge is exact. No animation, so nothing is left half way.
                var t = Transaction()
                t.disablesAnimations = true
                withTransaction(t) { position.wrappedValue.scrollTo(edge: .bottom) }
            }
        }
    }
}

extension View {
    /// Keeps a conversation at its end while he is there (see `FollowBottom`).
    func followBottom(_ proxy: ScrollViewProxy, anchor: String = "end", force: some Equatable) -> some View {
        modifier(FollowBottom(proxy: proxy, anchor: anchor, force: force))
    }

    /// While on screen, the hub sends this conversation's live replies.
    func watchesLive(_ topic: LiveTopic?, store: HubStore) -> some View {
        onAppear { if let topic { store.watchLive(topic, true) } }
            .onDisappear { if let topic { store.watchLive(topic, false) } }
            .onChange(of: topic) { old, new in
                if let old { store.watchLive(old, false) }
                if let new { store.watchLive(new, true) }
            }
    }
}
