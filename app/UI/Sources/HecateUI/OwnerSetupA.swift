#if os(macOS)
    import SharedUI
    import SwiftUI

    /// What "Agents load your rules and skills" copies, one drill-in screen of Settings: the plain statement that the
    /// filter is a heuristic, then the lists of what is copied and what is left out, so he sees them before turning it on.
    struct OwnerSetupFilesA: View {
        @Environment(HubStore.self) private var store
        private static let shown = 8

        var body: some View {
            Form {
                Section {
                    Text(OwnerSetupText.what).textRole(.callout).foregroundStyle(ThemeColor.dim)
                        .fixedSize(horizontal: false, vertical: true)
                        .listRowBackground(ThemeColor.card.view)
                    Notice("The filter is a heuristic", message: OwnerSetupText.filter, tone: .warning)
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
                if let preview = store.ownerSetupPreview {
                    list(OwnerSetupText.copiedHeading(preview, on: store.ownerSetupOn), preview.files.map { ($0, nil) })
                    if !preview.skipped.isEmpty {
                        list(OwnerSetupText.leftOutHeading(preview), preview.skipped.map { ($0.path, $0.reason) })
                    }
                }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .listSurface()
            .rowsInList()
            .navigationTitle("What is copied")
        }

        private func list(_ heading: String, _ rows: [(String, String?)]) -> some View {
            Section(heading) {
                ForEach(Array(rows.prefix(Self.shown).enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.0).textRole(.callout).foregroundStyle(ThemeColor.text).lineLimit(1).truncationMode(.middle)
                        if let why = row.1 {
                            Spacer(minLength: 0)
                            Text(why).textRole(.secondary).foregroundStyle(ThemeColor.dim).lineLimit(1)
                        }
                    }
                    .listRowBackground(ThemeColor.card.view)
                }
                if rows.count > Self.shown {
                    Text("+\(rows.count - Self.shown) more").textRole(.secondary).foregroundStyle(ThemeColor.dim)
                        .listRowBackground(ThemeColor.card.view)
                }
            }
        }
    }
#endif
