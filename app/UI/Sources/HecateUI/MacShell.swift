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

        var body: some View {
            HStack(spacing: 0) {
                SidebarA(pick: $pick, onNew: {
                    pick = .tab(.orchestrator)
                    draft = ""
                })
                Group {
                    switch pick {
                    case .tab(.orchestrator): OrchestratorA(pick: $pick, draft: $draft)
                    case let .project(id): ConversationPane(projectID: id).id(id)
                    case .tab(.graph): MacGraph()
                    case .tab(.board): MacBoard(pick: $pick)
                    case .tab(.inbox): MacInbox()
                    case .tab(.costs): MacCosts()
                    case .tab(.how): MacHowItWorks()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(LookA.window)
            }
            .ignoresSafeArea()
            .background(LookA.window)
            .preferredColorScheme(.dark)
            // A link to a screen (a notification, the inbox badge) moves the pick; a pick of a screen moves the tab.
            .onChange(of: tab, initial: true) {
                // A project's page counts as Board: a link to Board leaves him on it, a link elsewhere moves him.
                if case .project = pick, tab == .board { return }
                if pick != .tab(tab) { pick = .tab(tab) }
            }
            .onChange(of: store.chat, initial: true) { Speaker.shared.heard(store.chat) }
            // Only once the hub has answered (the board and the inbox come together), so what was already waiting
            // at launch is history, not news.
            .onChange(of: store.board == nil ? nil : store.inbox, initial: true) {
                if store.board != nil { Notifier.shared.heard(store.inbox) { store.project($0)?.name } }
            }
            .onAppear { Notifier.shared.openInbox = { pick = .tab(.inbox) } }
            .focusedSceneValue(\.hecateShell, actions)
            .onChange(of: pick) {
                switch pick {
                case let .tab(t): if t != tab { tab = t }
                case .project: if tab != .board { tab = .board }
                }
            }
        }
    }

    extension MacShell {
        /// What the menu bar's shortcuts do here (MacShortcuts.swift).
        var actions: ShellActions {
            var stop: (() -> Void)?
            var retry: (() -> Void)?
            let hasBox = switch pick { case .tab(.orchestrator), .project: true; default: false }
            if case let .project(id) = pick, let p = store.project(id), let task = p.taskId {
                let open = p.state.isLive || p.state == .queued || p.state == .stuck
                if open, !store.sending.contains("stop-\(task)") { stop = { Task { await store.stop(task: task) } } }
                if !open, p.state.canRetry, !store.sending.contains("retry-\(task)") { retry = { Task { await store.retry(task: task) } } }
            }
            return ShellActions(projects: store.board?.projects ?? [], go: { pick = $0 },
                                newRequest: {
                                    pick = .tab(.orchestrator)
                                    draft = ""
                                    BoxFocus.shared.ask()
                                },
                                focusBox: hasBox ? { BoxFocus.shared.ask() } : nil, stop: stop, retry: retry)
        }
    }

    /// The board: goals and projects as a centred column; picking a project opens its conversation.
    private struct MacBoard: View {
        @Environment(HubStore.self) private var store
        @Binding var pick: MacPick

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "Board") {
                    if let n = store.board?.projects.count { Text(n == 1 ? "1 project" : "\(n) projects") }
                }
                ScrollView {
                    if let board = store.board {
                        BoardSections(board: board, selection: Binding(get: { nil }, set: { if let id = $0 { pick = .project(id) } }))
                            .lookScreen(maxWidth: LookA.column).padding(.vertical, Space.l)
                    }
                }
                .overlay {
                    if store.board?.projects.isEmpty ?? false {
                        EmptyState("No projects yet", systemImage: "square.grid.2x2", message: "Projects appear here once the hub knows about them.") {}
                    } else if store.board == nil {
                        LoadingOrError()
                    }
                }
            }
        }
    }

    /// Inbox as one centred column of cards, with "Use all suggestions" in the toolbar line.
    private struct MacInbox: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "Inbox") {
                    if store.inbox.contains(where: { $0.kind == .question }) { UseAllSuggestions() }
                }
                ScrollView { InboxList().lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
                    .overlay {
                        if store.inbox.isEmpty, store.answered.isEmpty, store.board != nil {
                            EmptyState("Nothing waiting", systemImage: "tray", message: "Questions and approvals from your agents show up here.") {}
                        }
                    }
            }
        }
    }

    /// The graph of work, as a centred column.
    private struct MacGraph: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "Work") { Text("What you asked for, and where each task is") }
                ScrollView { GraphContent().lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
            }
        }
    }

    /// The loop and the harness, as a centred column.
    private struct MacHowItWorks: View {
        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "How it works") { EmptyView() }
                ScrollView { HowItWorksContent().lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
            }
        }
    }

    /// Costs in the same shell: Juice drew no Mac Costs, so this is the iPhone B1 Costs as a centred column.
    private struct MacCosts: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: "Costs") {
                    if let spend = store.board?.spend { Text("\(Money.usd(spend.monthUsd)) this month").monospacedDigit() }
                }
                ScrollView {
                    if let board = store.board { CostsContent(board: board).lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
                }
                .overlay { if store.board == nil { LoadingOrError() } }
            }
        }
    }
#endif
