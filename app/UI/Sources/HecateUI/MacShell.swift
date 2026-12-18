#if os(macOS)
    import SharedUI
    import SwiftUI

    /// New Chat (the Chats header's +, the Board's toolbar button and ⌘N): asks the hub once for a free-standing chat,
    /// opens it and puts the keyboard in its box. While the hub is asked, a second press does nothing.
    @MainActor @Observable final class NewChatStarter {
        private(set) var making = false

        func start(_ store: HubStore, open: @escaping (String) -> Void) {
            guard !making else { return }
            making = true
            Task {
                defer { making = false }
                guard let id = await store.newChat() else { return }
                open(id)
                BoxFocus.shared.ask()
            }
        }
    }

    /// The Mac app (design/juice/window-b.html, direction B): a `NavigationSplitView` with the system's sidebar list (glass on
    /// macOS 26; ⌃⌘S or the toolbar's button folds it; it resizes) and the picked page beside it. Each page puts its title,
    /// subtitle and actions in the window's toolbar; look A's colours stay inside the panes.
    struct MacShell: View {
        @Environment(HubStore.self) private var store
        @Binding var tab: AppTab
        @State private var pick: MacPick = .tab(.orchestrator)
        /// What he is writing to the orchestrator, kept while he looks at other screens.
        @State private var draft = ""
        /// The shortcuts list or the project finder, over the window.
        @State private var sheet: MacSheet?
        /// Projects selected in the sidebar, to change their status together.
        @State private var selection: Set<String> = []
        /// The sidebar folded (⌃⌘S, or the toolbar's button), kept with the window across launches.
        @SceneStorage("hecate.sidebarFolded") private var sidebarFolded = false
        private var columns: Binding<NavigationSplitViewVisibility> {
            Binding(get: { sidebarFolded ? .detailOnly : .all }, set: { sidebarFolded = $0 == .detailOnly })
        }
        @Environment(\.undoManager) private var undoManager
        /// Set at once by New Chat, so a second press (or ⌘N held down) before the hub answers makes no second chat.
        @State private var starter = NewChatStarter()

        var body: some View {
            NavigationSplitView(columnVisibility: columns) {
                SidebarA(pick: $pick, selection: $selection, onNew: newChat)
                    .navigationSplitViewColumnWidth(min: LookA.sidebarMinWidth, ideal: LookA.sidebarWidth, max: LookA.sidebarMaxWidth)
            } detail: {
                page
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    // While the hub can't be reached: one notice at the top, and Send off in every message box below it.
                    .offlineNotice()
                    .background(LookA.window)
                    // Above the message box where there is one (as Juice drew it), else at the foot.
                    .statusToastOverBox()
                    // Usage stays in view with the sidebar folded: its gauge moves from the sidebar's foot to the toolbar.
                    .toolbar {
                        if sidebarFolded {
                            ToolbarItem(placement: .navigation) { UsageGaugeA(spend: store.board?.spend) { pick = .tab(.costs) }.help("Usage: open Costs") }
                        }
                    }
            }
            .offlineState()
            // A link to a screen (a notification, the inbox badge) moves the pick; a pick of a screen moves the tab.
            .onChange(of: tab, initial: true) {
                // A project's page counts as Board: a link to Board leaves him on it, a link elsewhere moves him.
                if case .project = pick, tab == .board { return }
                if case .chat = pick, tab == .board { return }
                if pick != .tab(tab) { pick = .tab(tab) }
            }
            .onChange(of: store.chat, initial: true) { Speaker.shared.heard(store.chat) }
            // ⌘Z (Edit › Undo) puts back the last status change, as the toast's Undo does.
            .onChange(of: store.statusUndo?.id) {
                guard let id = store.statusUndo?.id else { return }
                undoManager?.registerUndo(withTarget: store) { s in Task { @MainActor in await s.undoStatus(id) } }
                undoManager?.setActionName("Status Change")
            }
            .onAppear { Notifier.shared.openInbox = { pick = .tab(.inbox) } }
            // Closed: a click on a notification opens a window through the hecate:// link instead.
            .onDisappear { Notifier.shared.openInbox = nil }
            .focusedSceneValue(\.hecateShell, actions)
            // A task's result page, over whatever is shown.
            .sheet(item: Binding(get: { store.openResult }, set: { store.openResult = $0 })) { ResultSheetA(taskId: $0.id).environment(store) }
            .sheet(item: $sheet) { which in
                switch which {
                case .shortcuts: ShortcutsSheet()
                case .finder: ProjectFinder(projects: store.board?.projects ?? []) { pick = .project($0) }
                }
            }
            // After an automatic reload, or a reopened window: back to the screen he was on; a fresh launch: the orchestrator.
            // Read before the first pick is recorded, so the default never overwrites a place that was kept.
            .onAppear { pick = MacPick.start(reloaded: Place.shared.takePick(), lastSeen: Place.shared.pick) }
            .onChange(of: pick) { Place.shared.pick = pick.saved }
            .onChange(of: pick) {
                switch pick {
                case let .tab(t): if t != tab { tab = t }
                case .project, .chat: if tab != .board { tab = .board }
                }
            }
        }
    }

    /// What can sit over the window.
    enum MacSheet: String, Identifiable {
        case shortcuts, finder
        var id: String { rawValue }
    }

    extension MacShell {
        /// The picked page.
        @ViewBuilder private var page: some View {
            switch pick {
            case .tab(.orchestrator): OrchestratorA(pick: $pick, draft: $draft)
            case let .project(id): ConversationPane(projectID: id, back: { pick = .tab(.orchestrator) }).id(id)
            case let .chat(id): ChatPane(chatID: id).id(id)
            case .tab(.graph): MacGraph()
            case .tab(.board): MacBoard(pick: $pick, newChat: newChat)
            case .tab(.inbox): MacInbox()
            case .tab(.ideas): IdeasScreen()
            case .tab(.schedules): SchedulesScreen()
            case .tab(.costs): MacCosts()
            case .tab(.how): MacHowItWorks()
            }
        }

        private var hasBox: Bool { switch pick { case .tab(.orchestrator), .project, .chat: true; default: false } }

        /// New Chat (the sidebar's button and ⌘N): a free-standing chat of his own, opened with the keyboard in its box.
        /// The hub is asked once; while it is, a second press does nothing.
        func newChat() {
            starter.start(store) { pick = .chat($0) }
        }

        /// What a status shortcut acts on: the selected projects, else the one shown.
        private var statusTargets: [String] {
            let ids = (store.board?.projects ?? []).map(\.id)
            if !selection.isEmpty { return ids.filter(selection.contains) }
            if case let .project(id) = pick, ids.contains(id) { return [id] }
            return []
        }

        /// What the menu bar's shortcuts do here (MacShortcuts.swift).
        var actions: ShellActions {
            let stop = store.stopAction(for: pick)
            var retry: (() -> Void)?
            if case let .project(id) = pick, let p = store.project(id), let task = p.taskId {
                let open = p.state.isLive || p.state == .queued || p.state == .stuck
                if !open, p.state.canRetry, !store.sending.contains("retry-\(task)") { retry = { Task { await store.retry(task: task) } } }
            }
            var actions = ShellActions(projects: store.board?.projects ?? [], go: { pick = $0 },
                                       newRequest: newChat,
                                       jumpToProject: { sheet = .finder },
                                       showShortcuts: { sheet = .shortcuts },
                                       focusBox: hasBox ? { BoxFocus.shared.ask() } : nil,
                                       talk: hasBox ? { TalkRequest.shared.ask() } : nil,
                                       pickModel: hasBox ? { ModelPickerRequest.shared.ask() } : nil,
                                       stop: stop, retry: retry)
            inboxActions(&actions)
            let targets = statusTargets
            if !targets.isEmpty, !store.sending.contains("status") {
                actions.setStatus = { status in
                    Task {
                        await store.setStatus(targets, status)
                        selection = []
                    }
                }
                actions.reactivate = {
                    // Back to what its tasks say (done when nothing is running).
                    let rows = targets.compactMap { store.project($0) }
                    Task {
                        for (status, group) in Dictionary(grouping: rows, by: { ProjectStatus.from($0.state) }) {
                            await store.setStatus(group.map(\.id), status)
                        }
                        selection = []
                    }
                }
            }
            return actions
        }

        /// The Inbox keys: moving between waiting items from any screen; answering only on the Inbox, where the item
        /// they act on is marked.
        private func inboxActions(_ actions: inout ShellActions) {
            let waiting = store.inbox.filter { $0.status == .open }
            let ids = waiting.map(\.id)
            guard !ids.isEmpty else { return }
            let onInbox = pick == .tab(.inbox)
            let marked = InboxCursor.marked(ids, InboxCursor.shared.current)
            let move = { (by: Int) in
                InboxCursor.shared.current = InboxCursor.step(ids, from: onInbox ? marked : nil, by: by)
                pick = .tab(.inbox)
            }
            actions.next = { move(1) }
            actions.previous = { move(-1) }
            // Not behind the shortcuts list or the finder, where the marked item can't be seen.
            guard onInbox, sheet == nil, let item = waiting.first(where: { $0.id == marked }), !store.sending.contains(item.id) else { return }
            // One answer per press: a held key repeats, and each repeat would answer the next item unread.
            let answer = { (send: @escaping () async -> Void) in
                guard NSApp.currentEvent?.isARepeat != true else { return }
                InboxCursor.shared.current = InboxCursor.after(ids, answering: item.id)
                Task { await send() }
            }
            // A risky question has no suggestion to use.
            if item.suggestedAnswer != nil { actions.useSuggestion = { answer { await store.useDefault(item) } } }
            guard item.kind == .approval else { return }
            // A risky approval is allowed only by its own button: ⌘⇧A does nothing on it (Deny still works).
            if item.allowsByShortcut { actions.allow = { answer { await store.answer(item, with: "Allow") } } }
            actions.deny = { answer { await store.answer(item, with: "Deny") } }
        }
    }

    /// The board: goals, then project cards in two columns (design/juice/work-board-costs.html, 02); picking a project opens its conversation.
    private struct MacBoard: View {
        @Environment(HubStore.self) private var store
        @Binding var pick: MacPick
        let newChat: () -> Void

        var body: some View {
            Group {
                if let board = store.board {
                    ScrollView {
                        BoardSections(board: board, selection: Binding(get: { nil }, set: { if let id = $0 { pick = .project(id) } }), compact: false)
                    }
                    .overlay {
                        if BoardList.count(board.projects) == 0 {
                            EmptyStateA("No projects yet", systemImage: AppSymbol.board, message: "Projects appear here once the hub knows about them.") {}
                        }
                    }
                } else {
                    LoadingOrError(loading: "Loading board…")
                }
            }
            // window-b.html: "4 open questions · 2 working · $0.28 today" (the month's spend: the hub sends no day's).
            .pageToolbar("Board", subtitle: store.board.map(BoardSubtitle.text)) {
                ToolbarItem {
                    Button(action: newChat) { Label("New Chat", systemImage: AppSymbol.new) }
                        .disabled(store.sending.contains("new-chat"))
                        .help("Start a new chat of its own, not tied to a project (⌘N)")
                }
            }
        }
    }

    /// Inbox as one centred column of cards, with "Use all suggestions" in the toolbar line.
    struct MacInbox: View {
        @Environment(HubStore.self) private var store
        /// False where a scroll view cannot be drawn (the render test).
        var scrolls = true
        var now: Date = .now

        /// updates.html's "2 notices · 1 question": the notes about new versions, then what is waiting (nil when nothing is).
        private var subtitle: String? {
            let n = store.unseenUpdates.count
            let q = store.inbox.filter { $0.kind == .question }.count, a = store.inbox.count - q
            let parts = [n > 0 ? (n == 1 ? "1 notice" : "\(n) notices") : nil,
                         q > 0 ? (q == 1 ? "1 question" : "\(q) questions") : nil,
                         a > 0 ? (a == 1 ? "1 approval" : "\(a) approvals") : nil].compactMap { $0 }
            return parts.isEmpty ? nil : parts.joined(separator: " · ")
        }

        /// The item the Inbox keys act on.
        private var marked: String? {
            InboxCursor.marked(store.inbox.filter { $0.status == .open }.map(\.id), InboxCursor.shared.current)
        }

        private var feed: some View {
            VStack(spacing: 14) {
                UpdateNoticesA()
                InboxList(marked: marked, compact: false, now: now)
            }
            .lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l)
        }

        var body: some View {
            ScrollViewReader { proxy in
                Group {
                    if scrolls { ScrollView { feed } } else { feed.frame(maxHeight: .infinity, alignment: .top) }
                }
                    // A keyboard move scrolls at once: an animated scroll lags behind a held arrow key.
                    .onChange(of: marked) { if let marked { MotionA.instantly { proxy.scrollTo(marked, anchor: .center) } } }
                    // The mark stays on its item: one that arrives at the top doesn't take it over.
                    .onChange(of: marked, initial: true) { if InboxCursor.shared.current != marked { InboxCursor.shared.current = marked } }
            }
                .overlay {
                    if store.inbox.isEmpty, store.notices.isEmpty, store.answered.isEmpty, store.unseenUpdates.isEmpty, store.board?.problems?.isEmpty ?? true,
                       store.board != nil {
                        EmptyStateA("Nothing waiting", systemImage: AppSymbol.inbox, message: "Questions and approvals from your agents show up here.") {}
                    }
                }
                // Settings stays under ⌘, (the app menu), not in this toolbar.
                .pageToolbar("Inbox", subtitle: subtitle) {
                    if store.inbox.contains(where: { $0.kind == .question }) {
                        ToolbarItem { UseAllSuggestions() }
                    }
                }
        }
    }

    /// The graph of work (design/juice/work-board-costs.html, 01): the request and its tasks with each one's place in the loop.
    private struct MacGraph: View {
        @Environment(HubStore.self) private var store

        /// "2 running · 1 finished · 1 failed", from every task.
        private var summary: String? {
            guard let tasks = store.graph?.allTasks, !tasks.isEmpty else { return nil }
            // Typed parts: as one literal of tuples from three filter chains, a slower compiler gives up type-checking it.
            let running: Int = tasks.filter { !$0.ended }.count
            let finished: Int = tasks.filter(\.passed).count
            let failed: Int = tasks.filter(\.failedOrStopped).count
            let counts: [(count: Int, label: String)] = [(running, "running"), (finished, "finished"), (failed, "failed")]
            let parts: [String] = counts.filter { $0.count > 0 }.map { "\($0.count) \($0.label)" }
            return parts.joined(separator: " · ")
        }

        var body: some View {
            ScrollView { GraphContent(compact: false) }
                .pageToolbar("Work", subtitle: summary)
        }
    }

    /// The loop, the models and the harness rules (design/juice/work-board-costs.html, 04).
    private struct MacHowItWorks: View {
        var body: some View {
            ScrollView { HowItWorksContent(compact: false) }
                .pageToolbar("How it works", subtitle: "The loop, models and harness rules")
        }
    }

    /// Costs (design/juice/work-board-costs.html, 03): this month and who pays, then by project, goal and model. The toolbar
    /// carries what the sidebar's usage footer said (the plan's windows, the API key's spend against its cap, with its bar)
    /// and the all-time total.
    private struct MacCosts: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            Group {
                if let board = store.board {
                    ScrollView { CostsContent(board: board, compact: false) }
                } else {
                    LoadingOrError(loading: "Loading costs…")
                }
            }
            .pageToolbar("Costs", subtitle: store.board.map { "All time \(Money.usd($0.spend.totalUsd))" }) {
                if let spend = store.board?.spend, !UsageFooter.lines(spend).isEmpty {
                    ToolbarItem { UsageMeterA(spend: spend) }
                }
            }
        }
    }

    /// The month's usage as the sidebar's footer said it, now in the Costs toolbar: the plan's windows (else what was
    /// measured this month), the API key's spend against its cap if it paid, and a thin bar (the cap while the API key
    /// has paid, else the plan's 5-hour window).
    struct UsageMeterA: View {
        let spend: Board.Spend

        var body: some View {
            VStack(alignment: .trailing, spacing: 3) {
                ForEach(UsageFooter.lines(spend), id: \.self) { line in
                    Text(line).textRole(.figureSmall).foregroundStyle(LookA.secondary).lineLimit(1)
                }
                if let fill = UsageFooter.fill(spend) {
                    ProgressLine(fill, tone: fill >= 1 ? .danger : fill >= 0.8 ? .warning : .done).frame(width: 140)
                }
                // While the plan is used up, it says the API key is paying.
                if spend.billing?.plan == "limited" {
                    Text("Plan limit: the API key pays\(spend.billing?.until.map { " until \($0.formatted(date: .omitted, time: .shortened))" } ?? "")")
                        .textRole(.caption).foregroundStyle(LookA.waiting).lineLimit(1)
                }
            }
            .padding(.horizontal, 8)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Usage: \(UsageFooter.lines(spend).joined(separator: ", "))")
        }
    }

    extension HubStore {
        /// What ⌘. stops on the screen shown, the same thing as that screen's Stop button (whose tooltip names ⌘.): a
        /// project's open task, a worker's or one-off chat's turn, or the orchestrator's running turn. Nil where there
        /// is nothing to stop.
        func stopAction(for pick: MacPick) -> (() -> Void)? {
            switch pick {
            case let .project(id):
                guard let p = project(id), let task = p.taskId else { return nil }
                let open = p.state.isLive || p.state == .queued || p.state == .stuck
                guard open, !sending.contains("stop-\(task)") else { return nil }
                return { Task { await self.stop(task: task) } }
            case let .chat(id):
                if let f = freeChat(id) { return stopTurn(state: f.state, task: f.task?.id) }
                if let c = chat(id) { return stopTurn(state: c.state, task: c.task?.id) }
                return nil
            case .tab(.orchestrator):
                return stopOrchestratorTurn()
            case .tab:
                return nil
            }
        }
    }
#endif
