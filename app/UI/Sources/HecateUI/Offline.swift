import SharedUI
import SwiftUI

extension EnvironmentValues {
    /// True while the hub can't be reached: message boxes turn Send off and say so (set once, by the shell).
    @Entry var hubOffline = false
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

    func body(content: Content) -> some View {
        let offline = store.unreachable
        VStack(spacing: 0) {
            if offline {
                Notice("Can't reach the hub", message: "Messages can't be sent until it is back.", tone: .warning, systemImage: "wifi.slash",
                       actionTitle: "Try again") { Task { await store.refresh() } }
                    .padding(.horizontal, Space.m).padding(.vertical, Space.s)
            }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .environment(\.hubOffline, offline)
    }
}

extension View {
    /// The offline notice above this content, and Send off beneath it while the hub can't be reached.
    func offlineNotice() -> some View { modifier(OfflineShellA()) }
}
