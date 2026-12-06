#if os(macOS)
    import SharedUI
    import SwiftUI

    /// One agent's conversation, as in B1 Mac's talk design (design/juice/b1-mac-talk.html): a header with its state,
    /// cost and model, and Stop while it runs; the transcript; and a message box. Typing to a running agent hands it
    /// the message; with no task open, the text starts a new one. Questions and approvals are answered in place, through
    /// the same inbox as everywhere else: a typed message is only text to the agent and approves nothing.
    struct ConversationPane: View {
        @Environment(HubStore.self) private var store
        let projectID: String
        @State private var events: [HubEvent] = []
        @State private var draft = ""
        /// Set when the draft holds a message the agent never read (the task stopped first).
        @State private var returned = false
        @FocusState private var typing: Bool
        #if os(macOS)
            @State private var dictation = Dictation()
        #endif

        private static let shown = 300

        var body: some View {
            VStack(spacing: 0) {
                if let p = store.project(projectID) {
                    header(p)
                    transcript(p)
                    Divider().overlay(ThemeColor.line)
                    composer(p)
                }
            }
            .task(id: "\(projectID)-\(store.board?.seq ?? 0)") {
                if let client = store.client, let e = try? await client.latestEvents(project: projectID, count: Self.shown) {
                    events = e
                    putBackUnsent()
                }
            }
            .onAppear { typing = true }
        }

        // MARK: Header

        private func header(_ p: ProjectRow) -> some View {
            PaneBar {
                HStack(spacing: Space.s) {
                    Text("Board / \(p.name)").textRole(.caption).foregroundStyle(ThemeColor.dim)
                    Chip(p.state.label, tone: p.state.tone)
                }
            } trailing: {
                HStack(spacing: Space.m) {
                    Text([Money.usd(p.costUsd), model].compactMap { $0 }.joined(separator: " · "))
                        .textRole(.caption).monospacedDigit().foregroundStyle(ThemeColor.dim)
                    if let task = p.taskId, p.state.isLive || p.state == .queued || p.state == .stuck {
                        Button { Task { await store.stop(task: task) } } label: {
                            HStack(spacing: Space.xs + Space.xxs) {
                                RoundedRectangle(cornerRadius: Space.xxs, style: .continuous).fill(ThemeColor.danger)
                                    .frame(width: Look.dot, height: Look.dot).accessibilityHidden(true)
                                Text("Stop")
                            }
                        }
                        .buttonStyle(CompactButtonStyle(primary: false, small: true))
                            .disabled(store.sending.contains("stop-\(task)"))
                            .help("Stop this task (Esc)")
                    } else if let task = p.taskId, p.state.canRetry {
                        Button { Task { await store.retry(task: task) } } label: { Label("Retry", systemImage: "arrow.clockwise") }
                            .buttonStyle(CompactButtonStyle(primary: false, small: true))
                            .disabled(store.sending.contains("retry-\(task)"))
                    }
                }
            }
        }

        /// The model of the project's latest session, as Claude Code names it.
        private var model: String? {
            (store.board?.spend.recent ?? []).first { $0.projectId == projectID }.map { ModelName.display($0.model) }
        }

        // MARK: Transcript

        private func transcript(_ p: ProjectRow) -> some View {
            let items = Transcript.items(events)
            return ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: Space.l) {
                        ForEach(items) { TranscriptRow(item: $0) }
                        if p.state.isLive {
                            Label(p.state == .checking ? "Checking the work…" : p.state == .waiting ? "Waiting on you" : "Working…", systemImage: p.state.symbol)
                                .textRole(.fine).foregroundStyle(p.state.tint)
                        }
                        Color.clear.frame(height: 0).id(Self.end)
                    }
                    .padding(.horizontal, Space.xxl - Space.xxs)
                    .padding(.vertical, Space.xl)
                }
                .overlay {
                    if items.isEmpty {
                        EmptyState("No conversation yet", systemImage: "bubble.left.and.text.bubble.right",
                                   message: "Type below to give \(p.name) a task.") {}
                    }
                }
                .onChange(of: items.count) { proxy.scrollTo(Self.end, anchor: .bottom) }
                .onAppear { proxy.scrollTo(Self.end, anchor: .bottom) }
            }
        }

        private static let end = "end"

        // MARK: Composer

        private func composer(_ p: ProjectRow) -> some View {
            let taskOpen = p.state.isLive || p.state == .queued || p.state == .stuck
            let busy = store.sending.contains("message-\(projectID)")
            return VStack(alignment: .leading, spacing: Space.xs) {
                HStack(alignment: .bottom, spacing: Space.s) {
                    // The title names the field for VoiceOver; the prompt is what shows. (An accessibilityLabel on this
                    // field crashed the app in AppKit's accessibility code, so the name comes from the field itself.)
                    TextField(taskOpen ? "Message to \(p.name)" : "New task for \(p.name)", text: $draft,
                              prompt: Text(taskOpen ? "Message \(p.name)…" : "New task for \(p.name)…"), axis: .vertical)
                        .textFieldStyle(.plain)
                        .textRole(.callout)
                        .lineLimit(1...8)
                        .focused($typing)
                        .onKeyPress(.return, phases: .down) { press in
                            if press.modifiers.contains(.shift) { return .ignored }
                            send()
                            return .handled
                        }
                        .onExitCommand {
                            if let task = p.taskId, taskOpen { Task { await store.stop(task: task) } }
                        }
                    #if os(macOS)
                        DictationButton(dictation: dictation, draft: $draft)
                    #endif
                    Button(action: send) {
                        Image(systemName: "arrow.up").textRole(.callout, weight: .bold)
                            .frame(width: Space.xl, height: Space.xl)
                            .foregroundStyle(ThemeColor.onAccent)
                            .background(ThemeColor.accent, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                    }
                    .buttonStyle(.pressable)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                    .accessibilityLabel(taskOpen ? "Send" : "Start task")
                }
                .padding(.leading, Space.m)
                .padding(.trailing, Space.s)
                .padding(.vertical, Space.s)
                .background(ThemeColor.field, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(ThemeColor.line))
                if returned {
                    Label("Not sent: the task stopped before the agent read it. Send it again, or edit it first.", systemImage: "arrow.uturn.backward.circle")
                        .textRole(.fine).foregroundStyle(ThemeColor.warning)
                        .padding(.leading, Space.xs)
                }
                #if os(macOS)
                    DictationStatus(dictation: dictation).padding(.leading, Space.xs)
                #endif
                Text(taskOpen ? "↩ to send · ⇧↩ new line · Esc to stop · hold right ⌥ to talk" : "↩ to start a task · ⇧↩ new line · hold right ⌥ to talk")
                    .textRole(.fine).foregroundStyle(ThemeColor.dim)
                    .padding(.leading, Space.xs)
            }
            .padding(.horizontal, Space.xl)
            .padding(.vertical, Space.m)
            #if os(macOS)
                .pushToTalk(dictation, draft: $draft)
            #endif
        }

        /// A message the agent never read comes back into the box, once, ahead of anything he has typed since.
        private func putBackUnsent() {
            guard let unsent = Transcript.unsent(events) else { return }
            let fresh = unsent.seqs.filter { !store.returnedUnsent.contains($0) }
            guard !fresh.isEmpty else { return }
            store.returnedUnsent.formUnion(fresh)
            draft = draft.isEmpty ? unsent.text : unsent.text + "\n\n" + draft
            returned = true
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft = ""
            returned = false
            Task {
                // Refused (the hub is down, or the text is too long): give the text back so nothing is lost.
                if await !store.message(project: projectID, text: text) { draft = text }
            }
        }
    }

    /// One line of the conversation.
    private struct TranscriptRow: View {
        @Environment(HubStore.self) private var store
        let item: TranscriptItem

        var body: some View {
            switch item {
            case let .owner(_, text):
                // Named on a plain container element: a label set on selectable text is what AppKit's accessibility
                // code is suspected of looping on.
                HStack {
                    Spacer(minLength: Space.xxl * 2)
                    Text(text).textRole(.callout).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                        .padding(.horizontal, Space.m + Space.xxs)
                        .padding(.vertical, Space.s + Space.xxs)
                        .background(ThemeColor.card, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(ThemeColor.line))
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("You: \(text)")
            case let .agent(_, text):
                Text(codeSpans(Transcript.styled(text))).textRole(.callout).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            case let .tool(_, title, result, failed):
                StepRow(symbol: result == nil ? "circle.dotted" : failed ? "xmark.circle" : Self.symbol(title),
                        tint: result == nil ? ThemeColor.dim : failed ? ThemeColor.danger : ThemeColor.done,
                        title: title, detail: result)
            case let .asked(_, itemId, approval, title, answer):
                if answer == nil, let open = store.inbox.first(where: { $0.id == itemId }) {
                    AskCard(item: open)
                } else {
                    StepRow(symbol: approval ? "hand.raised" : "questionmark.circle", tint: ThemeColor.info,
                            title: "\(approval ? "Approval" : "Asked you") — \(title)",
                            detail: answer.map { approval ? "You chose \($0)" : "You answered \u{201C}\($0)\u{201D}" } ?? "Withdrawn")
                }
            case let .verdict(_, passed, text, at):
                CheckNote(verdict: Verdict(result: passed ? "pass" : "fail", text: text, at: at))
            case let .note(_, title, detail, kind):
                let tint: ThemeColor = kind == "task_stopped" ? ThemeColor.dim : kind == "task_failed" || kind == "tool_denied" ? ThemeColor.danger : ThemeColor.warning
                StepRow(symbol: kind == "task_stopped" ? "stop.circle" : "exclamationmark.circle", tint: tint, title: title, detail: detail)
            }
        }

        @Environment(\.self) private var environment

        /// Inline code as Juice drew it: monospaced, a size down, on the card color.
        private func codeSpans(_ text: AttributedString) -> AttributedString {
            var out = text
            for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true {
                out[run.range].font = .system(.caption, design: .monospaced)
                out[run.range].backgroundColor = ThemeColor.card.resolve(in: environment)
            }
            return out
        }

        private static func symbol(_ title: String) -> String {
            title.hasPrefix("Edit") || title.hasPrefix("Write") ? "pencil" : "checkmark.circle"
        }
    }

    /// A tool call or a step: an icon, what happened, and a line under it, set off by a rule on the left.
    private struct StepRow: View {
        let symbol: String
        let tint: ThemeColor
        let title: String
        let detail: String?

        var body: some View {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Image(systemName: symbol).textRole(.fine, weight: .semibold).foregroundStyle(tint).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Space.xxs) {
                    Text(title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                    if let detail, !detail.isEmpty { Text(detail).textRole(.fine).foregroundStyle(ThemeColor.dim).lineLimit(2) }
                }
            }
            .padding(.leading, Space.m)
            .overlay(alignment: .leading) { Rectangle().fill(ThemeColor.line).frame(width: 1) }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    /// An open question or approval in the conversation: its title, the exact command, and one button per answer,
    /// the suggested one marked. Answers go through the inbox, as anywhere else.
    private struct AskCard: View {
        @Environment(HubStore.self) private var store
        let item: InboxItem

        private var approval: Bool { item.kind == .approval }

        var body: some View {
            VStack(alignment: .leading, spacing: Space.s + Space.xxs) {
                HStack(spacing: Space.s) {
                    Text(item.title).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text)
                    Spacer(minLength: Space.s)
                    Chip(approval ? "Approval" : "Question", tone: approval ? .danger : .info)
                }
                if let command = item.command {
                    Text(command).mono(.caption).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .insetSurface(compact: true)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Exact command")
                        .accessibilityValue(command)
                }
                HStack(spacing: Space.s) {
                    ForEach(item.options, id: \.label) { option in
                        let suggested = option.label == item.defaultLabel
                        Button { Task { await store.answer(item, with: option.label) } } label: {
                            let ink = suggested ? (approval ? ThemeColor.danger : ThemeColor.accent) : ThemeColor.text
                            HStack(spacing: Space.xs + Space.xxs) {
                                Text(option.label).foregroundStyle(ink)
                                if suggested { Text("Suggested").textRole(.fine).foregroundStyle(ink) }
                            }
                        }
                        .buttonStyle(CompactButtonStyle(primary: false))
                        .overlay {
                            if suggested {
                                RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                                    .strokeBorder(approval ? ThemeColor.danger : ThemeColor.accent)
                            }
                        }
                        .disabled(store.sending.contains(item.id))
                        .help(option.text)
                        .accessibilityHint(suggested ? "Suggested answer" : "")
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface(.compact)
            .overlay {
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .strokeBorder((approval ? ThemeColor.danger : ThemeColor.info).opacity(Notice.outlineOpacity))
            }
        }
    }
#endif
