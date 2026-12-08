import HecateUI
import SharedUI
import SwiftUI

@main
struct HecateApp: App {
    @State private var store = HubStore()

    init() {
        // Text drawn as the Juice designs draw it (no font-smoothing thickening), before anything is drawn.
        DesignTextRendering.apply()
        // A new build staged beside this copy goes in before any window opens, and starts in its place.
        if AppUpdate.takeStagedAtLaunch() { exit(0) }
        AppUpdate.shared.start()
        SharedTheme.appDefault = .hecate
        Notifier.setUp()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .sharedTheme(.hecate)
                // Look A is drawn dark only; following a light system appearance turned its titles black on black.
                .preferredColorScheme(.dark)
                .frame(minWidth: 960, minHeight: 600)
                // hecate:// links go to the open window instead of opening another one.
                .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
        }
        .handlesExternalEvents(matching: ["*"])
        // B1 Mac: no title bar; the sidebar holds the window controls and each pane draws its own toolbar line.
        .windowStyle(.hiddenTitleBar)
        .windowBackgroundDragBehavior(.enabled)
        .defaultSize(width: 1280, height: 800)
        .commands { HecateCommands() }

        // ⌘,: automatic reload and the recent update notes.
        Settings {
            UpdatesSettingsA().environment(store).sharedTheme(.hecate)
        }

        MenuBarExtra {
            MenuBarMenu().environment(store)
        } label: {
            MenuBarLabel().environment(store)
        }
    }
}
