// Renders the iPhone's More tab and tab bar from made-up numbers to PNGs, to compare with their Juice design by eye
// (design/juice/work-board-costs.html, 05-06). Runs only when HECATE_RENDER_DIR names a folder; otherwise it does nothing.
// Drawn here with the Mac's fixed type at the phone's width (360 pt, the drawing's screen): the iPhone build uses Dynamic Type.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    private struct PhoneShellPreview: View {
        let tab: PhoneTab
        @State var notifications = true

        var body: some View {
            NavigationStack {
                VStack(spacing: 0) {
                    PhoneMoreScreen(summary: PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25), notifications: $notifications, scrolls: false)
                    PhoneTabBarA(selection: tab, inboxCount: 3, select: { _ in }).padding(.bottom, 14)
                }
                .background(LookA.window)
            }
        }
    }

    @MainActor
    @Test func renderPhoneShell() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let views: [(String, AnyView)] = [
            ("phone-more", AnyView(PhoneShellPreview(tab: .more))),
            ("phone-more-off", AnyView(PhoneShellPreview(tab: .more, notifications: false))),
        ]
        for (name, view) in views {
            let r = ImageRenderer(content: view.frame(width: 360, height: 694).environment(\.colorScheme, .dark))
            r.scale = 2
            guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:])
            else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    @Test func moreSummaryWords() {
        let s = PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25)
        #expect(s.workDetail == "2 active")
        #expect(s.boardDetail == "5 projects")
        #expect(s.costsDetail == "$4.12")
        #expect(s.header == nil, "no usage line until the hub has given one")
        #expect(PhoneMoreSummary(active: 2, projects: 5, monthUsd: 0, capUsd: 25).costsDetail == nil, "no dollar figure while nothing was paid by the API key")
        #expect(PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25, usage: "Plan · 5h 23%").header == "Plan · 5h 23%")
        #expect(PhoneMoreSummary(active: nil, projects: 1, monthUsd: nil, capUsd: nil).boardDetail == "1 project")
        #expect(PhoneMoreSummary(active: nil, projects: nil, monthUsd: nil, capUsd: nil).header == nil)
    }

    @Test func inboxTabIsNamedWithItsCount() {
        #expect(PhoneTab.inbox.accessibilityName(waiting: 3) == "Inbox, 3 waiting")
        #expect(PhoneTab.inbox.accessibilityName(waiting: 0) == "Inbox")
        #expect(PhoneTab.chats.accessibilityName(waiting: 3) == "Chats")
    }

    @Test func tabOrderIsTheDrawings() {
        #expect(PhoneTab.allCases.map(\.title) == ["Chats", "Schedules", "Inbox", "More"])
    }
#endif
