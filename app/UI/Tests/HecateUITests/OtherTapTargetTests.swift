// The registered tap targets of the shared look-A screens (Result, Ship, Schedules, Board, Work), tried on the Mac with
// real events: the iPhone setting (44 pt) makes a tap just outside a control fire it; the Mac setting (none) leaves the
// pointer sizes as they were.
#if os(macOS)
    import AppKit
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor @Suite(.serialized) struct OtherTapTargetTests {
        private func switchScreen(_ taps: Taps) -> some View {
            // Drawn 36 x 20, centred in 200 x 200: x 82...118, y 90...110.
            SchedSwitch(on: false, label: "Toggle") { taps.log.append("toggle") }.padding(40).tapTargets()
        }

        @Test func theScheduleSwitchTakes44OnIPhone() {
            let size = CGSize(width: 200, height: 200)
            let points = [CGPoint(x: 100, y: 100), CGPoint(x: 79, y: 100), CGPoint(x: 100, y: 80), CGPoint(x: 100, y: 120), CGPoint(x: 70, y: 100)]
            #expect(Probe.fired(points, size: size, switchScreen) == ["toggle", "toggle", "toggle", "toggle", ""])
        }

        @Test func theScheduleSwitchKeepsItsMacSize() {
            let size = CGSize(width: 200, height: 200)
            let points = [CGPoint(x: 100, y: 100), CGPoint(x: 79, y: 100), CGPoint(x: 100, y: 80)]
            #expect(Probe.fired(points, size: size, minimum: 0, switchScreen) == ["toggle", "", ""])
        }

        /// The card at (20, 20), 520 wide; its remove button is 18 x 18, right edge at x 528, centre y 38.
        private func commentScreen(_ taps: Taps) -> some View {
            CommentCard(author: "You", detail: "Not sent yet", text: "x") { taps.log.append("remove") }
                .padding(20).tapTargets()
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }

        @Test func theRemoveButtonOnACommentTakes44OnIPhone() {
            let size = CGSize(width: 600, height: 120)
            let points = [CGPoint(x: 519, y: 38), CGPoint(x: 535, y: 38), CGPoint(x: 519, y: 22)]
            #expect(Probe.fired(points, size: size, commentScreen) == ["remove", "remove", "remove"])
            #expect(Probe.fired(points, size: size, minimum: 0, commentScreen) == ["remove", "", ""])
        }
    }
#endif
