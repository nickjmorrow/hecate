import SharedUI
import SwiftUI
#if !os(macOS)
    import UIKit
#endif

/// The orchestrator, its graph of work, Board, Inbox, Costs and How it works. Until the app is paired with a hub it says how to pair.
public struct RootView: View {
    @Environment(HubStore.self) private var store
    @State private var tab: AppTab = .orchestrator
    #if !os(macOS)
        @State private var phoneTab: PhoneTab = .chats
        /// The screen pushed inside More (a link to Work, Board, Costs or How it works opens it).
        @State private var morePath = NavigationPath()
        @State private var keyboardUp = false
        /// The chats pushed in the Chats tab, popped when its tab is picked again.
        @State private var chatsPath: [PhoneChatRoute] = []
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
                EmptyStateA("Pair with your hub", systemImage: "link",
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
                    morePath = inside.map { NavigationPath([$0]) } ?? NavigationPath()
                #endif
            }
        }
    }

    #if !os(macOS)
        /// iPhone: the drawing's tab bar (Chats, Schedules, Inbox, More; PhoneTabBarA) under the screens. The system's bar
        /// is hidden, so each tab keeps its state as before. The bar steps aside while the keyboard is up.
        private var tabs: some View {
            TabView(selection: $phoneTab) {
                // The system's bar is hidden, so these symbols are never drawn.
                Tab("Chats", systemImage: "bubble.left", value: PhoneTab.chats) { PhoneChatsTab(path: $chatsPath) }
                Tab("Schedules", systemImage: "clock", value: PhoneTab.schedules) { PhoneSchedulesTab() }
                Tab("Inbox", systemImage: "tray", value: PhoneTab.inbox) { NavigationStack { InboxView() } }
                Tab("More", systemImage: "ellipsis", value: PhoneTab.more) { PhoneMoreTab(path: $morePath) }
            }
            .toolbarVisibility(.hidden, for: .tabBar)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !keyboardUp {
                    PhoneTabBarA(selection: phoneTab, inboxCount: store.inbox.count, select: pick)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in setKeyboard(true) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in setKeyboard(false) }
        }

        /// Picking the tab that is already open pops it back to its first screen, as the system's bar does. A tab already
        /// at its first screen is left alone (Schedules and Inbox open only sheets, which cover the bar).
        private func pick(_ tab: PhoneTab) {
            if tab == phoneTab {
                if tab == .more, !morePath.isEmpty { morePath = NavigationPath() }
                if tab == .chats, !chatsPath.isEmpty { chatsPath = [] }
            }
            phoneTab = tab
        }

        private func setKeyboard(_ up: Bool) {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { keyboardUp = up }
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
