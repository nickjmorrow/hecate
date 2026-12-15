import SharedUI
import SwiftUI

extension EnvironmentValues {
    /// True while the hub can't be reached: message boxes turn Send off and say so (set once, by the shell).
    @Entry var hubOffline = false
}

/// What every message box (the Mac's and the iPhone's) does while the hub can't be reached.
enum MessageBox {
    /// Whether Send works: something is written, nothing is being sent, and the hub can be reached.
    static func canSend(empty: Bool, busy: Bool, offline: Bool) -> Bool { !empty && !busy && !offline }

    /// What the field says while it is empty: the caller's words, or that nothing can be sent while the hub is out of reach.
    static func prompt(_ placeholder: String, offline: Bool) -> String { offline ? "Offline: can't send until the hub is back" : placeholder }

    /// What Enter says beside the box when it can't send what is written, so it never does nothing; nil when it sends
    /// (or there is nothing written).
    static func notSent(empty: Bool, busy: Bool, offline: Bool) -> String? {
        if empty { return nil }
        if offline { return "Not sent: can't reach the hub. Your message stays here until it's back." }
        if busy { return "Not sent yet: the last message is still on its way." }
        return nil
    }

    /// Sends what is written, ending any dictation first: the words heard so far go with the message, and nothing
    /// heard after it lands in the emptied box (Mac and iPhone).
    @MainActor static func submit(_ dictation: Dictation, _ send: () -> Void) {
        dictation.end()
        send()
    }
}

extension HubStore {
    /// Whether the hub can't be reached: a read failed, or the stream dropped after the app had heard from it once.
    /// Before the first answer the app is only loading, which is not offline. A refused action (`lastError`) is not an
    /// outage: only a failed read (`readError`) or a dropped stream counts.
    var unreachable: Bool { readError != nil || (board != nil && !live) }
}

/// How long the hub must stay out of reach before the app says so: a reconnect or the app coming to the front is not an outage.
enum OfflineGrace {
    static let seconds = 2.0
}

/// Works out whether to call the hub offline (after the grace), and passes it down: Send turns off in every message
/// box, and the pages that show the error themselves register so the notice says it once. Apply it above the sidebar
/// and the content both.
struct OfflineStateA: ViewModifier {
    @Environment(HubStore.self) private var store
    @State private var pages = OwnErrorPages()
    @State private var settled = false

    func body(content: Content) -> some View {
        let down = store.unreachable
        content
            .environment(\.hubOffline, down && settled)
            .environment(\.ownErrorPages, pages)
            .task(id: down) {
                guard down else { settled = false; return }
                try? await Task.sleep(for: .seconds(OfflineGrace.seconds))
                if !Task.isCancelled { settled = true }
            }
    }
}

/// The one notice at the top of the shell's content while the hub is offline (see `OfflineStateA`).
struct OfflineShellA: ViewModifier {
    @Environment(HubStore.self) private var store
    @Environment(\.hubOffline) private var offline
    @Environment(\.ownErrorPages) private var pages

    /// The notice shows while the hub can't be reached, unless the page on screen already says so across its full width.
    static func showsNotice(offline: Bool, pageShowsError: Bool) -> Bool { offline && !pageShowsError }

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            if Self.showsNotice(offline: offline, pageShowsError: !pages.shown.isEmpty) {
                Notice("Can't reach the hub", message: "Messages can't be sent until it is back.", tone: .warning, systemImage: "wifi.slash",
                       actionTitle: "Try again", action: {
                           // Connect the stream again as well as reading: Send comes back as soon as the hub answers.
                           store.start()
                           Task { await store.refresh() }
                       })
                    .padding(.horizontal, Space.m).padding(.vertical, Space.s)
            }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The pages on screen that show the hub error in place of themselves (Board, Costs, Work, How it works): while one is,
/// the shell's notice stays away so the error is said once.
@Observable final class OwnErrorPages {
    private(set) var shown: Set<UUID> = []
    func set(_ id: UUID, shown on: Bool) {
        if on { shown.insert(id) } else { shown.remove(id) }
    }
}

extension EnvironmentValues {
    @Entry var ownErrorPages = OwnErrorPages()
}

extension View {
    /// Decides whether the app is offline and tells everything below (Send, the notice, the sidebar's line).
    func offlineState() -> some View { modifier(OfflineStateA()) }

    /// The offline notice above this content (under `offlineState()`).
    func offlineNotice() -> some View { modifier(OfflineShellA()) }
}
