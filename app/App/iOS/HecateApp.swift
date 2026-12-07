import HecateUI
import SharedUI
import SwiftUI

@main
struct HecateApp: App {
    @State private var store = HubStore()
    @Environment(\.scenePhase) private var scenePhase
    @UIApplicationDelegateAdaptor(PushAppDelegate.self) private var pushDelegate

    init() { SharedTheme.appDefault = .hecate }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .sharedTheme(.hecate)
                // Look A is drawn dark only; following a light system appearance turned its titles black on black.
                .preferredColorScheme(.dark)
                // A notification, with answer buttons, for each new question or approval while Hecate isn't in front.
                // Only once the hub has answered: what was already waiting is history.
                .onChange(of: store.board == nil ? nil : store.inbox, initial: true) {
                    Notifier.shared.heard(store)
                }
                .onChange(of: scenePhase) { if scenePhase == .background { Notifier.shared.enteredBackground() } }
        }
    }
}
