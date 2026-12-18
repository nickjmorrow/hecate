import Foundation
import SharedUI
import SwiftUI

#if !os(macOS)

    // MARK: The chat screens' header and the orchestrator's pieces

    extension View {
        /// A chat's header, in the system's navigation bar (`phoneBarA`): its status symbol, the project's badge when
        /// the title names a project (`icon`), the title and a grey subtitle. The back button is the bar's own; a
        /// screen's actions (the ⋯ menu) go in its `.toolbar`.
        func phoneChatTitle(title: String, subtitle: String?, dot: StatusMark?, pulse: Bool = false, icon: ProjectRow? = nil) -> some View {
            phoneBarA(title: title, subtitle: subtitle) {
                if let dot { PhoneDot(mark: dot, pulse: pulse) }
                if let icon { ProjectIconA(project: icon, scale: ProjectIconA.titleScale) }
            }
        }
    }

    /// The model menu in the message box (conversation-1.html's iPhone capsule): A's 28 pt chip with the model's name; a
    /// tap opens the menu, Automatic first, then each model Claude Code offers with what it is for (the Mac's list, as a
    /// menu). Its tap target is 44 pt.
    struct PhoneModelMenu: View {
        @Environment(HubStore.self) private var store
        let label: String
        let title: String
        /// "auto" or a model id.
        let choice: String
        var note: String?
        let pick: (String) -> Void

        var body: some View {
            Menu { items } label: { ModelChipLabelA(label: label) }
                .buttonStyle(.plain) // the system's own button look would recolour the label
                .tapTarget(grow: .vertical(top: 8, bottom: 8)) { region in AnyView(Menu { items } label: { region }) }
                .accessibilityLabel("\(title): \(label)")
                .task { await store.loadModels() }
        }

        private var items: some View {
            Section(title) {
                row("auto", "Automatic", "Hecate picks per task from the kind and size of the work")
                ForEach(store.models?.models ?? []) { m in row(m.value, m.displayName, m.description) }
                if let note { Text(note) }
            }
        }

        private func row(_ value: String, _ name: String, _ about: String) -> some View {
            let on = value == choice || store.models?.models.first(where: { $0.value == value })?.resolvedModel == choice
            return Button { if !on { pick(value) } } label: {
                Text(name)
                Text(about)
                if on { Image(systemName: "checkmark") }
            }
        }
    }

    /// The message box (conversation-1.html, direction A's iPhone capsule): a 20-pt-rounded capsule with even padding
    /// holding any file chips, the field (one line, growing to six), and one 32 pt row with the small attach and the
    /// model menu on the left and the round microphone (the main control), Stop and Send on the right. Stop shows while
    /// a task runs, beside Send once he types. While the hub is out of reach the outline is dashed, the microphone goes
    /// and Send is off. Attach shows when the screen gives it `attachments`; the model when it gives `model`.
    struct PhoneComposer: View {
        @Binding var draft: String
        let placeholder: String
        let fieldName: String
        let busy: Bool
        let stop: (() -> Void)?
        let send: () -> Void
        /// The files attached to this message; nil leaves the attach button out.
        var attachments: Binding<[HubClient.OutgoingFile]>?
        var warning: String?
        /// The model menu in the box's row.
        var model: PhoneModelMenu?
        @FocusState private var focused: Bool
        @State private var picking = false
        @State private var attachError: String?
        @State private var dictation = Dictation()
        @Environment(\.hubOffline) private var offline
        @Environment(\.scenePhase) private var scenePhase
        @Environment(HubStore.self) private var store: HubStore?

        private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        private var canSend: Bool { MessageBox.canSend(empty: empty, busy: busy, offline: offline) }

        /// Send, ending any dictation first.
        private func submit() { MessageBox.submit(dictation, send) }

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: ComposerMetrics.phoneRadius, style: .continuous)
            VStack(alignment: .leading, spacing: Space.s) {
                if let warning = attachError ?? warning { Text(warning).textRole(.caption).foregroundStyle(PhoneLook.waiting).padding(.horizontal, Space.xs) }
                DictationStatus(dictation: dictation).padding(.horizontal, Space.xs)
                VStack(alignment: .leading, spacing: ComposerMetrics.phoneGap) {
                    if let files = attachments?.wrappedValue, !files.isEmpty { chips(files) }
                    TextField(fieldName, text: $draft, prompt: Text(MessageBox.prompt(placeholder, offline: offline)).foregroundStyle(PhoneLook.placeholder), axis: .vertical)
                        .textRole(.callout).foregroundStyle(PhoneLook.ink)
                        .lineLimit(1...ComposerMetrics.lines)
                        .focused($focused)
                        .submitLabel(.send)
                        .padding(.horizontal, Space.xxs)
                    controls.frame(height: ComposerMetrics.control)
                }
                .padding(ComposerMetrics.phone)
                .background(PhoneLook.input, in: shape)
                .overlay(ComposerEdgeA(radius: ComposerMetrics.phoneRadius, lit: focused, listening: dictation.isActive, offline: offline).allowsHitTesting(false))
                .opacity(offline ? 0.72 : 1)
                .animate(Motion.press, value: focused)
                .animate(Motion.standard, value: stop == nil)
                .animate(Motion.standard, value: offline)
            }
            .padding(.horizontal, Space.m).padding(.top, Space.xs).padding(.bottom, Space.s)
            .tapTargets()
            .background(PhoneLook.window)
            // He left the chat: the microphone stops.
            .onDisappear { dictation.stop() }
            // The app left the foreground (the system stops its audio): the take ends, so it never shows Listening
            // with nothing listening. The permission prompt's own inactive moment doesn't count.
            .onChange(of: scenePhase) { if Dictation.endsOnLeaving(active: $1 == .active, asking: dictation.isAsking) { dictation.end() } }
            // The hub went out of reach: a take stops (keeping its last words), as nothing can be sent.
            .onChange(of: offline) { if $1 { dictation.stop() } }
            .fileImporter(isPresented: $picking, allowedContentTypes: HubClient.OutgoingFile.pickerTypes, allowsMultipleSelection: true) { result in
                if case let .success(urls) = result { add(urls) }
            }
        }

        /// One row, one baseline: attach and the model on the left; the microphone, Stop and Send on the right.
        private var controls: some View {
            let pick = { picking = true }
            return HStack(spacing: Space.s) {
                HStack(spacing: Space.s - 2) {
                    if attachments != nil {
                        Button(action: pick) {
                            Image(systemName: "plus").font(LookA.icon(13, .medium)).foregroundStyle(PhoneLook.secondary)
                                .frame(width: ComposerMetrics.small, height: ComposerMetrics.small).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .tapTarget(enabled: !offline, action: pick)
                        .disabled(offline)
                        .accessibilityLabel("Attach a file")
                    }
                    if let model { model.disabled(offline) }
                    if let spend = store?.board?.spend { UsageGaugeA(spend: spend) }
                }
                Spacer(minLength: Space.s)
                HStack(spacing: Space.s - 2) {
                    if ComposerMetrics.showsMic(offline: offline, listening: dictation.isActive) { MicButtonA(dictation: dictation, draft: $draft, iconOnly: true) }
                    if let stop {
                        Button(action: stop) { StopSquareA() }
                            .buttonStyle(ActionButtonA(kind: .stop, round: true))
                            .tapTarget(action: stop)
                            .accessibilityLabel("Stop the task")
                            .transition(.opacity)
                    }
                    if stop == nil || !empty {
                        Button(action: submit) { SendArrowA() }
                            .buttonStyle(ActionButtonA(kind: .send))
                            .disabled(!canSend)
                            .tapTarget(enabled: canSend, action: submit)
                            .accessibilityLabel("Send")
                            .transition(.opacity)
                    }
                }
            }
        }

        /// The picked files read in (the hub checks the kinds again from their bytes); too many, too big or unreadable
        /// ones are skipped and said so.
        private func add(_ urls: [URL]) {
            guard let attachments else { return }
            let (files, problems) = HubClient.OutgoingFile.load(urls: urls, alreadyAttached: attachments.wrappedValue.count, alreadyBytes: attachments.wrappedValue.reduce(0) { $0 + $1.data.count })
            attachments.wrappedValue += files
            attachError = problems.isEmpty ? nil : problems.joined(separator: ". ") + "."
        }

        private func chips(_ files: [HubClient.OutgoingFile]) -> some View {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: Space.s) {
                    ForEach(Array(files.enumerated()), id: \.offset) { i, f in
                        FileChipA(name: f.name) {
                            if attachments?.wrappedValue.indices.contains(i) == true { attachments?.wrappedValue.remove(at: i) }
                            attachError = nil
                        }
                    }
                }
            }
            .padding(.horizontal, Space.xxs)
        }
    }
#endif
