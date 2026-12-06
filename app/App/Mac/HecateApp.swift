import HecateUI
import SharedUI
import SwiftUI

@main
struct HecateApp: App {
    @State private var store = HubStore()

    init() {
        SharedTheme.appDefault = .hecate
        Notifier.setUp()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .sharedTheme(.hecate)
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

        MenuBarExtra {
            MenuBarMenu().environment(store)
        } label: {
            MenuBarLabel().environment(store)
        }
    }
}
