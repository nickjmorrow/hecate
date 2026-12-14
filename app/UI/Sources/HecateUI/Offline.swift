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
}

extension HubStore {
    /// Whether the hub can't be reached: a read failed, or the stream dropped after the app had heard from it once.
    /// Before the first answer the app is only loading, which is not offline.
    var unreachable: Bool { lastError != nil || (board != nil && !live) }
}

/// The one notice at the top of the shell's content while the hub can't be reached, and the environment that turns
/// Send off in every message box under it.
struct OfflineShellA: ViewModifier {
    @Environment(HubStore.self) private var store
    @State private var pages = OwnErrorPages()

    /// The notice shows while the hub can't be reached, unless the page on screen already says so across its full width.
    static func showsNotice(offline: Bool, pageShowsError: Bool) -> Bool { offline && !pageShowsError }

    func body(content: Content) -> some View {
        let offline = store.unreachable
        VStack(spacing: 0) {
            if Self.showsNotice(offline: offline, pageShowsError: !pages.shown.isEmpty) {
                Notice("Can't reach the hub", message: "Messages can't be sent until it is back.", tone: .warning, systemImage: "wifi.slash",
                       actionTitle: "Try again") { Task { await store.refresh() } }
                    .padding(.horizontal, Space.m).padding(.vertical, Space.s)
            }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .environment(\.hubOffline, offline)
        .environment(\.ownErrorPages, pages)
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
    /// The offline notice above this content, and Send off beneath it while the hub can't be reached.
    func offlineNotice() -> some View { modifier(OfflineShellA()) }
}
