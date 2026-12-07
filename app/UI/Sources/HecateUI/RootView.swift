import SharedUI
import SwiftUI

/// The orchestrator, its graph of work, Board, Inbox, Costs and How it works. Until the app is paired with a hub it says how to pair.
public struct RootView: View {
    @Environment(HubStore.self) private var store
    @State private var tab: AppTab = .orchestrator
    #if !os(macOS)
        @State private var phoneTab: PhoneTab = .chats
        /// The screen pushed inside More (a link to Work, Board, Costs or How it works opens it).
        @State private var morePath: [AppTab] = []
    #endif

    public init() {}

    public var body: some View {
        Group {
            if store.isPaired {
                #if os(macOS)
                    MacShell(tab: $tab).task { store.startIfNeeded() }
                #else
                    tabs.task { store.start() }
                #endif
            } else {
                EmptyState("Pair with your hub", systemImage: "link",
                           message: "On the Mac that runs the hub, run `bin/hecate pair <device name>` and open the hecate:// link it prints on this device.") {}
            }
        }
        .preferredColorScheme(.dark) // design B is a dark design (Look.swift)
        .onOpenURL { url in
            if let p = Pairing(url: url) { store.pair(p) } else if let t = AppTab(url: url) {
                tab = t
                #if !os(macOS)
                    let (opened, inside) = PhoneTab.opening(t)
                    phoneTab = opened
                    morePath = inside.map { [$0] } ?? []
                #endif
            }
        }
    }

    #if !os(macOS)
        /// iPhone: the system tab bar, as the design draws it (Chats, Schedules, Inbox), and More for the rest.
        private var tabs: some View {
            TabView(selection: $phoneTab) {
                Tab("Chats", systemImage: "bubble.left", value: PhoneTab.chats) { PhoneChatsTab() }
                Tab("Schedules", systemImage: "clock", value: PhoneTab.schedules) { PhoneSchedulesTab() }
                Tab("Inbox", systemImage: "tray", value: PhoneTab.inbox) { NavigationStack { InboxView() } }
                    .badge(store.inbox.count)
                Tab("More", systemImage: "ellipsis", value: PhoneTab.more) { PhoneMoreTab(path: $morePath) }
            }
        }
    #endif
}

/// The app's tabs. `hecate://open?tab=inbox` opens one (for links from elsewhere, such as a notification).
public enum AppTab: String, Hashable, Sendable {
    case orchestrator, graph, board, inbox, schedules, costs, how

    public init?(url: URL) {
        guard url.scheme == "hecate", url.host() == "open",
              let name = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "tab" })?.value
        else { return nil }
        self.init(rawValue: name)
    }
}
