import SharedUI
import SwiftUI

/// Where a reply's text comes from: a stored row, or a live stream still being written. One view draws both, so when
/// the stored row takes the live row's place (same id, same spot) nothing is laid out again.
enum ReplySource {
    case fixed(String)
    case live(LiveBox)

    /// Reading a live box's text here is what ties a redraw to that one row.
    @MainActor var text: String {
        switch self {
        case let .fixed(t): t
        case let .live(box): box.text
        }
    }
}

/// An agent's reply, as look A draws it: flat text, no bubble (15 on 24 on the Mac, 13.5 on 21 on the iPhone), its
/// Markdown as blocks. The blocks are kept between updates (`MarkdownCache`): as live text comes only the open tail is
/// parsed again, and when the stored reply takes the live row's place the same view (and cache) draws it.
struct ReplyBodyA: View {
    let source: ReplySource
    var phone = false
    @State private var cache = MarkdownCache()

    var body: some View {
        MarkdownBlocksView(blocks: cache.blocks(source.text), phone: phone)
    }

    /// Inline code as A draws it: monospaced with no ligatures, a size down, on the tool row's colour.
    static func codeSpans(_ text: AttributedString, in environment: EnvironmentValues, phone: Bool) -> AttributedString {
        var out = text
        let font = LookA.code(phone ? 12 : 13, dynamicType: environment.dynamicTypeSize)
        for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true {
            out[run.range].font = font
            out[run.range].backgroundColor = LookA.tool.resolve(in: environment)
        }
        return out
    }
}

/// A live stream that is not reply text: the model thinking (a quiet line with the live dot), or a tool's input being
/// written ("Writing Edit input… 3.2 KB", as a tool row).
struct LiveStatusA: View {
    let row: LiveRow
    var phone = false

    var body: some View {
        switch row.kind {
        case .tool:
            LiveToolRowA(row: row, phone: phone)
        case .thinking, .text:
            HStack(spacing: 8) {
                DotA(color: LookA.working, live: true)
                Text("Thinking…")
            }
            .lookAText(phone ? 12.5 : 12, line: phone ? 17 : LookA.line(12)).foregroundStyle(LookA.muted)
            .accessibilityElement(children: .combine)
        }
    }
}

/// The tool row while its input is being written: reads the box, so only this row redraws as the size grows.
private struct LiveToolRowA: View {
    let row: LiveRow
    let phone: Bool

    var body: some View {
        let title = LiveText.toolTitle(row.name, bytes: row.box.bytes)
        #if os(macOS)
            ToolRowA(symbol: "circle.dotted", title: title, detail: nil)
        #else
            if phone { PhoneToolRow(symbol: "circle.dotted", title: title) } else { ToolRowA(symbol: "circle.dotted", title: title, detail: nil) }
        #endif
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

/// An orchestrator's reply turn, stored or live: reply text always goes through the same view (`ReplyBodyA`), so the
/// stored row replaces the live one in place.
struct TurnReplyA: View {
    let turn: ChatTurn
    var phone = false

    var body: some View {
        if case let .live(row) = turn, row.kind != .text {
            LiveStatusA(row: row, phone: phone)
        } else {
            ReplyBodyA(source: turn.replySource, phone: phone)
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
        case .work: .fixed("")
        }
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
/// he is there. Text coming in doesn't move him off the bottom; his own scrolling does.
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

    /// At the bottom after a change: if only the content or the view's size changed (he didn't scroll), he stays where he was.
    static func next(was: Bool, old: Geometry, new: Geometry) -> Bool {
        if new.offset == old.offset, new.contentHeight != old.contentHeight || new.visibleBottom != old.visibleBottom { return was }
        return atBottom(new)
    }

    /// Whether to scroll to the end: he was at it, and the content grew past the view.
    static func follows(was: Bool, old: Geometry, new: Geometry) -> Bool {
        was && new.contentHeight > old.contentHeight && !atBottom(new)
    }
}

/// Follows a conversation's end as it grows, only while he is at the end (Mac and iPhone). `force` changing (his own
/// new message) takes the view to the end wherever he is.
struct FollowBottom<Key: Equatable>: ViewModifier {
    let proxy: ScrollViewProxy
    let anchor: String
    let force: Key
    @State private var atBottom = true

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: ScrollFollow.Geometry.self) { g in
                ScrollFollow.Geometry(contentHeight: g.contentSize.height + g.contentInsets.bottom, visibleBottom: g.visibleRect.maxY, offset: g.contentOffset.y)
            } action: { old, new in
                let follow = ScrollFollow.follows(was: atBottom, old: old, new: new)
                atBottom = ScrollFollow.next(was: atBottom, old: old, new: new)
                if follow { proxy.scrollTo(anchor, anchor: .bottom) }
            }
            .onChange(of: force) {
                atBottom = true
                proxy.scrollTo(anchor, anchor: .bottom)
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
