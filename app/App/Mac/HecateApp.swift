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
                // Hecate's theme is dark only, so this also keeps the app dark whatever the system appearance.
                .sharedTheme(.hecate)
                .frame(minWidth: 960, minHeight: 600)
                // hecate:// links go to the open window instead of opening another one.
                .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
        }
        .handlesExternalEvents(matching: ["*"])
        // window-b.html: the system's title bar and toolbar, with each page's title, subtitle and actions in it.
        .windowToolbarStyle(.unified)
        .defaultSize(width: 1280, height: 800)
        .commands {
            // View › Toggle Sidebar (⌃⌘S).
            SidebarCommands()
            HecateCommands()
        }

        // ⌘,: automatic reload and the recent update notes.
        Settings {
            UpdatesSettingsA().environment(store).sharedTheme(.hecate)
        }

        MenuBarExtra {
            // The root's theme doesn't reach the menu bar: its own theme, and dark, which `.themeOnly` doesn't set.
            MenuBarMenu().environment(store).themeOnly(.hecate).preferredColorScheme(.dark)
        } label: {
            MenuBarLabel().environment(store)
        }
    }
}
