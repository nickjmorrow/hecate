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
            // The tab bar under it is the system's on iPhone (RootView's TabView), which the Mac cannot draw.
            NavigationStack {
                PhoneMoreScreen(summary: PhoneMoreSummary(active: 2, projects: 5, monthUsd: 4.12, capUsd: 25), notifications: $notifications, scrolls: false)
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

    @Test func moreListsInboxFirstThenSchedules() {
        let s = PhoneMoreSummary(active: 2, projects: 5, monthUsd: 0, capUsd: 25, inbox: 3)
        #expect(s.inboxDetail == "3 waiting")
        #expect(PhoneMoreSummary(active: nil, projects: nil, monthUsd: nil, capUsd: nil, inbox: 0).inboxDetail == nil)
        #expect(PhoneMoreSummary(active: nil, projects: nil, monthUsd: nil, capUsd: nil).inboxDetail == nil)
    }

    @Test func onlyTheBoardTabCarriesABadgeAndOnlyWhileAQuestionWaits() {
        // The system's bar draws a badge for any count above 0, and VoiceOver reads it with the tab's name.
        #expect(PhoneTab.board.badge(waiting: 3) == 3)
        #expect(PhoneTab.board.badge(waiting: 0) == 0)
        #expect(PhoneTab.board.badge(waiting: -1) == 0)
        for tab in [PhoneTab.orchestrator, .chats, .more] { #expect(tab.badge(waiting: 3) == 0, "\(tab)") }
    }

    @Test func tabOrderAndTitles() {
        #expect(PhoneTab.allCases == [.orchestrator, .board, .chats, .more])
        #expect(PhoneTab.allCases.map(\.title) == ["Orchestrator", "Board", "Chats", "More"])
    }

    @Test func aColdLaunchOpensTheOrchestratorAndARestoredTabIsKept() {
        #expect(PhoneTab.start(restored: nil) == .orchestrator)
        #expect(PhoneTab.start(restored: "") == .orchestrator)
        #expect(PhoneTab.start(restored: "nonsense") == .orchestrator)
        for tab in PhoneTab.allCases { #expect(PhoneTab.start(restored: tab.rawValue) == tab) }
    }

    @Test func linksOpenTheirNewHomes() {
        #expect(PhoneTab.opening(.orchestrator).0 == .orchestrator)
        #expect(PhoneTab.opening(.board).0 == .board)
        #expect(PhoneTab.opening(.board).1 == nil)
        // The old Inbox and Schedules tabs are now rows inside More.
        let inbox = PhoneTab.opening(.inbox)
        #expect(inbox.0 == .more && inbox.1 == .inbox)
        let schedules = PhoneTab.opening(.schedules)
        #expect(schedules.0 == .more && schedules.1 == .schedules)
        for t in [AppTab.graph, .costs, .how] { #expect(PhoneTab.opening(t).0 == .more && PhoneTab.opening(t).1 == t) }
        for name in ["orchestrator", "board", "inbox", "schedules", "graph", "costs", "how"] {
            let url = URL(string: "hecate://open?tab=\(name)")!
            #expect(AppTab(url: url).map { PhoneTab.opening($0) } != nil, "\(name) still opens something")
        }
    }

    @Test func theBoardListsQuestionsThenInProgressThenDone() {
        #expect(PhoneBoard.order == [.questions, .inProgress, .done])
        #expect(PhoneBoard.order.map(\.title) == ["Open questions", "In progress", "Done"])
    }
#endif
