import SwiftUI

private struct TabIsVisibleKey: EnvironmentKey { static let defaultValue = true }

extension EnvironmentValues {
    /// False for a phone tab that is kept alive but not shown (RootView keeps all four in a ZStack). A screen in it must
    /// not poll or refresh while this is false; it starts again when the tab shows.
    var tabIsVisible: Bool {
        get { self[TabIsVisibleKey.self] }
        set { self[TabIsVisibleKey.self] = newValue }
    }
}

/// One screen's hold on the store's graph polling: counted while it is on screen and its tab is shown, released when
/// either stops. Never counts twice and never releases what it did not take.
@MainActor struct GraphWatch {
    private(set) var counted = false

    mutating func update(wanted: Bool, store: HubStore) {
        if wanted, !counted { store.graphWatchers += 1 } else if !wanted, counted { store.graphWatchers -= 1 }
        counted = wanted
    }
}

private struct WatchesGraph: ViewModifier {
    @Environment(HubStore.self) private var store
    @Environment(\.tabIsVisible) private var tabIsVisible
    @State private var onScreen = false
    @State private var watch = GraphWatch()

    func body(content: Content) -> some View {
        content
            .onAppear { onScreen = true; watch.update(wanted: tabIsVisible, store: store) }
            .onDisappear { onScreen = false; watch.update(wanted: false, store: store) }
            .onChange(of: tabIsVisible) { watch.update(wanted: onScreen && tabIsVisible, store: store) }
    }
}

extension View {
    /// Keeps the graph read live while this screen is on screen in a visible tab.
    func watchesGraph() -> some View { modifier(WatchesGraph()) }
}
