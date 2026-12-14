#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The Mac app in look A (design/juice/orch-a.html): A's sidebar (the orchestrator, every project with its state,
    /// Inbox, Work, Board and How it works, and the month's costs at the foot) and the picked screen beside it. The
    /// window has no title bar; each screen draws A's header line.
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
        @Environment(\.undoManager) private var undoManager
        /// Set at once by New Chat, so a second press (or ⌘N held down) before the hub answers makes no second chat.
        @State private var makingChat = false

        var body: some View {
            HStack(spacing: 0) {
                SidebarA(pick: $pick, selection: $selection, onNew: newChat)
                Group {
                    switch pick {
                    case .tab(.orchestrator): OrchestratorA(pick: $pick, draft: $draft)
                    case let .project(id): ConversationPane(projectID: id, back: { pick = .tab(.orchestrator) }).id(id)
                    case let .chat(id): ChatPane(chatID: id).id(id)
                    case .tab(.graph): MacGraph()
                    case .tab(.board): MacBoard(pick: $pick)
                    case .tab(.inbox): MacInbox()
                    case .tab(.ideas): IdeasScreen()
                    case .tab(.schedules): SchedulesScreen()
                    case .tab(.costs): MacCosts()
                    case .tab(.how): MacHowItWorks()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                // While the hub can't be reached: one notice at the top, and Send off in every message box below it.
                .offlineNotice()
                .background(LookA.window)
                // Above the message box where there is one (as Juice drew it), else at the foot.
                .statusToastOverBox()
            }
            .offlineState()
            .ignoresSafeArea()
            .background(LookA.window)
            .preferredColorScheme(.dark)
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
        private var hasBox: Bool { switch pick { case .tab(.orchestrator), .project, .chat: true; default: false } }

        /// New Chat (the sidebar's button and ⌘N): a free-standing chat of his own, opened with the keyboard in its box.
        /// The hub is asked once; while it is, a second press does nothing.
        func newChat() {
            guard !makingChat else { return }
            makingChat = true
            Task {
                defer { makingChat = false }
                guard let id = await store.newChat() else { return }
                pick = .chat(id)
                BoxFocus.shared.ask()
            }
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
            var stop: (() -> Void)?
            var retry: (() -> Void)?
            if case let .project(id) = pick, let p = store.project(id), let task = p.taskId {
                let open = p.state.isLive || p.state == .queued || p.state == .stuck
                if open, !store.sending.contains("stop-\(task)") { stop = { Task { await store.stop(task: task) } } }
                if !open, p.state.canRetry, !store.sending.contains("retry-\(task)") { retry = { Task { await store.retry(task: task) } } }
            }
            // A worker's or one-off chat: ⌘. stops that turn (the chat box's own hint says so).
            if case let .chat(id) = pick {
                if let f = store.freeChat(id) { stop = store.stopTurn(state: f.state, task: f.task?.id) }
                else if let c = store.chat(id) { stop = store.stopTurn(state: c.state, task: c.task?.id) }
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
            actions.allow = { answer { await store.answer(item, with: "Allow") } }
            actions.deny = { answer { await store.answer(item, with: "Deny") } }
        }
    }

    /// The board: goals, then project cards in two columns (design/juice/work-board-costs.html, 02); picking a project opens its conversation.
    private struct MacBoard: View {
        @Environment(HubStore.self) private var store
        @Binding var pick: MacPick

        var body: some View {
            VStack(spacing: 0) {
                PageHeaderA(title: "Board", subtitle: "Goals and live status across your projects") { Text("Pick a project to open its chat") }
                if let board = store.board {
                    ScrollView {
                        BoardSections(board: board, selection: Binding(get: { nil }, set: { if let id = $0 { pick = .project(id) } }), compact: false)
                    }
                    .overlay {
                        if BoardList.count(board.projects) == 0 {
                            EmptyStateA("No projects yet", systemImage: "square.grid.2x2", message: "Projects appear here once the hub knows about them.") {}
                        }
                    }
                } else {
                    LoadingOrError(loading: "Loading board…")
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
            VStack(spacing: 0) {
                HeaderA(title: "Inbox", subtitle: subtitle) {
                    HStack(spacing: 12) {
                        if store.inbox.contains(where: { $0.kind == .question }) { UseAllSuggestions() }
                        SettingsButtonA()
                    }
                }
                ScrollViewReader { proxy in
                    Group {
                        if scrolls { ScrollView { feed } } else { feed.frame(maxHeight: .infinity, alignment: .top) }
                    }
                        .onChange(of: marked) { if let marked { withAnimation { proxy.scrollTo(marked, anchor: .center) } } }
                        // The mark stays on its item: one that arrives at the top doesn't take it over.
                        .onChange(of: marked, initial: true) { if InboxCursor.shared.current != marked { InboxCursor.shared.current = marked } }
                }
                    .overlay {
                        if store.inbox.isEmpty, store.notices.isEmpty, store.answered.isEmpty, store.unseenUpdates.isEmpty, store.board?.problems?.isEmpty ?? true,
                           store.board != nil {
                            EmptyStateA("Nothing waiting", systemImage: "tray", message: "Questions and approvals from your agents show up here.") {}
                        }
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
            VStack(spacing: 0) {
                PageHeaderA(title: "Work", subtitle: "What you asked for, and the tasks the orchestrator started") { if let summary { Text(summary) } }
                ScrollView { GraphContent(compact: false) }
            }
        }
    }

    /// The loop, the models and the harness rules (design/juice/work-board-costs.html, 04).
    private struct MacHowItWorks: View {
        var body: some View {
            VStack(spacing: 0) {
                PageHeaderA(title: "How it works", subtitle: "The loop every task goes round, your current settings, models, and harness rules") { EmptyView() }
                ScrollView { HowItWorksContent(compact: false) }
            }
        }
    }

    /// Costs (design/juice/work-board-costs.html, 03): this month and who pays, then by project, goal and model.
    private struct MacCosts: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                PageHeaderA(title: "Costs", subtitle: "Monthly spend, cap, and breakdown") {
                    if let spend = store.board?.spend {
                        HStack(spacing: 4) {
                            Text("All time")
                            Text(Money.usd(spend.totalUsd)).font(LookA.mono(12, .medium)).foregroundStyle(LookA.ink)
                        }
                    }
                }
                if let board = store.board {
                    ScrollView { CostsContent(board: board, compact: false) }
                } else {
                    LoadingOrError(loading: "Loading costs…")
                }
            }
        }
    }
#endif
