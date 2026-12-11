// Progress plans as the apps read them: done/total only when a plan exists, the words of the hover list and tap view,
// and an older hub (no plan fields) decoding as no plan. The pictures are in RenderPlansTests and RenderPlansIOSTests.
import Foundation
import Testing
@testable import HecateUI

@Test func planWordsAreItsDoneAndTotal() {
    let plan = PlanProgress(steps: [.init(name: "Fix the login page", done: true), .init(name: "Add dark mode", done: false), .init(name: "Ship it", done: false)])
    #expect(plan.short == "1/3")
    #expect(plan.long == "1 of 3")
    #expect(plan.spoken == "1 of 3 steps done")
    #expect(!plan.finished)
    #expect(PlanProgress(steps: [.init(name: "One", done: true)]).finished)
    #expect(PlanProgress(steps: [.init(name: "One", done: true)]).spoken == "1 of 1 step done")
}

@Test func aRePlanSaysWhenItChanged() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let first = PlanProgress(steps: [.init(name: "A", done: false)], at: now)
    #expect(first.changedLine(now: now) == nil, "a first plan never says it changed")
    let replanned = PlanProgress(version: 2, steps: [.init(name: "A", done: true)], at: now, changedAt: now.addingTimeInterval(-600))
    let line = try #require(replanned.changedLine(now: now))
    #expect(line.hasPrefix("Plan changed "))
    let older = PlanProgress(version: 3, steps: [.init(name: "A", done: true)], at: now, changedAt: now.addingTimeInterval(-3 * 86400))
    #expect(try #require(older.changedLine(now: now)).contains(","), "another day names the day")
}

@Test func theBoardCarriesEachRowsPlanAndNoneWhereThereIsNone() throws {
    let board = try fxPlansBoard()
    #expect(board.orchestrator?.plan?.short == "3/8")
    let kiln = try #require(board.projects.first { $0.id == "kiln" })
    #expect(kiln.plan?.short == "1/4")
    #expect(kiln.plan?.version == 2 && kiln.plan?.changedAt != nil)
    // The re-plan dropped a step it hadn't done: the row's quiet mark, and the words say so.
    #expect(kiln.plan?.dropped == ["Re-glaze the old mugs"] && kiln.plan?.droppedWork == true)
    #expect(kiln.plan?.spoken == "1 of 4 steps done; plan changed, 1 unfinished step dropped")
    // A hub that sends no `dropped` (or a first plan) has dropped nothing.
    #expect(board.orchestrator?.plan?.dropped == [] && board.orchestrator?.plan?.droppedWork == false)
    #expect(kiln.strain?.hasPrefix("Started afresh 3 times") == true)
    #expect(kiln.agents?.first { $0.chatId == "w1" }?.plan?.short == "1/2")
    #expect(kiln.agents?.first { $0.chatId == "w2" }?.plan == nil, "a worker that set no plan shows no number")
    #expect(board.projects.first { $0.id == "orchard" }?.plan?.finished == true)
    #expect(board.projects.first { $0.id == "demo" }?.plan == nil)
}

@Test func anOlderHubWithoutPlansDecodesAsNoPlan() throws {
    let board = try fxDecode(Board.self, """
    {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":null},"orchestrator":{"running":true},
     "spend":{"monthUsd":0,"monthCapUsd":25,"totalUsd":0,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
     "projects":[{"id":"p","name":"P","state":"idle","needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0}],"goals":[]}
    """)
    #expect(board.orchestrator?.plan == nil && board.orchestrator?.strain == nil)
    #expect(board.projects[0].plan == nil && board.projects[0].strain == nil)
}
