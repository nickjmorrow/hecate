import SharedUI
import SwiftUI

/// Every project with its state and last change, worked out by the hub from events. Look A on iPhone
/// (design/juice/work-board-costs.html, 08); the Mac draws the same cards in its window (MacShell's MacBoard).
public struct BoardView: View {
    @Environment(HubStore.self) private var store
    /// When set (the iPhone's More tab), picking a project calls this with its id: it opens the project's chat.
    private let open: ((String) -> Void)?

    public init(open: ((String) -> Void)? = nil) { self.open = open }

    public var body: some View {
        // Until the board has come: loading, or the error in place of the page (full width, not over an empty scroll view).
        Group {
            if let board = store.board {
                ScrollView {
                    PhoneBoardSections(board: board, open: open)
                        .tapTargets()
                }
                .scrollContentBackground(.hidden)
                .overlay {
                    if BoardList.count(board.projects) == 0 {
                        EmptyStateA("No projects yet", systemImage: "square.grid.2x2", message: "Projects appear here once the hub knows about them.") {}
                    }
                }
            } else {
                LoadingOrError(loading: "Loading board…")
            }
        }
        .pageChromeA(title: "Board", fact: fact)
        .navigationDestination(for: String.self) { ProjectDetailView(projectID: $0) }
        .refreshable { await store.refresh() }
    }

    /// The drawing's "5 projects"; a board that has gone stale says so, where B1 had its Live pill.
    private var fact: String? {
        guard let n = store.board.map({ BoardList.count($0.projects) }) else { return nil }
        let count = n == 1 ? "1 project" : "\(n) projects"
        return store.live ? count : "\(count) · reconnecting"
    }
}

/// The projects the Board lists and counts.
enum BoardList {
    /// The hub's board lists every project, archived ones too (the sidebar reads that whole list and folds them itself),
    /// so the Board view leaves archived ones out. Inactive ones stay.
    static func shown(_ projects: [ProjectRow]) -> [ProjectRow] { projects.filter { $0.shownStatus != .archived } }
    static func count(_ projects: [ProjectRow]) -> Int { shown(projects).count }
}

/// Goals, then projects as cards. On iPhone a card pushes its page; on the Mac (`selection` set) it opens the
/// project's chat beside the sidebar.
struct BoardSections: View {
    let board: Board
    var selection: Binding<String?>?
    var compact = PagePlatform.compact

    var body: some View {
        let projects = BoardList.shown(board.projects)
        PageBodyA(compact: compact) {
            if !board.runner.online {
                NoteA(title: "The runner is not running", message: "Live sessions show as stuck until it is back.")
            }
            if !board.goals.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    if compact { SectionHeadA(title: "Goals") } else { SectionHeadA(title: "Goals", sub: board.goals.count == 1 ? "1 goal" : "\(board.goals.count) goals") }
                    VStack(spacing: compact ? 8 : 12) { ForEach(board.goals) { GoalCardA(goal: $0, compact: compact) } }
                }
            }
            if let questions = board.questions, !questions.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    SectionHeadA(title: "Open questions", sub: compact ? nil : (questions.count == 1 ? "1 question" : "\(questions.count) questions"))
                    VStack(spacing: compact ? 8 : 10) {
                        ForEach(questions) { q in
                            // Only a project on the board has a chat to open; a free-standing chat's question is answered in the inbox.
                            QuestionCardA(question: q, compact: compact, open: q.projectId.flatMap { id in board.projects.contains { $0.id == id } ? { selection?.wrappedValue = id } : nil })
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                SectionHeadA(title: "Projects", sub: compact ? nil : (projects.count == 1 ? "1 project" : "\(projects.count) projects"))
                if compact {
                    VStack(spacing: 10) { ForEach(projects) { card($0) } }
                } else {
                    // Two columns, as the drawing's grid; an odd last card leaves its neighbour empty.
                    VStack(spacing: 12) {
                        ForEach(Array(stride(from: 0, to: projects.count, by: 2)), id: \.self) { i in
                            WeightedRow(weights: [1, 1], spacing: 12) {
                                ForEach(projects[i..<min(i + 2, projects.count)]) { card($0) }
                            }
                        }
                    }
                }
            }
        }
    }

    private func card(_ p: ProjectRow) -> some View {
        ProjectCardA(project: p, compact: compact, picked: selection?.wrappedValue == p.id) { selection?.wrappedValue = p.id }
    }
}

/// A project card: dot, name and state pill on top; what it is doing now (or last did); a rule; then "Open chat →" (or
/// what it needs from you, or Retry) and its cost. A waiting card has an amber left edge, a failed one a red edge.
/// iPhone (`compact`): the cost sits at the top right, the pill only for a quiet state, and no foot.
struct ProjectCardA: View {
    let project: ProjectRow
    var compact: Bool
    var picked: Bool
    /// Opens the project's chat (the Mac's pick, the iPhone's open hook).
    var open: (() -> Void)?
    @Environment(HubStore.self) private var store
    @State private var hovering = false

    private var tone: PageTone { PageTone.of(project.state) }
    private var showsNow: Bool { project.doing != nil && (project.state.isLive || project.state == .queued) }
    private var edge: AnyShapeStyle? {
        project.state == .failed ? AnyShapeStyle(LookA.failed) : project.state == .stuck ? AnyShapeStyle(LookA.stuck)
            : project.needsYou || project.state == .waiting ? AnyShapeStyle(LookA.waiting) : nil
    }

    /// "Now" or "Last", and the words after it.
    private var line: (label: String, text: String)? {
        // The hub's Now line, not the raw brief: what it is on, or did last and how it ended (src/hub/nownext.ts).
        // An older hub sends none, and a bare state word says nothing the pill doesn't: then the line reads as before.
        if let now = project.now, !now.text.isEmpty, now.kind == "now" || now.kind == "last" || now.kind == "none" {
            switch now.kind {
            case "now": return ("Now:", now.text)
            case "last": return ("Last:", ([now.text, now.note] as [String?]).compactMap { $0 }.joined(separator: " · "))
            default: return ("", now.text)
            }
        }
        if project.state.canRetry, let reason = project.endReason { return (project.state == .failed ? "Last:" : "\(project.state.label):", reason) }
        if showsNow, let doing = project.doing { return ("Now:", doing) }
        if let last = project.lastDone {
            return ("Last:", project.verdict.map { "\(last) · check \($0.passed ? "passed" : "failed")" } ?? last)
        }
        return nil
    }

    private var retry: String? { project.state.canRetry ? project.taskId : nil }

    /// Its other chats that are not over: the workers beside Main.
    private var workers: [ChatAgent] { project.agents ?? [] }

    /// Each worker under the project: its mark, title and state (working, waiting, ready, landing, catching up, needs you),
    /// and below it the hub's note ("Waiting for B · both change a.ts", "Merging with A: both changed a.ts").
    private var workersList: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(workers) { w in
                let state = w.workerState
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 7) {
                        DotA(color: WorkerLook.color(w), live: w.state == .working && !w.queued).frame(width: 6, height: 6)
                        Text(w.title).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.row).lineLimit(1)
                        Spacer(minLength: 6)
                        Text(state.word).font(LookA.text(11, .medium)).foregroundStyle(WorkerLook.wordColor(state)).lineLimit(1)
                    }
                    if let note = w.workerNote(asking: w.question(in: store.inbox)) {
                        Text(note).font(LookA.text(11)).foregroundStyle(LookA.time).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                            .padding(.leading, 13)
                    }
                }
            }
        }
        .padding(.top, 2)
    }

    /// "Working", "Waiting on you"...: the state word, which the pill or the dot carries on screen.
    private var stateWord: String { StatusTable.mark(project.state).word.lowercased() }

    /// What a live card says it is doing, in its state's colour (the old card's "Running" / "Checking").
    private var liveWord: Text? {
        guard project.state == .working || project.state == .checking, !project.needsYou else { return nil }
        return Text(project.state == .checking ? "Checking" : "Running").foregroundStyle(LookA.working)
    }

    /// The whole card as one VoiceOver element: name, state, what it is doing, what it needs, cost.
    private var spoken: String {
        var parts = [project.name, stateWord]
        if let line { parts.append("\(line.label.replacingOccurrences(of: ":", with: "")) \(line.text)") }
        if project.needsYou { parts.append(project.openItems == 1 ? "1 item for you" : "\(project.openItems) items for you") }
        for w in workers { parts.append("\(w.title) \(w.workerState.word)\(w.workerNote(asking: w.question(in: store.inbox)).map { ", \($0)" } ?? "")") }
        parts.append("Cost \(Money.usd(project.costUsd))")
        return parts.joined(separator: ", ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 10) {
            top
            if let line { bodyLine(line, extra: compact ? (project.needsYou ? attention : nil) : nil) }
            if !workers.isEmpty { workersList }
            if compact {
                if let task = retry { retryButton(task).padding(.top, 4) }
            } else {
                Rectangle().fill(PageA.rowRule).frame(height: 1).padding(.top, 1)
                foot
            }
        }
        .padding(.horizontal, compact ? 13 : 16).padding(.vertical, compact ? 11 : 14)
        .frame(maxWidth: .infinity, maxHeight: compact ? nil : .infinity, alignment: .topLeading)
        .pageCard(border: picked ? AnyShapeStyle(LookA.denyBorder) : hovering ? AnyShapeStyle(ThemeExtra.lineStrong) : AnyShapeStyle(LookA.cardBorder))
        .pageEdge(edge)
        .onHover { hovering = $0 }
        // The whole card opens the chat. A tap gesture, not a Button: Retry is a Button of its own inside, and takes
        // its own tap first.
        .contentShape(.rect)
        .onTapGesture { open?() }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityAction { open?() }
        .accessibilityAction(named: "Retry") { if let task = retry, !store.sending.contains("retry-\(task)") { Task { await store.retry(task: task) } } }
    }

    private var top: some View {
        // The whole row (glyph, name, the word, cost) when it fits; else the glyph and the name with room for it, the
        // glyph alone carrying the status. The name is never squeezed to a letter.
        let glyph = StatusGlyphA(mark: StatusTable.mark(project.state), live: project.state == .working || project.state == .checking)
        let name = Text(project.name).lookAText(compact ? 13.5 : 14, .semibold, line: LookA.line(compact ? 13.5 : 14)).foregroundStyle(LookA.ink)
            .lineLimit(1).truncationMode(.tail)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                HStack(spacing: 8) { glyph; name }
                Spacer(minLength: 10)
                // The word as well as the symbol, when there is room for it.
                PillA(text: stateWord, tone: tone)
                // The drawing's queued card has the pill and no cost.
                if compact, project.costUsd > 0 { cost.font(LookA.text(11.5).monospacedDigit()) }
            }
            HStack(spacing: 8) { glyph; name; Spacer(minLength: 0) }
        }
    }

    private func bodyLine(_ line: (label: String, text: String), extra: Text? = nil) -> some View {
        (Text(line.label.isEmpty ? "" : line.label + " ").foregroundStyle(LookA.muted) + Text(line.text).foregroundStyle(LookA.row)
            + (extra.map { Text(" · ").foregroundStyle(LookA.row) + $0 } ?? Text("")))
            .lookAText(compact ? 12.5 : 13, line: compact ? 18 : 19).lineLimit(3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var attention: Text {
        Text(project.openItems == 1 ? "1 item for you" : "\(project.openItems) items for you").foregroundStyle(LookA.waiting)
    }

    private var cost: some View {
        Text(Money.usd(project.costUsd)).monospacedDigit().foregroundStyle(LookA.secondary)
    }

    private var foot: some View {
        HStack(spacing: 10) {
            if let task = retry {
                retryButton(task)
            } else if project.needsYou {
                attention.font(LookA.text(12))
            } else if let liveWord {
                // The whole card opens the chat (it lights up under the pointer), so no "Open chat" line repeats on each.
                liveWord.font(LookA.text(12))
            }
            Spacer(minLength: 10)
            cost.font(LookA.text(12).monospacedDigit())
        }
    }

    private func retryButton(_ task: String) -> some View {
        Button("Retry") { Task { await store.retry(task: task) } }
            .buttonStyle(SmallButtonA(kind: .secondary))
            .disabled(store.sending.contains("retry-\(task)"))
            .tapTarget(enabled: !store.sending.contains("retry-\(task)")) { Task { await store.retry(task: task) } }
            .accessibilityLabel("Retry \(project.name)'s last task")
    }
}

/// An open question on the board, in the project card's style: an amber left edge (it waits on him), the question, then
/// which project asked, how long ago and the answers it offers. The whole card opens the project's chat.
struct QuestionCardA: View {
    @Environment(HubStore.self) private var store
    let question: BoardQuestion
    var compact: Bool
    var open: (() -> Void)?

    private var meta: String {
        [question.project, DisplayFormat.ago(question.createdAt), question.stale ? "waiting a while" : nil].compactMap(\.self).joined(separator: " · ")
    }

    /// The hub's word, from the board or else from the same question in the inbox; unknown counts as ordinary (a board
    /// lists questions only).
    private var risky: Bool { question.risky ?? store.inbox.first { $0.id == question.id }?.isRisky ?? false }
    /// The usual answer first and plain-weight beside the others; a risky question lists them in the same order with none picked out.
    private var usual: String? { question.usualAnswer(risky: risky).map { AnswerLabel.shown($0, suggested: false) } }
    private var ordered: [String] { question.answersInOrder.map { AnswerLabel.shown($0, suggested: false) } }
    private var answers: String { ordered.joined(separator: " / ") }
    private var answersLine: Text {
        guard let usual, ordered.count > 1 else { return Text(answers) }
        let rest = ordered.dropFirst().joined(separator: " / ")
        return Text(usual).font(LookA.text(compact ? 12 : 12.5, .semibold)).foregroundStyle(LookA.ink) + Text(" / \(rest)")
    }

    private var spoken: String {
        "Question from \(question.project ?? "a chat"): \(question.title). Answers: \(answers). Open \(DisplayFormat.ago(question.createdAt))."
    }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 4 : 6) {
            Text(question.title).lookAText(compact ? 13.5 : 14, .semibold, line: LookA.line(compact ? 13.5 : 14)).foregroundStyle(LookA.ink).lineLimit(3)
            Text(meta).lookAText(compact ? 12 : 12.5, line: 18).foregroundStyle(LookA.muted).lineLimit(1)
            answersLine.lookAText(compact ? 12 : 12.5, line: 18).foregroundStyle(LookA.secondary).lineLimit(2)
        }
        .padding(.horizontal, compact ? 13 : 16).padding(.vertical, compact ? 11 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageCard(border: LookA.cardBorder)
        .pageEdge(AnyShapeStyle(LookA.waiting))
        .contentShape(.rect)
        .onTapGesture { open?() }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(open == nil ? [] : .isButton)
        .accessibilityAction { open?() }
    }
}

/// A goal: its name, how many of its projects are done, its spend against the budget and its progress, with the one
/// progress bar the board allows (a goal that spans projects).
struct GoalCardA: View {
    let goal: GoalRow
    var compact: Bool

    private var done: Int { goal.projects.filter(\.done).count }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            if compact {
                Text(goal.title).lookAText(13.5, .semibold, line: LookA.line(13.5)).foregroundStyle(LookA.ink)
                stats
            } else {
                HStack(spacing: 12) {
                    Text(goal.title).lookAText(15, .semibold, line: LookA.line(15)).foregroundStyle(LookA.ink)
                    Spacer(minLength: 12)
                    stats
                }
            }
            if let progress = goal.progress {
                let p = min(max(progress, 0), 1)
                Capsule().fill(PageA.track).frame(height: 5)
                    .overlay(alignment: .leading) {
                        GeometryReader { g in Capsule().fill(LookA.working).frame(width: g.size.width * p) }
                    }
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, compact ? 13 : 18).padding(.vertical, compact ? 12 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageCard(border: LookA.inputBorder)
        .accessibilityElement(children: .combine)
    }

    /// "1 of 2 projects done · $0.50 of $5.00 · 50%" (the phone writes "1 of 2 done" and "$0.50 / $5.00").
    private var stats: some View {
        let sep = Text(" · ").foregroundStyle(PageA.metaSep)
        let money = goal.budgetUsd.map { "\(Money.usd(goal.costUsd))\(compact ? " / " : " of ")\(Money.usd($0))" } ?? Money.usd(goal.costUsd)
        let line = Text("\(done) of \(goal.projects.count)\(compact ? "" : " projects") done")
            + sep + Text(money).font(LookA.text(compact ? 11.5 : 12.5).monospacedDigit())
        return (goal.progress.map { line + sep + Text("\(Int(($0 * 100).rounded()))%").font(LookA.text(compact ? 11.5 : 12.5, .semibold)).foregroundStyle(LookA.ink) } ?? line)
            .font(LookA.text(compact ? 11.5 : 12.5)).monospacedDigit().foregroundStyle(LookA.secondary)
    }
}

/// What a screen shows in place of its page until the board has come: the error after a read has really failed, else
/// "Loading ...". It fills the page, so the error gets the full width.
struct LoadingOrError: View {
    @Environment(HubStore.self) private var store
    var loading = "Loading…"
    @Environment(\.ownErrorPages) private var pages
    @Environment(\.tabIsVisible) private var tabIsVisible
    @State private var id = UUID()

    var body: some View {
        Group {
            if let error = store.readError {
                EmptyStateA("Can't reach the hub", systemImage: "wifi.slash", message: error) {
                    Button("Try again") { Task { await store.refresh() } }.buttonStyle(SmallButtonA(kind: .secondary))
                }
            } else {
                ProgressView(loading).controlSize(.regular).foregroundStyle(LookA.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        // The shell's notice would repeat this error, so while it is shown (in a visible tab) the shell keeps its own away.
        .onAppear { pages.set(id, shown: store.readError != nil && tabIsVisible) }
        .onChange(of: store.readError != nil && tabIsVisible) { _, on in pages.set(id, shown: on) }
        .onDisappear { pages.set(id, shown: false) }
    }
}

/// One project, as in B1, on iPhone: a pushed page with the name as its title.
struct ProjectDetailView: View {
    @Environment(HubStore.self) private var store
    let projectID: String

    var body: some View {
        ScrollView { ProjectPage(projectID: projectID).lookScreen() }
            .screenSurface()
            .navigationTitle(store.project(projectID)?.name ?? projectID)
            .toolbar {
                if let p = store.project(projectID) {
                    ToolbarItem(placement: .principal) {
                        HStack(spacing: 8) {
                            ProjectIconA(project: p, scale: ProjectIconA.titleScale)
                            Text(p.name).font(LookA.text(15, .semibold)).foregroundStyle(LookA.ink).lineLimit(1)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isHeader)
                    }
                    ToolbarItem { PillA(text: StatusTable.mark(p.state).word, tone: PageTone.of(p.state)) }
                }
            }
    }
}

/// One project's page on iPhone, as in B1: its state since when and its goal; two tiles (cost
/// of its cap, this month); the independent check as a tinted note; then the session's activity as a dotted list.
struct ProjectPage: View {
    @Environment(HubStore.self) private var store
    let projectID: String
    @State private var events: [HubEvent] = []
    /// A Landed row that was tapped: its detail lists every file that landed on his setting, with Undo.
    @State private var openLanding: LandingRef?

    var body: some View {
        VStack(alignment: .leading, spacing: Look.sectionGap) {
            if let p = store.project(projectID) {
                Text(subtitle(p)).lookARole(.secondary).foregroundStyle(ThemeColor.dim)

                HStack(alignment: .top, spacing: Look.cardGap) {
                    Tile(label: p.budgetUsd == nil ? "Cost" : "Cost of cap", value: Money.usd(p.costUsd),
                         detail: p.budgetUsd.map { "of \(Money.usd($0)) cap" })
                    Tile(label: "This month", value: Money.usd(p.monthCostUsd), detail: runs)
                }
                .fixedSize(horizontal: false, vertical: true)

                if let v = p.verdict {
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionHeadA(title: "Independent check")
                        NoteA(title: v.passed ? "Check passed" : "Check failed", message: "\u{201C}\(v.text)\u{201D}", tone: v.passed ? .done : .failed)
                    }
                }
            }
            #if !os(macOS)
                // The ship recipe: its commands, the privacy check and shipping on its own.
                NavigationLink { ShipRecipePage(projectId: projectID) } label: {
                    HStack {
                        Label("Ship recipe", systemImage: "shippingbox").lookARole(.callout, .medium).foregroundStyle(ThemeColor.text)
                        Spacer(minLength: Space.s)
                        Image(systemName: "chevron.right").font(LookA.icon(11)).foregroundStyle(ThemeColor.dim)
                    }
                    .cardSurface(.compact)
                }
                .buttonStyle(.plain)
            #endif
            if !events.isEmpty {
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionHeadA(title: "Activity")
                    VStack(spacing: 0) {
                        ForEach(events.reversed()) { e in
                            let line = EventText.line(e)
                            if e.kind == "landed", let landingId = e.data["landingId"]?.string {
                                Button { openLanding = LandingRef(id: landingId) } label: {
                                    TimelineRow(title: line.title, detail: line.detail, time: DisplayFormat.ago(e.at), tone: EventText.tone(e))
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Shows every file that landed, and Undo")
                            } else {
                                TimelineRow(title: line.title, detail: line.detail, time: DisplayFormat.ago(e.at), tone: EventText.tone(e))
                            }
                        }
                    }
                    .padding(.vertical, Space.xs)
                    .cardSurface(.rows)
                }
            }
        }
        .sheet(item: $openLanding) { LandingDetailSheetA(landingId: $0.id).environment(store) }
        .task(id: "\(projectID)-\(store.board?.seq ?? 0)") {
            if let client = store.client, let e = try? await client.events(project: projectID) { events = e }
        }
    }
    /// "Done since 2 min ago · Demo greeting".
    private func subtitle(_ p: ProjectRow) -> String {
        var parts = [p.state.label + (p.stateAt.map { " since \(DisplayFormat.ago($0))" } ?? "")]
        if let goal = store.board?.goals.first(where: { $0.projects.contains { $0.projectId == p.id } }) { parts.append(goal.title) }
        return parts.joined(separator: " · ")
    }

    /// "Sonnet 5.5 · 2 runs", from this month's sessions of this project.
    private var runs: String? {
        let mine = (store.board?.spend.recent ?? []).filter { $0.projectId == projectID }
        guard let last = mine.first else { return nil }
        return "\(ModelName.display(last.model)) · \(mine.count) \(mine.count == 1 ? "run" : "runs")"
    }
}

/// A small figure with its label above and a line below, two to a row (B1's project tiles).
struct Tile: View {
    let label: String
    let value: String
    var detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xxs) {
            Text(label).lookARole(.fine).foregroundStyle(ThemeColor.dim)
            Text(value).lookARole(.figureSmall).monospacedDigit().foregroundStyle(ThemeColor.text)
            if let detail { Text(detail).lookARole(.fine).foregroundStyle(ThemeColor.dim) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cardSurface(.compact)
        .accessibilityElement(children: .combine)
    }
}
