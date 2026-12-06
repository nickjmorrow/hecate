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
        }
    }
}
