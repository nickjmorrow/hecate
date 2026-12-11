#if os(macOS)
    import SharedUI
    import SwiftUI

    /// One chat's conversation (an agent of a project, or a free-standing chat): the sidebar's tree opens it. The same
    /// header, transcript rows and message box as a project's page, but the events are this chat's own, and the header
    /// carries the context used ("62% · 124k / 200k", from the runner's last report) in a pill.
    struct ChatPane: View {
        @Environment(HubStore.self) private var store
        let chatID: String
        @State private var events: [HubEvent] = []
        @State private var draft = ""

        /// What the pane shows of a chat, whichever kind it is: an agent of a project, or a one-off chat (which has no project).
        private struct Shown {
            var title: String
            var crumb: String
            var state: AgentState
            var queued: Bool
            var context: ChatContext?
            /// The project whose questions the chip counts; nil for a one-off chat.
            var projectId: String?
            /// Its open turn's task, which Stop ends (`POST /v1/tasks/:id/stop`).
            var taskId: String?
        }

        private var chat: Shown? {
            if let f = store.freeChat(chatID) {
                return Shown(title: f.title, crumb: "Chat", state: f.state, queued: f.queued, context: f.context, projectId: nil, taskId: f.task?.id)
            }
            guard let c = store.chat(chatID) else { return nil }
            return Shown(title: c.title, crumb: store.project(c.projectId).map { "\($0.name) · Agent" } ?? "Chat", state: c.state, queued: c.queued,
                         context: c.context, projectId: c.projectId, taskId: c.task?.id)
        }

        var body: some View {
            VStack(spacing: 0) {
                if let c = chat {
                    ChatHeaderA(title: c.title, crumb: c.crumb, state: c.state, dot: color(c), live: c.state == .working && !c.queued, context: c.context)
                    transcript(c)
                    let stop = store.stopTurn(state: c.state, task: c.taskId)
                    ComposerA(draft: $draft, placeholder: "Message \(c.title)…", fieldName: "Message to \(c.title)", model: nil,
                              stop: stop, busy: store.sending.contains("message-\(chatID)"),
                              hints: stop == nil ? "Hold right ⌥ to talk" : "Esc to stop this turn · hold right ⌥ to talk",
                              send: send, onEscape: stop, stopLabel: "Stop this turn")
                } else {
                    EmptyStateA("This chat is over", systemImage: "bubble.left", message: "It no longer shows on the board.") {}
                }
            }
            .background(LookA.window)
            .watchesLive(.chat(chatID), store: store)
            .task(id: "\(chatID)-\(store.board?.seq ?? 0)-\(store.board?.epoch ?? "")") {
                if let client = store.client, let e = try? await client.chatEvents(chat: chatID) { events = e }
            }
        }

        private func color(_ c: Shown) -> ThemeExtra {
            switch c.state {
            case .working: LookA.working
            case .waiting: LookA.waiting
            case .done: LookA.done
            }
        }

        private func transcript(_ c: Shown) -> some View {
            let items = Transcript.items(events)
            // Its stored rows, then its replies still being written; a stored reply keeps its live row's identity.
            let lines = TranscriptLine.build(items, events: events, live: store.liveRows(.chat(chatID)))
            // A project's chat counts its project's questions; a one-off chat counts its own, by the chat's id.
            let asked = (store.board?.questions ?? []).filter { q in c.projectId.map { q.projectId == $0 } ?? (q.chatId == chatID) }.count
            return ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 20) {
                        ForEach(lines) { line in
                            TranscriptRow(item: line.item ?? .agent(id: 0, text: ""), project: c.title, resultTask: nil, live: line.live)
                        }
                        if asked > 0 { SyncedQuestionsChipA(count: asked) }
                        Color.clear.frame(height: 0).id("end")
                    }
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 20)
                    .frame(maxWidth: .infinity)
                }
                // New text takes the view down only while he is at the end; his own message always does.
                .followBottom(proxy, force: events.last { $0.kind == "user_message" || $0.kind == "task_queued" }?.seq)
                .overlay {
                    if lines.isEmpty {
                        Text("Type below to start this chat.").font(LookA.text(14)).foregroundStyle(LookA.muted)
                    }
                }
                .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            }
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft = ""
            Task { if await !store.message(chat: chatID, text: text) { draft = text } }
        }
    }

    extension AgentState {
        var word: String {
            switch self {
            case .working: "working"
            case .waiting: "waiting on you"
            case .done: "done"
            }
        }
    }

    /// A chat's header as the design draws it (gen2-B): "Project · Agent" over the title on the left, with the state's mark
    /// before the crumb, and the context pill on the right.
    struct ChatHeaderA: View {
        let title: String
        let crumb: String
        let state: AgentState
        let dot: ThemeExtra
        let live: Bool
        let context: ChatContext?

        var body: some View {
            VStack(spacing: 0) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 5) {
                            DotA(color: dot, live: live).frame(width: 6, height: 6)
                            Text(crumb).font(LookA.text(10)).foregroundStyle(LookA.muted)
                        }
                        Text(title).font(LookA.text(14, .semibold)).foregroundStyle(LookA.white).lineLimit(1).truncationMode(.tail)
                            .accessibilityAddTraits(.isHeader)
                    }
                    Spacer(minLength: 14)
                    if let context { ContextPillA(context: context) }
                }
                .padding(.horizontal, 28)
                .frame(height: LookA.headerHeight)
                .accessibilityElement(children: .contain)
                .accessibilityLabel("\(title), \(crumb), \(state.word)")
                Rectangle().fill(LookA.headerRule).frame(height: 1)
            }
        }
    }

    /// Under the transcript when questions are open: how many are waiting, and that they are on the Board too.
    struct SyncedQuestionsChipA: View {
        let count: Int

        var body: some View {
            HStack(spacing: 6) {
                Image(systemName: "square.grid.2x2").font(LookA.icon(10))
                Text("\(count) open \(count == 1 ? "question" : "questions") synced to Board").font(LookA.text(11, .semibold))
            }
            .foregroundStyle(LookA.ink)
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(LookA.card, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(LookA.cardBorder))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    /// The header's "62% · 124k / 200k" pill.
    struct ContextPillA: View {
        let context: ChatContext

        var body: some View {
            HStack(spacing: 6) {
                if let f = context.fraction {
                    ZStack {
                        Circle().stroke(LookA.rule, lineWidth: 2)
                        Circle().trim(from: 0, to: f).stroke(LookA.working, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
                    }
                    .frame(width: 12, height: 12)
                }
                Text(context.pill).monospacedDigit()
            }
            .font(LookA.text(11, .medium)).foregroundStyle(LookA.secondary)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(StatusLook.headerPill, in: Capsule())
            .overlay(Capsule().strokeBorder(StatusLook.headerPillBorder))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Context used: \(context.pill)")
        }
    }
#endif
