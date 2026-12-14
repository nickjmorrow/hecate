import SharedUI
import SwiftUI

/// What a model picker says: Automatic, or the model chosen, and the model a run really used.
public enum ModelText {
    /// "Automatic", or the chosen model's name; with what it last ran on when that is known and differs.
    public static func label(choice: String?, used: String?) -> String {
        let chosen = ModelName.display(choice ?? "auto")
        guard let used, !used.isEmpty else { return chosen }
        let ran = ModelName.display(used)
        return choice == nil || choice == "auto" ? "Automatic · \(ran)" : chosen == ran ? chosen : "\(chosen) · ran on \(ran)"
    }
}

/// Asks the model picker on screen to open (the keyboard shortcut).
@MainActor @Observable final class ModelPickerRequest {
    static let shared = ModelPickerRequest()
    private(set) var asks = 0
    func ask() { asks += 1 }
}

#if os(macOS)
    /// A's model picker: the model's name in the message box's toolbar; a click (or the shortcut) opens the list,
    /// Automatic first, then each model Claude Code offers with what it is for and its price.
    struct ModelPickerA: View {
        @Environment(HubStore.self) private var store
        /// What the button says.
        let label: String
        /// What the list is for, as its heading ("Model for the orchestrator").
        let title: String
        /// The current choice: "auto" or a model id.
        let choice: String
        /// A line under the list (what the choice applies to).
        var note: String?
        /// A button under the list, e.g. to keep the pick as the project's default.
        var extra: (title: String, action: () -> Void)?
        let pick: (String) -> Void
        /// In the window's toolbar (window-b.html's "Automatic ⌃"): the name and its chevrons only, on the toolbar's own button.
        var inToolbar = false
        @State private var open = false

        /// The picker drawn for the window's toolbar.
        func inWindowToolbar() -> Self {
            var copy = self
            copy.inToolbar = true
            return copy
        }

        var body: some View {
            Button { open.toggle() } label: {
                if inToolbar {
                    HStack(spacing: Space.xs) {
                        Text(label)
                        Image(systemName: "chevron.up.chevron.down").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
                    }
                    .textRole(.callout, weight: .medium).foregroundStyle(LookA.ink)
                    .padding(.horizontal, Space.s)
                    .contentShape(.rect)
                } else {
                    // chat-a.html `.menu-chip`: a 32 pt capsule on the field colour with a hairline.
                    HStack(spacing: Space.xs) {
                        Text(label)
                        Image(systemName: "chevron.up.chevron.down").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
                    }
                    .textRole(.callout, weight: .medium).foregroundStyle(LookA.ink)
                    .padding(.horizontal, Space.m).frame(height: Space.xxl)
                    .background(ThemeColor.field, in: Capsule())
                    .overlay(Capsule().strokeBorder(ThemeColor.line))
                    .contentShape(Capsule())
                }
            }
            .buttonStyle(.plain)
            .help(title)
            .accessibilityLabel("\(title): \(label)")
            .popover(isPresented: $open, arrowEdge: .top) { list }
            .onChange(of: ModelPickerRequest.shared.asks) { open = true }
            .task { await store.loadModels() }
        }

        private var list: some View {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).textRole(.callout, weight: .medium).foregroundStyle(LookA.muted).padding(.horizontal, 10).padding(.bottom, 4)
                row("auto", "Automatic", "Hecate picks per task from the kind and size of the work")
                ForEach(store.models?.models ?? []) { m in row(m.value, m.displayName, m.description) }
                if store.models?.models.isEmpty ?? true {
                    Text("The list of models comes from Claude Code once the runner is up.")
                        .textRole(.caption).foregroundStyle(LookA.muted).padding(.horizontal, 10).padding(.top, 4)
                }
                if let note { Text(note).textRole(.caption).foregroundStyle(LookA.muted).padding(.horizontal, 10).padding(.top, 6) }
                if let extra {
                    Divider().padding(.vertical, 4)
                    Button {
                        open = false
                        extra.action()
                    } label: {
                        Text(extra.title).textRole(.callout, weight: .medium).foregroundStyle(LookA.ink)
                            .padding(.horizontal, 10).padding(.vertical, 6).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(8)
            .frame(width: 340, alignment: .leading)
        }

        private func row(_ value: String, _ name: String, _ about: String) -> some View {
            let on = value == choice || store.models?.models.first(where: { $0.value == value })?.resolvedModel == choice
            return Button {
                open = false
                if !on { pick(value) }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "checkmark").font(LookA.icon(10, .bold)).opacity(on ? 1 : 0)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name).textRole(.body, weight: .medium).foregroundStyle(LookA.ink)
                        Text(about).textRole(.caption).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? .isSelected : [])
        }
    }
#endif
