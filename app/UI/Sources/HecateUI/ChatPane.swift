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

        private var chat: ChatAgent? { store.chat(chatID) }

        /// "Kiln · Agent", or "Chat" for a free-standing one.
        private func crumb(_ c: ChatAgent) -> String {
            store.project(c.projectId).map { "\($0.name) · Agent" } ?? "Chat"
        }

        var body: some View {
            VStack(spacing: 0) {
                if let c = chat {
                    ChatHeaderA(title: c.title, crumb: crumb(c), state: c.state, dot: color(c), live: c.state == .working && !c.queued, context: c.context)
                    transcript(c)
                    ComposerA(draft: $draft, placeholder: "Message \(c.title)…", fieldName: "Message to \(c.title)", model: nil,
                              busy: store.sending.contains("message-\(chatID)"), hints: "Hold right ⌥ to talk", send: send)
                } else {
                    EmptyStateA("This chat is over", systemImage: "bubble.left", message: "It no longer shows on the board.") {}
                }
            }
            .background(LookA.window)
            .task(id: "\(chatID)-\(store.board?.seq ?? 0)-\(store.board?.epoch ?? "")") {
                if let client = store.client, let e = try? await client.chatEvents(chat: chatID) { events = e }
            }
        }

        private func color(_ c: ChatAgent) -> ThemeExtra {
            switch c.state {
            case .working: LookA.working
            case .waiting: LookA.waiting
            case .done: LookA.done
            }
        }

        private func transcript(_ c: ChatAgent) -> some View {
            let items = Transcript.items(events)
            return ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 20) {
                        ForEach(items) { TranscriptRow(item: $0, project: c.title, resultTask: nil, styled: nil) }
                        let asked = (store.board?.questions ?? []).filter { $0.projectId == c.projectId }.count
                        if asked > 0 { SyncedQuestionsChipA(count: asked) }
                        Color.clear.frame(height: 0).id("end")
                    }
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 20)
                    .frame(maxWidth: .infinity)
                }
                .overlay {
                    if items.isEmpty {
                        Text("Type below to start this chat.").font(LookA.text(14)).foregroundStyle(LookA.muted)
                    }
                }
                .onChange(of: items.count) { proxy.scrollTo("end", anchor: .bottom) }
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
