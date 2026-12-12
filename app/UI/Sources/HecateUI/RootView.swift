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
        /// The screen pushed inside More (a link to Inbox, Schedules, Work, Costs or How it works opens it).
        @State private var morePath = NavigationPath()
        @State private var keyboardUp = false
        /// The chats pushed in the Chats tab, popped when its tab is picked again.
        @State private var chatsPath: [PhoneChatRoute] = []
        /// The project chats opened from the Board tab, popped the same way.
        @State private var boardPath: [PhoneChatRoute] = []
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        private var phoneTab: PhoneTab {
            get { PhoneTab.start(restored: savedPhoneTab) }
            nonmutating set { savedPhoneTab = newValue.rawValue }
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
                EmptyStateA("Pair with your hub", systemImage: "link",
                            message: store.pairError ?? "On the Mac that runs the hub, run `bin/hecate pair <device name>` and open the hecate:// link it prints on this device.") {}
            }
        }
        .preferredColorScheme(.dark) // design B is a dark design (Look.swift)
        .overlay(alignment: .top) {
            // A pairing link that could not be kept, while already paired: the app goes on with the old pairing, and says so.
            if store.isPaired, let problem = store.pairError { PairErrorBanner(message: problem) { store.dismissPairError() } }
        }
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
        /// iPhone: the drawing's tab bar (Orchestrator, Board, Chats, More; PhoneTabBarA) under the screens. There is no
        /// TabView: on iOS 27 the system's bar (and its glass pill) still drew behind ours even when hidden with
        /// `.toolbarVisibility`, so the four tabs are kept alive in a ZStack and the selected one is shown. Each keeps its
        /// NavigationStack and state as before. The bar steps aside while the keyboard is up and under a pushed chat (the design draws none there).
        private var tabs: some View {
            let waiting = PhoneBoard.waiting(inbox: store.inbox, projects: store.board?.projects ?? []).count
            let pushed = (phoneTab == .chats && !chatsPath.isEmpty) || (phoneTab == .board && !boardPath.isEmpty)
            return PhoneShellLayout(selection: phoneTab, boardCount: waiting, barHidden: keyboardUp || pushed, select: pick) {
                ZStack {
                    keptAlive(.orchestrator) { PhoneOrchestratorTab() }
                    keptAlive(.board) { PhoneBoardTab(path: $boardPath) }
                    keptAlive(.chats) { PhoneChatsTab(path: $chatsPath) }
                    keptAlive(.more) { PhoneMoreTab(path: $morePath) }
                }
            }
            // A deep link can change the tab with a composer focused; its keyboard must not stay up over the new tab.
            .onChange(of: phoneTab) { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in setKeyboard(true) }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in setKeyboard(false) }
        }

        /// A tab's screens, drawn only when it is the selected one but never torn down, so its stack and drafts survive.
        private func keptAlive(_ tab: PhoneTab, @ViewBuilder _ content: () -> some View) -> some View {
            let selected = phoneTab == tab
            return content()
                .environment(\.tabIsVisible, selected)
                .opacity(selected ? 1 : 0)
                .allowsHitTesting(selected)
                .accessibilityHidden(!selected)
        }

        /// Picking the tab that is already open pops it back to its first screen, as the system's bar does. A tab already
        /// at its first screen is left alone.
        private func pick(_ tab: PhoneTab) {
            if tab == phoneTab {
                if tab == .more, !morePath.isEmpty { morePath = NavigationPath() }
                if tab == .chats, !chatsPath.isEmpty { chatsPath = [] }
                if tab == .board, !boardPath.isEmpty { boardPath = [] }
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
            Text(message).lookAText(13, line: 18).multilineTextAlignment(.leading).foregroundStyle(.white)
                .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(ThemeColor.danger.opacity(0.85), in: .rect(cornerRadius: Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12).padding(.top, 4)
        .accessibilityLabel(message)
        .accessibilityHint("Dismisses this message")
    }
}
