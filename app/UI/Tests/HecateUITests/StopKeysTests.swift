// Esc never throws a task away: in a project's message box it only leaves the box; ⌘. is what stops the task.
#if os(macOS)
    import SwiftUI
    import Testing
    @testable import HecateUI

    @Test func escInAProjectBoxOnlyLeavesTheBoxAndNeverStopsATask() {
        #expect(ComposerA.escapeLeavesBox(hasHandler: false), "a project's box has no Esc job: Esc leaves the box")
        #expect(!ComposerA.escapeLeavesBox(hasHandler: true), "the orchestrator's Esc still stops its reader")
    }

    /// ⌘. stops whatever the screen's own Stop button stops, so the button's "Stop (⌘.)" tooltip is true everywhere it
    /// shows: the orchestrator's running turn included.
    @MainActor @Test func commandPeriodStopsTheOrchestratorsTurnWhereItsStopButtonShows() throws {
        var board = try fxBoard([fxProject("kiln", "Kiln", "working", task: "t1"), fxProject("orchard", "Orchard", "done")])
        let idle = fxStore(board: board, inbox: [])
        #expect(idle.stopAction(for: .tab(.orchestrator)) == nil, "nothing running: no Stop and no ⌘.")
        #expect(idle.stopOrchestratorTurn() == nil)
        board.orchestrator = .init(running: true)
        let running = fxStore(board: board, inbox: [])
        #expect(running.stopAction(for: .tab(.orchestrator)) != nil, "the orchestrator is answering: ⌘. stops it")
        #expect(running.stopOrchestratorTurn() != nil, "and its box shows Stop")
        // The rest as before: a project's open task stops, a finished one and a page with no box don't.
        #expect(running.stopAction(for: .project("kiln")) != nil)
        #expect(running.stopAction(for: .project("orchard")) == nil)
        #expect(running.stopAction(for: .tab(.board)) == nil)
    }

    @Test func commandPeriodStopsTheTaskAndTheListSaysSo() {
        let key = MacShortcut.stopTask.key
        #expect(key.0 == "." && key.1 == .command)
        #expect(MacShortcut.label(key) == "⌘.")
        let esc = MacShortcut.otherKeys.first { $0.keys == "Esc" }
        #expect(esc?.what.contains("never stops a task") == true)
    }
#endif
