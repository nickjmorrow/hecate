// Esc never throws a task away: in a project's message box it only leaves the box; ⌘. is what stops the task.
#if os(macOS)
    import SwiftUI
    import Testing
    @testable import HecateUI

    @Test func escInAProjectBoxOnlyLeavesTheBoxAndNeverStopsATask() {
        #expect(ComposerA.escapeLeavesBox(hasHandler: false), "a project's box has no Esc job: Esc leaves the box")
        #expect(!ComposerA.escapeLeavesBox(hasHandler: true), "the orchestrator's Esc still stops its reader")
    }

    @Test func commandPeriodStopsTheTaskAndTheListSaysSo() {
        let key = MacShortcut.stopTask.key
        #expect(key.0 == "." && key.1 == .command)
        #expect(MacShortcut.label(key) == "⌘.")
        let esc = MacShortcut.otherKeys.first { $0.keys == "Esc" }
        #expect(esc?.what.contains("never stops a task") == true)
    }
#endif
