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
    /// The test's window, held for the whole test: the settles hand the run loop back, and its pool would free it.
    @ObservationIgnored var window: AnyObject?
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
                [g.contentSize.height + g.contentInsets.bottom - g.visibleRect.maxY, g.contentOffset.y]
            } action: { _, v in
                model.distance = v[0]
                model.offset = v[1]
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }
}

@MainActor struct FollowBottomTests {
    /// A long reply: the fixture's paragraphs, list, fence and table, several times over.
    private let reply = String(repeating: markdownFixture + "\n\n", count: 6)

    /// Lays out, then gives the main thread back to its run loop for `seconds`, so SwiftUI's updates (queued on the main
    /// queue) and the follower's once-a-frame move run as they do in the app. A nested `RunLoop.main.run` inside the
    /// test's main-actor job does not drain the main queue on every toolchain: on the CI runner's (Xcode 26.6) the pane
    /// never saw a change after its first layout.
    private func settle(_ host: HostView, _ seconds: Double = 0.03) async {
        #if os(macOS)
            host.layoutSubtreeIfNeeded()
            try? await Task.sleep(for: .seconds(seconds))
            host.layoutSubtreeIfNeeded()
        #else
            host.layoutIfNeeded()
            try? await Task.sleep(for: .seconds(seconds))
            host.layoutIfNeeded()
        #endif
    }

    /// Settles until the pane has reported what `ok` asks for (its geometry callback ran), counting turns rather than
    /// time: a runner that stalls for a minute makes each turn longer, not the wait shorter. False if it never did.
    private func settle(_ host: HostView, until ok: () -> Bool) async -> Bool {
        for _ in 0..<300 {
            if ok() { return true }
            await settle(host)
        }
        return ok()
    }

    /// The pane has opened: its first moves have taken it to the end, and one more turn lets any move it still had
    /// queued land before the test touches it.
    private func opened(_ host: HostView, _ model: FollowModel) async -> Bool {
        guard await settle(host, until: { model.offset > 0 && model.distance < 1 }) else { return false }
        await settle(host)
        return model.distance < 1
    }

    private func window(_ model: FollowModel) -> HostView {
        let size = CGSize(width: 390, height: 520)
        #if os(macOS)
            let host = NSHostingView(rootView: Pane(model: model).frame(width: size.width, height: size.height))
            host.frame = NSRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentView = host
            model.window = window
            return host
        #else
            let controller = UIHostingController(rootView: Pane(model: model))
            let window = UIWindow(frame: CGRect(origin: .zero, size: size))
            window.rootViewController = controller
            window.isHidden = false
            model.window = window
            return controller.view
        #endif
    }

    #if os(macOS)
        /// His mouse wheel: real scroll-wheel events through the scroll view, `notches` of 100 pt up, so SwiftUI sees a
        /// scroll by him (its phases and its scroll position) as it does in the app. Moving the clip view instead
        /// scrolls behind SwiftUI's back: its `ScrollPosition` stays `.edge(.bottom)`, and on macOS 26 a later
        /// re-measure of the lazy rows put the view back at that edge (traced on the CI runner).
        private func wheelUp(_ host: HostView, notches: Int) async -> Bool {
            func find(_ v: NSView) -> NSScrollView? { (v as? NSScrollView) ?? v.subviews.lazy.compactMap(find).first }
            guard let s = find(host) else { return false }
            for _ in 0..<notches {
                guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 100, wheel2: 0, wheel3: 0),
                      let e = NSEvent(cgEvent: cg) else { return false }
                s.scrollWheel(with: e)
                await settle(host)
            }
            return true
        }
    #endif

    @Test func aLongReplyStreamedIntoALazyListKeepsTheEndInView() async {
        let model = FollowModel()
        let host = window(model)
        #expect(await opened(host, model), "it opens at the end (\(model.distance) pt above it)")
        var worst: CGFloat = 0
        var trace: [Int] = []
        var i = reply.startIndex
        while i < reply.endIndex {
            i = reply.index(i, offsetBy: 60, limitedBy: reply.endIndex) ?? reply.endIndex
            model.text = String(reply[..<i])
            await settle(host)
            worst = max(worst, model.distance)
            trace.append(Int(model.distance))
        }
        #expect(worst < ScrollFollow.slack, "the end stayed in view (worst \(worst) pt below it): \(trace)")
    }

    // Mac only: a test can scroll the Mac's pane the way he does (wheel events, above), but not the iPhone's. There
    // `setContentOffset` is the only way in, and like the Mac's clip view it moves the view behind SwiftUI's scroll
    // position. `FollowDecisionTests` covers this behaviour on every OS.
    #if os(macOS)
        @Test func aPaneHeScrolledUpInStaysPut() async {
            let model = FollowModel()
            let host = window(model)
            model.text = String(reply.prefix(400))
            // At the end and following, so the scroll up is what takes him off it.
            #expect(await opened(host, model), "it opens at the end (\(model.distance) pt above it)")
            let end = model.offset
            #expect(await wheelUp(host, notches: 25))
            #expect(await settle(host, until: { model.offset < end - 2000 }), "the pane saw the scroll (from \(end) to \(model.offset))")
            await settle(host)
            let start = model.offset
            #expect(model.distance > 200, "he is well above the end")
            var i = reply.index(reply.startIndex, offsetBy: 400)
            for _ in 0..<30 {
                i = reply.index(i, offsetBy: 60, limitedBy: reply.endIndex) ?? reply.endIndex
                model.text = String(reply[..<i])
                await settle(host)
            }
            #expect(abs(model.offset - start) < 1, "new text left him where he was (moved \(model.offset - start) pt)")
            #expect(model.distance > 1000)
        }
    #endif
}

/// The follower's decisions, played with the phases and geometry a pane reported on the macOS 26 CI runner (traced
/// there): on every OS, a pane he scrolled up in is never taken back to the end while text streams in.
@MainActor struct FollowDecisionTests {
    private typealias Geo = ScrollFollow.Geometry

    /// Plays geometry changes through the follower: whether any of them asked to go to the end.
    private func play(_ f: ScrollFollower, _ steps: [(CGFloat, CGFloat, CGFloat)], from start: inout Geo) -> Bool {
        var asked = false
        for (h, vb, o) in steps {
            let new = Geo(contentHeight: h, visibleBottom: vb, offset: o)
            if f.geometry(old: start, new: new) {
                asked = true
                f.queued = true
            }
            start = new
        }
        return asked
    }

    /// The pane opening as it did on the runner: an idle phase before the lazy rows reach the end, then the follower's
    /// moves taking it there.
    private func opened() -> (ScrollFollower, Geo) {
        let f = ScrollFollower()
        var g = Geo(contentHeight: 3060, visibleBottom: 2748, offset: 2228)
        _ = f.geometry(old: g, new: g)
        f.phase(.idle)
        #expect(play(f, [(3060, 3037, 2517), (3397, 3037, 2517)], from: &g), "it opens following the end")
        #expect(f.moveRuns())
        _ = play(f, [(3397, 3397, 2877), (3335, 3397, 2877), (3335, 3335, 2815)], from: &g)
        #expect(f.following && ScrollFollow.atBottom(g))
        return (f, g)
    }

    /// The new text after he scrolled up: the content grows below him, his offset doesn't move.
    private func streamed(_ f: ScrollFollower, from g: inout Geo) -> Bool {
        let grows = (1...30).map { (g.contentHeight + CGFloat($0) * 40, g.visibleBottom, g.offset) }
        return play(f, grows, from: &g)
    }

    @Test func aScrollWithNoPhaseThatRevealsUnmeasuredRowsTakesHimOffTheEnd() {
        var (f, g) = opened()
        // A move to the end was still queued when he scrolled (the runner had not turned since): it must not run.
        f.queued = true
        // The scroll, then the lazy list measuring the rows it revealed and moving the offset to keep them in place.
        _ = play(f, [(3335, 1120, 600), (5792, 1120, 600), (5593, 1120, 600), (5593, 742, 222)], from: &g)
        #expect(!f.following, "his scroll took him off the end")
        #expect(!f.moveRuns(), "the move queued before his scroll does not undo it")
        #expect(!streamed(f, from: &g), "new text leaves him where he is")
    }

    @Test func aWheelOrTrackpadScrollTakesHimOffTheEnd() {
        var (f, g) = opened()
        f.queued = true
        f.phase(.interacting)
        #expect(!f.moveRuns(), "never pulled away under his hand")
        let notches: [(CGFloat, CGFloat, CGFloat)] = (1...10).map { n in
            let up = CGFloat(n) * 100
            return (3335, 3335 - up, 2815 - up)
        }
        _ = play(f, notches, from: &g)
        f.phase(.idle)
        #expect(!f.following)
        #expect(!streamed(f, from: &g), "new text leaves him where he is")
        // Back down to the end: he follows again.
        f.phase(.interacting)
        _ = play(f, [(g.contentHeight, g.contentHeight, g.contentHeight - 520)], from: &g)
        f.phase(.idle)
        #expect(f.following)
    }
}
