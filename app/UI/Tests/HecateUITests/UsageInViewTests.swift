import Foundation
import Testing
@testable import HecateUI

// Usage stays in view, as Claude Code keeps it: known or not, with the Mac's sidebar shown or folded, and moving when a
// cost lands (the hub pokes the stream on POST /v1/costs, test/notify.test.ts; the app reads the board again).

@Suite struct UsageInViewTests {
    private func spend(usd: Double, tokens: Int = 0) throws -> Board.Spend {
        try fxDecode(Board.Spend.self, #"{"monthUsd":\#(usd),"monthCapUsd":25,"totalUsd":\#(usd),"planMonthUsd":0,"byModel":[],"recent":[],"plan":null,"planMonth":{"tokens":\#(tokens),"sessions":0}}"#)
    }

    @Test func theGaugeSaysUsageUnknownRatherThanVanishing() throws {
        #expect(UsageFooter.figure(nil) == "Usage unknown", "no board yet")
        #expect(try UsageFooter.figure(spend(usd: 0)) == "Usage unknown", "nothing measured this month")
        #expect(try UsageFooter.figure(fxDecode(Board.Spend.self, #"{"monthUsd":0,"monthCapUsd":25,"totalUsd":0}"#)) == "Usage unknown", "an older hub")
        #expect(try UsageFooter.figure(spend(usd: 4.12)) == "$4.12 of $25.00")
    }

    @Test func aCostThatLandsReachesTheGauge() throws {
        // The board the app reads after the hub's poke goes in (it isn't the "nothing shown changed" case).
        let before = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
        var after = before
        after.spend = try spend(usd: 4.37)
        #expect(!after.sameShown(as: before))
        #expect(UsageFooter.figure(after.spend) == "$4.37 of $25.00")
    }

    @Test func theMacKeepsTheGaugeInViewWithTheSidebarShownOrFolded() throws {
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let read = { (name: String) in try String(contentsOf: here.appending(path: "Sources/HecateUI/\(name)"), encoding: .utf8) }
        let shell = try read("MacShell.swift"), sidebar = try read("SidebarA.swift")
        // The sidebar's foot draws it whether or not usage is known.
        #expect(sidebar.contains("UsageGaugeA(spend: store.board?.spend)"))
        #expect(!sidebar.contains("if let usage"), "no condition hides the foot's gauge")
        // Folded, the toolbar carries it.
        #expect(shell.contains("if sidebarFolded {") && shell.contains("ToolbarItem(placement: .navigation) { UsageGaugeA(spend: store.board?.spend)"))
    }
}
