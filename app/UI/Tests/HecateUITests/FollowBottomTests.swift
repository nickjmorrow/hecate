// A long reply streamed into a real lazy list in a window (off screen on the Mac, in the headless simulator on
// iPhone): the view stays at the end while he is there, and stays put once he has scrolled up. Made-up text only.

import SwiftUI
import Testing
@testable import HecateUI
#if os(macOS)
    import AppKit

    private typealias HostView = NSView
#else
    import UIKit

    private typealias HostView = UIView
#endif

@MainActor @Observable private final class FollowModel {
    var text = ""
    /// How far the end is below the view's bottom, and where the view starts.
    var distance: CGFloat = 0
    var offset: CGFloat = 0
    @ObservationIgnored var probe = ""
    @ObservationIgnored var calls = 0
}

/// A conversation pane as the chats draw it: earlier rows of many heights in a LazyVStack, then the reply.
private struct Pane: View {
    let model: FollowModel

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    ForEach(0..<60, id: \.self) { i in
                        Text("Earlier row \(i): " + String(repeating: "a line of what was said before ", count: 1 + i % 9))
                            .frame(maxWidth: .infinity, alignment: .leading).id(i)
                    }
                    ReplyBodyA(source: .fixed(model.text))
                    Color.clear.frame(height: 0).id("end")
                }
                .padding(20)
            }
            .followBottom(proxy, force: 0)
            .onScrollGeometryChange(for: [CGFloat].self) { g in
                [g.contentSize.height + g.contentInsets.bottom - g.visibleRect.maxY, g.contentOffset.y, g.contentSize.height, g.contentInsets.bottom, g.visibleRect.maxY, g.containerSize.height]
            } action: { _, v in
                model.distance = v[0]
                model.offset = v[1]
                model.calls += 1
                model.probe = "calls \(model.calls) geo \(v.map { Int($0) }) text \(model.text.count)"
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }
}

@MainActor struct FollowBottomTests {
    /// A long reply: the fixture's paragraphs, list, fence and table, several times over.
    private let reply = String(repeating: markdownFixture + "\n\n", count: 6)

    private func settle(_ host: HostView, _ seconds: Double = 0.03) {
        #if os(macOS)
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(seconds))
            host.layoutSubtreeIfNeeded()
        #else
            host.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(seconds))
            host.layoutIfNeeded()
        #endif
    }

    private func window(_ model: FollowModel) -> HostView {
        let size = CGSize(width: 390, height: 520)
        #if os(macOS)
            let host = NSHostingView(rootView: Pane(model: model).frame(width: size.width, height: size.height))
            host.frame = NSRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentView = host
            // Ordered in, as in TapTargetTests: on macOS 26 a window that never is gets its first layout and no later
            // scroll updates (the end stayed 446 pt below the view on the CI runner). Far off every screen, invisible,
            // never key or main, so nothing shows on his screen and nothing takes focus; ordered out by `close`.
            window.isReleasedWhenClosed = false
            window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
            window.alphaValue = 0
            window.orderFrontRegardless()
            precondition(NSScreen.screens.allSatisfy { !$0.frame.intersects(window.frame) }, "the test window must stay off screen")
            return host
        #else
            let controller = UIHostingController(rootView: Pane(model: model))
            let window = UIWindow(frame: CGRect(origin: .zero, size: size))
            window.rootViewController = controller
            window.isHidden = false
            return controller.view
        #endif
    }

    private func close(_ host: HostView) {
        #if os(macOS)
            host.window?.orderOut(nil)
        #else
            host.window?.isHidden = true
        #endif
    }

    /// His wheel or a programmatic scroll: the scroll view itself moved up, with no scroll phase and nothing else changing.
    private func scrollUp(_ host: HostView, to y: CGFloat) -> Bool {
        #if os(macOS)
            func find(_ v: NSView) -> NSScrollView? { (v as? NSScrollView) ?? v.subviews.lazy.compactMap(find).first }
            guard let s = find(host) else { return false }
            s.contentView.scroll(to: NSPoint(x: 0, y: y))
            s.reflectScrolledClipView(s.contentView)
        #else
            func find(_ v: UIView) -> UIScrollView? { (v as? UIScrollView) ?? v.subviews.lazy.compactMap(find).first }
            guard let s = find(host) else { return false }
            s.setContentOffset(CGPoint(x: 0, y: y), animated: false)
        #endif
        return true
    }

    @Test func aLongReplyStreamedIntoALazyListKeepsTheEndInView() {
        let model = FollowModel()
        let host = window(model)
        defer { close(host) }
        settle(host, 0.5)
        #expect(model.distance < ScrollFollow.slack, "it opens at the end: \(model.probe)")
        var worst: CGFloat = 0
        var trace: [Int] = []
        var i = reply.startIndex
        while i < reply.endIndex {
            i = reply.index(i, offsetBy: 60, limitedBy: reply.endIndex) ?? reply.endIndex
            model.text = String(reply[..<i])
            settle(host)
            worst = max(worst, model.distance)
            trace.append(Int(model.distance))
        }
        #expect(worst < ScrollFollow.slack, "the end stayed in view (worst \(worst) pt below it): \(trace) \(model.probe)")
    }

    @Test func aPaneHeScrolledUpInStaysPut() {
        let model = FollowModel()
        let host = window(model)
        defer { close(host) }
        model.text = String(reply.prefix(400))
        settle(host, 0.5)
        #expect(scrollUp(host, to: 600))
        settle(host, 0.2)
        let start = model.offset
        #expect(model.distance > 200, "he is well above the end")
        var i = reply.index(reply.startIndex, offsetBy: 400)
        for _ in 0..<30 {
            i = reply.index(i, offsetBy: 60, limitedBy: reply.endIndex) ?? reply.endIndex
            model.text = String(reply[..<i])
            settle(host)
        }
        #expect(abs(model.offset - start) < 1, "new text left him where he was (moved \(model.offset - start) pt)")
        #expect(model.distance > 1000)
    }
}
