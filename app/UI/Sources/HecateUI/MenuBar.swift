#if os(macOS)
    import AppKit
    import SwiftUI

    /// Hecate in the menu bar: a crescent with how many things wait on him, and a menu of them, the projects at work
    /// and the orchestrator. Each item opens the window at its screen.
    public struct MenuBarLabel: View {
        @Environment(HubStore.self) private var store

        public init() {}

        public var body: some View {
            let waiting = store.inbox.count
            HStack(spacing: 2) {
                Image(systemName: waiting > 0 ? "moon.fill" : "moon")
                if waiting > 0 { Text("\(waiting)").monospacedDigit() }
            }
            .accessibilityLabel(MenuBarText.summary(waiting: waiting, live: store.live))
            .task { store.startIfNeeded() }
            // The menu bar item lives as long as the app, window or not, so notifications go from here. Only once
            // the hub has answered (the board and the inbox come together): what was already waiting is history.
            .onChange(of: store.board == nil ? nil : store.inbox, initial: true) {
                if store.board != nil { Notifier.shared.heard(store.inbox, resting: Set((store.board?.projects ?? []).filter(\.resting).map(\.id))) { store.project($0)?.name } }
            }
        }
    }

    public struct MenuBarMenu: View {
        @Environment(HubStore.self) private var store

        public init() {}

        public var body: some View {
            Text(MenuBarText.summary(waiting: store.inbox.count, live: store.live))
            if AppUpdate.shared.ready {
                Button(AppUpdate.line) { AppUpdate.shared.restartNow() }
            }
            if !store.inbox.isEmpty {
                Divider()
                ForEach(store.inbox.prefix(MenuBarText.most)) { item in
                    Button(MenuBarText.line(item, project: store.project(item.projectId)?.name)) { open(.inbox) }
                }
                if store.inbox.count > MenuBarText.most { Button("All \(store.inbox.count) in the Inbox…") { open(.inbox) } }
            }
            let busy = (store.board?.projects ?? []).filter { $0.state.isLive || $0.state == .queued }
            if !busy.isEmpty {
                Divider()
                ForEach(busy.prefix(MenuBarText.most)) { p in
                    Button("\(p.name): \(p.state.label.lowercased())") { open(.board) }
                }
            }
            Divider()
            Button("Open the Orchestrator") { open(.orchestrator) }
            Button("Open Work") { open(.graph) }
        }

        /// Brings the window forward at a screen, through the same link a notification uses.
        private func open(_ tab: AppTab) {
            MenuBarText.openHere(tab)
        }
    }

    /// The menu's words, kept apart so they can be tested.
    public enum MenuBarText {
        /// Brings this app forward at a screen through its hecate:// link, sent to this copy of the app (not
        /// whichever copy Launch Services picks); with no window open, SwiftUI opens one for the link.
        @MainActor static func openHere(_ tab: AppTab) {
            NSApp.activate()
            guard let url = URL(string: "hecate://open?tab=\(tab.rawValue)") else { return }
            NSWorkspace.shared.open([url], withApplicationAt: Bundle.main.bundleURL, configuration: NSWorkspace.OpenConfiguration())
        }

        /// How many waiting items the menu lists before "All … in the Inbox".
        public static let most = 8

        public static func summary(waiting: Int, live: Bool) -> String {
            let what = waiting == 0 ? "Nothing waiting on you" : waiting == 1 ? "1 thing waiting on you" : "\(waiting) things waiting on you"
            return live ? what : "\(what) (reconnecting to the hub)"
        }

        public static func line(_ item: InboxItem, project: String?) -> String {
            let title = item.title.count > 60 ? String(item.title.prefix(59)) + "…" : item.title
            return "\(project ?? item.fallbackName)\(item.kind == .approval ? " (approval)" : ""): \(title)"
        }
    }
#endif
