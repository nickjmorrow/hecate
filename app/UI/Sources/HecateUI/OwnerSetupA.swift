#if os(macOS)
    import SharedUI
    import SwiftUI

    /// What "Agents load your rules and skills" copies, as rows under its switch in Settings (his ask: keep them in
    /// sight): the plain statement that the filter is a heuristic, then the lists of what is copied and what is left out,
    /// so he sees them before turning it on. Each list shows its first few, then how many more.
    struct OwnerSetupFilesA: View {
        @Environment(HubStore.self) private var store
        private static let shown = 5

        var body: some View {
            Text(OwnerSetupText.what).textRole(.callout).foregroundStyle(ThemeColor.dim)
                .fixedSize(horizontal: false, vertical: true)
                .listRowBackground(ThemeColor.card.view)
            Notice("The filter is a heuristic", message: OwnerSetupText.filter, tone: .warning)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            if let preview = store.ownerSetupPreview {
                list(OwnerSetupText.copiedHeading(preview, on: store.ownerSetupOn), preview.files.map { ($0, nil) })
                if !preview.skipped.isEmpty {
                    list(OwnerSetupText.leftOutHeading(preview), preview.skipped.map { ($0.path, $0.reason) })
                }
            }
        }

        @ViewBuilder private func list(_ heading: String, _ rows: [(String, String?)]) -> some View {
            Text(heading).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                .accessibilityAddTraits(.isHeader)
                .listRowBackground(ThemeColor.card.view)
            ForEach(Array(rows.prefix(Self.shown).enumerated()), id: \.offset) { _, row in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(row.0).textRole(.callout).foregroundStyle(ThemeColor.text).lineLimit(1).truncationMode(.middle)
                    if let why = row.1 {
                        Spacer(minLength: 0)
                        Text(why).textRole(.secondary).foregroundStyle(ThemeColor.dim).lineLimit(1)
                    }
                }
                .padding(.leading, 12)
                .listRowBackground(ThemeColor.card.view)
            }
            if rows.count > Self.shown {
                Text("+\(rows.count - Self.shown) more").textRole(.secondary).foregroundStyle(ThemeColor.dim)
                    .padding(.leading, 12)
                    .listRowBackground(ThemeColor.card.view)
            }
        }
    }
#endif
