import SharedUI
import SwiftUI

/// Usage as in design B1 and, on an API key, as close to Claude Code's /usage as a key allows: this month against the
/// hard cap with what is left, all time, then by model, by project, by goal, and the latest sessions. Estimates from
/// the Agent SDK, not billing.
public struct CostsView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView {
            if let board = store.board { CostsContent(board: board).lookScreen() }
        }
        .screenSurface()
        .overlay { if store.board == nil { LoadingOrError() } }
        .navigationTitle("Costs")
        .refreshable { await store.refresh() }
    }
}

/// This month against the cap, all time, then by model, project and goal, and the latest sessions.
struct CostsContent: View {
    @Environment(HubStore.self) private var store
    let board: Board

    var body: some View {
                let spend = board.spend
                let used = spend.monthCapUsd > 0 ? min(spend.monthUsd / spend.monthCapUsd, 1) : 0
                VStack(alignment: .leading, spacing: Look.sectionGap) {
                    if spend.monthCapUsd > 0, spend.monthUsd >= spend.monthCapUsd * 0.8 {
                        Notice(spend.monthUsd >= spend.monthCapUsd ? "Monthly cap reached" : "Near the monthly cap",
                               message: "New tasks stop when the cap is reached.", tone: spend.monthUsd >= spend.monthCapUsd ? .danger : .warning)
                    }
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionLabel("This month")
                        VStack(alignment: .leading, spacing: Space.s) {
                            HStack(alignment: .firstTextBaseline, spacing: Space.xs + Space.xxs) {
                                Text(Money.usd(spend.monthUsd)).textRole(.figureLarge).foregroundStyle(ThemeColor.text)
                                Text("of \(Money.usd(spend.monthCapUsd))").textRole(.callout).foregroundStyle(ThemeColor.dim)
                            }
                            Text("Spent from your API key against the hard monthly cap").textRole(.fine).foregroundStyle(ThemeColor.dim)
                            ProgressLine(used, tone: used >= 1 ? .danger : used >= 0.8 ? .warning : .info, thickness: Space.xs, label: "Monthly cap used")
                                .padding(.top, Space.xs)
                            HStack {
                                Text(String(format: "%.1f%% used", used * 100))
                                Spacer()
                                Text("\(Money.usd(max(spend.monthCapUsd - spend.monthUsd, 0))) left")
                            }
                            .textRole(.fine).monospacedDigit().foregroundStyle(ThemeColor.dim)
                        }
                        .cardSurface(.compact)
                        .accessibilityElement(children: .combine)
                    }

                    let pays = PaidBy.status(spend.billing, planMonthUsd: spend.planMonthUsd)
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionLabel("Who pays")
                        VStack(alignment: .leading, spacing: Space.xs) {
                            HStack(spacing: Space.s) {
                                Text(pays.title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                                Spacer(minLength: Space.s)
                                if pays.limited { Chip("API key", tone: .warning) }
                            }
                            Text(pays.detail).textRole(.fine).foregroundStyle(ThemeColor.dim)
                        }
                        .cardSurface(.compact)
                        .accessibilityElement(children: .combine)
                    }

                    HStack {
                        Text("All time").textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.dim)
                        Spacer()
                        Text(Money.usd(spend.totalUsd)).textRole(.headline, weight: .semibold).monospacedDigit().foregroundStyle(ThemeColor.text)
                    }
                    .cardSurface(.compact)
                    .accessibilityElement(children: .combine)

                    if !spend.byModel.isEmpty {
                        let tones: [Chip.Tone] = [.info, .done, .accent, .warning]
                        let all = spend.byModel.reduce(0) { $0 + $1.usd }
                        CostGroup(title: "By model", rows: spend.byModel.enumerated().map { i, m in
                            CostLine(id: "\(m.model)-\(m.paidBy ?? "")", title: [ModelName.display(m.model), PaidBy.words(m.paidBy)].compactMap { $0 }.joined(separator: " "),
                                     dot: nil, value: Money.usd(m.usd),
                                     meta: "\(m.sessions) \(m.sessions == 1 ? "session" : "sessions") · \(Tokens.short(m.inputTokens)) in, \(Tokens.short(m.outputTokens)) out",
                                     share: all > 0 ? m.usd / all : 0, tone: tones[i % tones.count])
                        })
                    }

                    let projects = board.projects.sorted { $0.costUsd > $1.costUsd }
                    let top = max(projects.first?.costUsd ?? 0, 0.000_001)
                    CostGroup(title: "By project", rows: projects.map {
                        CostLine(id: $0.id, title: $0.name, dot: $0.state.tone, value: Money.usd($0.costUsd), meta: $0.budgetUsd.map { "of \(Money.usd($0)) cap" },
                                 share: Self.share($0.costUsd, cap: $0.budgetUsd, top: top), tone: $0.state.tone)
                    })
                    if !board.goals.isEmpty {
                        CostGroup(title: "By goal", rows: board.goals.map { g in
                            CostLine(id: g.id, title: g.title, dot: nil, value: Money.usd(g.costUsd), meta: Money.of(g.costUsd, cap: g.budgetUsd),
                                     share: nil, tone: .info)
                        })
                    }
                    if !spend.recent.isEmpty {
                        CostGroup(title: "Recent sessions", rows: spend.recent.enumerated().map { i, r in
                            CostLine(id: "\(i)", title: r.role == "orchestrator" ? "Orchestrator" : store.project(r.projectId)?.name ?? r.projectId, dot: nil, value: Money.usd(r.usd),
                                     meta: Self.sessionLine(r), share: nil, tone: .info)
                        })
                    }
                    Text("Estimates from the Agent SDK, not your bill. The runner enforces the cap on the API key's spend.").textRole(.footnote).foregroundStyle(ThemeColor.dim)
                }
    }

    static func share(_ cost: Double, cap: Double?, top: Double) -> Double {
        if let cap { return cap > 0 ? cost / cap : 0 }
        return cost / top
    }

    /// "Sonnet 5.5 · check · 4 min · 2 min ago".
    static func sessionLine(_ r: Board.SessionUse) -> String {
        var parts = [ModelName.display(r.model)]
        if r.role == "verifier" { parts.append("check") }
        if let paid = PaidBy.words(r.paidBy) { parts.append(paid) }
        if let start = r.startedAt, r.at.timeIntervalSince(start) >= 1 { parts.append(DisplayFormat.duration(seconds: Int(r.at.timeIntervalSince(start)))) }
        parts.append(DisplayFormat.ago(r.at))
        return parts.joined(separator: " · ")
    }
}

/// "1.2k", "34k", "1.1M": token counts the way Claude Code abbreviates them.
enum Tokens {
    static func short(_ n: Int) -> String {
        switch n {
        case ..<1000: "\(n)"
        case ..<1_000_000: String(format: n < 10000 ? "%.1fk" : "%.0fk", Double(n) / 1000)
        default: String(format: "%.1fM", Double(n) / 1_000_000)
        }
    }
}

struct CostLine: Identifiable {
    let id: String
    let title: String
    /// A state dot before the title, in this tone.
    let dot: Chip.Tone?
    let value: String
    let meta: String?
    /// Its bar, 0 to 1. Nil: no bar.
    let share: Double?
    let tone: Chip.Tone
}

/// A group of B1's cost rows in one card: name and amount, a line below, a thin bar.
struct CostGroup: View {
    let title: String
    let rows: [CostLine]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            SectionLabel(title)
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Divider().overlay(ThemeColor.line) }
                    VStack(alignment: .leading, spacing: Space.xs + Space.xxs) {
                        HStack(spacing: Space.s) {
                            if let dot = row.dot {
                                Circle().fill(dot.color).frame(width: Look.dot, height: Look.dot).accessibilityHidden(true)
                            }
                            Text(row.title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                            Spacer(minLength: Space.s)
                            Text(row.value).textRole(.callout, weight: .semibold).monospacedDigit().foregroundStyle(ThemeColor.text)
                        }
                        if let meta = row.meta { Text(meta).textRole(.fine).foregroundStyle(ThemeColor.dim) }
                        if let share = row.share { ProgressLine(min(max(share, 0), 1), tone: row.tone, thickness: Space.xs) }
                    }
                    .padding(.horizontal, Space.l)
                    .padding(.vertical, Space.m)
                    .accessibilityElement(children: .combine)
                }
            }
            .cardSurface(.rows)
        }
    }
}
