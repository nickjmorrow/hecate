// The iPhone's 44 x 44 pt tap targets, tested with real mouse events sent to a window (a hit region that sticks out of
// its view's frame is not hit-tested, so geometry alone proves nothing): a tap just outside a control's drawn edge fires
// it, and a tap on a neighbour does not fire the wrong control.
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    final class Taps {
        var log: [String] = []
    }

    @MainActor
    enum Probe {
        /// A window showing `view` at `size`; `click` sends a real mouse down and up at a point (top-left origin).
        final class Screen {
            let host: NSHostingView<AnyView>
            let window: NSWindow
            init(_ view: some View, size: CGSize, settle: TimeInterval = 0.15, minimum: CGFloat = 44) {
                _ = NSApplication.shared
                host = NSHostingView(rootView: AnyView(view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark).environment(\.tapTargetMinimum, minimum)))
                host.frame = CGRect(origin: .zero, size: size)
                window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
                window.contentView = host
                // Hit testing needs the window ordered in, so it sits far off every screen, invisible, never key or main:
                // nothing shows on his screen and nothing takes focus. Events go straight to it with sendEvent.
                window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
                window.alphaValue = 0
                window.level = .normal
                window.orderFrontRegardless()
                precondition(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) }, "the test window must stay off screen")
                host.layoutSubtreeIfNeeded()
                RunLoop.current.run(until: Date().addingTimeInterval(settle))
            }

            deinit { MainActor.assumeIsolated { window.orderOut(nil) } }

            func click(_ x: CGFloat, _ y: CGFloat) {
                send(.leftMouseDown, x, y)
                send(.leftMouseUp, x, y)
            }

            func send(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) {
                let at = host.convert(CGPoint(x: x, y: y), to: nil)
                let event = NSEvent.mouseEvent(with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                               windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
                window.sendEvent(event)
                RunLoop.current.run(until: Date().addingTimeInterval(0.06))
            }
        }

        /// What a click at each point fired, one screen per point, so a click cannot change what the next sees.
        static func fired(_ points: [CGPoint], size: CGSize, minimum: CGFloat = 44, _ make: (Taps) -> some View) -> [String] {
            points.map { p in
                let taps = Taps()
                let screen = Screen(make(taps), size: size, minimum: minimum)
                screen.click(p.x, p.y)
                return taps.log.joined(separator: ",")
            }
        }
    }

    @MainActor @Suite(.serialized) struct TapTargetTests {
        // MARK: The growth rule

        @Test func aSmallControlGrowsToAMinimumOf44AroundItsCentre() {
            let r = TapTargets.resolve([.init(rect: CGRect(x: 100, y: 100, width: 28, height: 28))])[0]
            #expect(r == CGRect(x: 92, y: 92, width: 44, height: 44))
        }

        @Test func aBigControlIsLeftAlone() {
            let big = CGRect(x: 0, y: 0, width: 200, height: 60)
            #expect(TapTargets.resolve([.init(rect: big)])[0] == big)
        }

        @Test func neighboursSplitTheGapAtItsMiddleAndTheLeftOverGoesToTheFreeSide() {
            // Stop 0...28 and Send 36...64, an 8 pt gap: each takes 4 of it, and 12 on its free side.
            let r = TapTargets.resolve([.init(rect: CGRect(x: 0, y: 0, width: 28, height: 28)), .init(rect: CGRect(x: 36, y: 0, width: 28, height: 28))])
            #expect(r[0].minX == -12 && r[0].maxX == 32 && r[1].minX == 32 && r[1].maxX == 76)
            #expect(r[0].height == 44 && r[1].height == 44)
        }

        @Test func rowsThatShareTheirGapEachTakeAllOfIt() {
            // Two 32 pt rows 6 pt apart: 6 pt more each way is 44; the regions overlap only in the gap between them.
            let a = CGRect(x: 0, y: 0, width: 300, height: 32), b = CGRect(x: 0, y: 38, width: 300, height: 32)
            let r = TapTargets.resolve([.init(rect: a, shareGap: true), .init(rect: b, shareGap: true)])
            #expect(r[0].height == 44 && r[1].height == 44)
            #expect(r[0].maxY <= b.minY && r[1].minY >= a.maxY) // never into the other's drawn rows
        }

        // MARK: The layer, by real events

        /// 28 x 28 squares 8 pt apart, centred in 200 x 200: Stop 68...96, Send 104...132, both y 86...114.
        private func pair(_ taps: Taps) -> some View {
            HStack(spacing: 8) {
                Button { taps.log.append("stop") } label: { Color.red.frame(width: 28, height: 28) }
                    .buttonStyle(.plain).tapTarget { taps.log.append("stop") }
                Button { taps.log.append("send") } label: { Color.blue.frame(width: 28, height: 28) }
                    .buttonStyle(.plain).tapTarget { taps.log.append("send") }
            }
            .padding(40).tapTargets()
        }

        @Test func aTapJustOutsideAnEdgeFiresTheControl() {
            let size = CGSize(width: 200, height: 200)
            // Stop: 4 and 8 pt left of it, 8 pt above, 8 pt below, 3 pt right of it (the gap's near half).
            let stop = Probe.fired([CGPoint(x: 64, y: 100), CGPoint(x: 60, y: 100), CGPoint(x: 82, y: 78), CGPoint(x: 82, y: 121), CGPoint(x: 99, y: 100)], size: size, pair)
            #expect(stop == ["stop", "stop", "stop", "stop", "stop"])
            // Send: 3 pt left of it (the gap's near half), 4 and 8 pt right of it, 8 pt above, 8 pt below.
            let send = Probe.fired([CGPoint(x: 101, y: 100), CGPoint(x: 136, y: 100), CGPoint(x: 140, y: 100), CGPoint(x: 118, y: 78), CGPoint(x: 118, y: 121)], size: size, pair)
            #expect(send == ["send", "send", "send", "send", "send"])
        }

        @Test func aTapOnTheDrawnControlStillFiresItAndAFarTapFiresNothing() {
            let hits = Probe.fired([CGPoint(x: 82, y: 100), CGPoint(x: 118, y: 100), CGPoint(x: 40, y: 100), CGPoint(x: 82, y: 60)], size: CGSize(width: 200, height: 200), pair)
            #expect(hits == ["stop", "send", "", ""])
        }

        /// Three 32 pt rows 6 pt apart (y 96...128, 134...166, 172...204 in 300 x 300), as the chat's tool rows are.
        private func rows(_ taps: Taps) -> some View {
            VStack(spacing: 6) {
                ForEach(1...3, id: \.self) { n in
                    Button { taps.log.append("row\(n)") } label: { Color.gray.frame(width: 200, height: 32) }
                        .buttonStyle(.plain).tapTarget(shareGap: true) { taps.log.append("row\(n)") }
                }
            }
            .padding(30).tapTargets()
        }

        @Test func listRowsGetTheirRoomAboveTheFirstAndBelowTheLastAndNeverIntoEachOther() {
            let hits = Probe.fired([CGPoint(x: 150, y: 90), CGPoint(x: 150, y: 209), CGPoint(x: 150, y: 127), CGPoint(x: 150, y: 135),
                                    CGPoint(x: 150, y: 150), CGPoint(x: 150, y: 173), CGPoint(x: 150, y: 217)],
                                   size: CGSize(width: 300, height: 300), rows)
            // 6 above row 1, 5 below row 3 (still in its 44), the last point of row 1, the first of row 2, the middle of row 2,
            // the first of row 3, and 13 below row 3 (outside).
            #expect(hits == ["row1", "row3", "row1", "row2", "row2", "row3", ""])
        }

        // MARK: The real controls

        @Test func theMoreSwitchFiresFromAnyPointWithin44() {
            // PhoneSwitchA is drawn 36 x 20, centred in 200 x 200: x 82...118, y 90...110.
            let hits = Probe.fired([CGPoint(x: 100, y: 100), CGPoint(x: 79, y: 100), CGPoint(x: 121, y: 100), CGPoint(x: 100, y: 80), CGPoint(x: 100, y: 120), CGPoint(x: 70, y: 100), CGPoint(x: 100, y: 70)],
                                   size: CGSize(width: 200, height: 200)) { taps in
                PhoneSwitchA(isOn: Binding(get: { false }, set: { _ in taps.log.append("toggle") }), label: "x")
            }
            #expect(hits == ["toggle", "toggle", "toggle", "toggle", "toggle", "", ""])
        }

        @Test func everyTabBarItemIsTappableOverTheBarsFullHeightAndTheBarIs44OrMore() {
            let bar = { (taps: Taps) in
                PhoneTabBarA(selection: .chats, boardCount: 0, select: { taps.log.append("\($0)") }).frame(width: 360)
            }
            let height = NSHostingView(rootView: bar(Taps()).environment(\.colorScheme, .dark)).fittingSize.height
            #expect(height >= 44)
            let size = CGSize(width: 360, height: height)
            // Each tab's x (the bar is 8 pt in from each side, four items of 86), just inside the top and bottom edges.
            let xs: [CGFloat] = [51, 137, 223, 309]
            let top = Probe.fired(xs.map { CGPoint(x: $0, y: 1) }, size: size, bar)
            let bottom = Probe.fired(xs.map { CGPoint(x: $0, y: height - 1) }, size: size, bar)
            #expect(top == ["orchestrator", "board", "chats", "more"])
            #expect(bottom == top)
        }

        @Test func aGrownTargetAddsNoHeightToTheTabBarOrTheMoreScreen() {
            // A target grows its hit area to 44 pt without taking room: the bar and the More screen are their contents'
            // height, never 44 pt stacked on a row. Measured on the Mac, where text roles are the Mac's sizes, so this
            // bounds the heights rather than pinning iPhone points; the 44 pt minimums are tapped out above and below.
            func fit(_ v: some View) -> CGSize { NSHostingView(rootView: v.frame(width: 360).environment(\.colorScheme, .dark)).fittingSize }
            let bar = fit(PhoneTabBarA(selection: .chats, boardCount: 3, select: { _ in })).height
            #expect(bar >= 44 && bar < 60, "bar \(bar)")
            // Seven rows of 44-56 pt under the title: a target that took room would add 44 pt to every row.
            let more = PhoneMoreScreen(summary: PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25), notifications: .constant(true), scrolls: false)
            let height = fit(more).height
            #expect(height >= 7 * 44 && height < 7 * 56 + 100, "More \(height)")
        }

        /// Which More row a real click at `y` opens (each row pushes its own screen), if any.
        private func moreRow(at y: Int) -> AppTab? {
            var pushed: [AppTab] = []
            let screen = Probe.Screen(
                NavigationStack {
                    PhoneMoreScreen(summary: PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25), notifications: .constant(true), scrolls: false)
                        .navigationDestination(for: AppTab.self) { tab in Color.clear.onAppear { pushed.append(tab) } }
                }, size: CGSize(width: 360, height: 694), settle: 0.06)
            screen.click(180, CGFloat(y))
            RunLoop.current.run(until: Date().addingTimeInterval(0.08))
            return pushed.first
        }

        @Test func everyMoreRowIs44PtOrTaller() {
            // Find where each row starts by clicking down the card (coarsely, then by bisection), and measure the rows.
            let coarse = stride(from: 40, to: 450, by: 8).map { ($0, moreRow(at: $0)) }
            var starts: [Int] = [] // the first y of each stretch of one answer
            for i in 1..<coarse.count where coarse[i].1 != coarse[i - 1].1 {
                var (lo, hi) = (coarse[i - 1].0, coarse[i].0) // the answer at lo is the old one, at hi the new one
                while hi - lo > 1 {
                    let mid = (lo + hi) / 2
                    if moreRow(at: mid) == coarse[i].1 { hi = mid } else { lo = mid }
                }
                starts.append(hi)
            }
            #expect(starts.count == 7, "starts \(starts)") // the top of Inbox, Ideas, Schedules, Work, Costs and How, and the end of How
            // 44 pt or more, and one line's row, not a 44 pt target stacked on one (47 pt with look A's line heights)
            if starts.count == 7 { #expect(zip(starts, starts.dropFirst()).allSatisfy { $1 - $0 >= 44 && $1 - $0 < 56 }, "starts \(starts)") }
        }
    }
#endif
