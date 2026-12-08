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

        // MARK: Dense neighbours, pressed look, disabled

        /// Three 18 pt diff-like lines, each with a tap of its own, and an 18 x 18 control at the right of the middle one.
        private func lines(_ taps: Taps, grow: TapTargets.Growth) -> some View {
            VStack(spacing: 0) {
                Color.gray.frame(height: 18).contentShape(.rect).onTapGesture { taps.log.append("A") }
                HStack(spacing: 0) {
                    Color.gray.frame(height: 18).contentShape(.rect).onTapGesture { taps.log.append("B") }
                    Button { taps.log.append("button") } label: { Color.red.frame(width: 18, height: 18) }
                        .buttonStyle(.plain).tapTarget(grow: grow) { taps.log.append("button") }
                }
                Color.gray.frame(height: 18).contentShape(.rect).onTapGesture { taps.log.append("C") }
            }
            .frame(width: 200).padding(40).tapTargets()
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }

        @Test func aControlBesideTappableLinesMustNotTakeTheirTaps() {
            // Lines A y 40...58, B 58...76, C 76...94; the control is x 222...240 on line B.
            let size = CGSize(width: 300, height: 140)
            let points = [CGPoint(x: 231, y: 67), CGPoint(x: 231, y: 50), CGPoint(x: 231, y: 85), CGPoint(x: 100, y: 50), CGPoint(x: 100, y: 85)]
            // Capped to its own line: A and C fire their own lines, even right above and below the control.
            #expect(Probe.fired(points, size: size) { lines($0, grow: .none) } == ["button", "A", "C", "A", "C"])
            // Uncapped it would take them (13 pt up and down), which is what the cap is for.
            #expect(Probe.fired(points, size: size) { lines($0, grow: .free) }.prefix(3) == ["button", "button", "button"])
        }

        @Test func aPressedRegionLightsTheControlItIsOver() {
            struct Style: ButtonStyle {
                let taps: Taps
                @Environment(\.tapTargetForwardedPress) private var forwarded
                func makeBody(configuration: Configuration) -> some View {
                    configuration.label.onChange(of: forwarded) { _, now in taps.log.append(now ? "lit" : "dark") }
                }
            }
            let taps = Taps()
            let screen = Probe.Screen(Button { taps.log.append("tap") } label: { Color.red.frame(width: 28, height: 28) }
                .buttonStyle(Style(taps: taps)).tapTarget { taps.log.append("tap") }.padding(40).tapTargets(), size: CGSize(width: 200, height: 200))
            screen.send(.leftMouseDown, 84, 100) // 2 pt outside the drawn 86...114, inside the 44
            #expect(taps.log == ["lit"])
            screen.send(.leftMouseUp, 84, 100)
            #expect(taps.log == ["lit", "dark", "tap"] || taps.log == ["lit", "tap", "dark"])
        }

        @Test func aDisabledAncestorTurnsTheRegionOff() {
            let hits = Probe.fired([CGPoint(x: 100, y: 100), CGPoint(x: 82, y: 100)], size: CGSize(width: 200, height: 200)) { taps in
                Button { taps.log.append("tap") } label: { Color.red.frame(width: 28, height: 28) }
                    .buttonStyle(.plain).tapTarget { taps.log.append("tap") }.disabled(true).padding(40).tapTargets()
            }
            #expect(hits == ["", ""])
        }
    }
#endif
