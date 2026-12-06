import SharedUI
import SwiftUI

/// Board, Inbox and Costs. Until the app is paired with a hub it says how to pair.
public struct RootView: View {
    @Environment(HubStore.self) private var store
    @State private var tab: AppTab = .board

    public init() {}

    public var body: some View {
        Group {
            if store.isPaired {
                TabView(selection: $tab) {
                    Tab("Board", systemImage: "square.grid.2x2", value: AppTab.board) { NavigationStack { BoardView() } }
                    Tab("Inbox", systemImage: "tray", value: AppTab.inbox) { NavigationStack { InboxView() } }
                        .badge(store.inbox.count)
                    Tab("Costs", systemImage: "dollarsign.circle", value: AppTab.costs) { NavigationStack { CostsView() } }
                }
                .task { store.start() }
            } else {
                EmptyState("Pair with your hub", systemImage: "link",
                           message: "On the Mac that runs the hub, run `bin/hecate pair <device name>` and open the hecate:// link it prints on this device.") {}
            }
        }
        .preferredColorScheme(.dark) // design B is a dark design (Look.swift)
        .onOpenURL { url in
            if let p = Pairing(url: url) { store.pair(p) } else if let t = AppTab(url: url) { tab = t }
        }
    }
}

/// The app's tabs. `hecate://open?tab=inbox` opens one (for links from elsewhere, such as a notification).
public enum AppTab: String, Hashable, Sendable {
    case board, inbox, costs

    public init?(url: URL) {
        guard url.scheme == "hecate", url.host() == "open",
              let name = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "tab" })?.value
        else { return nil }
        self.init(rawValue: name)
    }
}
