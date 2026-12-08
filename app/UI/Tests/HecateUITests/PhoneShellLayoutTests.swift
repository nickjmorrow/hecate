// The iPhone shell: the screens end above the tab bar (a message box or an action bar at the bottom of a screen must
// not sit under it), and take the bar's room back while it is hidden for the keyboard. Drawn in an off-screen window.
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    private final class Frame {
        var rect = CGRect.zero
    }

    @MainActor
    private func bottomOfContent(barHidden: Bool) -> (content: CGFloat, window: CGFloat) {
        let frame = Frame()
        let content = Color.clear.overlay(GeometryReader { g in
            Color.clear.onAppear { frame.rect = g.frame(in: .global) }.onChange(of: g.size) { frame.rect = g.frame(in: .global) }
        })
        let size = CGSize(width: 390, height: 800)
        let host = NSHostingView(rootView: PhoneShellLayout(selection: .chats, inboxCount: 0, barHidden: barHidden, select: { _ in }) { content })
        let window = NSWindow(contentRect: CGRect(origin: CGPoint(x: -10000, y: -10000), size: size), styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = host // never ordered front: it stays off-screen
        host.frame = CGRect(origin: .zero, size: size)
        for _ in 0..<5 { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)); host.layoutSubtreeIfNeeded() }
        return (frame.rect.maxY, size.height)
    }

    @MainActor
    struct PhoneShellLayoutTests {
        @Test func theScreensEndAboveTheTabBar() {
            let shown = bottomOfContent(barHidden: false)
            #expect(shown.window - shown.content >= TapTargets.minimum, "the bar is at least 44 pt and takes its own row")
        }

        @Test func theScreensTakeTheBarsRoomBackWhileItIsHidden() {
            let hidden = bottomOfContent(barHidden: true)
            #expect(hidden.content == hidden.window)
        }
    }
#endif
