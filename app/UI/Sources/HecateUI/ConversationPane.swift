#if os(macOS)
    import SharedUI
    import SwiftUI

    /// One agent's conversation in look A (design/juice/orch-a.html, a project's view): A's header with the project's
    /// state, cost and model, and Stop or Retry; the transcript as conversation-1.html's direction A draws it (his
    /// messages and the agent's as bubbles with their time and Copy, a run of tool calls folded into one slim group of
    /// steps, questions and approvals as A's card); and A's message box. Typing to a
    /// running agent hands it the message; with no task open, the text starts a new one. Answers go through the inbox,
    /// as everywhere else: a typed message is only text to the agent and approves nothing.
    struct ConversationPane: View {
        @Environment(HubStore.self) private var store
        let projectID: String
        @State private var feed = ConversationFeed()
        @State private var draft = ""
        /// The files picked for the next message (or the new task it starts).
        @State private var files: [PendingFile] = []
        /// Set when the draft holds a message the agent never read (the task stopped first).
        @State private var returned = false
        /// The model he picked in the box for the next task or a retry; nil: the project's default (a retry keeps its own).
        @State private var nextModel: String?
        /// One of his Claude Code chats, open in a sheet.
        @State private var openChat: ClaudeChat?
        /// The landing whose detail (every file, and Undo) is open, from a Landed row: the sheet is the conversation's own.
        @State private var openLanding: LandingRef?
        /// The project's ship recipe, in a sheet.
        @State private var shipRecipe = false
        /// The older messages above the latest few, shown.
        @State private var showEarlier = false
        private static let shown = 300

        /// Back to the orchestrator: the toolbar's back button (window-b.html puts navigation in the toolbar, not the page).
        var back: (() -> Void)?

        /// `feed` is for the render test: a conversation already read.
        init(projectID: String, feed: ConversationFeed = ConversationFeed(), back: (() -> Void)? = nil) {
            self.projectID = projectID
            self.back = back
            _feed = State(initialValue: feed)
        }

        var body: some View {
            VStack(spacing: 0) {
                if let p = store.project(projectID) {
                    if let suggestion = p.suggestion { SuggestionLineA(project: p, suggestion: suggestion) }
                    // What it is on (or did last), and its next steps only when there are any (src/hub/nownext.ts).
                    NowNextStripA(project: p)
                    transcript(p)
                    composer(p)
                }
            }
            .background(LookA.window)
            .pageToolbar(store.project(projectID)?.name ?? projectID, subtitle: store.project(projectID).map(Self.subtitle)) {
                if let back {
                    ToolbarItem(placement: .navigation) {
                        Button(action: back) { Label("Orchestrator", systemImage: AppSymbol.back).labelStyle(.titleAndIcon) }
                            .help("Back to the orchestrator")
                            .accessibilityLabel("Back to the orchestrator")
                    }
                }
                if let p = store.project(projectID) {
                    // Its icon (the one "Set Icon…" picks) before the title, as the old header had it.
                    ToolbarItem(placement: .navigation) { ProjectIconA(project: p, scale: ProjectIconA.titleScale).accessibilityHidden(true) }
                    toolbarItems(p)
                }
            }
            .task(id: projectID) {
                store.watchProjectChat(projectID, true)
                await store.loadProjectChat(projectID)
                await store.loadGraph()
            }
            .onDisappear { store.watchProjectChat(projectID, false) }
            .sheet(item: $openChat) { ChatSheetA(projectID: projectID, chat: $0).environment(store) }
            .sheet(item: $openLanding) { LandingDetailSheetA(landingId: $0.id).environment(store) }
            .sheet(isPresented: $shipRecipe) { ShipRecipeSheetA(projectId: projectID, projectName: store.project(projectID)?.name ?? projectID).environment(store) }
            .task(id: "\(projectID)-\(store.board?.seq ?? 0)-\(store.board?.epoch ?? "")") {
                guard let client = store.client else { return }
                let seq = store.board?.seq ?? 0
                let epoch = store.board?.epoch
                let plan = feed.plan(project: projectID, boardSeq: seq, epoch: epoch)
                guard let (done, e) = await ConversationFeed.fetch(plan, client: client, project: projectID) else { return }
                if feed.apply(done, project: projectID, boardSeq: seq, epoch: epoch, events: e) { putBackUnsent() }
            }
        }

        private func taskOpen(_ p: ProjectRow) -> Bool { p.state.isLive || p.state == .queued || p.state == .stuck }

        // MARK: Header

        /// The toolbar's subtitle (orch-a.html's header line, now under the title): the task's own word when the status
        /// pill can't say it ("stuck"), how long it has worked and what it has cost.
        static func subtitle(_ p: ProjectRow) -> String {
            let working = p.state == .working || p.state == .checking
            let parts = [extraWord(p), working ? p.stateAt.map { elapsed($0) } : nil, Money.usd(p.costUsd)]
            return parts.compactMap { $0 }.joined(separator: " · ")
        }

        /// The page's actions in the toolbar: its status (a menu), its chats, the ship recipe, Retry, and the latest task's model.
        @ToolbarContentBuilder private func toolbarItems(_ p: ProjectRow) -> some ToolbarContent {
            ToolbarItem { HeaderStatusPillA(project: p) }
            ToolbarItem { ChatsButtonA(projectID: p.id, open: $openChat) }
            ToolbarItem {
                Button { shipRecipe = true } label: { Label("Ship recipe", systemImage: "shippingbox") }
                    .help("The commands that ship this project's finished tasks")
            }
            if let task = p.taskId, !taskOpen(p), p.state.canRetry {
                ToolbarItem {
                    Button {
                        Task {
                            await store.retry(task: task, model: nextModel)
                            nextModel = nil
                        }
                    } label: { Label("Retry", systemImage: "arrow.clockwise").labelStyle(.titleAndIcon) }
                        .disabled(store.sending.contains("retry-\(task)"))
                        .help("Queue the last brief again, on \(ModelName.display(retryModel(p)))")
                }
            }
            // The model the latest task ran on, as the old header showed it; the picker is in the message box.
            if let m = model(p) {
                ToolbarItem { Text(m).textRole(.callout).foregroundStyle(LookA.secondary).help("The latest task's model") }
            }
        }

        /// Where a task row's clock starts. A task waiting on his answer gave up its slot (claimedAt is empty), so it counts from
        /// when it began waiting (the project's stateAt); a running one from when the runner took it up; an older hub that sends
        /// no claimedAt falls back to when the task was made.
        static func clockStart(waiting: Bool, claimedAt: Date?, createdAt: Date, stateAt: Date?) -> Date {
            if waiting, let stateAt { return stateAt }
            return claimedAt ?? createdAt
        }

        /// The task's own word beside the pill ("stuck", "stopped", "capped"), only when the pill doesn't already say it: a
        /// project that follows its tasks has the word in its pill, one with a kept status (done, paused...) does not.
        static func extraWord(_ p: ProjectRow) -> String? {
            guard [.stuck, .stopped, .capped].contains(p.state) else { return nil }
            let word = p.state.label.lowercased()
            return HeaderStatusPillA.word(p).lowercased().contains(word) ? nil : word
        }

        /// "3 min", then "1h 5m": how long it has been in its state.
        static func elapsed(_ since: Date, now: Date = .now) -> String {
            let s = Int(max(0, now.timeIntervalSince(since)))
            return s < 3600 ? "\(max(1, s / 60)) min" : DisplayFormat.duration(seconds: s)
        }

        /// The model the newest task ran on (or is chosen for), as Claude Code names it.
        private func model(_ p: ProjectRow) -> String? {
            p.taskId == nil ? nil : ModelText.label(choice: p.taskModel, used: p.taskModelUsed)
        }

        /// While a task runs, the picker sets the project's default for new tasks. Otherwise it picks the model for
        /// the next task or a retry, and can keep it as the project's default.
        private func picker(_ p: ProjectRow, open: Bool) -> ModelPickerA {
            let byDefault = p.model ?? "auto"
            if open {
                return ModelPickerA(label: "New tasks: \(ModelName.display(byDefault))", title: "Model for \(p.name)'s new tasks",
                                    choice: byDefault, note: "The running task keeps its model; your pick applies to the tasks after it.") { m in
                    Task { await store.setProjectModel(p.id, m) }
                }
            }
            let next = nextModel ?? byDefault
            let keep: (title: String, action: () -> Void)? = next == byDefault ? nil : ("Use \(ModelName.display(next)) for all new tasks in \(p.name)", {
                Task { await store.setProjectModel(p.id, next) }
            })
            var note = "\(p.name)'s default: \(ModelName.display(byDefault))."
            if p.taskId != nil, p.state.canRetry { note += " Retry runs on \(ModelName.display(retryModel(p))) unless you pick another here." }
            return ModelPickerA(label: ModelName.display(next), title: "Model for the next task", choice: next, note: note, extra: keep) { m in
                nextModel = m == byDefault ? nil : m
            }
        }

        /// What Retry runs on: his pick in the box, else the task's own model.
        private func retryModel(_ p: ProjectRow) -> String { nextModel ?? p.taskModel ?? "auto" }

        // MARK: Transcript

        private func transcript(_ p: ProjectRow) -> some View {
            let items = feed.items
            let turns = ChatTurn.build(store.projectChats[projectID] ?? [], graph: store.graph, live: store.liveRows(.projectOrchestrator(projectID)))
            return ScrollViewReader { proxy in
                ScrollView {
                    // Main's turns from before this project had its own orchestrator: the latest stay open, the rest
                    // behind "Show earlier"; a run of tool calls folds into one group of steps.
                    let split = TranscriptFold.split(items, hasTurns: !turns.isEmpty)
                    let shown = showEarlier ? items : split.open
                    let entries = StepGrouping.entries(shown)
                    let open = Transcript.unlisted(store.inbox.filter { $0.projectId == projectID }, shown: shown)
                    LazyVStack(alignment: .leading, spacing: ConvA.gap) {
                        if !split.earlier.isEmpty {
                            Button { showEarlier.toggle() } label: {
                                Text(TranscriptFold.label(earlier: split.earlier.count, expanded: showEarlier))
                                    .textRole(.callout).foregroundStyle(LookA.muted)
                            }
                            .buttonStyle(.plain)
                        }
                        ForEach(entries) { entry in
                            Group {
                                switch entry {
                                case let .item(item):
                                    TranscriptRow(item: item, project: p.name, time: feed.event(item.id)?.at, resultTask: resultTask(item),
                                                  landingId: feed.event(item.id).flatMap(Transcript.landingId), selectedLanding: $openLanding)
                                case let .steps(calls):
                                    StepsGroupA(steps: calls.compactMap {
                                        StepGrouping.line($0, at: feed.event($0.id)?.at, live: p.state.isLive && entry.id == entries.last?.id)
                                    })
                                }
                            }
                            .arrivesA()
                        }
                        // The conversation with this project's own orchestrator: his messages, its replies (a quick edit's result is
                        // posted here as a reply), and the tasks and steps for each request.
                        ForEach(turns) { turn in
                            Group {
                                switch turn {
                                case let .owner(m): UserBubbleA(text: m.text, time: m.at, files: (m.attachments ?? []).map(\.name), id: m.id)
                                case let .suggestion(m): SuggestionMessageA(message: m)
                                case .reply, .live: TurnReplyA(turn: turn)
                                case let .work(_, tasks, steps): TasksForRequest(tasks: tasks, steps: steps, pick: .constant(.project(projectID)), showsInbox: false)
                                }
                            }
                            .arrivesA()
                        }
                        ForEach(open) { InboxCardA(item: $0, source: nil).arrivesA() }
                        waitRow(p).arrivesA()
                        Color.clear.frame(height: 0).id(Self.end)
                    }
                    .arrivalsA(entries.count + turns.count + open.count + (p.state.isLive ? 1 : 0), earlier: showEarlier)
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 20)
                    .frame(maxWidth: .infinity)
                }
                // New text takes the view down only while he is at the end; his own message always does.
                .followBottom(proxy, anchor: Self.end, force: (store.projectChats[projectID] ?? []).last { $0.isOwner || $0.isSuggestion }?.id)
                .watchesLive(.projectOrchestrator(projectID), store: store)
                .overlay {
                    if items.isEmpty, turns.isEmpty {
                        VStack(spacing: 8) {
                            Text("No conversation yet").textRole(.titleSmall, weight: .medium).foregroundStyle(LookA.ink)
                            Text("Ask \(p.name)'s orchestrator for a change: a small edit runs in place, a bigger one becomes a task.")
                                .textRole(.body).foregroundStyle(LookA.muted).multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: 420)
                    }
                }
                .onAppear { scroll(proxy) }
            }
        }

        /// The task a check or a finished task belongs to, for "Open result".
        private func resultTask(_ item: TranscriptItem) -> String? {
            switch item {
            case .verdict: feed.event(item.id)?.taskId
            case let .note(_, _, _, kind) where kind == "task_done": feed.event(item.id)?.taskId
            default: nil
            }
        }

        private static let end = "end"

        private func scroll(_ proxy: ScrollViewProxy) { proxy.scrollTo(Self.end, anchor: .bottom) }

        // MARK: Composer

        private func composer(_ p: ProjectRow) -> some View {
            let open = taskOpen(p)
            var stop: (() -> Void)?
            if open, let task = p.taskId, !store.sending.contains("stop-\(task)") {
                stop = { Task { await store.stop(task: task) } }
            }
            return ComposerA(draft: $draft,
                             placeholder: "Ask \(p.name)'s orchestrator…",
                             fieldName: "Message to \(p.name)'s orchestrator",
                             model: picker(p, open: open),
                             stop: stop,
                             busy: store.sending.contains("message-\(projectID)"),
                             hints: open ? "⌘. to stop the task · hold right ⌥ to talk" : "A small edit runs in place · hold right ⌥ to talk",
                             send: send,
                             warning: returned ? "Not sent: the task stopped before the agent read it. Send it again, or edit it first." : nil,
                             attach: .files($files))
        }

        /// A message the agent never read comes back into the box, once, ahead of anything he has typed since.
        /// The one waiting row at the end: the task working or being checked, or his message on its way to this project's
        /// orchestrator and its answer; "Waiting on you" is not a wait on the agent, so it keeps the still status mark.
        @ViewBuilder
        private func waitRow(_ p: ProjectRow) -> some View {
            if p.state == .waiting {
                HStack(spacing: Space.s) {
                    StatusGlyphA(mark: StatusTable.mark(p.state))
                    Text("Waiting on you")
                }
                .textRole(.body).foregroundStyle(LookA.muted)
            } else if p.state.isLive {
                WaitRowA(text: p.state == .checking ? "Checking the work…" : "Working…")
            } else if store.awaitsReply(projectID), store.liveRows(.projectOrchestrator(projectID)).isEmpty {
                WaitRowA(text: store.waitWord(projectID))
            }
        }

        private func putBackUnsent() {
            guard let unsent = Transcript.unsent(feed.events) else { return }
            let fresh = unsent.seqs.filter { !store.returnedUnsent.contains($0) }
            guard !fresh.isEmpty else { return }
            store.returnedUnsent.formUnion(fresh)
            draft = draft.isEmpty ? unsent.text : unsent.text + "\n\n" + draft
            returned = true
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            let sending = files
            draft = ""
            files = []
            returned = false
            // To this project's orchestrator (POST /v1/chat?scope=): a small edit runs in place, a bigger one becomes a task.
            // In the conversation at once; refused (the hub is down, the text is too long, a file is refused), it stays
            // marked "Not sent" with Retry and Edit.
            let out = sending.map { HubClient.OutgoingFile(name: $0.name, type: $0.type, data: $0.data) }
            Task { if await store.post(text, files: out, chat: projectID) { nextModel = nil } }
        }
    }

    /// One line of the conversation, drawn as look A draws it.
    struct TranscriptRow: View {
        @Environment(HubStore.self) private var store
        let item: TranscriptItem
        let project: String
        /// When it was said or done (the event's time), for a message's quiet date and time.
        var time: Date?
        /// Set on a check's verdict and a finished task: the task whose result "Open result" shows.
        var resultTask: String?
        /// Set on a Landed row: the landing whose detail (every file, and Undo) the row opens.
        var landingId: String?
        /// The conversation's landing sheet: the link sets it.
        var selectedLanding: Binding<LandingRef?> = .constant(nil)
        /// Set when the line is a live stream, not yet stored: reply text draws through the same view as the stored
        /// reply that will take its place (`item` is then `.agent`), and thinking or a tool's input as live rows.
        var live: LiveRow?

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                row
                if let resultTask {
                    Button("Open result") { store.openResult = ResultTarget(resultTask) }
                        .buttonStyle(.plain).textRole(.callout, weight: .medium).foregroundStyle(LookA.working)
                        .padding(.leading, 12)
                }
                if let landingId { LandingLink(landingId: landingId, selected: selectedLanding).padding(.leading, 12) }
            }
        }

        @ViewBuilder private var row: some View {
            if let live, live.kind != .text {
                LiveStatusA(row: live)
            } else {
                stored
            }
        }

        @ViewBuilder private var stored: some View {
            switch item {
            case let .owner(_, text):
                UserBubbleA(text: text, time: time)
            case let .agent(_, text):
                // A live row has no time until it is stored.
                AgentBubbleA(source: live.map { .live($0.box) } ?? .fixed(text), time: live == nil ? time : nil)
            case let .tool(_, title, result, failed):
                ToolRowA(symbol: result == nil ? "circle.dotted" : failed ? "xmark" : StepSymbol.forTool(title), title: title, detail: result)
            case let .asked(_, itemId, approval, title, answer):
                if answer == nil, let open = store.inbox.first(where: { $0.id == itemId }) {
                    InboxCardA(item: open, source: nil)
                } else {
                    ActionCardA(title: title, approval: approval, resolved: AskedText.resolved(approval: approval, answer: answer))
                }
            case let .verdict(_, passed, text, _):
                ToolRowA(symbol: passed ? "checkmark.seal" : "xmark.seal", title: passed ? "Check passed" : "Check failed", detail: text)
            case let .note(_, title, detail, kind):
                ToolRowA(symbol: Self.noteSymbol(kind), title: title, detail: detail)
            }
        }

        private static func noteSymbol(_ kind: String) -> String {
            switch kind {
            case "task_stopped": "stop"
            case "task_done", "landed": "checkmark"
            case "ship_started", "ship_done": "shippingbox"
            default: "exclamationmark.triangle"
            }
        }
    }
#endif
