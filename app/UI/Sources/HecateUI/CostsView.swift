import SharedUI
import SwiftUI

/// Usage in look A (design/juice/work-board-costs.html, 03 on the Mac, 09 on iPhone) and, on an API key, as close to
/// Claude Code's /usage as a key allows: this month against the hard cap with what is left, who pays, all time, then
/// by project, goal and model, and the latest sessions. Estimates from the Agent SDK, not billing.
public struct CostsView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        Group {
            if let board = store.board {
                ScrollView { CostsContent(board: board, compact: true) }
                    .scrollContentBackground(.hidden)
            } else {
                LoadingOrError(loading: "Loading costs…")
            }
        }
        .pageChromeA(title: "Costs", fact: store.board.map { "All time \(Money.usd($0.spend.totalUsd))" }, figures: true)
        .refreshable { await store.refresh() }
    }
}

/// This month against the cap, who pays, all time, then by project, goal and model, and the latest sessions.
struct CostsContent: View {
    @Environment(HubStore.self) private var store
    let board: Board
    var compact = PagePlatform.compact

    private var spend: Board.Spend { board.spend }
    private var meter: CapMeter { CapMeter(spent: spend.monthUsd, cap: spend.monthCapUsd) }
    private var pays: (title: String, detail: String, limited: Bool) { PaidBy.status(spend.billing, planMonthUsd: spend.planMonthUsd) }
    /// Whether the hub sends the month by hour or by day (a hub too old for either leaves the day chart out).
    private var hasDays: Bool { spend.byHour != nil || spend.byDay != nil }

    var body: some View {
        PageBodyA(compact: compact) {
            // The same reading as the meter: amber from 80%, red at the cap (any spend against a $0 cap included).
            if meter.level != .normal {
                NoteA(title: meter.level == .reached ? "Monthly cap reached" : "Near the monthly cap",
                      message: "New tasks stop when the cap is reached.", tone: meter.level == .reached ? .failed : .waiting)
            }
            if compact {
                month
                // The phone's drawing has no Who pays card: its This month card names the credential. The card stays
                // when the plan is in play, because it then says what the plan has left.
                if (spend.billing?.plan ?? "none") != "none" { whoPays }
                if hasDays { days }
            } else {
                WeightedRow(weights: [1.4, 1], spacing: 14) {
                    month
                    whoPays
                }
                // The month by day beside the projects' shares; a hub that sends no days leaves the projects whole.
                if hasDays {
                    WeightedRow(weights: [1.4, 1], spacing: 14) {
                        days
                        projectsChart
                    }
                } else {
                    projectsChart
                }
            }
            if compact {
                ForEach(cards, id: \.title) { $0 }
            } else if !cards.isEmpty {
                // As many even columns as there are cards, so two fill the width as three do.
                WeightedRow(weights: Array(repeating: 1, count: cards.count), spacing: 14) { ForEach(cards, id: \.title) { $0 } }
            }
            if !spend.recent.isEmpty {
                BreakdownCardA(title: "Recent sessions", compact: compact, rows: spend.recent.enumerated().map { i, r in
                    CostLine(id: "\(i)", title: r.role == "orchestrator" ? "Orchestrator" : store.project(r.projectId)?.name ?? r.projectId, dot: nil,
                             value: Money.usd(r.usd), meta: Self.sessionLine(r))
                })
            }
            footnote
        }
    }

    /// By project, by goal and by model, each a card (the drawing leaves out a group that has nothing in it).
    private var cards: [BreakdownCardA] {
        // The phone's drawing lists the projects that spent something, and has no By goal card (Board shows the goals).
        let projects = board.projects.sorted { $0.costUsd > $1.costUsd }.filter { !compact || $0.costUsd > 0 }
        var cards: [BreakdownCardA] = []
        if !projects.isEmpty {
            cards.append(BreakdownCardA(title: "By project", compact: compact, rows: projects.map { Self.projectLine($0, besideChart: !compact) }))
        }
        if !compact, !board.goals.isEmpty {
            cards.append(BreakdownCardA(title: "By goal", compact: compact, rows: board.goals.map { g in
                CostLine(id: g.id, title: g.title, dot: nil, value: Money.usd(g.costUsd), meta: g.budgetUsd.map { "of \(Money.usd($0)) budget" })
            }))
        }
        if !spend.byModel.isEmpty {
            cards.append(BreakdownCardA(title: "By model", compact: compact, rows: spend.byModel.map { m in
                CostLine(id: "\(m.model)-\(m.paidBy ?? "")", title: [ModelName.display(m.model), PaidBy.words(m.paidBy)].compactMap { $0 }.joined(separator: " "),
                         dot: nil, value: Money.usd(m.usd),
                         meta: compact ? nil : "\(m.sessions) \(m.sessions == 1 ? "session" : "sessions") · \(Tokens.short(m.inputTokens)) in, \(Tokens.short(m.outputTokens)) out")
            }))
        }
        return cards
    }

    /// This month by day (the API key's spend, as the cap counts it): every day of the month, a bar each.
    /// The days are this device's local days, grouped from the hub's hours; a hub that sends only UTC days gets those.
    private var days: some View {
        // The hub's month (its clock when it made the board), so the days can't disagree with This month.
        if let byHour = spend.byHour {
            let local = CostCharts.localDays(byHour, now: board.at, calendar: .current)
            return dayCard(local.bars, sub: compact ? "by day" : "API key, this month, by day", note: local.note)
        }
        let bars = CostCharts.days(spend.byDay ?? [], now: board.at)
        return dayCard(bars, sub: compact ? "by UTC day" : "API key, this month, by UTC day", note: nil)
    }

    private func dayCard(_ bars: [CostCharts.Bar], sub: String, note: String?) -> some View {
        ChartCardA(title: "Spend by day", sub: sub, compact: compact,
                   empty: CostCharts.total(bars) > 0 ? nil : "No API key spend this month yet.", note: note) {
            DaysChartA(bars: bars, compact: compact)
        }
    }

    /// The projects' shares, biggest first (the By project card below has each one's sessions and cap).
    private var projectsChart: some View {
        let bars = CostCharts.projects(board.projects)
        return ChartCardA(title: "Spend by project", sub: "all time", compact: compact, empty: bars.isEmpty ? "No project has spent anything yet." : nil) {
            ProjectsChartA(bars: bars)
        }
    }

    /// The month's spend against the cap: the figure, the meter (grey, amber from 80%, red at the cap), what is left.
    private var month: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            SectionHeadA(title: "This month", sub: meter.usedText)
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(Money.usd(spend.monthUsd)).textRole(.figureLarge).foregroundStyle(LookA.white)
                Text(" of \(Money.usd(spend.monthCapUsd))").textRole(.figure).foregroundStyle(LookA.secondary)
            }
            CapMeterA(meter: meter)
            HStack {
                Text(meter.leftText).foregroundStyle(meter.over ? AnyShapeStyle(LookA.failed) : AnyShapeStyle(LookA.secondary))
                Spacer()
                Text(compact ? (spend.billing?.plan == "ready" ? "Plan pays first" : "API key") : "Cap enforced by runner")
            }
            .textRole(.figureCallout).foregroundStyle(LookA.secondary)
        }
        .padding(.horizontal, compact ? 14 : 18).padding(.vertical, compact ? 13 : 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard()
        .accessibilityElement(children: .combine)
    }

    /// Which credential pays, with all time at the foot on the Mac (the phone has it in the bar).
    private var whoPays: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            HStack {
                Text("Who pays").textRole(.callout, weight: .medium).foregroundStyle(LookA.label)
                Spacer(minLength: 8)
                if pays.limited { PillA(text: "API key", tone: .waiting) }
            }
            if pays.limited { Text(pays.title).textRole(compact ? .callout : .body, weight: .medium).foregroundStyle(LookA.ink) }
            Text(pays.detail).textRole(compact ? .callout : .body).lineSpacing(2).foregroundStyle(LookA.ink)
                .fixedSize(horizontal: false, vertical: true)
            if !compact {
                Spacer(minLength: 0)
                Rectangle().fill(PageA.rowRule).frame(height: 1)
                HStack {
                    Text("All time").textRole(.callout).foregroundStyle(LookA.secondary)
                    Spacer()
                    Text(Money.usd(spend.totalUsd)).textRole(.figureCallout, weight: .medium).foregroundStyle(LookA.ink)
                }
            }
        }
        .padding(.horizontal, compact ? 14 : 18).padding(.vertical, compact ? 13 : 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard()
        .accessibilityElement(children: .combine)
    }

    private var footnote: some View {
        HStack(alignment: .center, spacing: 8) {
            if !compact { Image(systemName: AppSymbol.info).font(LookA.icon(12)).foregroundStyle(LookA.muted).accessibilityHidden(true) }
            Text("Estimates from the Agent SDK, not your bill. The runner enforces the cap on the API key's spend.")
                .textRole(compact ? .caption : .callout).foregroundStyle(LookA.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, compact ? 13 : 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageCard(fill: PageA.noteFill, border: LookA.cardBorder, radius: LookA.buttonRadius)
        .accessibilityElement(children: .combine)
    }

    /// "Sonnet 5.5 · check · 4 min · 2 min ago".
    /// A By project row. Beside the Spend by project chart (the Mac), which has its dollars, the row gives its sessions
    /// and its cap instead. The phone has no such chart, and a hub too old to count sessions has nothing else to give: the
    /// row keeps the dollars.
    static func projectLine(_ p: ProjectRow, besideChart: Bool) -> CostLine {
        let cap = p.budgetUsd.map { "cap \(Money.usd($0))" }
        guard besideChart, let n = p.sessions else {
            return CostLine(id: p.id, title: p.name, dot: StatusTable.mark(p.state), value: Money.usd(p.costUsd), meta: p.budgetUsd.map { "of \(Money.usd($0)) cap" })
        }
        return CostLine(id: p.id, title: p.name, dot: StatusTable.mark(p.state), value: "\(n) \(n == 1 ? "session" : "sessions")", meta: cap)
    }

    static func sessionLine(_ r: Board.SessionUse) -> String {
        var parts = [ModelName.display(r.model)]
        if r.role == "verifier" { parts.append("check") }
        if let paid = PaidBy.words(r.paidBy) { parts.append(paid) }
        if let start = r.startedAt, r.at.timeIntervalSince(start) >= 1 { parts.append(DisplayFormat.duration(seconds: Int(r.at.timeIntervalSince(start)))) }
        parts.append(AgoA.text(r.at))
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
    /// A status mark (symbol in its colour) before the title.
    let dot: StatusMark?
    let value: String
    /// A line under the title (a cap, the sessions and tokens).
    let meta: String?
}

/// The drawing's breakdown card: a tinted head, then rows of a name (with its state dot) and a mono amount on hairlines.
struct BreakdownCardA: View {
    let title: String
    var compact = false
    let rows: [CostLine]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).textRole(.callout, weight: .medium).foregroundStyle(LookA.label)
                .padding(.horizontal, compact ? 12 : 14).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(PageA.headFill)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                Rectangle().fill(index == 0 ? AnyShapeStyle(LookA.cardBorder) : AnyShapeStyle(PageA.rowRule)).frame(height: 1)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 10) {
                        HStack(spacing: 7) {
                            if let dot = row.dot { StatusGlyphA(mark: dot, size: 10) }
                            Text(row.title).textRole(compact ? .callout : .body).foregroundStyle(LookA.row)
                        }
                        Spacer(minLength: 10)
                        Text(row.value).textRole(.figureCallout).foregroundStyle(LookA.ink)
                    }
                    if let meta = row.meta { Text(meta).textRole(.caption).foregroundStyle(LookA.muted) }
                }
                .padding(.horizontal, compact ? 12 : 14).padding(.vertical, compact ? 8 : 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
            Spacer(minLength: 0)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .pageCard(border: LookA.cardBorder)
    }
}
