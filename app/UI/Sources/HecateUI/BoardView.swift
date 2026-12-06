import SharedUI
import SwiftUI

/// Every project with its state and last change, worked out by the hub from events. Design A (see Look.swift).
public struct BoardView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView {
            if let board = store.board {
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
                                NavigationLink(value: p.id) { ProjectRowView(project: p) }
                                    .buttonStyle(.pressable)
                            }
                        }
                    }
                }
                .lookScreen()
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

/// A project card as in B: dot, name and state word on top; what it is doing now (or last did) and when; then the
/// verdict, what it needs from you, or "Running" on the left and its cost on the right.
struct ProjectRowView: View {
    let project: ProjectRow

    private var showsNow: Bool { project.doing != nil && (project.state.isLive || project.state == .queued) }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xs + Space.xxs) {
            HStack(spacing: Space.s) {
                StateDot(state: project.state)
                Text(project.name).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text).lineLimit(1)
                Spacer(minLength: Space.s)
                Text(project.state.label).textRole(.fine, weight: .medium).foregroundStyle(project.state.tint)
            }
            if showsNow, let doing = project.doing {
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
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var footer: some View {
        if project.needsYou {
            Label(project.openItems == 1 ? "1 item for you" : "\(project.openItems) items for you", systemImage: "exclamationmark.circle")
                .textRole(.fine).foregroundStyle(ThemeColor.warning)
        } else if project.state.isLive {
            Label("Running", systemImage: "arrow.triangle.2.circlepath").textRole(.fine).foregroundStyle(ThemeColor.dim)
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

/// One project, in B's language: a summary card (state, since when, cost of its cap, this month), the independent
/// check's verdict, then the session's activity as it happens.
struct ProjectDetailView: View {
    @Environment(HubStore.self) private var store
    let projectID: String
    @State private var events: [HubEvent] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Look.sectionGap) {
                if let p = store.project(projectID) {
                    VStack(alignment: .leading, spacing: Space.s) {
                        HStack(spacing: Space.s) {
                            StateDot(state: p.state)
                            Text(p.state.label).textRole(.callout, weight: .semibold).foregroundStyle(p.state.tint)
                            if let at = p.stateAt { Text("since \(DisplayFormat.ago(at))").textRole(.fine).foregroundStyle(ThemeColor.dim) }
                            Spacer(minLength: Space.s)
                            Text(Money.of(p.costUsd, cap: p.budgetUsd)).textRole(.fine, weight: .medium).monospacedDigit().foregroundStyle(ThemeColor.dim)
                        }
                        if let doing = p.doing, p.state.isLive || p.state == .queued { ActivityLine(prefix: "Now:", text: doing) }
                        if let last = p.lastDone { ActivityLine(prefix: "Last:", text: last) }
                        Text("This month \(Money.usd(p.monthCostUsd))").textRole(.fine).foregroundStyle(ThemeColor.dim)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .cardSurface(.compact)
                    .accessibilityElement(children: .combine)

                    if let v = p.verdict {
                        VStack(alignment: .leading, spacing: Space.s) {
                            SectionLabel("Independent check")
                            Label(v.text, systemImage: v.passed ? "checkmark.circle" : "xmark.circle")
                                .textRole(.secondary)
                                .foregroundStyle(v.passed ? ThemeColor.done : ThemeColor.danger)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .cardSurface(.compact)
                        }
                    }
                }
                if !events.isEmpty {
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionLabel("Activity")
                        VStack(spacing: 0) {
                            ForEach(Array(events.reversed().enumerated()), id: \.element.id) { index, e in
                                if index > 0 { Divider().overlay(ThemeColor.line) }
                                EventRow(event: e)
                            }
                        }
                        .cardSurface(.rows)
                    }
                }
            }
            .lookScreen()
        }
        .screenSurface()
        .navigationTitle(store.project(projectID)?.name ?? projectID)
        .task(id: store.board?.seq) {
            if let client = store.client, let e = try? await client.events(project: projectID) { events = e }
        }
    }
}

struct EventRow: View {
    let event: HubEvent
    var body: some View {
        let line = EventText.line(event)
        VStack(alignment: .leading, spacing: Space.xxs) {
            HStack(alignment: .firstTextBaseline) {
                Text(line.title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                Spacer(minLength: Space.s)
                Text(DisplayFormat.ago(event.at)).textRole(.fine).foregroundStyle(ThemeColor.dim)
            }
            if let d = line.detail, !d.isEmpty { Text(d).textRole(.secondary).foregroundStyle(ThemeColor.dim).lineLimit(6) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.m)
        .accessibilityElement(children: .combine)
    }
}
