import SharedUI
import SwiftUI
#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// The conversation as the owner picked it on 14 Dec 2026: design/juice/conversation-1.html, direction A ("floating
/// capsule, both sides bubbles"), with its box-states sheet and its motion spec. One set of surfaces, padding, radius
/// and type for everything in a conversation, on the Mac and the iPhone:
///
/// - his messages and the agent's are the same bubble (his on the right on the accent's soft tint, the agent's on the
///   left on the field colour), each with a quiet date and time and a Copy action;
/// - an agent's steps fold into one slim group ("3 steps · done") that opens to slim rows;
/// - questions and approvals are one card with a coloured left edge;
/// - the message box is a capsule with even padding and its controls on one row (LookA.swift, PhoneChatsA.swift).
///
/// The drawing's values are mapped to the .hecate theme's roles; what differs from it is in design/README.md.
enum ConvA {
    /// Between the conversation's items (the drawing's `gap: var(--space-m)`).
    static let gap = Space.m
    /// A bubble's corners (`.d1-msg`, 16 px).
    static let bubbleRadius: CGFloat = 16
    /// A bubble's padding (`.d1-msg`: 12 by 14).
    static let bubbleInsets = EdgeInsets(top: Space.m, leading: 14, bottom: Space.m, trailing: 14)
    /// The widest a bubble gets on the Mac: 86% of the conversation's column.
    static let bubbleWidth = (LookA.column * 0.86).rounded()
    /// The share of the iPhone's width a bubble may take (the drawing's 92-94% of the column, inside its gutters).
    static let phoneBubbleShare: CGFloat = 0.88
    /// A step row's height (the spec's "30pt slim rows (down from 44pt)") and the group's summary row (32).
    static let stepRow: CGFloat = 30
    static let stepsHeader: CGFloat = 32
    /// How long "Copied" shows after a copy (the drawing's 1.4 s).
    static let copiedFor: Duration = .milliseconds(1400)

    // Surfaces.
    static let mineFill = ThemeColor.accent.soft(.callout)
    static let mineEdge = ThemeColor.accent.soft(.edge)
    static let agentFill = ThemeColor.field
    static let edge = ThemeColor.line
    /// Steps, questions and approvals: the card a step below the bubbles.
    static let groupFill = ThemeColor.card
    /// The hairline between step rows.
    static let rowRule = ThemeExtra.rule
}

// MARK: Time and copy

/// A message's quiet date and time: today's say "Today 9:41 AM", yesterday's "Yesterday 9:41 AM", older ones the day
/// and the time ("Dec 12, 9:41 AM", with the year when it isn't this year's).
enum MessageTime {
    /// The styles, built once for the device's settings (they follow changes to them); a test names its own calendar
    /// and locale.
    private struct Styles {
        let time: Date.FormatStyle
        let day: Date.FormatStyle
        let dayAndYear: Date.FormatStyle
        let full: Date.FormatStyle

        init(calendar: Calendar, locale: Locale, timeZone: TimeZone) {
            time = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: timeZone)
            day = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: timeZone).month(.abbreviated).day()
            dayAndYear = day.year()
            full = Date.FormatStyle(date: .complete, time: .shortened, locale: locale, calendar: calendar, timeZone: timeZone)
        }
    }

    private static let device = Styles(calendar: .autoupdatingCurrent, locale: .autoupdatingCurrent, timeZone: .autoupdatingCurrent)

    private static func styles(_ calendar: Calendar?, _ locale: Locale?) -> (Styles, Calendar) {
        guard calendar != nil || locale != nil else { return (device, .autoupdatingCurrent) }
        let calendar = calendar ?? .autoupdatingCurrent
        return (Styles(calendar: calendar, locale: locale ?? .autoupdatingCurrent, timeZone: calendar.timeZone), calendar)
    }

    static func label(_ date: Date, now: Date = .now, calendar: Calendar? = nil, locale: Locale? = nil) -> String {
        let (styles, calendar) = styles(calendar, locale)
        let time = date.formatted(styles.time)
        if calendar.isDate(date, inSameDayAs: now) { return "Today \(time)" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday \(time)" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return "\(date.formatted(sameYear ? styles.day : styles.dayAndYear)), \(time)"
    }

    /// The whole date and time, for the label's tooltip and VoiceOver.
    static func full(_ date: Date, calendar: Calendar? = nil, locale: Locale? = nil) -> String {
        date.formatted(styles(calendar, locale).0.full)
    }
}

/// Today, as the messages' times read it: it moves on at midnight (and when the clock or the time zone changes), so an
/// open conversation's "Today" becomes "Yesterday" without a reload.
@MainActor @Observable
final class DayClock {
    static let shared = DayClock()
    /// Bumped on each change of day; reading `now` ties a view's redraw to it.
    private(set) var day = 0
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    private init() {
        observers = [Notification.Name.NSCalendarDayChanged, .NSSystemTimeZoneDidChange, .NSSystemClockDidChange].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { DayClock.shared.tick() }
            }
        }
    }

    /// The time now, for a label that says Today or Yesterday.
    var now: Date {
        _ = day
        return .now
    }

    func tick() { day += 1 }
}

/// What Copy puts on the clipboard: the message as written (Markdown and all), without the blank lines around it.
enum MessageCopy {
    static func text(_ message: String) -> String { message.trimmingCharacters(in: .whitespacesAndNewlines) }

    #if os(macOS)
        /// Puts `text` on a pasteboard (the general one unless a test names its own).
        static func copy(_ message: String, to board: NSPasteboard = .general) {
            board.clearContents()
            board.setString(text(message), forType: .string)
        }
    #else
        static func copy(_ message: String, to board: UIPasteboard = .general) {
            board.string = text(message)
        }
    #endif
}

/// The bubble's quiet line: the date and time on the left, Copy on the right. On the Mac Copy shows while the pointer
/// is over the message; on iPhone it is always there, quieter (and the bubble's long-press menu has it too).
struct MessageMetaA: View {
    let time: Date?
    let copy: String
    /// The pointer is over the message (Mac).
    var hovering = false
    var who: String
    /// A reply still being written: its time comes when it is stored, so the line keeps the time's room now (an
    /// unseen label of today's time) and the bubble doesn't widen when it lands.
    var reservesTime = false
    @State private var copied = false

    #if os(macOS)
        private let phone = false
    #else
        private let phone = true
    #endif

    /// How far the iPhone's Copy region may grow past the small label, so it is a full 44 pt tall: up over the line's
    /// 6 pt gap into the last line of text (a tap there does nothing else), down through the bubble's 12 pt padding.
    static let copyGrowth = TapTargets.Growth(top: 14, bottom: 14)

    var body: some View {
        HStack(spacing: Space.s) {
            if let time {
                Text(MessageTime.label(time, now: DayClock.shared.now)).textRole(.figureSmall).foregroundStyle(LookA.time)
                    .help(MessageTime.full(time))
                    .accessibilityLabel(MessageTime.full(time))
                    .background(MetaSlotKey.reporter)
            } else if reservesTime {
                Text(MessageTime.label(DayClock.shared.now)).textRole(.figureSmall).hidden()
                    .accessibilityHidden(true)
                    .background(MetaSlotKey.reporter)
            }
            Spacer(minLength: Space.s)
            if !copy.isEmpty { copyButton }
        }
    }

    private var copyButton: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
        let action = {
            MessageCopy.copy(copy)
            copied = true
            Task {
                try? await Task.sleep(for: ConvA.copiedFor)
                copied = false
            }
        }
        return Button(action: action) {
            Text(copied ? "Copied" : "Copy").textRole(.caption, weight: .medium)
                .foregroundStyle(copied ? AnyShapeStyle(ThemeColor.done) : AnyShapeStyle(LookA.secondary))
                .padding(.horizontal, Space.s - Space.xxs).padding(.vertical, Space.xxs)
                .background(hovering && !phone ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: shape)
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .opacity(phone ? 0.72 : hovering || copied ? 1 : 0)
        .animate(Motion.press, value: hovering)
        .animate(Motion.press, value: copied)
        #if !os(macOS)
            .tapTarget(grow: Self.copyGrowth, action: action)
        #endif
            .help("Copy the message")
            .accessibilityLabel(copied ? "Copied" : "Copy \(who)")
    }
}

/// Where a bubble's time sits (or the room kept for it), in the window's space: the render test reads it to check that
/// a stored reply changes nothing but its time.
struct MetaSlotKey: PreferenceKey {
    static let defaultValue: [CGRect] = []
    static func reduce(value: inout [CGRect], nextValue: () -> [CGRect]) { value += nextValue() }

    static var reporter: some View {
        GeometryReader { Color.clear.preference(key: MetaSlotKey.self, value: [$0.frame(in: .global)]) }
    }
}

/// A bubble's text column and its quiet line, as wide as the wider of the two (the text wraps within what the bubble
/// may take; the line never makes a short message wide).
struct BubbleStack: Layout {
    var spacing: CGFloat = 6

    /// Each subview's size per proposed width, so a pass measures the text (Markdown and all) once for each width it
    /// asks about. SwiftUI makes a new cache whenever the subviews change.
    struct Cache {
        var sizes: [[CGFloat: CGSize]] = [[:], [:]]
    }

    func makeCache(subviews _: Subviews) -> Cache { Cache() }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        guard subviews.count == 2 else { return .zero }
        let w = width(proposal, subviews, &cache)
        return CGSize(width: w, height: size(0, w, subviews, &cache).height + spacing + size(1, w, subviews, &cache).height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        guard subviews.count == 2 else { return }
        let along = ProposedViewSize(width: bounds.width, height: nil)
        let top = size(0, bounds.width, subviews, &cache).height
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: along)
        subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.minY + top + spacing), anchor: .topLeading, proposal: along)
    }

    /// Subview `i`'s size at `width` (nil: its own), measured once per width.
    private func size(_ i: Int, _ width: CGFloat?, _ subviews: Subviews, _ cache: inout Cache) -> CGSize {
        let key = width ?? -1
        if let known = cache.sizes[i][key] { return known }
        let measured = subviews[i].sizeThatFits(ProposedViewSize(width: width, height: nil))
        cache.sizes[i][key] = measured
        return measured
    }

    private func width(_ proposal: ProposedViewSize, _ subviews: Subviews, _ cache: inout Cache) -> CGFloat {
        let text = size(0, proposal.width, subviews, &cache).width
        let line = size(1, nil, subviews, &cache).width
        let wanted = max(text, line)
        guard let most = proposal.width, most.isFinite else { return wanted }
        return min(most, wanted)
    }
}

/// One message as A draws both sides: a 16-pt-rounded bubble, his on the right on the accent's soft tint, the agent's
/// on the left on the field colour, the text selectable, the date and time and Copy under it.
struct BubbleA<Content: View>: View {
    enum Side { case mine, agent }
    let side: Side
    var time: Date?
    /// What Copy puts on the clipboard; empty: no Copy (nothing written yet).
    let copy: String
    /// Still being written: the time's room is kept (see `MessageMetaA`).
    var reservesTime = false
    @ViewBuilder var content: Content
    @State private var hovering = false

    private var alignment: Alignment { side == .mine ? .trailing : .leading }
    private var who: String { side == .mine ? "your message" : "the reply" }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: ConvA.bubbleRadius, style: .continuous)
        BubbleStack {
            content
            MessageMetaA(time: time, copy: copy, hovering: hovering, who: who, reservesTime: reservesTime)
        }
        .padding(ConvA.bubbleInsets)
        .background(side == .mine ? AnyShapeStyle(ConvA.mineFill) : AnyShapeStyle(ConvA.agentFill), in: shape)
        .overlay(shape.strokeBorder(side == .mine ? AnyShapeStyle(ConvA.mineEdge) : AnyShapeStyle(ConvA.edge)))
        .contentShape(shape)
        .onHover { hovering = $0 }
        .contextMenu {
            if !copy.isEmpty { Button("Copy", systemImage: "doc.on.doc") { MessageCopy.copy(copy) } }
        }
        #if os(macOS)
        .frame(maxWidth: ConvA.bubbleWidth, alignment: alignment)
        #else
        .containerRelativeFrame(.horizontal, alignment: alignment) { w, _ in w * ConvA.phoneBubbleShare }
        #endif
        .frame(maxWidth: .infinity, alignment: alignment)
    }
}

/// His message: any files as chips over the text.
struct UserBubbleA: View {
    @Environment(HubStore.self) private var store: HubStore?
    let text: String
    var time: Date?
    var files: [String] = []
    /// The message's id: one the hub hasn't stored yet (`HubStore.outgoing`) is drawn on its way, or "Not sent" with Retry and Edit.
    var id: String?

    private var outgoing: HubStore.Outgoing? { id.flatMap { store?.outgoing[$0] } }

    var body: some View {
        if outgoing?.failed == true, let id, let store {
            VStack(alignment: .trailing, spacing: Space.xs) {
                bubble
                NotSentA(retry: { Task { await store.retry(id) } }, edit: { store.edit(id) })
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        } else {
            bubble
        }
    }

    private var bubble: some View {
        BubbleA(side: .mine, time: time, copy: text) {
            VStack(alignment: .leading, spacing: Space.s) {
                ForEach(Array(files.enumerated()), id: \.offset) { _, name in FileChipA(name: name) }
                Text(text).textRole(.body).lineSpacing(3).foregroundStyle(LookA.ink).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        // On its way: a touch fainter until the hub has it (usually a blink), so nothing jumps when it lands.
        .opacity(outgoing?.failed == false ? 0.6 : 1)
        .animate(Motion.standard, value: outgoing == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAction(named: "Copy") { MessageCopy.copy(text) }
    }

    /// What VoiceOver reads, built in steps so older compilers type-check it quickly.
    private var spoken: String {
        var parts = "You"
        if let time {
            let when: String = MessageTime.label(time, now: DayClock.shared.now)
            parts += ", " + when
        }
        parts += ": " + text
        if !files.isEmpty {
            parts += ". Attached: " + files.joined(separator: ", ")
        }
        if outgoing?.failed == true { parts += ". Not sent" }
        return parts
    }
}

/// Under his message when the hub refused it: what happened, Retry (sends it again, in its place) and Edit (back into the box).
struct NotSentA: View {
    let retry: () -> Void
    let edit: () -> Void

    var body: some View {
        HStack(spacing: Space.s) {
            Label("Not sent", systemImage: "exclamationmark.circle").foregroundStyle(LookA.failed)
            Button("Retry", action: retry).buttonStyle(.borderless).foregroundStyle(ThemeColor.accent)
            Button("Edit", action: edit).buttonStyle(.borderless).foregroundStyle(ThemeColor.accent)
        }
        .textRole(.caption, weight: .medium)
    }
}

/// The agent's reply, stored or still being written, in its bubble: the same view draws both, so the stored reply
/// takes the live one's place without a jump. A live reply has no time until it is stored.
struct AgentBubbleA: View {
    let source: ReplySource
    var time: Date?
    var phone = false

    var body: some View {
        // Before its first word a live reply is still the model thinking: no empty bubble.
        if source.text.isEmpty {
            ThinkingRowA(phone: phone)
        } else {
            BubbleA(side: .agent, time: time, copy: source.text, reservesTime: source.isLive) {
                ReplyBodyA(source: source, phone: phone, fill: false)
            }
        }
    }
}

// MARK: Steps

/// One step as the slim rows draw it.
struct StepLine: Identifiable, Equatable {
    let id: String
    let title: String
    var detail: String?
    var failed = false
    /// Started and not finished yet.
    var running = false
    var at: Date?
    var symbol = "checkmark"
}

/// The words and marks of a folded group of steps.
enum StepsSummary {
    enum Badge: Equatable {
        case running, done
        case failed(Int)

        var word: String {
            switch self {
            case .running: "running"
            case .done: "done"
            case let .failed(n): n == 1 ? "failed" : "\(n) failed"
            }
        }
    }

    /// "1 step", "3 steps".
    static func count(_ n: Int) -> String { n == 1 ? "1 step" : "\(n) steps" }

    /// Running while one hasn't finished, failed when any did, done otherwise.
    static func badge(_ steps: [StepLine]) -> Badge {
        if steps.contains(where: \.running) { return .running }
        let failed = steps.count(where: \.failed)
        return failed > 0 ? .failed(failed) : .done
    }

    /// How long the steps took from the first to the last, as the drawing writes it ("1.4s", "3 min"); nil under a second
    /// or when the times aren't known.
    static func duration(_ steps: [StepLine]) -> String? {
        guard let first = steps.first?.at, let last = steps.last?.at else { return nil }
        let s = last.timeIntervalSince(first)
        if s < 1 { return nil }
        if s < 60 { return String(format: "%.1fs", s) }
        if s < 3600 { return "\(Int(s / 60)) min" }
        return DisplayFormat.duration(seconds: Int(s))
    }

    /// A step's verb and what it acted on ("Read" and "src/footer.css"), when the rest is one word (a path or a name):
    /// the drawing sets that part in mono. A sentence ("Run the parser tests") stays one piece of text.
    static func split(_ title: String) -> (verb: String, target: String)? {
        let parts = title.split(separator: " ", maxSplits: 1).map(String.init)
        guard parts.count == 2, !parts[1].isEmpty, !parts[1].contains(" ") else { return nil }
        return (parts[0], parts[1])
    }
}

/// A's folded steps (`.steps-group`): one 32 pt row ("3 steps", its badge, how long it took) that opens to the slim rows.
/// Folded by default: the conversation stays about what was said.
struct StepsGroupA: View {
    let steps: [StepLine]
    @State private var open = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            summary
            if open {
                ForEach(steps) { step in
                    Rectangle().fill(ConvA.rowRule).frame(height: 1)
                    StepRowA(step: step)
                }
                .transition(.opacity)
            }
        }
        .background(ConvA.groupFill, in: shape)
        .overlay(shape.strokeBorder(ConvA.edge))
        .clipShape(shape)
        .animate(Motion.standard, value: open)
    }

    private var summary: some View {
        let badge = StepsSummary.badge(steps)
        let toggle = { open.toggle() }
        return Button(action: toggle) {
            HStack(spacing: Space.s) {
                Image(systemName: "chevron.right").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
                    .rotationEffect(.degrees(open ? 90 : 0))
                Text(StepsSummary.count(steps.count)).textRole(.callout).foregroundStyle(LookA.secondary)
                StepsBadgeA(badge: badge)
                Spacer(minLength: Space.s)
                if let took = StepsSummary.duration(steps) { Text(took).textRole(.figureSmall).foregroundStyle(LookA.time) }
            }
            .padding(.horizontal, Space.m)
            .frame(height: ConvA.stepsHeader)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        #if !os(macOS)
            .tapTarget(shareGap: true, action: toggle)
        #endif
            .accessibilityLabel("\(StepsSummary.count(steps.count)), \(badge.word)")
            .accessibilityHint(open ? "Hides the steps" : "Shows the steps")
    }
}

/// The group's badge: done in the done green, failed in red, running in the working blue, each on its soft tint.
struct StepsBadgeA: View {
    let badge: StepsSummary.Badge

    private var tone: (AnyShapeStyle, AnyShapeStyle) {
        switch badge {
        case .done: (AnyShapeStyle(ThemeColor.done), AnyShapeStyle(ThemeColor.done.soft(.callout)))
        case .failed: (AnyShapeStyle(ThemeColor.danger), AnyShapeStyle(ThemeColor.danger.soft(.callout)))
        case .running: (AnyShapeStyle(ThemeExtra.working), AnyShapeStyle(ThemeExtra.working.soft(.callout)))
        }
    }

    var body: some View {
        Text(badge.word).textRole(.caption, weight: .medium).foregroundStyle(tone.0)
            .padding(.horizontal, Space.s - 1).padding(.vertical, 1)
            .background(tone.1, in: Capsule())
    }
}

/// One slim step row (`.step-row`): a chevron when there is output, the verb and its target in mono (or the step's
/// line), and its state on the right; the output opens under a hairline in mono.
struct StepRowA: View {
    let step: StepLine
    @State private var open = false

    private var hasDetail: Bool { step.detail?.isEmpty == false }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let toggle = { if hasDetail { open.toggle() } }
            Button(action: toggle) {
                HStack(spacing: Space.s) {
                    Image(systemName: "chevron.right").font(LookA.icon(8, .semibold)).foregroundStyle(LookA.secondary)
                        .rotationEffect(.degrees(open ? 90 : 0))
                        .opacity(hasDetail ? 1 : 0)
                    title
                    Spacer(minLength: Space.s)
                    if step.running {
                        Text("running").textRole(.caption).foregroundStyle(ThemeExtra.working)
                    } else if step.failed {
                        Text("failed").textRole(.caption).foregroundStyle(ThemeColor.danger)
                    }
                }
                .padding(.horizontal, Space.m).padding(.vertical, Space.xs)
                .frame(minHeight: ConvA.stepRow)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            #if !os(macOS)
                .tapTarget(shareGap: true, enabled: hasDetail, action: toggle)
            #endif
                .accessibilityHint(hasDetail ? (open ? "Hides the output" : "Shows the output") : "")
            if open, let detail = step.detail {
                Text(detail).font(LookA.mono(.caption)).lineSpacing(3).foregroundStyle(LookA.secondary).textSelection(.enabled)
                    .padding(.leading, 34).padding(.trailing, Space.m).padding(.top, Space.s - 2).padding(.bottom, Space.s)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LookA.window)
                    .overlay(alignment: .top) { Rectangle().fill(ConvA.rowRule).frame(height: 1) }
                    .transition(.opacity)
            }
        }
        .animate(Motion.standard, value: open)
    }

    @ViewBuilder private var title: some View {
        if let parts = StepsSummary.split(step.title) {
            HStack(spacing: Space.s - 2) {
                Text(parts.verb).textRole(.callout, weight: .medium).foregroundStyle(LookA.secondary)
                Text(parts.target).font(LookA.mono(.caption)).foregroundStyle(LookA.ink).lineLimit(1).truncationMode(.middle)
            }
            .accessibilityElement(children: .combine)
        } else {
            Text(step.title).textRole(.callout).foregroundStyle(LookA.ink).lineLimit(open ? nil : 1)
        }
    }
}

extension StepLine {
    /// An orchestrator's step (it started an agent, read a project).
    init(_ m: ChatMessage, running: Bool = false) {
        self.init(id: m.id, title: m.text, detail: m.detail, running: running, at: m.at)
    }
}

/// A transcript as its rows are drawn: a run of tool calls side by side folds into one group of steps, everything
/// else is a row of its own. The group keeps its first call's id, so a call that joins it doesn't redraw the rest.
enum StepGrouping {
    enum Entry: Identifiable, Equatable {
        case item(TranscriptItem)
        case steps([TranscriptItem])

        var id: String {
            switch self {
            case let .item(i): "i\(i.id)"
            case let .steps(items): "s\(items.first?.id ?? 0)"
            }
        }
    }

    static func entries(_ items: [TranscriptItem]) -> [Entry] {
        var out: [Entry] = []
        var run: [TranscriptItem] = []
        func close() {
            if !run.isEmpty { out.append(.steps(run)) }
            run = []
        }
        for item in items {
            if case .tool = item { run.append(item) } else {
                close()
                out.append(.item(item))
            }
        }
        close()
        return out
    }

    /// A tool call as a step row. `live`: the task is still running and this is the conversation's last group, so a
    /// call with no result yet is running (otherwise its result never came).
    static func line(_ item: TranscriptItem, at: Date?, live: Bool) -> StepLine? {
        guard case let .tool(id, title, result, failed) = item else { return nil }
        return StepLine(id: "e\(id)", title: title, detail: result, failed: failed, running: result == nil && live, at: at)
    }
}

// MARK: Motion

/// When a conversation's new rows animate in: only a few at a time (a message, a step, a card arriving), never the
/// whole conversation as it first loads or a page of earlier messages opening.
enum ArrivalMotion {
    static let most = 3

    /// The value the conversation's animation watches: it changes with the count only when a few rows arrive, and never
    /// when he opened or closed "Show earlier" (`quiet`: that toggle changed in this update), however few rows it shows.
    static func value(count: Int, settled: Int?, quiet: Bool = false) -> Int {
        guard let settled, count != settled else { return count }
        if quiet { return settled }
        return count > settled && count - settled <= most ? count : settled
    }
}

private struct ArriveA: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        // The spec's arrival: 8 pt up and a fade in (a move from the bottom edge would slide a tall reply its whole
        // height). A plain fade under Reduce Motion; leaving is a fade.
        content.transition(reduceMotion ? .opacity : .asymmetric(insertion: .offset(y: Space.s).combined(with: .opacity), removal: .opacity))
    }
}

private struct ArrivalsA: ViewModifier {
    let count: Int
    /// "Show earlier" is open: rows it brings or takes away come without motion.
    let earlier: Bool
    @State private var settled: Int?
    @State private var settledEarlier: Bool?

    func body(content: Content) -> some View {
        let quiet = settledEarlier.map { $0 != earlier } ?? false
        content
            .animate(Motion.standard, value: ArrivalMotion.value(count: count, settled: settled, quiet: quiet))
            .onAppear {
                settled = count
                settledEarlier = earlier
            }
            .onChange(of: count) { settled = count }
            .onChange(of: earlier) { settledEarlier = earlier }
    }
}

extension View {
    /// A conversation row that arrives as A's motion spec has it (see `arrivalsA`).
    func arrivesA() -> some View { modifier(ArriveA()) }

    /// Animates a conversation's rows in as they arrive (`count` is how many there are): a few at a time only, never
    /// on the first appearance. New rows come in at the end, below his view when he has scrolled up, so nothing he is
    /// reading moves; the follower takes him to the end only while he is there.
    /// `earlier`: whether "Show earlier" is open, where the conversation has it; toggling it never animates.
    func arrivalsA(_ count: Int, earlier: Bool = false) -> some View { modifier(ArrivalsA(count: count, earlier: earlier)) }
}

// MARK: Questions and approvals

/// The one primary answer, the same everywhere an answer is offered (the Inbox's buttons, the Board's, a conversation's
/// card): the solid accent with the on-accent ink, the brighter accent while pressed.
enum AnswerPrimaryA {
    static func fill(pressed: Bool) -> AnyShapeStyle { AnyShapeStyle(pressed ? ThemeColor.accentBright : ThemeColor.accent) }
    static let ink = AnyShapeStyle(ThemeColor.onAccent)
}

/// How an answer's button looks in A's card: the usual answer (a question's suggested one, an approval's usual one) is
/// the one violet primary; everything else is plain. A risky item has no usual answer, so nothing is prominent. Deny is
/// a plain button like any other: no colour comes from an answer's words.
enum ChoiceTone: Equatable {
    /// The usual answer: filled, on Return. `careful`: the go-ahead on an item with no default, outlined in the waiting colour.
    case suggested, plain, careful

    static func of(usual: Bool) -> ChoiceTone { usual ? .suggested : .plain }

    /// The "Suggested" tag beside the label: a question's suggested answer only (an approval's usual answer is just the
    /// primary, as in the Inbox).
    static func tagged(_ tone: ChoiceTone, approval: Bool) -> Bool { tone == .suggested && !approval }
}

/// The line over a risky item's answers: why nothing is picked for him, in the waiting colour with a raised hand.
struct RiskNoteA: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "hand.raised").textRole(.caption, weight: .medium).foregroundStyle(LookA.waiting)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A's answer button (`.choice-btn`): 36 pt high, 10-pt corners, as wide as its share of the row; the suggested one is
/// the solid primary (`AnswerPrimaryA`), and a question's says so beside its label.
struct ChoiceButtonA: ButtonStyle {
    let tone: ChoiceTone
    var tagged = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    private func fill(_ pressed: Bool) -> AnyShapeStyle {
        switch tone {
        case .suggested: AnswerPrimaryA.fill(pressed: pressed)
        case .plain, .careful: AnyShapeStyle(pressed ? ThemeColor.raised : ThemeColor.field)
        }
    }

    private var edge: AnyShapeStyle {
        switch tone {
        case .suggested: AnyShapeStyle(Color.clear)
        case .plain: AnyShapeStyle(ThemeColor.line)
        case .careful: AnyShapeStyle(LookA.waiting)
        }
    }

    private var ink: AnyShapeStyle {
        switch tone {
        case .suggested: AnswerPrimaryA.ink
        case .plain: AnyShapeStyle(LookA.ink)
        case .careful: AnyShapeStyle(LookA.waiting)
        }
    }

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        let pressed = configuration.isPressed || forwardedPress
        HStack(spacing: Space.s - 2) {
            configuration.label
            if tagged { Text("Suggested").textRole(.caption, weight: .medium).foregroundStyle(AnswerPrimaryA.ink) }
        }
        .textRole(.callout, weight: tone == .suggested ? .semibold : .medium)
        .foregroundStyle(ink)
        .lineLimit(1)
        .padding(.horizontal, Space.m)
        .frame(maxWidth: .infinity, minHeight: 36)
        .background(fill(pressed), in: shape)
        .overlay(shape.strokeBorder(edge))
        .opacity(isEnabled ? 1 : 0.5)
        .contentShape(shape)
        .pressScaleA(pressed)
    }
}

/// A's question and approval card (`.action-card`): the card colour with a 2.5 pt left edge (the accent for a question,
/// the waiting yellow for an approval), the title in semibold with its kind on the right, the command in mono for an
/// approval, then the answers in one row.
struct ActionCardA<Media: View, Actions: View>: View {
    let title: String
    let approval: Bool
    /// The project asking, where the conversation has several (the orchestrator's).
    var source: String?
    var command: String?
    /// Answered: the answer under the title, in the done green, in place of the buttons.
    var resolved: String?
    @ViewBuilder var media: Media
    @ViewBuilder var actions: Actions

    #if os(macOS)
        private let showsKind = true
    #else
        private let showsKind = false
    #endif

    private var tone: AnyShapeStyle { approval ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(ThemeColor.accent) }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Text(title).textRole(.body, weight: .semibold).foregroundStyle(LookA.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: Space.s)
                if let source { Text(source).textRole(.caption).foregroundStyle(LookA.secondary) }
                if showsKind { Text(approval ? "Approval" : "Question").textRole(.caption, weight: .medium).foregroundStyle(tone) }
            }
            media
            if let command {
                Text(command).font(LookA.mono(.callout)).foregroundStyle(LookA.ink).textSelection(.enabled)
                    .padding(.horizontal, Space.s + 2).padding(.vertical, 7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LookA.window, in: RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous).strokeBorder(ConvA.edge))
            }
            if let resolved {
                Label(resolved, systemImage: "checkmark").textRole(.callout).foregroundStyle(ThemeColor.done)
                    .transition(.opacity)
            } else {
                actions
            }
        }
        .padding(.vertical, Space.m).padding(.horizontal, Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ConvA.groupFill, in: shape)
        .overlay(shape.strokeBorder(ConvA.edge))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: Radius.card, bottomLeadingRadius: Radius.card)
                .fill(resolved == nil ? tone : AnyShapeStyle(LookA.rule)).frame(width: 2.5)
        }
        .animate(Motion.press, value: resolved)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(approval ? "Approval" : "Question")\(source.map { " from \($0)" } ?? ""): \(title)")
    }
}

extension ActionCardA where Media == EmptyView, Actions == EmptyView {
    /// An answered question or approval, as the conversation keeps it.
    init(title: String, approval: Bool, resolved: String) {
        self.init(title: title, approval: approval, resolved: resolved, media: { EmptyView() }, actions: { EmptyView() })
    }
}

/// An answered question's or approval's words for the card: what he chose, or that it was taken back.
enum AskedText {
    static func resolved(approval: Bool, answer: String?) -> String {
        guard let answer else { return "Withdrawn" }
        return approval ? "You chose \(answer)" : "You answered \u{201C}\(answer)\u{201D}"
    }
}
