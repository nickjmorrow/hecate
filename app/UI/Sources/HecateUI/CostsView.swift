import SharedUI
import SwiftUI

/// Estimated spend this month against the hard cap, all time, per project and per goal, as in design B: a card
/// with the month's figure and a thin bar, then a card per project or goal with its share as a bar. Estimates from
/// the Agent SDK, not billing.
public struct CostsView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView {
            if let board = store.board {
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
                            Text("Estimated spend against the hard monthly cap").textRole(.fine).foregroundStyle(ThemeColor.dim)
                            ProgressLine(used, tone: used >= 1 ? .danger : used >= 0.8 ? .warning : .accent, thickness: Space.xs, label: "Monthly cap used")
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

                    HStack {
                        Text("All time").textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.dim)
                        Spacer()
                        Text(Money.usd(spend.totalUsd)).textRole(.headline, weight: .semibold).monospacedDigit().foregroundStyle(ThemeColor.text)
                    }
                    .cardSurface(.compact)
                    .accessibilityElement(children: .combine)

                    let projects = board.projects.sorted { $0.costUsd > $1.costUsd }
                    let top = max(projects.first?.costUsd ?? 0, 0.000_001)
                    CostGroup(title: "Projects", rows: projects.map {
                        CostLine(id: $0.id, title: $0.name, state: $0.state, value: Money.of($0.costUsd, cap: $0.budgetUsd),
                                 share: Self.share($0.costUsd, cap: $0.budgetUsd, top: top), meta: nil)
                    })
                    if !board.goals.isEmpty {
                        CostGroup(title: "Goals", rows: board.goals.map { g in
                            CostLine(id: g.id, title: g.title, state: nil, value: Money.of(g.costUsd, cap: g.budgetUsd),
                                     share: g.budgetUsd.map { $0 > 0 ? g.costUsd / $0 : 0 },
                                     meta: "\(g.projects.filter(\.done).count) of \(g.projects.count) projects done")
                        })
                    }
                    Text("Estimates from the Agent SDK, not your bill. The runner enforces the cap.").textRole(.footnote).foregroundStyle(ThemeColor.dim)
                }
                .lookScreen()
            }
        }
        .screenSurface()
        .overlay { if store.board == nil { LoadingOrError() } }
        .navigationTitle("Costs")
        .refreshable { await store.refresh() }
    }

    static func share(_ cost: Double, cap: Double?, top: Double) -> Double {
        if let cap { return cap > 0 ? cost / cap : 0 }
        return cost / top
    }
}

struct CostLine: Identifiable {
    let id: String
    let title: String
    let state: ProjectState?
    let value: String
    /// Its bar: against its own cap when it has one, else against the biggest spender. Nil: no bar.
    let share: Double?
    let meta: String?
}

struct CostGroup: View {
    let title: String
    let rows: [CostLine]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            SectionLabel(title)
            VStack(spacing: Look.cardGap) {
                ForEach(rows) { row in
                    VStack(alignment: .leading, spacing: Space.xs + Space.xxs) {
                        HStack(spacing: Space.s) {
                            if let state = row.state { StateDot(state: state) }
                            Text(row.title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                            Spacer(minLength: Space.s)
                            Text(row.value).textRole(.callout, weight: .semibold).monospacedDigit().foregroundStyle(ThemeColor.text)
                        }
                        if let meta = row.meta { Text(meta).textRole(.fine).foregroundStyle(ThemeColor.dim) }
                        if let share = row.share { ProgressLine(min(max(share, 0), 1), thickness: Space.xs) }
                    }
                    .cardSurface(.compact)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
