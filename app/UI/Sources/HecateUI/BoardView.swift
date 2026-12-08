import SharedUI
import SwiftUI

/// Every project with its state and last change, worked out by the hub from events. Design A (see Look.swift).
public struct BoardView: View {
    @Environment(HubStore.self) private var store
    /// When set (the iPhone's More tab), picking a project calls this with its id instead of pushing the project page.
    private let open: ((String) -> Void)?

    public init(open: ((String) -> Void)? = nil) { self.open = open }

    public var body: some View {
        ScrollView {
            if let board = store.board {
                BoardSections(board: board, selection: open.map { open in Binding(get: { nil }, set: { if let id = $0 { open(id) } }) }).lookScreen()
            }
        }
        .screenSurface()
        .overlay {
            if store.board?.projects.isEmpty ?? false {
                EmptyState("No projects yet", systemImage: "square.grid.2x2", message: "Projects appear here once the hub knows about them.") {}
            } else if store.board == nil {
                LoadingOrError()
            }
        }
        .navigationTitle("Board")
        .navigationDestination(for: String.self) { ProjectDetailView(projectID: $0) }
        .toolbar { ToolbarItem { LiveBadge() } }
        .refreshable { await store.refresh() }
    }
}

/// Goals and projects. On iPhone a card pushes its page; on the Mac (`selection` set) it opens the page beside the list.
struct BoardSections: View {
    let board: Board
    var selection: Binding<String?>?

    var body: some View {
        VStack(alignment: .leading, spacing: Look.sectionGap) {
            if !board.runner.online {
                Notice("The runner is not running", message: "Live sessions show as stuck until it is back.", tone: .warning, systemImage: "bolt.horizontal.circle")
            }
            if !board.goals.isEmpty {
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("Goals")
                    ForEach(board.goals) { GoalRowView(goal: $0) }
                }
            }
            VStack(alignment: .leading, spacing: Space.s) {
                SectionLabel("Projects")
                VStack(spacing: Look.cardGap) {
                    ForEach(board.projects) { p in
                        if let selection {
                            let picked = selection.wrappedValue == p.id
                            #if os(macOS)
                                Button { selection.wrappedValue = p.id } label: { ProjectRowView(project: p, isSelected: picked, canRetry: true) }
                                    .buttonStyle(.pressable)
                                    .accessibilityAddTraits(picked ? .isSelected : [])
                            #else
                                // Not a Button: the card's Retry chip is a Button of its own, and a Button inside a Button's label
                                // can fire both on iOS. A tap on the card is a gesture, which a Button inside it takes first.
                                ProjectRowView(project: p, isSelected: picked, canRetry: true)
                                    .contentShape(.rect)
                                    .onTapGesture { selection.wrappedValue = p.id }
                                    .accessibilityAddTraits(.isButton)
                                    .accessibilityAddTraits(picked ? .isSelected : [])
                            #endif
                        } else {
                            NavigationLink(value: p.id) { ProjectRowView(project: p) }
                                .buttonStyle(.pressable)
                        }
                    }
                }
            }
        }
    }
}

/// A project card as in B1: dot, name and state word on top; what it is doing now (or last did) and when; then the
/// verdict, what it needs from you, or "Running" on the left and its cost on the right. State is a tinted pill.
struct ProjectRowView: View {
    let project: ProjectRow
    /// The Mac's picked card: outlined in the accent.
    var isSelected = false
    /// The Mac's cards offer Retry on a task that ended without finishing.
    var canRetry = false
    @Environment(HubStore.self) private var store

    private var showsNow: Bool { project.doing != nil && (project.state.isLive || project.state == .queued) }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xs + Space.xxs) {
            HStack(spacing: Space.s) {
                StateDot(state: project.state)
                Text(project.name).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text).lineLimit(1)
                Spacer(minLength: Space.s)
                Chip(project.state.label, tone: project.state.tone)
            }
            if project.state.canRetry, let reason = project.endReason {
                ActivityLine(prefix: project.state == .failed ? "Error:" : "\(project.state.label):", text: reason, when: project.stateAt.map { DisplayFormat.ago($0) })
            } else if showsNow, let doing = project.doing {
                ActivityLine(prefix: "Now:", text: doing, when: project.stateAt.map { "since \(DisplayFormat.ago($0))" })
            } else if let last = project.lastDone {
                ActivityLine(prefix: "Last:", text: last, when: (project.lastDoneAt ?? project.stateAt).map { DisplayFormat.ago($0) })
            }
            HStack(spacing: Space.s) {
                footer
                Spacer(minLength: Space.s)
                Text(Money.usd(project.costUsd)).textRole(.fine, weight: .medium).monospacedDigit().foregroundStyle(ThemeColor.dim)
                    .accessibilityLabel("Cost \(Money.usd(project.costUsd))")
            }
            .padding(.top, Space.xxs)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(.compact)
        .overlay {
            if isSelected { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(ThemeColor.accent) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var footer: some View {
        if canRetry, project.state.canRetry, let task = project.taskId {
            Button { Task { await store.retry(task: task) } } label: { Chip("Retry", systemImage: "arrow.clockwise", tone: .danger) }
                .buttonStyle(.pressable)
                .disabled(store.sending.contains("retry-\(task)"))
                .accessibilityLabel("Retry \(project.name)'s last task")
        } else if project.needsYou {
            Label(project.openItems == 1 ? "1 item for you" : "\(project.openItems) items for you", systemImage: "exclamationmark.circle")
                .textRole(.fine).foregroundStyle(ThemeColor.warning)
        } else if project.state.isLive {
            Label(project.state == .checking ? "Checking" : "Running", systemImage: "clock").textRole(.fine).foregroundStyle(project.state.tint)
        } else if let v = project.verdict {
            Label(v.passed ? "check passed" : "check failed", systemImage: v.passed ? "checkmark.circle" : "xmark.circle")
                .textRole(.fine).foregroundStyle(v.passed ? ThemeColor.done : ThemeColor.danger)
        }
    }
}

/// "Now: Running the tests · since 4 min": the prefix and time muted, the activity in the text colour.
struct ActivityLine: View {
    let prefix: String
    let text: String
    var when: String?

    var body: some View {
        (Text(prefix + " ").foregroundStyle(ThemeColor.dim)
            + Text(text).foregroundStyle(ThemeColor.text)
            + Text(when.map { " · \($0)" } ?? "").foregroundStyle(ThemeColor.dim))
            .textRole(.secondary)
            .lineLimit(3)
    }
}

struct GoalRowView: View {
    let goal: GoalRow

    var body: some View {
        HStack(spacing: Space.m) {
            VStack(alignment: .leading, spacing: Space.xxs) {
                Text(goal.title).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text)
                Text("\(goal.projects.filter(\.done).count) of \(goal.projects.count) projects done · \(Money.of(goal.costUsd, cap: goal.budgetUsd))")
                    .textRole(.fine).foregroundStyle(ThemeColor.dim)
            }
            Spacer(minLength: 0)
            if let progress = goal.progress { ProgressRing(progress) }
        }
        .cardSurface(.compact)
        .accessibilityElement(children: .combine)
    }
}

/// "Live" while the hub's stream is open, so a stale board looks stale.
struct LiveBadge: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        LivePill(live: store.live)
    }
}

struct LoadingOrError: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        if let error = store.lastError {
            EmptyState("Can't reach the hub", systemImage: "wifi.slash", message: error) {
                Button("Try again") { Task { await store.refresh() } }.buttonStyle(.secondary)
            }
        } else {
            ProgressView()
        }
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
                if let p = store.project(projectID) { ToolbarItem { Chip(p.state.label, tone: p.state.tone) } }
            }
    }
}

/// One project's page on iPhone, as in B1: its state since when and its goal; two tiles (cost
/// of its cap, this month); the independent check as a tinted note; then the session's activity as a dotted list.
struct ProjectPage: View {
    @Environment(HubStore.self) private var store
    let projectID: String
    @State private var events: [HubEvent] = []

    var body: some View {
        VStack(alignment: .leading, spacing: Look.sectionGap) {
            if let p = store.project(projectID) {
                Text(subtitle(p)).textRole(.secondary).foregroundStyle(ThemeColor.dim)

                HStack(alignment: .top, spacing: Look.cardGap) {
                    Tile(label: p.budgetUsd == nil ? "Cost" : "Cost of cap", value: Money.usd(p.costUsd),
                         detail: p.budgetUsd.map { "of \(Money.usd($0)) cap" })
                    Tile(label: "This month", value: Money.usd(p.monthCostUsd), detail: runs)
                }
                .fixedSize(horizontal: false, vertical: true)

                if let v = p.verdict {
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionLabel("Independent check")
                        Notice(v.passed ? "Check passed" : "Check failed", message: "\u{201C}\(v.text)\u{201D}",
                               tone: v.passed ? .done : .danger, systemImage: v.passed ? "checkmark.circle" : "xmark.circle")
                    }
                }
            }
            #if !os(macOS)
                // The ship recipe: its commands, the privacy check and shipping on its own.
                NavigationLink { ShipRecipePage(projectId: projectID) } label: {
                    HStack {
                        Label("Ship recipe", systemImage: "shippingbox").textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                        Spacer(minLength: Space.s)
                        Image(systemName: "chevron.right").textRole(.fine).foregroundStyle(ThemeColor.dim)
                    }
                    .cardSurface(.compact)
                }
                .buttonStyle(.plain)
            #endif
            if !events.isEmpty {
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("Activity")
                    VStack(spacing: 0) {
                        ForEach(events.reversed()) { e in
                            let line = EventText.line(e)
                            TimelineRow(title: line.title, detail: line.detail, time: DisplayFormat.ago(e.at), tone: EventText.tone(e))
                        }
                    }
                    .padding(.vertical, Space.xs)
                    .cardSurface(.rows)
                }
            }
        }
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
            Text(label).textRole(.fine).foregroundStyle(ThemeColor.dim)
            Text(value).textRole(.figureSmall).foregroundStyle(ThemeColor.text)
            if let detail { Text(detail).textRole(.fine).foregroundStyle(ThemeColor.dim) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .cardSurface(.compact)
        .accessibilityElement(children: .combine)
    }
}
