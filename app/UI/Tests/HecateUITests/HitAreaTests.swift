// The iPhone's 44 x 44 pt tap targets: the growth rule, and the real controls measured at their drawn size.
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @Suite struct HitAreaTests {
        private func box(_ w: CGFloat, _ h: CGFloat) -> CGRect { CGRect(x: 100, y: 100, width: w, height: h) }

        @Test func smallControlGrowsToTheMinimumAroundItsCentre() {
            let r = HitArea.expanded(box(28, 28))
            #expect(r.width == 44 && r.height == 44)
            #expect(r.midX == 114 && r.midY == 114)
        }

        @Test func aBigControlIsLeftAlone() {
            #expect(HitArea.expanded(box(200, 60)) == box(200, 60))
        }

        @Test func eachAxisGrowsOnItsOwn() {
            let r = HitArea.expanded(box(200, 20))
            #expect(r.width == 200 && r.height == 44)
        }

        @Test func aCappedSideStaysShortAndTheOtherSideTakesUpTheRest() {
            let r = HitArea.expanded(box(28, 28), room: HitRoom(trailing: 4))
            #expect(r.minX == 100 - 12 && r.maxX == 128 + 4)
            #expect(r.width == 44)
        }

        @Test func neighbourRoomIsRespectedEvenIfItCannotReach44() {
            let r = HitArea.expanded(box(200, 31), room: .vertical(3))
            #expect(r.height == 37 && r.minY == 97)
        }

        @Test func theComposerButtonsMeetAtTheMiddleOfTheirGapAndDoNotOverlap() {
            // Stop at x 0...28, Send at 36...64: an 8 pt gap, 4 pt of it for each.
            let stop = HitArea.expanded(CGRect(x: 0, y: 0, width: 28, height: 28), room: HitRoom(trailing: 4))
            let send = HitArea.expanded(CGRect(x: 36, y: 0, width: 28, height: 28), room: HitRoom(leading: 4))
            #expect(stop.width >= 44 && stop.height >= 44 && send.width >= 44 && send.height >= 44)
            #expect(stop.maxX <= send.minX)
        }

        @Test func theShapeIsTheExpandedRectangle() {
            let path = HitAreaShape().path(in: CGRect(x: 0, y: 0, width: 36, height: 20))
            #expect(path.boundingRect == CGRect(x: -4, y: -12, width: 44, height: 44))
        }

        // MARK: The real controls, measured

        @MainActor private func size(of view: some View) -> CGSize {
            NSHostingView(rootView: view.environment(\.colorScheme, .dark)).fittingSize
        }

        @MainActor @Test func theMoreSwitchHasA44PointTarget() {
            let drawn = size(of: PhoneSwitchA(isOn: .constant(true), label: "x"))
            #expect(drawn == CGSize(width: 36, height: 20))
            let hit = HitArea.expanded(CGRect(origin: .zero, size: drawn))
            #expect(hit.width >= 44 && hit.height >= 44)
        }

        @MainActor @Test func theTabBarItemsHave44PointsAndStayInsideTheBar() {
            // The bar is 8 pt of padding, the item, 6 pt of padding: the item's growth must fit in them.
            let bar = size(of: PhoneTabBarA(selection: .chats, inboxCount: 0, select: { _ in }).frame(width: 360))
            let item = bar.height - 14
            let hit = HitArea.expanded(CGRect(x: 0, y: 8, width: 90, height: item))
            #expect(hit.height >= 44)
            #expect(hit.minY >= 0 && hit.maxY <= bar.height + 0.001)
        }

        @Test func theMoreRowsHave44PointsWithoutOverlappingTheirNeighbours() {
            // A row is 17 + 2 * 13 = 43 tall with a 1 pt rule between rows: half a point each way.
            let hit = HitArea.expanded(CGRect(x: 0, y: 0, width: 332, height: 43))
            #expect(hit.height >= 44)
            #expect(hit.minY >= -1 && hit.maxY <= 44)
        }
    }
#endif
