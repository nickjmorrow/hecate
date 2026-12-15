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
        /// The tab he is on, kept per scene (`PhoneTab.rawValue`). Empty on a cold launch, which opens the orchestrator;
        /// coming back from the background, or the system restoring the scene, keeps his tab.
        @SceneStorage("hecate.phoneTab") private var savedPhoneTab = ""
        /// The screens pushed in Board, Chats and More (`PhoneStacks`): picking a tab again pops its stack, and a link
        /// to Inbox, Schedules, Work, Costs or How it works sets More's. Its `tab` follows `phoneTab`, which the scene keeps.
        @State private var stacks = PhoneStacks<PhoneChatRoute>(tab: .coldLaunch)

        private var phoneTab: PhoneTab {
            get { PhoneTab.start(restored: savedPhoneTab) }
            nonmutating set { savedPhoneTab = newValue.rawValue }
        }

        /// Runs `change` on the stacks with the tab the scene kept, then keeps the tab it leaves.
        private func update(_ change: (inout PhoneStacks<PhoneChatRoute>) -> Void) {
            var next = stacks
            next.tab = phoneTab
            change(&next)
            if next != stacks { stacks = next }
            if next.tab != phoneTab { phoneTab = next.tab }
        }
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
                PairScreenA(problem: store.pairError)
            }
        }
        .overlay(alignment: .top) {
            // A pairing link that could not be kept, while already paired: the app goes on with the old pairing, and says so.
            if store.isPaired, let problem = store.pairError { PairErrorBanner(message: problem) { store.dismissPairError() } }
        }
        .onOpenURL { url in
            if let p = Pairing(url: url) { store.pair(p) } else if let t = AppTab(url: url) {
                tab = t
                #if !os(macOS)
                    update { $0.open(t) }
                #endif
            }
        }
    }

    #if !os(macOS)
        /// iPhone: the system's tab bar (a `TabView` of `Tab`s, iOS 26's floating glass bar) with Orchestrator, Board,
        /// Chats and More (`PhoneTab`), Board's badge counting the questions that wait for him. Each tab keeps its
        /// NavigationStack, its path and its drafts while another is shown; a tab that is not shown stops polling
        /// (`tabIsVisible`). The bar sits under the keyboard on its own, and steps aside under a pushed chat or Result
        /// page (`hidesTabBarA`), which have their own box or action bar at the bottom.
        private var tabs: some View {
            let waiting = PhoneBoard.waiting(inbox: store.inbox, projects: store.board?.projects ?? []).count
            // Every pick goes through the stacks, so picking the open tab again pops it (PhoneStacks.pick).
            return TabView(selection: Binding(get: { phoneTab }, set: { tab in update { $0.pick(tab) } })) {
                Tab(PhoneTab.orchestrator.title, systemImage: PhoneTab.orchestrator.symbol, value: PhoneTab.orchestrator) {
                    shown(.orchestrator) { PhoneOrchestratorTab() }
                }
                Tab(PhoneTab.board.title, systemImage: PhoneTab.board.symbol, value: PhoneTab.board) {
                    shown(.board) { PhoneBoardTab(path: $stacks.board) }
                }
                .badge(PhoneTab.board.badge(waiting: waiting))
                Tab(PhoneTab.chats.title, systemImage: PhoneTab.chats.symbol, value: PhoneTab.chats) {
                    shown(.chats) { PhoneChatsTab(path: $stacks.chats) }
                }
                Tab(PhoneTab.more.title, systemImage: PhoneTab.more.symbol, value: PhoneTab.more) {
                    shown(.more) { PhoneMoreTab(path: $stacks.more) }
                }
            }
            // While the hub can't be reached: one notice at the top, and Send off in every message box below it.
            .offlineNotice()
            .offlineState()
            // A deep link can change the tab with a composer focused; its keyboard must not stay up over the new tab.
            .onChange(of: phoneTab) { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }

        /// A tab's screens, told whether their tab is the one shown, so a hidden tab's screens stop polling.
        private func shown(_ tab: PhoneTab, @ViewBuilder _ content: () -> some View) -> some View {
            content().environment(\.tabIsVisible, phoneTab == tab)
        }
    #endif
}

/// The app's tabs. `hecate://open?tab=inbox` opens one (for links from elsewhere, such as a notification).
public enum AppTab: String, Hashable, Sendable {
    case orchestrator, graph, board, inbox, ideas, schedules, costs, how

    public init?(url: URL) {
        guard url.scheme == "hecate", url.host() == "open",
              let name = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "tab" })?.value
        else { return nil }
        self.init(rawValue: name)
    }
}

/// Says a pairing could not be saved, over the app that is already paired. Tap to dismiss.
struct PairErrorBanner: View {
    let message: String
    let dismiss: () -> Void

    var body: some View {
        Button(action: dismiss) {
            Text(message).textRole(.body).multilineTextAlignment(.leading).foregroundStyle(.white)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(ThemeColor.danger.opacity(0.85), in: .rect(cornerRadius: Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12).padding(.top, 4)
        .accessibilityLabel(message)
        .accessibilityHint("Dismisses this message")
    }
}
