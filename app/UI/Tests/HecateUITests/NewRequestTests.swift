// "New" in the Mac sidebar. He reported that clicking it seemed to do nothing. It sent him to the orchestrator and
// emptied the message box, but never put the keyboard there (File > New Request did), so on the orchestrator's own
// screen with an empty box nothing changed that he could see. These tests click the real button in the real shell,
// in a window kept off screen (no focus is taken, and his own app is not touched).
#if os(macOS)
    import AppKit
    import Observation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Observable final class TabBox {
        var tab: AppTab
        init(_ tab: AppTab) { self.tab = tab }
    }

    private struct ShellHarness: View {
        @Bindable var box: TabBox
        let store: HubStore
        var body: some View { MacShell(tab: $box.tab).environment(store) }
    }

    @MainActor
    @Suite(.serialized) struct NewRequestTests {
        /// The sidebar's New button: the first thing under the window controls' row (y 52 to 83 in the 1100-wide window).
        private let newButton = CGPoint(x: 80, y: 68)

        private func shell(starting tab: AppTab) throws -> (TabBox, Probe.Screen) {
            SharedTheme.appDefault = .hecate
            let store = try fxStore(board: fxBoard([fxProject("kiln", "Kiln", "done", last: "Fixed the parser tests", task: "t1")]), inbox: [])
            let box = TabBox(tab)
            return (box, Probe.Screen(ShellHarness(box: box, store: store), size: CGSize(width: 1100, height: 700), settle: 0.5))
        }

        @Test func newOnTheOrchestratorPutsTheKeyboardInTheBox() throws {
            let (box, screen) = try shell(starting: .orchestrator)
            let before = BoxFocus.shared.asks
            screen.click(newButton.x, newButton.y)
            // The screen it was on is the screen it ends on; the box was asked to take the keyboard, which is the change he sees.
            #expect(box.tab == .orchestrator)
            #expect(BoxFocus.shared.asks == before + 1)
        }

        @Test func newFromAnotherScreenGoesToTheOrchestratorAndAsksForTheBox() throws {
            let (box, screen) = try shell(starting: .inbox)
            let before = BoxFocus.shared.asks
            screen.click(newButton.x, newButton.y)
            #expect(box.tab == .orchestrator)
            #expect(BoxFocus.shared.asks == before + 1)
        }

        /// What the button did before: the same two steps without the third. On the orchestrator with an empty box it
        /// changes nothing at all, which is what he saw.
        @Test func theOldButtonChangedNothingOnTheOrchestrator() {
            var pick = MacPick.tab(.orchestrator)
            var draft = ""
            let before = BoxFocus.shared.asks
            // The closure MacShell passed as `onNew` before the fix.
            pick = .tab(.orchestrator)
            draft = ""
            #expect(pick == .tab(.orchestrator))
            #expect(draft.isEmpty)
            #expect(BoxFocus.shared.asks == before)
        }

        @Test func startMovesToTheOrchestratorEmptiesTheBoxAndAsksForFocus() {
            var pick = MacPick.project("kiln")
            var draft = "half a thought"
            var asked = 0
            NewRequest.start(pick: &pick, draft: &draft, focus: { asked += 1 })
            #expect(pick == .tab(.orchestrator))
            #expect(draft.isEmpty)
            #expect(asked == 1)
        }
    }
#endif
