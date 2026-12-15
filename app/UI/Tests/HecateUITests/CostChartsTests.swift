import Foundation
import Testing
@testable import HecateUI

// The Costs page's charts and cap meter (polish batch F): the bars add up to the totals the page shows, the days cover
// the month, and the meter holds its fill to 0…1 while saying when the cap is passed. Made-up projects only.

private func spend(month: Double, cap: Double, byDay: String? = nil) throws -> Board.Spend {
    let days = byDay.map { #","byDay":\#($0)"# } ?? ""
    return try fxDecode(Board.Spend.self, #"{"monthUsd":\#(month),"monthCapUsd":\#(cap),"totalUsd":40,"byModel":[],"recent":[]\#(days)}"#)
}

/// 14 Dec 2026, noon UTC.
private let december = Date(timeIntervalSince1970: 1_797_249_600)

// MARK: By project

@Test func theProjectBarsAddUpToTheProjectsTotalBiggestFirstWithoutTheIdleOnes() throws {
    let board = try fxBoard([fxProject("p1", "Kiln", "working", cost: 1.25), fxProject("p2", "Atlas", "done", cost: 4.5),
                             fxProject("p3", "Quiet", "idle", cost: 0), fxProject("p4", "Moss", "done", cost: 0.3)])
    let bars = CostCharts.projects(board.projects)
    #expect(bars.map(\.label) == ["Atlas", "Kiln", "Moss"])
    #expect(abs(CostCharts.total(bars) - board.projects.reduce(0) { $0 + $1.costUsd }) < 1e-9)
}

@Test func pastEightProjectsTheRestAreOneOtherBarAndTheTotalHolds() throws {
    let rows = (1...11).map { fxProject("p\($0)", "Project \($0)", "done", cost: Double($0)) }
    let board = try fxBoard(rows)
    let bars = CostCharts.projects(board.projects)
    #expect(bars.count == 9)
    #expect(bars.last?.label == "Other (3)")
    #expect(bars.last?.usd == 6.0) // the three smallest: 1 + 2 + 3
    #expect(CostCharts.total(bars) == (1...11).reduce(0.0) { $0 + Double($1) })
}

@Test func aProjectCalledOtherIsNotTakenForTheOtherBar() throws {
    // Ten projects, the smallest two folded into "Other"; one of the charted ones has the id "other".
    var rows = (1...9).map { fxProject("p\($0)", "Project \($0)", "done", cost: Double($0)) }
    rows.append(fxProject("other", "Other things", "done", cost: 20))
    let bars = CostCharts.projects(try fxBoard(rows).projects)
    #expect(bars.count == 9)
    #expect(Set(bars.map(\.id)).count == bars.count, "every bar's id is its own")
    #expect(bars.first?.id == "other" && bars.first?.label == "Other things")
    #expect(bars.last?.id == CostCharts.otherID && bars.last?.label == "Other (2)")
    // The hub's project ids match ^[a-z0-9][a-z0-9-]*$; the Other bar's id never can.
    #expect(CostCharts.otherID.range(of: "^[a-z0-9][a-z0-9-]*$", options: .regularExpression) == nil)
}

@Test func twoProjectsOfOneNameAreTwoBars() throws {
    let board = try fxBoard([fxProject("a", "Site", "done", cost: 1), fxProject("b", "Site", "done", cost: 2)])
    let bars = CostCharts.projects(board.projects)
    #expect(Set(bars.map(\.id)) == ["a", "b"])
}

// MARK: By day

@Test func theDaysCoverTheWholeMonthAndAddUpToTheMonthsSpend() throws {
    let s = try spend(month: 6.75, cap: 25, byDay: #"[{"day":"2026-12-01","usd":1.5},{"day":"2026-12-03","usd":2},{"day":"2026-12-14","usd":3.25}]"#)
    let bars = CostCharts.days(s.byDay ?? [], now: december)
    #expect(bars.count == 31)
    #expect(bars.first?.label == "1" && bars.last?.label == "31")
    #expect(bars[0].usd == 1.5 && bars[1].usd == 0 && bars[2].usd == 2 && bars[13].usd == 3.25)
    #expect(abs(CostCharts.total(bars) - s.monthUsd) < 1e-9)
}

@Test func aDayOutsideTheMonthIsLeftOutAndAShortMonthIsShort() throws {
    let s = try spend(month: 1, cap: 25, byDay: #"[{"day":"2026-11-30","usd":9},{"day":"2027-02-28","usd":1}]"#)
    #expect(CostCharts.total(CostCharts.days(s.byDay ?? [], now: december)) == 0)
    let february = Date(timeIntervalSince1970: 1_803_384_000) // 23 Feb 2027, noon UTC
    let feb = CostCharts.days(s.byDay ?? [], now: february)
    #expect(feb.count == 28)
    #expect(CostCharts.total(feb) == 1)
}

@Test func aHubThatSendsNoDaysIsToldApartFromAMonthWithNoSpend() throws {
    #expect(try spend(month: 0, cap: 25).byDay == nil)
    #expect(try spend(month: 0, cap: 25, byDay: "[]").byDay == [])
}

@Test func aDaysBarIsReadAsItsDateAndTheAxisNamesAWeeksFirstDays() {
    #expect(CostCharts.spokenDay("2026-12-03") == "Dec 3")
    #expect((1...31).map(String.init).filter(CostCharts.namesDay) == ["1", "8", "15", "22", "29"])
}

// MARK: The cap meter

@Test func theMetersFillHoldsToZeroToOneAndSaysWhenTheCapIsPassed() {
    let under = CapMeter(spent: 10, cap: 25)
    #expect(under.fraction == 0.4 && !under.over && under.level == .normal)
    #expect(under.usedText == "40.0% used" && under.leftText == "$15.00 left")

    let near = CapMeter(spent: 20, cap: 25)
    #expect(near.level == .near)

    let at = CapMeter(spent: 25, cap: 25)
    #expect(at.fraction == 1 && !at.over && at.level == .reached && at.leftText == "$0.00 left")

    let over = CapMeter(spent: 26, cap: 25)
    #expect(over.fraction == 1)
    #expect(over.over && over.level == .reached)
    #expect(over.usedText == "104.0% used")
    #expect(over.leftText == "$1.00 over the cap")

    #expect(CapMeter(spent: -1, cap: 25).fraction == 0)
}

/// The hub reads a $0 cap as nothing allowed (the budget is the cap less what was spent), so spend against it is red.
@Test func spendAgainstAZeroCapReadsAsOverIt() {
    let spent = CapMeter(spent: 3, cap: 0)
    #expect(spent.fraction == 1 && spent.over && spent.level == .reached)
    #expect(spent.usedText == "Over the $0.00 cap")
    #expect(spent.leftText == "$3.00 over the cap")
    #expect(CapMeter(spent: 3, cap: -5).level == .reached)

    let idle = CapMeter(spent: 0, cap: 0)
    #expect(idle.fraction == 0 && !idle.over && idle.level == .normal)
    #expect(idle.usedText == "0.0% used" && idle.leftText == "$0.00 left")
}

#if os(macOS)
    /// The breakdown cards take as many even columns as there are, so two fill the width (no empty third).
    @Test func theBreakdownCardsFillTheWidthWhateverTheirNumber() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI/CostsView.swift")
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(text.contains("WeightedRow(weights: Array(repeating: 1, count: cards.count)"))
        #expect(!text.contains("WeightedRow(weights: [1, 1, 1]"))
    }

    /// The day chart's month is the hub's (the board's time), not the app's clock, and it says its days are UTC.
    @Test func theDayChartTakesTheHubsMonthAndSaysItsDaysAreUTC() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI/CostsView.swift")
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(text.contains("CostCharts.days(spend.byDay ?? [], now: board.at)"))
        #expect(!text.contains("Date.now") && !text.contains("= .now"))
        #expect(text.contains("by UTC day"))
    }
#endif

/// A board made on the last day of a month draws that month's days, whatever the app's clock says.
@Test func theDaysFollowTheMonthTheyAreGivenNotTheAppsClock() throws {
    let s = try spend(month: 2, cap: 25, byDay: #"[{"day":"2027-01-31","usd":2}]"#)
    let jan31 = Date(timeIntervalSince1970: 1_801_436_400) // 31 Jan 2027, 23:00 UTC
    let bars = CostCharts.days(s.byDay ?? [], now: jan31)
    #expect(bars.count == 31 && bars.last?.usd == 2)
}
