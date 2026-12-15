import SharedUI
import SwiftUI

#if !os(macOS)
    /// A project's other chats on the phone: "3 working · 1 waiting" with a disclosure (open when one waits, unless he chose),
    /// and under it each worker's mark, name, state and the hub's note. A worker's row opens its chat.
    struct PhoneWorkers: View {
        @Environment(HubStore.self) private var store
        let agents: [ChatAgent]
        /// What he chose for this project (nil: never), which stands whatever waits later.
        var chosen: Bool?
        /// His tap: the new choice.
        var choose: (Bool) -> Void = { _ in }
        /// His tap on a worker's plan count: the list shows its steps.
        var showPlan: (PhonePlanShown) -> Void = { _ in }

        var body: some View {
            let summary = WorkerSummary(agents)
            let open = summary.isOpen(chosen: chosen, holdingPick: false)
            VStack(alignment: .leading, spacing: 4) {
                if let text = summary.text {
                    Button { choose(!open) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "chevron.right").font(LookA.icon(10, .semibold)).rotationEffect(.degrees(open ? 90 : 0))
                            Text(text).textRole(.fine)
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(PhoneLook.time)
                        .padding(.horizontal, 14).padding(.vertical, 5)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .tapTarget { choose(!open) }
                    .accessibilityLabel("\(text). \(open ? "Hide" : "Show") workers")
                }
                if open {
                    ForEach(agents) { agent in
                        NavigationLink(value: PhoneChatRoute.chat(agent.chatId)) {
                            PhoneWorkerRow(agent: agent, asking: agent.question(in: store.inbox), showPlan: showPlan)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    /// One worker under its project: the state's mark, its name, the state in a word and, below, the reason.
    struct PhoneWorkerRow: View {
        let agent: ChatAgent
        /// The question the project has open, for a worker that waits on him.
        var asking: String?
        var showPlan: (PhonePlanShown) -> Void = { _ in }

        var body: some View {
            let worker = agent.workerState
            let note = agent.workerNote(asking: asking)
            HStack(alignment: .top, spacing: 8) {
                PhoneDot(mark: StatusTable.mark(agent), live: agent.state == .working && !agent.queued).padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(agent.title).textRole(.secondary).foregroundStyle(PhoneLook.secondary).lineLimit(1)
                        Spacer(minLength: 6)
                        // Its plan's done/total, only when its worker set one: a tap shows the steps.
                        if let plan = agent.plan {
                            let shown = PhonePlanShown(title: agent.title, plan: plan)
                            PhonePlanCount(shown: shown) { showPlan(shown) }
                        }
                        if worker != .working {
                            Text(worker.word).textRole(.fine, weight: .medium).foregroundStyle(WorkerLook.wordColor(worker))
                        }
                    }
                    if let note {
                        Text(note).textRole(.caption).foregroundStyle(PhoneLook.time).lineLimit(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.leading, 26).padding(.trailing, 12).padding(.vertical, 8)
            .frame(minHeight: TapTargets.minimum)
            .contentShape(.rect)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(agent.title), \(worker.word)\(agent.plan.map { ", \($0.spoken)" } ?? "")\(note.map { ". \($0)" } ?? "")")
            .accessibilityAddTraits(.isButton)
        }
    }

    /// One of a project's other chats (a worker) on the phone: its own conversation, and a box to message it, as the Mac's
    /// chat page has. Reached from the worker's row under its project.
    struct PhoneAgentChat: View {
        @Environment(HubStore.self) private var store
        let chatID: String
        @State private var events: [HubEvent] = []
        @State private var draft = ""

        var body: some View {
            if let agent = store.chat(chatID) {
                let items = Transcript.items(events)
                // Its stored rows, then its replies still being written; a stored reply keeps its live row's identity.
                let lines = TranscriptLine.build(items, events: events, live: store.liveRows(.chat(chatID)))
                let note = agent.workerNote(asking: agent.question(in: store.inbox))
                // Each row's time by its event, looked up once per render rather than searched for per row.
                let times = HubEvent.times(events)
                PhoneChatScroll(trailingKey: "\(events.last { $0.kind == "user_message" || $0.kind == "task_queued" }?.seq ?? 0)", empty: lines.isEmpty && note == nil,
                                emptyTitle: "No conversation yet", emptyMessage: "Type below to message this chat.", arrivals: lines.count) {
                    ForEach(lines) { line in row(line.item ?? .agent(id: 0, text: ""), live: line.live, times: times).arrivesA() }
                    if let note { Text(note).textRole(.caption).foregroundStyle(PhoneLook.muted) }
                } composer: {
                    PhoneComposer(draft: $draft, placeholder: "Message \(agent.title)…", fieldName: "Message to \(agent.title)",
                                  busy: store.sending.contains("message-\(chatID)"), stop: store.stopTurn(state: agent.state, task: agent.task?.id), send: send)
                }
                .phoneChatTitle(title: agent.title, subtitle: agent.workerState.word, dot: StatusTable.mark(agent),
                                live: agent.state == .working && !agent.queued) { EmptyView() }
                .watchesLive(.chat(chatID), store: store)
                .task(id: "\(chatID)-\(store.board?.seq ?? 0)-\(store.board?.epoch ?? "")") {
                    if let client = store.client, let e = try? await client.chatEvents(chat: chatID) { events = e }
                }
            } else {
                EmptyStateA("This chat is over", systemImage: "bubble.left", message: "It no longer shows on the board.") {}
            }
        }

        /// A line: reply text (stored or live) always through the same view; thinking or a tool's input as live rows.
        /// `times`: when each event happened, for a message's quiet date and time (`HubEvent.times`).
        @ViewBuilder private func row(_ item: TranscriptItem, live: LiveRow?, times: [Int: Date]) -> some View {
            if let live, live.kind != .text {
                LiveStatusA(row: live, phone: true)
            } else {
                stored(item, live: live, times: times)
            }
        }

        @ViewBuilder private func stored(_ item: TranscriptItem, live: LiveRow?, times: [Int: Date]) -> some View {
            switch item {
            case let .owner(id, text): UserBubbleA(text: text, time: times[id])
            case let .agent(id, text): AgentBubbleA(source: live.map { .live($0.box) } ?? .fixed(text), time: live == nil ? times[id] : nil, phone: true)
            case let .tool(_, title, result, failed): ToolRowA(symbol: result == nil ? "circle.dotted" : failed ? "xmark" : StepSymbol.forTool(title), title: title, detail: result)
            case let .asked(_, _, _, title, answer): Text(answer.map { "Asked: \(title) · \($0)" } ?? "Asked: \(title)").textRole(.caption).foregroundStyle(PhoneLook.muted)
            case let .verdict(_, passed, text, _): Text("Check \(passed ? "passed" : "failed"): \(text)").textRole(.caption).foregroundStyle(PhoneLook.muted)
            case let .note(_, title, detail, _): Text([title, detail].compactMap { $0 }.joined(separator: ": ")).textRole(.caption).foregroundStyle(PhoneLook.muted)
            }
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft = ""
            Task { if await !store.message(chat: chatID, text: text) { draft = text } }
        }
    }
#endif
