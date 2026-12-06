import HecateUI
import SharedUI
import SwiftUI

@main
struct HecateApp: App {
    @State private var store = HubStore()

    init() { SharedTheme.appDefault = .hecate }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .sharedTheme(.hecate)
                .frame(minWidth: 520, minHeight: 480)
                // hecate:// links go to the open window instead of opening another one.
                .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
        }
        .handlesExternalEvents(matching: ["*"])
    }
}
