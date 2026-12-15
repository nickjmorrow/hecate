import Charts
import SharedUI
import SwiftUI

/// The Costs page's charts and its cap meter (polish batch F): the figures they draw, worked out here so a test can
/// hold them to the totals the page shows.
enum CostCharts {
    /// A bar: a project (or "Other"), or a day of the month.
    struct Bar: Identifiable, Equatable {
        let id: String
        let label: String
        let usd: Double
    }

    /// The most projects charted; the rest are one "Other" bar, so the bars still add up to the projects' total.
    static let mostProjects = 8
    /// The "Other" bar's id: a project's id is lowercase letters, digits and dashes, so none can be this.
    static let otherID = "~other"

    /// The projects that spent something, biggest first, as the By project card lists them; past `most`, one "Other".
    static func projects(_ projects: [ProjectRow], most: Int = mostProjects) -> [Bar] {
        let spent = projects.filter { $0.costUsd > 0 }.sorted { $0.costUsd > $1.costUsd }
        var bars = spent.prefix(most).map { Bar(id: $0.id, label: $0.name, usd: $0.costUsd) }
        let rest = spent.dropFirst(most)
        if !rest.isEmpty {
            bars.append(Bar(id: otherID, label: "Other (\(rest.count))", usd: rest.reduce(0) { $0 + $1.costUsd }))
        }
        return bars
    }

    /// Every day of the month `now` falls in (UTC, as the hub counts it), the days with no spend at zero, so the month's
    /// shape shows. The hub's days outside that month are left out.
    static func days(_ byDay: [Board.DaySpend], now: Date) -> [Bar] {
        let cal = utc
        guard let month = cal.dateInterval(of: .month, for: now),
              let count = cal.range(of: .day, in: .month, for: now)?.count else { return [] }
        let prefix = dayKey(month.start).prefix(8) // "2026-12-"
        var spent: [String: Double] = [:]
        for d in byDay where d.day.hasPrefix(prefix) { spent[d.day, default: 0] += d.usd }
        return (1...count).map { n in
            let key = "\(prefix)\(n < 10 ? "0" : "")\(n)"
            return Bar(id: key, label: "\(n)", usd: spent[key] ?? 0)
        }
    }

    static func total(_ bars: [Bar]) -> Double { bars.reduce(0) { $0 + $1.usd } }

    /// The days the axis names: 1, 8, 15, 22 and 29.
    static func namesDay(_ label: String) -> Bool { Int(label).map { $0 % 7 == 1 } ?? false }

    /// "Dec 3": what VoiceOver reads for a day's bar.
    static func spokenDay(_ key: String) -> String {
        guard let date = dayParser.date(from: key) else { return key }
        return date.formatted(Date.FormatStyle(timeZone: utc.timeZone).month(.abbreviated).day())
    }

    private static let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private static let dayParser: DateFormatter = {
        let f = DateFormatter()
        f.calendar = utc
        f.timeZone = utc.timeZone
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static func dayKey(_ date: Date) -> String { dayParser.string(from: date) }
}

/// The month's spend against the cap, as the meter shows it.
struct CapMeter: Equatable {
    let spent: Double
    let cap: Double

    enum Level { case normal, near, reached }

    /// How much of the cap is used, unclamped (1.04 when $1 over a $25 cap). A cap of $0 allows nothing (the hub's
    /// budget is the cap less what was spent), so any spend against it is a whole cap and more; none is 0.
    var share: Double {
        guard cap > 0 else { return spent > 0 ? .infinity : 0 }
        return max(spent / cap, 0)
    }

    /// The meter's fill: the share held to 0…1.
    var fraction: Double { min(max(share, 0), 1) }
    var over: Bool { spent > max(cap, 0) }
    /// Grey, amber from 80%, red at the cap.
    var level: Level { fraction >= 1 ? .reached : fraction >= 0.8 ? .near : .normal }
    /// "41.2% used"; past the cap the true share ("104.0% used"); spend against a $0 cap "Over the $0.00 cap".
    var usedText: String { share.isFinite ? String(format: "%.1f%% used", share * 100) : "Over the \(Money.usd(0)) cap" }
    /// "$14.70 left", or past the cap "$1.00 over the cap".
    var leftText: String { over ? "\(Money.usd(spent - max(cap, 0))) over the cap" : "\(Money.usd(max(cap - spent, 0))) left" }
}

/// The cap as a meter: SwiftUI's `Gauge` (so it is one, to VoiceOver too) drawn in look A: a 5 pt capsule on the field's
/// track, grey, amber from 80%, red at the cap.
struct CapMeterA: View {
    let meter: CapMeter

    private var fill: AnyShapeStyle {
        switch meter.level {
        case .reached: AnyShapeStyle(LookA.failed)
        case .near: AnyShapeStyle(LookA.waiting)
        case .normal: AnyShapeStyle(LookA.secondary)
        }
    }

    var body: some View {
        Gauge(value: meter.fraction, in: 0...1) { Text("Monthly cap used") }
            .gaugeStyle(CapGaugeStyleA(fill: fill))
            .accessibilityElement()
            .accessibilityLabel("Monthly cap used")
            .accessibilityValue(meter.over ? "\(meter.usedText), \(meter.leftText)" : meter.usedText)
    }
}

private struct CapGaugeStyleA: GaugeStyle {
    let fill: AnyShapeStyle

    func makeBody(configuration: Configuration) -> some View {
        Capsule().fill(PageA.track).frame(height: 5)
            .overlay(alignment: .leading) {
                GeometryReader { g in Capsule().fill(fill).frame(width: g.size.width * configuration.value) }
            }
    }
}

/// A chart card: a head like the breakdown cards', the chart, or a quiet line when there is nothing to chart.
struct ChartCardA<Chart: View>: View {
    let title: String
    var sub: String?
    var compact = false
    let empty: String?
    @ViewBuilder var chart: Chart

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 10) {
            SectionHeadA(title: title, sub: sub)
            if let empty {
                Text(empty).textRole(.callout).foregroundStyle(LookA.muted)
                    .frame(maxWidth: .infinity, minHeight: compact ? 60 : 90, alignment: .center)
            } else {
                chart
            }
        }
        .padding(.horizontal, compact ? 14 : 18).padding(.vertical, compact ? 13 : 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard()
    }
}

/// This month by day: a bar per day in the accent, a quiet dollar scale, the days on the axis a week apart.
struct DaysChartA: View {
    let bars: [CostCharts.Bar]
    var compact = false

    var body: some View {
        Chart(bars) { bar in
            BarMark(x: .value("Day", bar.label), y: .value("Spend", bar.usd), width: .ratio(0.7))
                .foregroundStyle(ThemeColor.accent)
                .accessibilityLabel(CostCharts.spokenDay(bar.id))
                .accessibilityValue(Money.usd(bar.usd))
                .accessibilityHidden(bar.usd == 0)
        }
        .chartXAxis {
            // Every day has a slot; only a week's first ones are named, and always those.
            AxisMarks(values: bars.map(\.label).filter(CostCharts.namesDay)) { value in
                AxisValueLabel {
                    let day = value.as(String.self) ?? ""
                    Text(CostCharts.namesDay(day) ? day : "").textRole(.figureSmall).foregroundStyle(LookA.muted)
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                AxisGridLine().foregroundStyle(PageA.rowRule)
                AxisValueLabel {
                    if let usd = value.as(Double.self) { Text(Money.usd(usd)).textRole(.figureSmall).foregroundStyle(LookA.muted) }
                }
            }
        }
        .frame(height: compact ? 110 : 150)
    }
}

/// By project: a horizontal bar each, biggest first, the name on the left and the amount at the bar's end.
struct ProjectsChartA: View {
    let bars: [CostCharts.Bar]

    var body: some View {
        Chart(bars) { bar in
            // By id, so two projects of one name stay two bars; the axis shows the name.
            BarMark(x: .value("Spend", bar.usd), y: .value("Project", bar.id), height: .ratio(0.6))
                .foregroundStyle(ThemeColor.accent)
                .annotation(position: .trailing, spacing: 6) {
                    Text(Money.usd(bar.usd)).textRole(.figureSmall).foregroundStyle(LookA.ink)
                }
                .accessibilityLabel(bar.label)
                .accessibilityValue(Money.usd(bar.usd))
        }
        .chartXAxis(.hidden)
        // Room past the longest bar for its amount.
        .chartXScale(domain: 0...max(bars.map(\.usd).max() ?? 0, 0.01) * 1.3)
        .chartYAxis {
            AxisMarks { value in
                AxisValueLabel {
                    if let id = value.as(String.self) {
                        Text(bars.first { $0.id == id }?.label ?? id).textRole(.callout).foregroundStyle(LookA.row).lineLimit(1)
                    }
                }
            }
        }
        .frame(height: CGFloat(max(bars.count, 1)) * 32 + 6)
    }
}
