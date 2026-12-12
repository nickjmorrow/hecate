import Foundation
import SharedUI
import SwiftUI

// Now and Next (src/hub/nownext.ts; docs/orchestrator.md, "Now and Next"): what a project is on, and, only if there are
// any, at most three next steps he could start. The hub works both out from its records; the app only shows them.
// Never nag: no count, badge or dot for Next anywhere, and with no cards nothing shows. Every word on a card is an agent's
// (checked by the hub, still untrusted): drawn as plain text, never as markdown, a link or an action.

/// What a project is on: Now (work is live), Last (what was done last), "No work yet", or the state word.
public struct NowLine: Codable, Equatable, Sendable {
    /// "now", "last", "none" or "state" (an unknown kind from a newer hub draws as its text alone).
    public var kind: String
    public var text: String
    /// Where the text came from: "plan", "request", "brief", "chat", "none" or "state".
    public var from: String?
    /// When it happened (ISO 8601), as the hub wrote it.
    public var at: String?
    /// The plan step's place ("step 2 of 4"), when the text is one.
    public var step: Step?
    /// The project's first open question or approval, when one waits for him.
    public var waitingOn: String?
    public var taskId: String?
    public var chatId: String?
    /// For Last: how it ended when not well ("check failed", "stopped").
    public var note: String?
    /// The only active worker has the same title: the sidebar leaves the Now line out.
    public var repeatsOnlyWorker: Bool

    public struct Step: Codable, Equatable, Sendable {
        public var n: Int
        public var of: Int
    }

    public init(kind: String, text: String, from: String? = nil, at: String? = nil, step: Step? = nil, waitingOn: String? = nil,
                taskId: String? = nil, chatId: String? = nil, note: String? = nil, repeatsOnlyWorker: Bool = false) {
        self.kind = kind
        self.text = text
        self.from = from
        self.at = at
        self.step = step
        self.waitingOn = waitingOn
        self.taskId = taskId
        self.chatId = chatId
        self.note = note
        self.repeatsOnlyWorker = repeatsOnlyWorker
    }

    /// Lenient: a field missing or of another shape reads as none, so a Now line can never fail the board.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "state"
        text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? ""
        from = try? c.decodeIfPresent(String.self, forKey: .from)
        at = try? c.decodeIfPresent(String.self, forKey: .at)
        step = try? c.decodeIfPresent(Step.self, forKey: .step)
        waitingOn = try? c.decodeIfPresent(String.self, forKey: .waitingOn)
        taskId = try? c.decodeIfPresent(String.self, forKey: .taskId)
        chatId = try? c.decodeIfPresent(String.self, forKey: .chatId)
        note = try? c.decodeIfPresent(String.self, forKey: .note)
        repeatsOnlyWorker = (try? c.decodeIfPresent(Bool.self, forKey: .repeatsOnlyWorker)) ?? false
    }

    public var date: Date? { at.flatMap(HubJSON.parse) }
}

/// One suggested next step. `text` and `detail` are an agent's words (checked by the hub, still untrusted); `source` is the hub's.
public struct NextCard: Codable, Equatable, Sendable, Identifiable {
    public var key: String
    /// "retry", "dropped", "left", "followUp", "defaulted" or "undone".
    public var kind: String
    public var text: String
    public var source: String
    public var detail: String?
    public var at: String?

    public var id: String { key }
    public var date: Date? { at.flatMap(HubJSON.parse) }

    public init(key: String, kind: String, text: String, source: String, detail: String? = nil, at: String? = nil) {
        self.key = key
        self.kind = kind
        self.text = text
        self.source = source
        self.detail = detail
        self.at = at
    }

    /// Lenient: a card missing its key or words decodes empty and is never shown (NowNextText.cards).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = (try? c.decodeIfPresent(String.self, forKey: .key)) ?? ""
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? ""
        text = (try? c.decodeIfPresent(String.self, forKey: .text)) ?? ""
        source = (try? c.decodeIfPresent(String.self, forKey: .source)) ?? ""
        detail = try? c.decodeIfPresent(String.self, forKey: .detail)
        at = try? c.decodeIfPresent(String.self, forKey: .at)
    }
}

/// The words and rules of Now and Next, kept apart from the views so the tests can reach them.
enum NowNextText {
    /// The most cards a project shows.
    static let most = 3

    /// The cards to show: well-formed ones he hasn't just dismissed or started, at most three. Nil or none from the hub
    /// (an older hub, or nothing to suggest) is none, and then no Next view is drawn at all.
    static func cards(_ p: ProjectRow, hidden: Set<String> = []) -> [NextCard] {
        Array((p.next ?? []).filter { validKey($0.key) && !$0.text.isEmpty && !hidden.contains($0.key) }.prefix(most))
    }

    /// A card's key as the hub makes them (`<kind>:<event>`, its ids' characters): anything else is never sent back.
    static func validKey(_ key: String) -> Bool {
        guard let colon = key.firstIndex(of: ":") else { return false }
        let kind = key[..<colon], ref = key[key.index(after: colon)...]
        return (1...20).contains(kind.count) && kind.allSatisfy { $0.isASCII && $0.isLetter }
            && (1...200).contains(ref.count) && ref.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "_:-".contains($0)) }
    }

    /// A project id that stays one path segment (the hub's ids are slugs; nothing here may reach another route).
    static func validId(_ id: String) -> Bool {
        (1...200).contains(id.count) && !id.contains { "/?#%\\".contains($0) || $0.isNewline } && id != "." && id != ".."
    }

    /// The Now or Last strip under a project's header: only for work going or done, never "No work yet" or a state word.
    static func strip(_ p: ProjectRow) -> NowLine? {
        guard let now = p.now, now.kind == "now" || now.kind == "last", !now.text.isEmpty else { return nil }
        return now
    }

    /// "Now: Mend the kiln door", "Last: Fix the night mode toggle · check failed · 5h", "No work yet": the line under a
    /// project's name (the Mac sidebar, the iPhone's chat list).
    static func line(_ now: NowLine, at date: Date = .now) -> String? {
        guard !now.text.isEmpty else { return nil }
        switch now.kind {
        case "now":
            return "Now: \(now.text)"
        case "last":
            let age = now.date.flatMap { d in date.timeIntervalSince(d) < 60 ? nil : PhoneChatLine.short(d, now: date) }
            return (["Last: \(now.text)", now.note, age] as [String?]).compactMap { $0 }.joined(separator: " · ")
        default:
            return now.text
        }
    }

    /// The Mac sidebar's second line: none from an older hub, on a resting project, or when the only worker below
    /// already says it (the hub's `repeatsOnlyWorker`) and is showing (`workersShown`: the row is open); nor the bare state
    /// word, which the row's mark already shows. While the workers are folded the line is the only place that says it.
    static func sidebar(_ p: ProjectRow, workersShown: Bool, at date: Date = .now) -> String? {
        guard let now = p.now, !(now.repeatsOnlyWorker && workersShown), !p.resting, now.kind != "state" else { return nil }
        return line(now, at: date)
    }

    /// The strip's grey words after the text: "step 2 of 4", or for Last how it ended and when ("check failed · 2h ago").
    static func meta(_ now: NowLine, at date: Date = .now) -> String? {
        var parts: [String] = []
        if let s = now.step, s.n > 0, s.of >= s.n { parts.append("step \(s.n) of \(s.of)") }
        if now.kind == "last" {
            if let note = now.note, !note.isEmpty { parts.append(note) }
            if let d = now.date { parts.append(ago(d, now: date)) }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "4 min ago", "2h ago", "3d ago".
    static func ago(_ d: Date, now: Date = .now) -> String {
        let s = max(0, now.timeIntervalSince(d))
        switch s {
        case ..<60: return "just now"
        case ..<3600: return "\(Int(s / 60)) min ago"
        case ..<86400: return "\(Int(s / 3600))h ago"
        default: return "\(Int(s / 86400))d ago"
        }
    }

    /// "Dropped from the plan, not done · Dec 9": where a card came from (the hub's words) and the day of its event.
    static func source(_ c: NextCard) -> String {
        let day = c.date.map { $0.formatted(.dateTime.month(.abbreviated).day()) }
        return ([c.source.isEmpty ? nil : c.source, day] as [String?]).compactMap { $0 }.joined(separator: " · ")
    }

    /// An agent's words as plain text: no markdown, no links, no actions. SwiftUI reads markdown only from a string
    /// literal's key; this makes the plain reading explicit for every card and every suggestion message.
    static func plain(_ s: String) -> AttributedString { AttributedString(s) }

    /// A card's mark, by where it came from.
    static func symbol(_ kind: String) -> String {
        switch kind {
        case "idea": "lightbulb"
        case "retry": "arrow.clockwise"
        case "dropped": "minus.circle"
        case "left": "circle.dashed"
        case "followUp": "arrow.turn.down.right"
        case "defaulted": "questionmark.circle"
        case "undone": "arrow.uturn.backward"
        default: "circle"
        }
    }

    /// The label before the strip's text.
    static func label(_ now: NowLine) -> String { now.kind == "last" ? "LAST" : "NOW" }

    /// What VoiceOver reads for a card.
    static func spoken(_ c: NextCard) -> String {
        ([c.text, source(c), c.detail] as [String?]).compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ". ")
    }
}

/// A message he made by tapping Start on a Next card: drawn quietly on his side, as started from a suggestion, with its
/// source (the hub's words) and the card's words as plain text.
struct SuggestionMessageA: View {
    let message: ChatMessage
    var phone = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 3) {
            HStack(spacing: 5) {
                Image(systemName: "arrow.turn.down.right").font(LookA.icon(phone ? 10 : 9, .semibold))
                Text("Started from a suggestion")
            }
            .font(LookA.text(phone ? 11.5 : 11, .medium)).foregroundStyle(LookA.time)
            Text(NowNextText.plain(message.text))
                .font(LookA.text(phone ? 12.5 : 12.5)).foregroundStyle(LookA.secondary)
                .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: phone ? 300 : LookA.bubbleWidth, alignment: .trailing)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Started from a suggestion: \(message.text)")
    }
}

#if os(macOS)

    /// The project page's strip under its header (now-next-mocks, Mac): NOW or LAST with what it is on, its step or how
    /// it ended, and what waits on him; under it, only when there are any, the Next cards with their source, Start and ×.
    struct NowNextStripA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow

        var body: some View {
            let now = NowNextText.strip(project)
            let cards = NowNextText.cards(project, hidden: store.hiddenNext)
            if now != nil || !cards.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    if let now { nowRow(now) }
                    if !cards.isEmpty {
                        HStack(alignment: .top, spacing: 0) {
                            label("NEXT").padding(.top, 12)
                            VStack(spacing: 8) { ForEach(cards) { NextCardRowA(project: project, card: $0) } }
                                .frame(maxWidth: 760)
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(.horizontal, 28).padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .bottom) { Rectangle().fill(LookA.headerRule).frame(height: 1) }
            }
        }

        private func label(_ text: String) -> some View {
            Text(text).font(LookA.text(10.5, .semibold)).tracking(0.6).foregroundStyle(LookA.label)
                .frame(width: 44, alignment: .leading)
        }

        private func nowRow(_ now: NowLine) -> some View {
            let meta = NowNextText.meta(now)
            return HStack(alignment: .firstTextBaseline, spacing: 0) {
                label(NowNextText.label(now))
                (Text(NowNextText.plain(now.text)).font(LookA.text(13, .medium)).foregroundStyle(LookA.ink)
                    + Text(meta.map { "   \($0)" } ?? "").font(LookA.text(12)).foregroundStyle(LookA.time)
                    + Text(now.waitingOn.map { "  · waiting on you: " + $0 } ?? "").font(LookA.text(12)).foregroundStyle(LookA.waiting))
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(([now.kind == "last" ? "Last" : "Now", now.text, meta, now.waitingOn.map { "waiting on you: \($0)" }] as [String?])
                .compactMap { $0 }.joined(separator: ", "))
        }
    }

    /// One Next card on the Mac: its mark, its words (plain), where it came from, Start and ×.
    struct NextCardRowA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let card: NextCard

        var body: some View {
            let busy = store.sending.contains("next-\(card.key)")
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: NowNextText.symbol(card.kind)).font(LookA.icon(12)).foregroundStyle(LookA.secondary).frame(width: 16)
                VStack(alignment: .leading, spacing: 2) {
                    Text(NowNextText.plain(card.text)).font(LookA.text(13)).foregroundStyle(LookA.ink)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    Text(NowNextText.source(card)).font(LookA.text(11.5)).foregroundStyle(LookA.time).lineLimit(1)
                    if let detail = card.detail, !detail.isEmpty {
                        Text(NowNextText.plain(detail)).font(LookA.text(11.5)).foregroundStyle(LookA.time).lineLimit(2)
                    }
                }
                Spacer(minLength: 12)
                Button("Start") { Task { await store.startNext(project: project.id, key: card.key) } }
                    .buttonStyle(InlineButtonA())
                    .help("Ask \(project.name)'s orchestrator to pick this up")
                Button { Task { await store.dismissNext(project: project.id, key: card.key) } } label: {
                    Image(systemName: "xmark").font(LookA.icon(10, .semibold)).frame(width: 18, height: 18).contentShape(.rect)
                }
                .buttonStyle(InlineButtonA(ghost: true))
                .help("Not this one: it won't be suggested again")
                .accessibilityLabel("Dismiss")
            }
            .disabled(busy)
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(LookA.card, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(LookA.cardBorder))
            .accessibilityElement(children: .combine)
            .accessibilityLabel(NowNextText.spoken(card))
        }
    }

#else

    /// The card at the top of a project's chat on the iPhone (now-next-mocks, iPhone): NOW or LAST with its step, when
    /// and what waits on him; under a rule, only when there are any, the NEXT list with Start. A swipe to the left, or
    /// a long press, dismisses a card.
    struct PhoneNowNextCard: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow

        var body: some View {
            let now = NowNextText.strip(project)
            let cards = NowNextText.cards(project, hidden: store.hiddenNext)
            if now != nil || !cards.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    if let now { nowPart(now) }
                    if now != nil, !cards.isEmpty { Rectangle().fill(PhoneLook.headerRule).frame(height: 1) }
                    if !cards.isEmpty {
                        VStack(alignment: .leading, spacing: 12) {
                            label("NEXT")
                            ForEach(cards) { PhoneNextRow(project: project, card: $0) }
                        }
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(PhoneLook.card, in: .rect(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(PhoneLook.cardBorder))
            }
        }

        private func label(_ text: String) -> some View {
            Text(text).lookARole(.fine, .semibold).tracking(0.6).foregroundStyle(PhoneLook.label).accessibilityAddTraits(.isHeader)
        }

        private func nowPart(_ now: NowLine) -> some View {
            VStack(alignment: .leading, spacing: 4) {
                label(NowNextText.label(now))
                Text(NowNextText.plain(now.text)).lookAText(14, .medium, line: 20).foregroundStyle(PhoneLook.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let meta = NowNextText.meta(now) { Text(meta).lookARole(.caption).foregroundStyle(PhoneLook.time) }
                if let waiting = now.waitingOn {
                    Text("Waiting on you: \(waiting)").lookARole(.caption).foregroundStyle(PhoneLook.waiting)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    /// One Next card on the iPhone: its mark, its words (plain), where it came from, and Start; swipe left to dismiss.
    private struct PhoneNextRow: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let card: NextCard
        @State private var offset: CGFloat = 0

        var body: some View {
            let busy = store.sending.contains("next-\(card.key)")
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: NowNextText.symbol(card.kind)).font(LookA.icon(13)).foregroundStyle(PhoneLook.secondary)
                    .frame(width: 18).padding(.top, 2)
                VStack(alignment: .leading, spacing: 3) {
                    Text(NowNextText.plain(card.text)).lookAText(13.5, line: 19).foregroundStyle(PhoneLook.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(NowNextText.source(card)).lookARole(.caption).foregroundStyle(PhoneLook.time)
                        .fixedSize(horizontal: false, vertical: true)
                    if let detail = card.detail, !detail.isEmpty {
                        Text(NowNextText.plain(detail)).lookARole(.caption).foregroundStyle(PhoneLook.time).lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                Button { start() } label: {
                    Text("Start").lookARole(.caption, .semibold).foregroundStyle(PhoneLook.working)
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(LookA.Fixed.working.opacity(0.14), in: Capsule())
                }
                .buttonStyle(.plain)
                .tapTarget(enabled: !busy) { start() }
                .accessibilityLabel("Start: \(card.text)")
            }
            .disabled(busy)
            .offset(x: offset)
            .contentShape(.rect)
            .simultaneousGesture(DragGesture(minimumDistance: 24).onChanged { v in
                guard abs(v.translation.width) > abs(v.translation.height) * 1.5 else { return }
                offset = min(0, v.translation.width)
            }.onEnded { v in
                if v.translation.width < -90, abs(v.translation.width) > abs(v.translation.height) * 1.5 {
                    dismiss()
                } else {
                    withAnimation(.easeOut(duration: 0.15)) { offset = 0 }
                }
            })
            .contextMenu { Button("Dismiss", systemImage: "xmark") { dismiss() } }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(NowNextText.spoken(card))
            .accessibilityAction(named: "Start") { start() }
            .accessibilityAction(named: "Dismiss") { dismiss() }
        }

        private func start() { Task { await store.startNext(project: project.id, key: card.key) } }
        private func dismiss() { Task { await store.dismissNext(project: project.id, key: card.key) } }
    }

#endif
