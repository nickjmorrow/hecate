import SharedUI
import SwiftUI

// The iPhone's one header (polish batch E, finding 9): every screen's title, subtitle, status mark and actions sit in the
// system's navigation bar, drawn in look A's colours, and nothing above the content is drawn by the screen itself. A
// pushed screen used to show an empty system bar with only its back chevron and then the app's own header under it.

/// Where a phone-layout screen's header goes.
enum PhoneChrome {
    // Whether a phone-layout screen draws its own header inside the page. Only on the Mac, where the phone layout is
    // drawn for the tests and there is no navigation bar to hold it; on iPhone the system's bar is the one header.
    #if os(macOS)
        static let drawsOwnHeader = true
    #else
        static let drawsOwnHeader = false
    #endif
}

#if !os(macOS)

    /// The title in the navigation bar: what the screen shows marks first (a status symbol, a project's badge), then
    /// the title over a grey subtitle. Read as one heading.
    struct PhoneTitleA<Leading: View>: View {
        let title: String
        let subtitle: String?
        @ViewBuilder var leading: Leading

        var body: some View {
            HStack(spacing: Space.s) {
                leading
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).textRole(.secondary, weight: .semibold).foregroundStyle(LookA.ink).lineLimit(1)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle).textRole(.caption).foregroundStyle(LookA.header).lineLimit(1)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        }
    }

    extension View {
        /// The screen's header as the system's inline navigation bar on look A's ground: the title (also the back
        /// button's name on the next screen) and its subtitle. Actions go in the screen's own `.toolbar`.
        func phoneBarA(title: String, subtitle: String? = nil) -> some View {
            phoneBarA(title: title, subtitle: subtitle) { EmptyView() }
        }

        /// The same with marks before the title (a status symbol, a project's badge).
        func phoneBarA(title: String, subtitle: String?, @ViewBuilder leading: () -> some View) -> some View {
            let leading = leading()
            return navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(LookA.window, for: .navigationBar)
                .toolbarBackground(.visible, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .principal) { PhoneTitleA(title: title, subtitle: subtitle) { leading } }
                }
        }

        /// A pushed conversation or Result page has its own box or action bar at the bottom: the tab bar steps aside
        /// while it is shown, and comes back on the way out.
        func hidesTabBarA() -> some View {
            toolbar(.hidden, for: .tabBar)
        }
    }

#endif
