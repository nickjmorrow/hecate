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
        /// The files picked for the next message.
        @State private var files: [PendingFile] = []
        /// The turns showing, for the place kept across an automatic reload; and the one to scroll back to.
        @State private var showing: Set<String> = []
        @State private var resumeAt: String?
        private static let placeKey = "orchestrator"

        private var thinking: Bool { store.awaitsReply(HubStore.orchestratorDraftKey) }

        private var open: Int {
            let all = (store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])
            return all.filter { !$0.ended }.count
        }

        /// The toolbar's subtitle: its open tasks, or that it is answering.
        private var subtitle: String? {
            if open > 0 { return open == 1 ? "1 active task" : "\(open) active tasks" }
            return nil // its waiting row in the conversation says when it is thinking
        }

        var body: some View {
            VStack(spacing: 0) {
                suggestions
                transcript.clipped()
                ComposerA(draft: $draft, placeholder: "Ask the orchestrator…", fieldName: "Message to the orchestrator",
                          model: ModelPickerA(label: ModelText.label(choice: store.models?.orchestrator, used: nil), title: "Model for the orchestrator",
                                              choice: store.models?.orchestrator ?? "auto",
                                              note: "Automatic: Sonnet, or Opus when a request asks for planning, design or research.") { m in
                              Task { await store.setOrchestratorModel(m) }
                          },
                          stop: stop,
                          busy: store.sending.contains("chat"),
                          hints: stop == nil ? "Hold right ⌥ to talk · ⇧↩ new line" : "⌘. to stop this turn · hold right ⌥ to talk", send: send,
                          onEscape: { Speaker.shared.stop() },
                          attach: .files($files),
                          stopLabel: "Stop the orchestrator")
            }
            .background(LookA.window)
            .pageToolbar("Orchestrator", subtitle: subtitle) {
                ToolbarItem { SpeakerToggle() }
                // The model of its last turn, as the old header showed it; the picker is in the message box.
                ToolbarItem {
                    Text(ModelText.label(choice: store.models?.orchestrator, used: store.models?.orchestratorUsed))
                        .textRole(.callout).foregroundStyle(LookA.secondary)
                        .help(store.models?.orchestratorPicked.flatMap { p in p.why.map { "\($0), decided by \(p.engine ?? "the rules")" } } ?? "The model of its last turn")
                }
            }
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

        /// Stop, as orch-a.html shows it: it ends the orchestrator's own turn, and shows only while the hub says a turn is
        /// running (not the moment he sends, so a quick second click can't land on it).
        /// Its box's Stop; ⌘. does the same here (`HubStore.stopAction(for:)`).
        private var stop: (() -> Void)? { store.stopOrchestratorTurn() }

        /// Statuses Hecate suggests (first run, quiet projects, ones set aside that came back), pinned above the chat
        /// until he has accepted or skipped them.
        @ViewBuilder private var suggestions: some View {
            let rows = (store.board?.projects ?? []).compactMap { p in p.suggestion.map { (p, $0) } }
            if !rows.isEmpty {
                SuggestionsCardA(rows: rows)
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 14).padding(.bottom, 14)
                    .frame(maxWidth: .infinity)
                    // A notice at the top: the conversation starts below it and is cut at its edge, so no text shows
                    // beside or under the card.
                    .background(LookA.window)
                    .overlay(alignment: .bottom) { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                    .zIndex(1)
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
                    VStack(alignment: .leading, spacing: ConvA.gap) {
                        ForEach(turns) { turn in
                            Group {
                                switch turn {
                                case let .owner(m): UserBubbleA(text: m.text, time: m.at, files: (m.attachments ?? []).map(\.name), id: m.id)
                                case let .suggestion(m): SuggestionMessageA(message: m)
                                // A reply and its live row go through one view, so the stored reply takes the live one's place.
                                case .reply, .live: TurnReplyA(turn: turn)
                                case let .work(_, tasks, steps): TasksForRequest(tasks: tasks, steps: steps, pick: $pick)
                                }
                            }
                            .onScrollVisibilityChange(threshold: 0.3) { seen in
                                if seen { showing.insert(turn.id) } else { showing.remove(turn.id) }
                                Place.shared.anchors[Self.placeKey] = turns.first { showing.contains($0.id) }?.id
                            }
                            .arrivesA()
                        }
                        if thinking, store.liveRows(.orchestrator).isEmpty {
                            Group {
                                if store.board?.runner.online == false {
                                    // Not a wait that is moving: a still mark, and why.
                                    Label("The runner is off: it will answer once it's back", systemImage: "pause.circle")
                                        .textRole(.body).foregroundStyle(LookA.muted)
                                } else {
                                    WaitRowA(text: store.waitWord(HubStore.orchestratorDraftKey))
                                }
                            }
                            .arrivesA()
                        }
                        Color.clear.frame(height: 0).id("end")
                    }
                    .arrivalsA(turns.count + (thinking ? 1 : 0))
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 20)
                    .frame(maxWidth: .infinity)
                }
                // A gap above the top of the scrolled text, so it never meets the suggested-status notice's edge.
                .contentMargins(.top, 12, for: .scrollContent)
                // New text takes the view down only while he is at the end; his own message always does.
                .followBottom(proxy, force: store.chat.last(where: \.isOwner)?.id)
                .overlay {
                    if store.chat.isEmpty {
                        VStack(spacing: 8) {
                            Text("Ask for anything").textRole(.titleSmall, weight: .medium).foregroundStyle(LookA.ink)
                            Text("Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.")
                                .textRole(.body).foregroundStyle(LookA.muted).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: 420)
                    }
                }
                .watchesLive(.orchestrator, store: store)
                .onAppear {
                    resumeAt = Place.shared.takeAnchor(Self.placeKey)
                    scroll(proxy)
                }
            }
        }

        /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
        /// before his next message.
        private var turns: [ChatTurn] { ChatTurn.build(store.chat, graph: store.graph, live: store.liveRows(.orchestrator)) }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            let sending = files
            draft = ""
            files = []
            Speaker.shared.stop()
            // In the conversation at once; refused (the hub is down, a file is refused), it stays marked "Not sent" with Retry and Edit.
            let out = sending.map { HubClient.OutgoingFile(name: $0.name, type: $0.type, data: $0.data) }
            Task { _ = await store.post(text, files: out, chat: HubStore.orchestratorDraftKey) }
        }
    }

    /// The tasks started for one request as A's task list, then any approvals or questions they wait on.
    struct TasksForRequest: View {
        @Environment(HubStore.self) private var store
        let tasks: [GraphTask]
        var steps: [ChatMessage] = []
        @Binding var pick: MacPick
        /// False where the page shows the open questions itself (a project's chat lists its own at the end).
        var showsInbox = true

        var body: some View {
            VStack(alignment: .leading, spacing: ConvA.gap) {
                if !tasks.isEmpty {
                    TaskListA(rows: tasks.map(row), open: { id in
                        if let t = tasks.first(where: { $0.id == id }) { pick = .project(t.projectId) }
                    })
                }
                // What the orchestrator did for this request, folded into A's one slim group.
                if !steps.isEmpty { StepsGroupA(steps: steps.map { StepLine($0) }) }
                // A project has one open task at a time, so an open item of a project whose task here is open is that task's.
                ForEach(showsInbox ? store.inbox.filter { item in tasks.contains { !$0.ended && $0.projectId == item.projectId } } : []) { item in
                    InboxCardA(item: item, source: tasks.first { $0.projectId == item.projectId }?.project).arrivesA()
                }
            }
        }

        private func row(_ t: GraphTask) -> TaskListA.Row {
            let stage = t.current
            let (word, color): (String, AnyShapeStyle) = switch (stage?.key, stage?.status) {
            case (_, .waiting?): ("waiting on you", AnyShapeStyle(LookA.waiting))
            case (.done?, .done?): ("done", AnyShapeStyle(LookA.stopped)) // done is the neutral grey, as in StatusTable
            case (_, .failed?): ("failed", AnyShapeStyle(LookA.failed))
            case (_, .halted?): ("stopped", AnyShapeStyle(LookA.stopped))
            case (.check?, _): ("checking", AnyShapeStyle(LookA.working))
            case (.work?, .active?): ("working", AnyShapeStyle(LookA.working))
            default: ("queued", AnyShapeStyle(LookA.stopped))
            }
            // orch-a.html: "working · 3 min · $0.31" and "queued" (a queued task has no cost yet).
            var meta = [word]
            if t.round > 1 { meta.append("round \(t.round)") }
            // Counted from when the runner took the task up (the hub's claimedAt); an older hub that doesn't say falls back to
            // when the task was made.
            if word != "queued", !t.ended {
                let start = ConversationPane.clockStart(waiting: word == "waiting on you", claimedAt: t.claimedAt, createdAt: t.createdAt,
                                                        stateAt: store.project(t.projectId)?.stateAt)
                meta.append(ConversationPane.elapsed(start))
            }
            if t.costUsd > 0 || word != "queued" { meta.append(Money.usd(t.costUsd)) }
            return .init(id: t.id, dot: color, project: t.project, what: t.objective,
                         meta: meta.joined(separator: " · "), quiet: word == "queued")
        }
    }
#endif
