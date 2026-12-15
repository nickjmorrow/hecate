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

/// A navigation bar's subtitle on iPhone: words (as figures when they are an amount or a count), a commit drawn in the
/// mono face after " · ", and what VoiceOver says for it.
struct PhoneSubtitleA: Equatable {
    var text: String?
    /// Tabular figures (`.figureSmall`), for amounts and counts that change.
    var figures = false
    /// A commit's short hash, in the mono face.
    var code: String?
    /// What VoiceOver says, when the words alone don't say what they are ("Usage: …").
    var spoken: String?

    var isEmpty: Bool { (text ?? "").isEmpty && (code ?? "").isEmpty }

    var spokenText: String {
        spoken ?? [text, code.map { "commit \($0)" }].compactMap { $0 }.joined(separator: ", ")
    }

    /// The month's usage under the Chats and More titles: figures, read as "Usage: …". Nil while there is none.
    static func usage(_ line: String?) -> PhoneSubtitleA? {
        line.map { PhoneSubtitleA(text: $0, figures: true, spoken: "Usage: \($0)") }
    }

    /// The Result page's: when it finished ("2h"), then its commit in mono. Nil with neither.
    static func result(finished: String?, commit: String?) -> PhoneSubtitleA? {
        let s = PhoneSubtitleA(text: finished, figures: true, code: commit)
        return s.isEmpty ? nil : s
    }
}

#if !os(macOS)

    /// The title in the navigation bar: what the screen shows marks first (a status symbol, a project's badge), then
    /// the title over a grey subtitle. Read as one heading. The bar's height is fixed, so its text stops growing at
    /// the largest standard Dynamic Type size; past that a long press shows it in the large content viewer.
    struct PhoneTitleA<Leading: View>: View {
        let title: String
        let subtitle: PhoneSubtitleA?
        @ViewBuilder var leading: Leading

        var body: some View {
            HStack(spacing: Space.s) {
                leading
                VStack(alignment: .leading, spacing: 0) {
                    Text(title).textRole(.secondary, weight: .semibold).foregroundStyle(LookA.ink).lineLimit(1)
                    if let subtitle, !subtitle.isEmpty { line(subtitle) }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityShowsLargeContentViewer()
        }

        /// The subtitle's words (as figures when they are amounts or counts), then a commit in the mono face.
        private func line(_ s: PhoneSubtitleA) -> some View {
            HStack(spacing: 0) {
                if let text = s.text { Text(text).textRole(s.figures ? .figureSmall : .caption) }
                if s.text != nil, s.code != nil { Text(" · ").textRole(.caption) }
                if let code = s.code { Text(code).font(LookA.mono(.caption)) }
            }
            .foregroundStyle(LookA.header).lineLimit(1)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(s.spokenText)
        }
    }

    extension View {
        /// The screen's header as the system's inline navigation bar on look A's ground: the title (also the back
        /// button's name on the next screen) and its subtitle. Actions go in the screen's own `.toolbar`.
        func phoneBarA(title: String, subtitle: String? = nil) -> some View {
            phoneBarA(title: title, subtitle: subtitle.map { PhoneSubtitleA(text: $0) }) { EmptyView() }
        }

        /// The same with a subtitle that has figures, a commit or a spoken label of its own.
        func phoneBarA(title: String, subtitle: PhoneSubtitleA?) -> some View {
            phoneBarA(title: title, subtitle: subtitle) { EmptyView() }
        }

        /// The same with marks before the title (a status symbol, a project's badge).
        func phoneBarA(title: String, subtitle: String?, @ViewBuilder leading: () -> some View) -> some View {
            phoneBarA(title: title, subtitle: subtitle.map { PhoneSubtitleA(text: $0) }, leading: leading)
        }

        func phoneBarA(title: String, subtitle: PhoneSubtitleA?, @ViewBuilder leading: () -> some View) -> some View {
            let leading = leading()
            return navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(LookA.window, for: .navigationBar)
                .toolbarBackgroundVisibility(.visible, for: .navigationBar)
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
