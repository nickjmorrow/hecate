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

// MARK: The By project list

/// A project row with the hub's session count (or none, as an older hub sends) and a cap.
private func projectRow(sessions: Int?, cap: Double?) throws -> ProjectRow {
    let n = sessions.map { #","sessions":\#($0)"# } ?? ""
    let budget = cap.map { "\($0)" } ?? "null"
    return try fxDecode(ProjectRow.self, #"{"id":"p1","name":"Kiln","state":"done","needsYou":false,"openItems":0,"costUsd":4.5,"monthCostUsd":1,"budgetUsd":\#(budget)\#(n)}"#)
}

@Test func besideTheProjectChartTheListGivesSessionsAndTheCapNotTheChartsDollars() throws {
    let line = CostsContent.projectLine(try projectRow(sessions: 12, cap: 20), besideChart: true)
    #expect(line.value == "12 sessions")
    #expect(line.meta == "cap $20.00")
    #expect(!line.value.contains("$"), "the dollars are the chart's")
    #expect(CostsContent.projectLine(try projectRow(sessions: 1, cap: nil), besideChart: true).value == "1 session")
    #expect(CostsContent.projectLine(try projectRow(sessions: 0, cap: nil), besideChart: true).meta == nil)
}

@Test func withoutTheChartOrFromAnOlderHubTheListKeepsTheDollars() throws {
    // The phone has no Spend by project chart: the list is the only place its dollars show.
    let phone = CostsContent.projectLine(try projectRow(sessions: 12, cap: 20), besideChart: false)
    #expect(phone.value == "$4.50" && phone.meta == "of $20.00 cap")
    // A hub too old to count sessions.
    let old = CostsContent.projectLine(try projectRow(sessions: nil, cap: nil), besideChart: true)
    #expect(old.value == "$4.50" && old.meta == nil)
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

#if os(macOS)
    /// With the hours, the day chart groups them into this device's local days and drops "UTC" from its subtitle; the
    /// UTC days are the fallback for a hub that sends no hours.
    @Test func theDayChartUsesLocalDaysFromTheHoursAndFallsBackToTheUTCDays() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI/CostsView.swift")
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(text.contains("if let byHour = spend.byHour"))
        #expect(text.contains("CostCharts.localDays(byHour, now: board.at, calendar: .current)"))
        #expect(text.contains(#"compact ? "by day" : "API key, this month, by day""#))
        #expect(text.contains(#"compact ? "by UTC day" : "API key, this month, by UTC day""#))
        #expect(text.contains("spend.byHour != nil || spend.byDay != nil"))
    }
#endif

// MARK: Local days

private func zone(_ id: String) -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: id)!
    return c
}

private func utcTime(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }

private func hours(_ list: [(String, Double)]) -> [Board.HourSpend] { list.map { Board.HourSpend(hour: $0.0, usd: $0.1) } }

/// West of UTC (made-up data in America/Denver, UTC-7 in December): a 02:00Z cost is the evening before, locally; the
/// UTC month's first hours (the evening of Nov 30) fold into day 1, and the footnote says so.
@Test func westOfUTCAnEarlyUTCHourLandsOnThePreviousLocalDayAndTheMonthsFirstEveningFoldsIntoDayOne() throws {
    let s = try spend(month: 4, cap: 25)
    let byHour = hours([("2026-12-01T02:00:00Z", 0.5), // Nov 30, 7 PM: before the local month, into day 1
                        ("2026-12-01T07:00:00Z", 2), // Dec 1, midnight
                        ("2026-12-14T02:00:00Z", 1.25), // Dec 13, 7 PM: the UTC 14th, the local 13th
                        ("2026-12-31T23:00:00Z", 0.25)]) // Dec 31, 4 PM
    let local = CostCharts.localDays(byHour, now: december, calendar: zone("America/Denver"))
    #expect(local.bars.count == 31)
    #expect(local.bars.first?.id == "2026-12-01" && local.bars.last?.id == "2026-12-31" && local.bars.last?.label == "31")
    #expect(local.bars[0].usd == 2.5)
    #expect(local.bars[12].usd == 1.25 && local.bars[13].usd == 0)
    #expect(local.bars[30].usd == 0.25)
    #expect(CostCharts.total(local.bars) == s.monthUsd)
    #expect(local.note == "Dec 1 includes $0.50 spent on Nov 30 from 5:00 PM, when the cap's month began (midnight UTC).")

    // No spend in those first hours: no day holds anything from outside it, so no footnote.
    let plain = CostCharts.localDays(Array(byHour.dropFirst()), now: december, calendar: zone("America/Denver"))
    #expect(plain.note == nil)
    #expect(CostCharts.total(plain.bars) == 3.5)
}

/// East of UTC (Asia/Tokyo, UTC+9): day 1 starts at 9 AM, when the UTC month does; a late UTC hour is the next local
/// day; the UTC month's last hours (the morning of Jan 1) fold into day 31.
@Test func eastOfUTCDayOneStartsLateAndTheNextMonthsMorningFoldsIntoTheLastDay() {
    let byHour = hours([("2026-12-01T00:00:00Z", 1), // Dec 1, 9 AM
                        ("2026-12-13T16:00:00Z", 0.75), // Dec 14, 1 AM: the UTC 13th, the local 14th
                        ("2026-12-31T14:00:00Z", 0.25), // Dec 31, 11 PM
                        ("2026-12-31T15:00:00Z", 0.5)]) // Jan 1, midnight: after the local month, into day 31
    let lastHour = utcTime("2026-12-31T15:30:00Z")
    let local = CostCharts.localDays(byHour, now: lastHour, calendar: zone("Asia/Tokyo"))
    #expect(local.bars.count == 31)
    #expect(local.bars[0].usd == 1)
    #expect(local.bars[12].usd == 0 && local.bars[13].usd == 0.75)
    #expect(local.bars[30].usd == 0.75)
    #expect(CostCharts.total(local.bars) == 2.5)
    #expect(local.note == "Dec 1 counts from 9:00 AM, when the cap's month began (midnight UTC). "
        + "Dec 31 includes $0.50 spent on Jan 1 before 9:00 AM, when the cap's month ended (midnight UTC).")
}

/// A day the clocks change: in America/Denver, 1 Nov 2026 has 25 hours (1 AM twice), and its last hour is 06:00Z on the
/// 2nd, not 05:00Z; the evening before the UTC month (Oct 31 from 6 PM, still daylight time) folds into day 1.
@Test func aDayTheClocksGoBackHasItsTwentyFifthHour() {
    let byHour = hours([("2026-11-01T05:00:00Z", 0.5), // Oct 31, 11 PM MDT: into day 1
                        ("2026-11-01T07:00:00Z", 1), // Nov 1, 1 AM MDT
                        ("2026-11-01T08:00:00Z", 1), // Nov 1, 1 AM MST, the hour again
                        ("2026-11-02T06:00:00Z", 0.25), // Nov 1, 11 PM MST (midnight on the 2nd, were it still MDT)
                        ("2026-11-02T07:00:00Z", 2)]) // Nov 2, midnight MST
    let local = CostCharts.localDays(byHour, now: utcTime("2026-11-20T12:00:00Z"), calendar: zone("America/Denver"))
    #expect(local.bars.count == 30)
    #expect(local.bars[0].usd == 2.75 && local.bars[1].usd == 2)
    #expect(CostCharts.total(local.bars) == 4.75)
    #expect(local.note == "Nov 1 includes $0.50 spent on Oct 31 from 6:00 PM, when the cap's month began (midnight UTC).")
}

/// The bars add up to the month's spend; hours of other UTC months are left out; in UTC the local days are the hub's.
@Test func theLocalDaysAddUpToTheMonthLeaveOtherMonthsOutAndMatchTheUTCDaysInUTC() throws {
    let s = try spend(month: 6.75, cap: 25, byDay: #"[{"day":"2026-12-01","usd":1.5},{"day":"2026-12-03","usd":2},{"day":"2026-12-14","usd":3.25}]"#)
    let byHour = hours([("2026-11-30T23:00:00Z", 9), // last UTC month: out
                        ("2026-12-01T00:00:00Z", 1), ("2026-12-01T23:00:00Z", 0.5),
                        ("2026-12-03T12:00:00Z", 2), ("2026-12-14T11:00:00Z", 3.25),
                        ("2027-01-01T00:00:00Z", 4)]) // next UTC month: out
    let inUTC = CostCharts.localDays(byHour, now: december, calendar: zone("UTC"))
    #expect(inUTC.bars == CostCharts.days(s.byDay ?? [], now: december))
    #expect(inUTC.note == nil)
    #expect(CostCharts.total(inUTC.bars) == s.monthUsd)
    for id in ["America/Denver", "America/Los_Angeles", "Asia/Tokyo", "Asia/Kolkata", "Pacific/Auckland"] {
        let local = CostCharts.localDays(byHour, now: december, calendar: zone(id))
        #expect(local.bars.count == 31, "\(id)")
        #expect(abs(CostCharts.total(local.bars) - s.monthUsd) < 1e-9, "\(id)")
    }
}

/// A hub that sends no hours is told apart from a month with none, and its days are still read.
@Test func aHubThatSendsNoHoursFallsBackToItsDays() throws {
    let old = try spend(month: 2, cap: 25, byDay: #"[{"day":"2026-12-03","usd":2}]"#)
    #expect(old.byHour == nil)
    #expect(CostCharts.total(CostCharts.days(old.byDay ?? [], now: december)) == 2)
    let new = try fxDecode(Board.Spend.self, #"{"monthUsd":0,"monthCapUsd":25,"totalUsd":0,"byDay":[],"byHour":[]}"#)
    #expect(new.byHour == [])
    let empty = CostCharts.localDays(new.byHour ?? [], now: december, calendar: zone("America/Denver"))
    #expect(empty.bars.count == 31 && CostCharts.total(empty.bars) == 0 && empty.note == nil)
}

/// A board made on the last day of a month draws that month's days, whatever the app's clock says.
@Test func theDaysFollowTheMonthTheyAreGivenNotTheAppsClock() throws {
    let s = try spend(month: 2, cap: 25, byDay: #"[{"day":"2027-01-31","usd":2}]"#)
    let jan31 = Date(timeIntervalSince1970: 1_801_436_400) // 31 Jan 2027, 23:00 UTC
    let bars = CostCharts.days(s.byDay ?? [], now: jan31)
    #expect(bars.count == 31 && bars.last?.usd == 2)
}
