import SharedUI
import SwiftUI

// The Inbox in look A, built 1:1 from design/juice/work-board-costs.html ("05 iPhone — Inbox", the cards and the
// "Recently answered" rows) and design/juice/updates.html (the Mac's question card and its divider): an amber-edged
// card, the project with its dot and the time on the first line, the title, and the answers as small buttons with the
// suggested one filled. One tap on an answer sends it. The cards are ApprovalCardA, the chat's approval card, with
// the Inbox's own first line; the Mac draws the fixed sizes of updates.html, the iPhone those of the phone drawing
// (at Dynamic Type's nearest styles).
//
// Deliberate differences, each because the drawing has nothing behind it in Hecate:
// - An approval's exact command stays in the mono box under its title (the phone drawing sets it inline in the title).
// - A card with a picture, an answer's picture, or a longer context line has those under the title.
// - The item the Mac's Inbox keys act on has an accent outline (the drawings have no marked card).

/// iPhone's Inbox screen: its own header with "Use all suggestions", then the cards.
public struct InboxView: View {
    public init() {}

    public var body: some View {
        InboxScreen(compact: true)
    }
}

/// The phone's Inbox: a header (title, "Use all suggestions"), then the open cards and the answered ones.
struct InboxScreen: View {
    @Environment(HubStore.self) private var store
    var compact = true
    var now: Date = .now
    /// False where a scroll view cannot be drawn (the render test).
    var scrolls = true

    private var openQuestions: Int { store.inbox.filter { $0.kind == .question }.count }

    var body: some View {
        VStack(spacing: 0) {
            // On iPhone the title and "Use all suggestions" are in the navigation bar (below); drawn here only for the
            // phone layout drawn on the Mac.
            if PhoneChrome.drawsOwnHeader {
                VStack(spacing: 0) {
                    HStack(spacing: 10) {
                        Text("Inbox").textRole(.titleSmall).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 0)
                        if openQuestions > 0 { UseAllSuggestions() }
                    }
                    .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                    Rectangle().fill(LookA.headerRule).frame(height: 1)
                }
            }
            if scrolls {
                ScrollView { list }
                    .scrollBounceBehavior(.basedOnSize)
                    .refreshable { await store.refresh() }
            } else {
                list
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(LookA.window)
        .overlay {
            if store.inbox.isEmpty, store.notices.isEmpty, store.answered.isEmpty, store.board?.problems?.isEmpty ?? true, store.board != nil {
                EmptyStateA("Nothing waiting", systemImage: "tray", message: "Questions and approvals from your agents show up here.") {}
            }
        }
        #if !os(macOS)
        .phoneBarA(title: "Inbox")
        .toolbar {
            if openQuestions > 0 { ToolbarItem(placement: .topBarTrailing) { UseAllSuggestions(inBar: true) } }
        }
        #endif
    }

    private var list: some View {
        InboxList(compact: compact, now: now)
            .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// After an answer, the Inbox ignores taps on every card for a moment and keeps its cards where they are, so a quick
/// second tap cannot land on the card that slides up under the finger. `frozen` is the list as it was at the first
/// answer; each further answer in the window restarts the wait.
@MainActor @Observable final class InboxLock {
    static let window: Duration = .milliseconds(600)
    private(set) var locked = false
    private(set) var frozen: [InboxItem]?
    private var generation = 0

    /// Starts (or restarts) the wait; the list shown stays `snapshot` until it ends.
    func engage(snapshot: [InboxItem], hold: Duration = InboxLock.window) {
        if frozen == nil { frozen = snapshot }
        locked = true
        generation += 1
        let mine = generation
        Task {
            try? await Task.sleep(for: hold)
            if mine == generation { release() }
        }
    }

    func release() {
        locked = false
        frozen = nil
    }
}

/// The open items, then the latest answered ones.
struct InboxList: View {
    @Environment(HubStore.self) private var store
    @State private var lock = InboxLock()
    /// On the Mac, the item the Inbox keys act on, marked.
    var marked: String?
    var compact = InboxCard.phone
    var now: Date = .now

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(spacing: compact ? 12 : 14) {
                let items = lock.frozen ?? store.inbox
                let firstQuestion = items.first { $0.kind == .question }?.id
                ForEach(items) { item in
                    // updates.html: a "Questions" divider above the questions (the Mac; the phone drawing has none).
                    if !compact, item.id == firstQuestion {
                        HStack(spacing: 10) {
                            Text("Questions").textRole(.callout).foregroundStyle(LookA.label).accessibilityAddTraits(.isHeader)
                            Rectangle().fill(ThemeExtra.rule).frame(height: 1)
                        }
                    }
                    InboxCard(item: item, isMarked: item.id == marked, compact: compact, now: now).id(item.id).enters()
                }
            }
            // A question or approval that arrives slides in, an answered one leaves with a fade; never the first load.
            .arrivals((lock.frozen ?? store.inbox).map(\.id), ready: store.board != nil)
            .environment(lock)
            if !store.notices.isEmpty {
                // Information from the hub: nothing to answer, never counted; one tap and it goes.
                HStack(spacing: 10) {
                    Text("For your information").textRole(.callout, weight: compact ? .medium : .regular).foregroundStyle(LookA.label)
                        .accessibilityAddTraits(.isHeader)
                    if !compact { Rectangle().fill(ThemeExtra.rule).frame(height: 1) }
                }
                .padding(.top, 4)
                VStack(spacing: 8) {
                    ForEach(store.notices) { NoticeRow(item: $0, now: now, compact: compact) }
                }
            }
            let problems = store.board?.problems ?? []
            if !problems.isEmpty {
                // What agents reported (report_problem): for his information, with nothing to answer.
                HStack(spacing: 10) {
                    Text("Reported by agents").textRole(.callout, weight: compact ? .medium : .regular).foregroundStyle(LookA.label)
                        .accessibilityAddTraits(.isHeader)
                    if !compact { Rectangle().fill(ThemeExtra.rule).frame(height: 1) }
                }
                .padding(.top, 4)
                VStack(spacing: 8) {
                    ForEach(problems.prefix(8)) { ProblemRow(problem: $0, now: now, compact: compact) }
                }
            }
            if !store.answered.isEmpty {
                if compact {
                    Text("Recently answered").textRole(.callout, weight: .medium).foregroundStyle(LookA.label)
                        .padding(.top, 4).accessibilityAddTraits(.isHeader)
                } else {
                    HStack(spacing: 10) {
                        Text("Recently answered").textRole(.callout).foregroundStyle(LookA.label).accessibilityAddTraits(.isHeader)
                        Rectangle().fill(ThemeExtra.rule).frame(height: 1)
                    }
                    .padding(.top, 4)
                }
                VStack(spacing: 8) {
                    ForEach(store.answered.prefix(8)) { AnsweredRow(item: $0, now: now, compact: compact) }
                }
            }
        }
    }
}

/// "Use all suggestions": answers the open questions only, never an approval. A's small secondary button.
struct UseAllSuggestions: View {
    @Environment(HubStore.self) private var store
    /// In the iPhone's navigation bar: the bar's own button (its glass and the tint), not the drawn outline, with the
    /// shorter "Use all" (VoiceOver still says "Use all suggestions").
    var inBar = false

    static let title = "Use all suggestions"
    static let barTitle = "Use all"

    var body: some View {
        let button = Button(inBar ? Self.barTitle : Self.title) { Task { await store.useAllDefaults() } }
            .disabled(store.sending.contains("all"))
            .accessibilityLabel(Self.title)
            .accessibilityHint("Answers every open question with its suggested answer. Approvals are left for you.")
        if inBar { button } else { button.buttonStyle(SchedButtonStyle(kind: .secondary)) }
    }
}

/// How long ago, in the drawings' words: "14 min ago" on the Mac, "2m" or "14m ago" on the phone.
/// An answer's label as shown. The agent writes "(Recommended)" on the one it prefers; the app marks the suggested answer
/// itself, so the agent's mark is dropped and the answer reads "Hello (suggested)", not "Hello (Recommended) (suggested)".
enum AnswerLabel {
    static func shown(_ label: String, suggested: Bool) -> String {
        let plain = label.replacingOccurrences(of: "(Recommended)", with: "", options: .caseInsensitive).split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
        let base = plain.isEmpty ? label : plain
        return suggested ? "\(base) (suggested)" : base
    }
}

enum InboxAgo {
    static func text(_ date: Date, compact: Bool, suffix: Bool = true, now: Date = .now) -> String {
        let s = max(0, now.timeIntervalSince(date))
        if !compact {
            switch s {
            case ..<60: return "Just now"
            case ..<3600: return "\(Int(s / 60)) min ago"
            case ..<86400: return Int(s / 3600) == 1 ? "1 hour ago" : "\(Int(s / 3600)) hours ago"
            case ..<172_800: return "Yesterday"
            default: return "\(Int(s / 86400)) days ago"
            }
        }
        let tail = suffix ? " ago" : ""
        switch s {
        case ..<60: return suffix ? "just now" : "now"
        case ..<3600: return "\(Int(s / 60))m\(tail)"
        case ..<86400: return "\(Int(s / 3600))h\(tail)"
        default: return "\(Int(s / 86400))d\(tail)"
        }
    }
}

/// An answered item as the phone drawing's "Recently answered" row: project and kind with the time, the question,
/// and what was answered.
struct AnsweredRow: View {
    @Environment(HubStore.self) private var store
    let item: InboxItem
    var now: Date = .now
    var compact = InboxCard.phone

    private var answer: String {
        let text = item.answer ?? ""
        let said = item.kind == .question ? "Answered: \(text)" : text
        return AnswerLabel.shown(said, suggested: item.usedDefault)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous)
        // One line: project and question (cut first if short of room), what was answered, then the time.
        HStack(spacing: 8) {
            Text("\(store.project(item.projectId)?.name ?? item.fallbackName) · \(item.title)")
                .textRole(.callout).foregroundStyle(LookA.secondary).lineLimit(1)
            Spacer(minLength: 8)
            Text(answer).textRole(.callout).foregroundStyle(LookA.row).lineLimit(1).layoutPriority(1)
            if let at = item.answeredAt {
                Text(InboxAgo.text(at, compact: compact, now: now)).textRole(.caption).foregroundStyle(LookA.muted).lineLimit(1).fixedSize()
            }
        }
        .padding(.horizontal, 11).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThemeColor.background, in: shape)
        .overlay(shape.strokeBorder(LookA.cardBorder))
        .accessibilityElement(children: .combine)
    }
}

/// A problem an agent reported, as a read-only row like an answered item: project, kind and who, the time, the text.
struct ProblemRow: View {
    let problem: BoardProblem
    var now: Date = .now
    var compact = InboxCard.phone

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Label(problem.heading, systemImage: AppSymbol.info).labelStyle(.titleAndIcon)
                Spacer(minLength: 8)
                Text(InboxAgo.text(problem.at, compact: compact, now: now))
            }
            .textRole(.caption).frame(minHeight: 20).foregroundStyle(LookA.muted)
            Text(problem.text).textRole(.callout).foregroundStyle(LookA.secondary).lineLimit(4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 11).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThemeColor.background, in: shape)
        .overlay(shape.strokeBorder(LookA.cardBorder))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Reported by an agent: \(problem.heading). \(problem.text)")
    }
}

/// An information item: what the hub wants him to know, with nothing to answer. "Got it" (one tap) dismisses it.
struct NoticeRow: View {
    @Environment(HubStore.self) private var store
    let item: InboxItem
    var now: Date = .now
    var compact = InboxCard.phone

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous)
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label(store.project(item.projectId)?.name ?? "Hecate", systemImage: AppSymbol.project).labelStyle(.titleAndIcon)
                Spacer(minLength: 8)
                Text(InboxAgo.text(item.createdAt, compact: compact, now: now))
            }
            .textRole(.caption).frame(minHeight: 20).foregroundStyle(LookA.muted)
            Text(item.title).textRole(.body, weight: .medium).foregroundStyle(LookA.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let detail = item.detail, !detail.isEmpty {
                Text(detail.components(separatedBy: "\n\n").first ?? detail).textRole(.callout).foregroundStyle(LookA.secondary).lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack {
                Spacer(minLength: 0)
                Button("Got it") { Task { await store.dismiss(item) } }
                    .buttonStyle(SchedButtonStyle(kind: .secondary))
                    .disabled(store.sending.contains(item.id))
                    .accessibilityHint("Dismisses this information. There is nothing to answer.")
            }
        }
        .padding(.horizontal, 11).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThemeColor.background, in: shape)
        .overlay(shape.strokeBorder(LookA.cardBorder))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Information: \(item.title)")
    }
}

/// A question or approval in the Inbox: A's approval card with the Inbox's first line (the project with its dot,
/// "Question · 2m"), the title and context, the exact command for an approval, and the answers as buttons: the
/// suggested one first and filled. Tapping an answer sends it.
struct InboxCard: View {
    @Environment(HubStore.self) private var store
    @Environment(InboxLock.self) private var lock: InboxLock?
    let item: InboxItem
    var isMarked = false
    var compact = InboxCard.phone
    var now: Date = .now

    #if os(macOS)
        static let phone = false
    #else
        static let phone = true
    #endif

    /// How an approval's command is shown, by what the runner builds (guard.ts describeCall): a Bash call has the
    /// agent's description as its title; a tool with a path has the path as both title and command; anything else
    /// has "Use <Tool>" and a long "<Tool> {json}" command.
    private enum Shape { case plain, inline, titleOnly, box }

    private var shape: Shape {
        guard let command = item.command else { return .plain }
        if ApprovalCommandText.shown(command: command, title: item.title) == nil { return .titleOnly }
        return command.count <= 40 && !command.contains(where: \.isNewline) ? .inline : .box
    }

    /// Inline: "<Project> asks to run" and the chip; the hub's description moves under it, unless it says nothing.
    private var title: String { shape == .inline ? "\(name) asks to run" : item.title }
    private var lines: String? {
        // The phone's drawing has the chip alone under "<Project> asks to run".
        let parts = [shape == .inline && !compact && item.title != "Run a command" ? item.title : nil, item.detail].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: "\n")
    }

    private var busy: Bool { store.sending.contains(item.id) }
    private var name: String { store.project(item.projectId)?.name ?? item.fallbackName }
    private var ordered: [Option] { item.answersInOrder }
    /// When every answer has a picture, the pictures are the answers: no buttons repeating them.
    private var buttons: [Option] { item.options.allSatisfy { $0.image != nil } ? [] : ordered }

    var body: some View {
        ApprovalCardA(title: title, source: nil, command: shape == .titleOnly ? nil : item.command, header: AnyView(head),
                      titleRole: compact ? .body : .titleSmall, titleWeight: compact ? .regular : .medium,
                      inset: compact ? EdgeInsets(top: 12, leading: 13, bottom: 12, trailing: 13)
                          : EdgeInsets(top: 15, leading: 16, bottom: 15, trailing: 16),
                      radius: LookA.inputRadius, marked: isMarked, inlineCommand: shape == .inline) {
            InboxMediaA(item: item, detail: lines, detailRole: compact ? .callout : .body)
            if let note = item.riskNote { RiskNoteA(text: note) }
        } actions: {
            if !buttons.isEmpty {
                if compact {
                    VStack(spacing: 6) { ForEach(buttons, id: \.label) { choice($0) } }
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { ForEach(buttons, id: \.label) { choice($0) } }
                        VStack(alignment: .leading, spacing: 8) { ForEach(buttons, id: \.label) { choice($0) } }
                    }
                }
            }
            // updates.html: "Snooze 1h" at the right of a question's answers (an approval can't wait).
            if !compact, item.kind == .question {
                Spacer(minLength: 8)
                SnoozeButtonA(item: item).disabled(busy || lock?.locked == true)
            }
        }
        .accessibilityAddTraits(isMarked ? .isSelected : [])
    }

    private var head: some View {
        HStack(spacing: 8) {
            HStack(spacing: compact ? 6 : 8) {
                StatusGlyphA(mark: StatusTable.mark(ProjectState.waiting))
                Text(name).textRole(.callout, weight: .medium).foregroundStyle(compact ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.waiting))
            }
            Spacer(minLength: 8)
            Text(compact ? "\(item.kind == .question ? "Question" : "Approval") · \(InboxAgo.text(item.createdAt, compact: true, suffix: false, now: now))"
                : InboxAgo.text(item.createdAt, compact: false, now: now))
                .textRole(.callout).foregroundStyle(compact ? LookA.secondary : LookA.muted)
        }
        .frame(minHeight: compact ? 20 : 16)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func choice(_ option: Option) -> some View {
        // The usual answer is the primary one; on a risky item there is none, so nothing is prominent or on Return.
        let usual = item.isUsual(option)
        let send = {
            lock?.engage(snapshot: store.inbox)
            Task { await store.answer(item, with: option.label) }
        }
        Group {
            if compact {
                Button { send() } label: {
                    HStack {
                        Text(AnswerLabel.shown(option.label, suggested: false))
                        Spacer(minLength: 8)
                        if usual, item.kind == .question { Text("Suggested").textRole(.caption).foregroundStyle(ThemeColor.onAccent) }
                    }
                }
                .buttonStyle(InboxChoiceA(suggested: usual, careful: item.tone(for: option) == .careful))
                .keyboardShortcut(usual && isMarked ? .defaultAction : nil)
            } else {
                Button(AnswerLabel.shown(option.label, suggested: false)) { send() }
                    .buttonStyle(ApprovalButtonA(suggested: usual, careful: item.tone(for: option) == .careful))
                    .keyboardShortcut(usual && isMarked ? .defaultAction : nil)
            }
        }
        .disabled(busy || lock?.locked == true)
        .help(option.text)
        .accessibilityHint(usual ? (item.kind == .question ? "Suggested answer" : "Usual answer") : "")
    }
}

/// updates.html's quiet "Snooze 1h": 12 pt muted text, a faint fill on hover. The hub leaves the question out of the
/// list for an hour.
struct SnoozeButtonA: View {
    @Environment(HubStore.self) private var store
    @Environment(InboxLock.self) private var lock: InboxLock?
    let item: InboxItem
    @State private var hovering = false

    var body: some View {
        Button {
            lock?.engage(snapshot: store.inbox)
            Task { await store.snooze(item) }
        } label: {
            Text("Snooze 1h").textRole(.callout)
                .foregroundStyle(hovering ? LookA.ink : LookA.muted)
                .padding(.horizontal, 6).padding(.vertical, 4)
                .background(hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("Hide this question for an hour")
        .accessibilityHint("Hides the question for an hour")
    }
}

/// The context line, the picture the question is about, and answers that are pictures (a tap answers with one).
struct InboxMediaA: View {
    @Environment(HubStore.self) private var store
    @Environment(InboxLock.self) private var lock: InboxLock?
    let item: InboxItem
    /// The context under the title; the item's own when not given.
    var detail: String?
    var detailRole: TextRole = .body
    var showsDetail = true

    private var ordered: [Option] { item.answersInOrder }

    var body: some View {
        if showsDetail, let detail = detail ?? item.detail, !detail.isEmpty {
            Text(detail).textRole(detailRole).lineSpacing(2).foregroundStyle(LookA.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        if let image = item.image {
            PictureView(id: image, maxHeight: 280, radius: LookA.smallRadius, label: "Picture for: \(item.title)")
        }
        if item.options.contains(where: { $0.image != nil }) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                ForEach(ordered.filter { $0.image != nil }, id: \.label) { option in
                    PictureTileA(option: option, suggested: item.isUsual(option) && item.kind == .question) {
                        lock?.engage(snapshot: store.inbox)
                        Task { await store.answer(item, with: option.label) }
                    }
                    .disabled(store.sending.contains(item.id) || lock?.locked == true)
                }
            }
        }
    }
}

/// The phone drawing's answer: full width, the suggested one the accent primary with a "Suggested" tag, the others
/// dark with an outline. (The Mac uses ApprovalButtonA, which is updates.html's small button.)
struct InboxChoiceA: ButtonStyle {
    var suggested: Bool
    /// The go-ahead on a risky approval: outlined in the waiting colour (`ChoiceTone.careful`).
    var careful = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        configuration.label
            .textRole(.callout, weight: suggested ? .semibold : .medium)
            .foregroundStyle(suggested ? AnswerPrimaryA.ink : careful ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(LookA.ink))
            .padding(.horizontal, 11).padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(suggested ? AnswerPrimaryA.fill(pressed: configuration.isPressed)
                : AnyShapeStyle(configuration.isPressed ? SchedLook.pressed : SchedLook.buttonFill), in: shape)
            .overlay(shape.strokeBorder(suggested ? AnyShapeStyle(Color.clear) : careful ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(SchedLook.buttonBorder)))
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
            .pressScaleA(configuration.isPressed)
    }
}

/// An open question or approval in a conversation, as A's card (ConversationA.swift `ActionCardA`): a question's
/// usual answer is the one solid violet primary (as in the Inbox and on the Board), the rest plain; the answers share
/// one row (a column when they don't fit). Answering shows what he chose while it is sent.
struct InboxCardA: View {
    @Environment(HubStore.self) private var store
    let item: InboxItem
    let source: String?
    /// The answer he tapped, shown until the card goes.
    @State private var chosen: String?

    private var approval: Bool { item.kind == .approval }

    var body: some View {
        ActionCardA(title: item.title, approval: approval, source: source,
                    command: ApprovalCommandText.shown(command: item.command, title: item.title),
                    resolved: chosen.map { AskedText.resolved(approval: approval, answer: $0) }) {
            InboxMediaA(item: item, showsDetail: false)
        } actions: {
            // When every answer has a picture, the pictures are the answers: no buttons repeating them.
            let buttons = item.options.allSatisfy { $0.image != nil } ? [] : ordered
            if let note = item.riskNote { RiskNoteA(text: note) }
            if !buttons.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Space.s) { ForEach(buttons, id: \.label) { choice($0) } }
                    VStack(spacing: Space.s) { ForEach(buttons, id: \.label) { choice($0) } }
                }
            }
        }
    }

    private func choice(_ option: Option) -> some View {
        let answer = {
            chosen = option.label
            Task {
                await store.answer(item, with: option.label)
                // Refused (the hub is down): it is still open, and the buttons come back.
                if store.inbox.contains(where: { $0.id == item.id }) { chosen = nil }
            }
        }
        // The usual answer is the primary; a risky item has none, and its Allow is outlined in the waiting colour.
        let tone = item.tone(for: option)
        return Button(AnswerLabel.shown(option.label, suggested: false), action: answer)
            .buttonStyle(ChoiceButtonA(tone: tone, tagged: ChoiceTone.tagged(tone, approval: approval)))
            .disabled(store.sending.contains(item.id))
        #if !os(macOS)
            .tapTarget(enabled: !store.sending.contains(item.id), action: answer)
        #endif
            .help(option.text)
            .accessibilityHint(item.isUsual(option) && !approval ? "Suggested answer" : "")
    }

    private var ordered: [Option] { item.answersInOrder }
}

/// One answer's picture with its label under it; the suggested one has a lighter edge. A click answers with it.
struct PictureTileA: View {
    let option: Option
    let suggested: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            VStack(alignment: .leading, spacing: 6) {
                if let image = option.image {
                    PictureView(id: image, maxHeight: 160, radius: LookA.smallRadius, label: "Picture of \(option.label)")
                }
                Text(AnswerLabel.shown(option.label, suggested: suggested))
                    .textRole(.callout, weight: .medium).foregroundStyle(suggested ? LookA.ink : LookA.secondary)
            }
            .padding(8)
            .background(LookA.window, in: RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
                .strokeBorder(suggested ? LookA.ink : LookA.inputBorder))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(option.text.isEmpty ? "Answer \(option.label)" : option.text)
        .accessibilityLabel(option.label)
        .accessibilityHint(suggested ? "Suggested answer. Answers with this picture." : "Answers with this picture.")
    }
}
