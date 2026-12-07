#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The orchestrator in look A (design/juice/orch-a.html): the header with its open tasks and model; his messages as
    /// bubbles and its replies as flat text; under each request, the tasks it started for it (a tap opens the project)
    /// and any of their approvals, answered in place; and A's message box.
    struct OrchestratorA: View {
        @Environment(HubStore.self) private var store
        @Binding var pick: MacPick
        @Binding var draft: String
        /// The turns showing, for the place kept across an automatic reload; and the one to scroll back to.
        @State private var showing: Set<String> = []
        @State private var resumeAt: String?
        private static let placeKey = "orchestrator"

        private var thinking: Bool { store.chat.awaitsReply }

        private var open: Int {
            let all = (store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])
            return all.filter { !$0.ended }.count
        }

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "Orchestrator", subtitle: open == 0 ? nil : open == 1 ? "1 active task" : "\(open) active tasks",
                        dot: thinking || open > 0 ? LookA.working : LookA.stopped, live: thinking || open > 0) {
                    HStack(spacing: 14) {
                        SpeakerToggle()
                        Text(ModelText.label(choice: store.models?.orchestrator, used: store.models?.orchestratorUsed))
                            .help(store.models?.orchestratorPicked.flatMap { p in p.why.map { "\($0), decided by \(p.engine ?? "the rules")" } } ?? "The model of its last turn")
                    }
                }
                suggestions
                transcript
                ComposerA(draft: $draft, placeholder: "Ask the orchestrator…", fieldName: "Message to the orchestrator",
                          model: ModelPickerA(label: ModelText.label(choice: store.models?.orchestrator, used: nil), title: "Model for the orchestrator",
                                              choice: store.models?.orchestrator ?? "auto",
                                              note: "Automatic: Sonnet, or Opus when a request asks for planning, design or research.") { m in
                              Task { await store.setOrchestratorModel(m) }
                          },
                          busy: store.sending.contains("chat"), hints: "Hold right ⌥ to talk · ⇧↩ new line", send: send,
                          onEscape: { Speaker.shared.stop() })
            }
            .background(LookA.window)
            .task {
                store.graphWatchers += 1
                await store.loadGraph()
                await store.loadSetup()
                await store.loadModels()
            }
            // Its last turn's model shows once the turn has ended.
            .onChange(of: store.chat.count) { Task { await store.loadModels() } }
            .onDisappear { store.graphWatchers -= 1 }
        }

        /// Statuses Hecate suggests (first run, quiet projects, ones set aside that came back), pinned above the chat
        /// until he has accepted or skipped them.
        @ViewBuilder private var suggestions: some View {
            let rows = (store.board?.projects ?? []).compactMap { p in p.suggestion.map { (p, $0) } }
            if !rows.isEmpty {
                SuggestionsCardA(rows: rows)
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 20)
                    .frame(maxWidth: .infinity)
            }
        }

        /// To the end, or once after an automatic reload, back to the turn that was at the top.
        private func scroll(_ proxy: ScrollViewProxy) {
            if let at = resumeAt, turns.contains(where: { $0.id == at }) {
                resumeAt = nil
                proxy.scrollTo(at, anchor: .top)
            } else if resumeAt == nil || !turns.isEmpty {
                // Nothing to go back to (the message is gone): the end, as before.
                resumeAt = nil
                proxy.scrollTo("end", anchor: .bottom)
            }
        }

        private var transcript: some View {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        ForEach(turns) { turn in
                            Group {
                                switch turn {
                                case let .owner(m): UserBubbleA(text: m.text, time: m.at)
                                case let .reply(m): AgentTextA(text: Transcript.styled(m.text))
                                case let .work(_, tasks, steps): TasksForRequest(tasks: tasks, steps: steps, pick: $pick)
                                }
                            }
                            .onScrollVisibilityChange(threshold: 0.3) { seen in
                                if seen { showing.insert(turn.id) } else { showing.remove(turn.id) }
                                Place.shared.anchors[Self.placeKey] = turns.first { showing.contains($0.id) }?.id
                            }
                        }
                        if thinking {
                            Label(store.board?.runner.online == false ? "The runner is off: it will answer once it's back" : "Thinking…",
                                  systemImage: store.board?.runner.online == false ? "pause.circle" : "ellipsis")
                                .font(LookA.text(12)).foregroundStyle(LookA.muted)
                        }
                        Color.clear.frame(height: 0).id("end")
                    }
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 20)
                    .frame(maxWidth: .infinity)
                }
                .overlay {
                    if store.chat.isEmpty {
                        VStack(spacing: 8) {
                            Text("Ask for anything").font(LookA.text(15, .medium)).foregroundStyle(LookA.ink)
                            Text("Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.")
                                .font(LookA.text(14)).foregroundStyle(LookA.muted).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: 420)
                    }
                }
                .onChange(of: store.chat.count) { scroll(proxy) }
                .onChange(of: turns.count) { scroll(proxy) }
                .onChange(of: store.inbox.count) { scroll(proxy) }
                .onAppear {
                    resumeAt = Place.shared.takeAnchor(Self.placeKey)
                    scroll(proxy)
                }
            }
        }

        /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
        /// before his next message.
        private var turns: [Turn] {
            let byRequest = Dictionary((store.graph?.requests ?? []).map { ($0.id, $0.tasks) }, uniquingKeysWith: { a, _ in a })
            var out: [Turn] = []
            var request: String?
            var steps: [ChatMessage] = []
            func close() {
                let tasks = request.flatMap { byRequest[$0] } ?? []
                if !tasks.isEmpty || !steps.isEmpty { out.append(.work(request ?? steps[0].id, tasks, steps)) }
                steps = []
            }
            for m in store.chat {
                if m.isOwner {
                    close()
                    request = m.id
                    out.append(.owner(m))
                } else if m.isStep {
                    steps.append(m)
                } else {
                    out.append(.reply(m))
                }
            }
            close()
            return out
        }

        private enum Turn: Identifiable {
            case owner(ChatMessage)
            case reply(ChatMessage)
            /// One request's tasks and the steps the orchestrator took for it.
            case work(String, [GraphTask], [ChatMessage])

            var id: String {
                switch self {
                case let .owner(m), let .reply(m): m.id
                case let .work(r, _, _): "work-\(r)"
                }
            }
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft = ""
            Speaker.shared.stop()
            Task { if await !store.say(text) { draft = text } }
        }
    }

    /// The tasks started for one request as A's task list, then any approvals or questions they wait on.
    private struct TasksForRequest: View {
        @Environment(HubStore.self) private var store
        let tasks: [GraphTask]
        var steps: [ChatMessage] = []
        @Binding var pick: MacPick

        var body: some View {
            VStack(alignment: .leading, spacing: 14) {
                if !tasks.isEmpty {
                    TaskListA(rows: tasks.map(row), open: { id in
                        if let t = tasks.first(where: { $0.id == id }) { pick = .project(t.projectId) }
                    })
                }
                // What the orchestrator did for this request, folded as A draws tool rows.
                if !steps.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(steps) { ToolRowA(symbol: Self.symbol($0.text), title: $0.text, detail: $0.detail) }
                    }
                }
                // A project has one open task at a time, so an open item of a project whose task here is open is that task's.
                ForEach(store.inbox.filter { item in tasks.contains { !$0.ended && $0.projectId == item.projectId } }) { item in
                    InboxCardA(item: item, source: tasks.first { $0.projectId == item.projectId }?.project)
                }
            }
        }

        /// The drawing's marks: a prompt for an agent started, a tick for progress read.
        static func symbol(_ step: String) -> String {
            if step.hasPrefix("Started") { return "chevron.forward" }
            if step.hasPrefix("Read") || step.hasPrefix("Looked") { return "checkmark" }
            if step.hasPrefix("Stopped") { return "stop" }
            if step.hasPrefix("Asked") { return "questionmark" }
            return "text.bubble"
        }

        private func row(_ t: GraphTask) -> TaskListA.Row {
            let stage = t.current
            let (word, color, live): (String, ThemeExtra, Bool) = switch (stage?.key, stage?.status) {
            case (_, .waiting?): ("waiting on you", LookA.waiting, false)
            case (.done?, .done?): ("done", LookA.done, false)
            case (_, .failed?): ("failed", LookA.failed, false)
            case (_, .halted?): ("stopped", LookA.stopped, false)
            case (.check?, _): ("checking", LookA.working, true)
            case (.work?, .active?): ("working", LookA.working, true)
            default: ("queued", LookA.stopped, false)
            }
            var meta = [word]
            if t.round > 1 { meta.append("round \(t.round)") }
            meta.append(ModelName.display(t.modelUsed ?? t.model ?? "auto"))
            meta.append(Money.usd(t.costUsd))
            return .init(id: t.id, dot: color, live: live, project: t.project, what: t.objective,
                         meta: meta.joined(separator: " · "), quiet: word == "queued")
        }
    }

    /// An open question or approval in A's approval card: the suggested answer first and filled ("Deny (suggested)").
    struct InboxCardA: View {
        @Environment(HubStore.self) private var store
        let item: InboxItem
        let source: String?

        var body: some View {
            ApprovalCardA(title: item.title, source: source, command: item.command) {
                if let image = item.image {
                    PictureView(id: image, maxHeight: 280, radius: LookA.smallRadius, label: "Picture for: \(item.title)")
                }
                if item.options.contains(where: { $0.image != nil }) {
                    // Answers with pictures: a click on a picture answers with it.
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
                        ForEach(ordered.filter { $0.image != nil }, id: \.label) { option in
                            PictureTileA(option: option, suggested: option.label == item.defaultLabel) {
                                Task { await store.answer(item, with: option.label) }
                            }
                            .disabled(store.sending.contains(item.id))
                        }
                    }
                }
            } actions: {
                // When every answer has a picture, the pictures are the answers: no buttons repeating them.
                ForEach(item.options.allSatisfy { $0.image != nil } ? [] : ordered, id: \.label) { option in
                    let suggested = option.label == item.defaultLabel
                    Button(suggested ? "\(option.label) (suggested)" : option.label) {
                        Task { await store.answer(item, with: option.label) }
                    }
                    .buttonStyle(ApprovalButtonA(suggested: suggested))
                    .disabled(store.sending.contains(item.id))
                    .help(option.text)
                }
            }
        }

        private var ordered: [Option] {
            item.options.filter { $0.label == item.defaultLabel } + item.options.filter { $0.label != item.defaultLabel }
        }
    }

    /// One answer's picture with its label under it; the suggested one has a lighter edge. A click answers with it.
    private struct PictureTileA: View {
        let option: Option
        let suggested: Bool
        let pick: () -> Void

        var body: some View {
            Button(action: pick) {
                VStack(alignment: .leading, spacing: 6) {
                    if let image = option.image {
                        PictureView(id: image, maxHeight: 160, radius: LookA.smallRadius, label: "Picture of \(option.label)")
                    }
                    Text(suggested ? "\(option.label) (suggested)" : option.label)
                        .font(LookA.text(12, .medium)).foregroundStyle(suggested ? LookA.ink : LookA.secondary)
                }
                .padding(8)
                .background(LookA.window, in: RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
                    .strokeBorder(suggested ? LookA.ink : LookA.inputBorder))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(option.text.isEmpty ? "Answer \(option.label)" : option.text)
            .accessibilityLabel(option.label)
            .accessibilityHint(suggested ? "Suggested answer. Answers with this picture." : "Answers with this picture.")
        }
    }
#endif
