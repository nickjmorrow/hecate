#if os(macOS)
    import SharedUI
    import SwiftUI

    /// "Your rules and skills" in Settings, as setup-schedules-phone.html draws it: one card with the switch and the dry run's
    /// counts under it. Under the card (his ask: keep them) are the plain statement that the filter is a heuristic and the
    /// lists of what is copied and what is left out, so he sees them before turning it on.
    struct OwnerSetupCardA: View {
        @Environment(HubStore.self) private var store
        private static let shown = 8

        var body: some View {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 16) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(ToolsText.rulesTitle).lookAText(14, .medium, line: 20).foregroundStyle(LookA.ink)
                        Text(ToolsText.rulesHelp(store.ownerSetupPreview)).lookAText(12, line: 18).foregroundStyle(LookA.secondary)
                    }
                    Spacer(minLength: 0)
                    SwitchA(on: store.ownerSetupOn, label: ToolsText.rulesTitle) {
                        Task { await store.setOwnerSetup(!store.ownerSetupOn) }
                    }
                }
                .padding(.horizontal, 15).padding(.vertical, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(UpdatesLook.card, in: RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous).strokeBorder(UpdatesLook.subtleBorder))
                Text(OwnerSetupText.what)
                    .font(LookA.text(12)).foregroundStyle(LookA.secondary).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                Text(OwnerSetupText.filter)
                    .font(LookA.text(12)).foregroundStyle(UpdatesLook.amberLine).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                if let preview = store.ownerSetupPreview {
                    list(OwnerSetupText.copiedHeading(preview, on: store.ownerSetupOn), preview.files.map { ($0, nil) })
                    if !preview.skipped.isEmpty {
                        list(OwnerSetupText.leftOutHeading(preview), preview.skipped.map { ($0.path, $0.reason) })
                    }
                }
            }
        }

        private func list(_ heading: String, _ rows: [(String, String?)]) -> some View {
            VStack(alignment: .leading, spacing: 3) {
                Text(heading).font(LookA.text(12, .medium)).foregroundStyle(UpdatesLook.label)
                ForEach(Array(rows.prefix(Self.shown).enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.0).font(LookA.text(12)).foregroundStyle(UpdatesLook.line).lineLimit(1).truncationMode(.middle)
                        if let why = row.1 { Text(why).font(LookA.text(11)).foregroundStyle(LookA.muted).lineLimit(1) }
                    }
                }
                if rows.count > Self.shown { Text("+\(rows.count - Self.shown) more").font(LookA.text(11)).foregroundStyle(LookA.muted) }
            }
        }
    }
#endif
