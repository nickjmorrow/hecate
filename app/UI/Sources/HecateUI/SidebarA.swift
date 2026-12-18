#if os(macOS)
    import SharedUI
    import SwiftUI

    /// What the Mac's main column shows: the orchestrator, one project's conversation, one chat's, or one of the other screens.
    enum MacPick: Hashable {
        case tab(AppTab)
        case project(String)
        /// One chat's own conversation: a project's other chat (an agent), or a free-standing one.
        case chat(String)

        /// As kept across an automatic reload.
        var saved: String {
            switch self {
            case let .tab(t): "tab:\(t.rawValue)"
            case let .project(id): "project:\(id)"
            case let .chat(id): "chat:\(id)"
            }
        }

        /// The project it opens, if it is a project.
        var projectID: String? {
            if case let .project(id) = self { id } else { nil }
        }

        /// What a window opens on: the place the last build kept as it reloaded, else where this copy of the app last
        /// was (a window that was closed and reopened), else the orchestrator (a fresh launch).
        static func start(reloaded: String?, lastSeen: String?) -> MacPick {
            (reloaded.flatMap(MacPick.init(saved:)) ?? lastSeen.flatMap(MacPick.init(saved:))) ?? .tab(.orchestrator)
        }

        init?(saved: String) {
            if saved.hasPrefix("project:") {
                self = .project(String(saved.dropFirst(8)))
            } else if saved.hasPrefix("chat:") {
                self = .chat(String(saved.dropFirst(5)))
            } else if saved.hasPrefix("tab:"), let t = AppTab(rawValue: String(saved.dropFirst(4))) {
                self = .tab(t)
            } else { return nil }
        }
    }

    /// The sidebar list's selection, as the window's pick (the page shown) and the projects selected to change together.
    /// The list itself is the system's: a click picks one row, ⌘-click and ⇧-click select several, the arrow keys move.
    enum SidebarSelection {
        /// What the list shows selected: the projects picked to change together, else the page shown.
        static func shown(pick: MacPick, selection: Set<String>) -> Set<MacPick> {
            selection.isEmpty ? [pick] : Set(selection.map { MacPick.project($0) })
        }

        /// After the list changed its selection from `old` to `new`: one row opens its page; two projects or more are
        /// selected together and the page stays; a ⌘-click that adds a screen or a chat opens that row alone; a ⇧-click
        /// range that adds several screens or chats opens the first of them in the list's `order` (the page stays when
        /// none is in it); nothing selected (a click on empty space, or ⌘-click on the only row) keeps the page.
        static func apply(_ new: Set<MacPick>, old: Set<MacPick>, pick: MacPick, order: [MacPick] = []) -> (pick: MacPick, selection: Set<String>) {
            if new.count == 1, let only = new.first { return (only, []) }
            guard !new.isEmpty else { return (pick, []) }
            let projects = Set(new.compactMap(\.projectID))
            if projects.count > 1 { return (pick, projects) }
            let added = new.subtracting(old)
            if added.count > 1 { return (order.first(where: added.contains) ?? pick, []) }
            return (added.first ?? pick, [])
        }
    }

    /// The PROJECTS header: its filter button (the symbol alone until a status is picked) opens the strip under it.
    struct ProjectsHeaderA: View {
        let filter: ProjectStatus?
        @Binding var filterOpen: Bool
        let canFilter: Bool

        var body: some View {
            HStack {
                Text("Projects")
                Spacer()
                if canFilter {
                    Button { filterOpen.toggle() } label: {
                        Label(filter.map { "Filter: \($0.short)" } ?? "Filter", systemImage: AppSymbol.filter)
                            .labelStyle(filter == nil ? AnyLabelStyle(.iconOnly) : AnyLabelStyle(.titleAndIcon))
                            .foregroundStyle(filter == nil && !filterOpen ? LookA.secondary : ThemeColor.accent)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .help("Show only the projects in one status")
                    .accessibilityLabel(filter.map { "Filter, showing \($0.label)" } ?? "Filter projects by status")
                }
            }
        }
    }

    /// The CHATS header: its + starts a one-off chat (⌘N does the same); off while one is being started.
    struct ChatsHeaderA: View {
        let sending: Bool
        let onNew: () -> Void

        var body: some View {
            HStack {
                Text("Chats")
                Spacer()
                Button(action: onNew) {
                    Image(systemName: AppSymbol.new).foregroundStyle(LookA.secondary).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(sending)
                .help("Start a new chat of its own, not tied to a project (⌘N)")
                .accessibilityLabel("New chat")
            }
        }
    }

    /// The Mac sidebar (design/juice/window-b.html, direction B): the system's sidebar list, glass on macOS 26, that
    /// collapses (⌃⌘S, or the toolbar's button) and resizes. Orchestrator, Board, Inbox and Ideas; PROJECTS, each with its
    /// status symbol and what it is on under its name; CHATS (only its + while there are none); WORKSPACE: Schedules, Work,
    /// Costs and How it works as rows. The month's usage moved to the Board's subtitle and the Costs page.
    struct SidebarA: View {
        @Environment(HubStore.self) private var store
        @Environment(\.hubOffline) private var offline
        @Binding var pick: MacPick
        /// Projects selected for a change of status together (⌘-click or ⇧-click).
        @Binding var selection: Set<String>
        /// New Chat: a free-standing chat of his own.
        let onNew: () -> Void
        @State private var filter: ProjectStatus?
        @State private var filterOpen = false
        @AppStorage("hecate.archivedOpen") private var archivedOpen = false
        /// What he chose for a project's chats (shown or folded); it stands. With no choice: shown when one waits, else folded.
        @State private var chosen: [String: Bool] = [:]
        @State private var hoverInbox = false
        @State private var confirmingInbox = false

        /// `filterOpen` starts the sidebar with its filter strip open (tests and renders).
        init(pick: Binding<MacPick>, selection: Binding<Set<String>>, onNew: @escaping () -> Void, filterOpen: Bool = false) {
            _pick = pick
            _selection = selection
            self.onNew = onNew
            _filterOpen = State(initialValue: filterOpen)
        }

        var body: some View {
            ScrollViewReader { proxy in
                List(selection: listSelection) {
                    Section {
                        orchestratorRow
                        boardRow
                        inboxRow
                        ideasRow
                    }
                    Section { projects } header: { projectsHeader }
                    Section { chats } header: { chatsHeader }
                    Section {
                        navRow(.schedules, "Schedules", AppSymbol.schedules, badge: store.schedules.count)
                        navRow(.graph, "Work", AppSymbol.work)
                        navRow(.costs, "Costs", AppSymbol.costs)
                        navRow(.how, "How it works", AppSymbol.how)
                    } header: {
                        Text("Workspace")
                    }
                }
                .listStyle(.sidebar)
                // A project or chat that comes or goes slides in or out; the first load and a filter come at once.
                .arrivals(rowOrder, ready: store.board != nil)
                // The selection's fill is the theme's accent, not the Mac's own accent colour.
                .tint(ThemeColor.accent)
                .sidebarScrollEdge()
                .onExitCommand { selection = [] }
                .safeAreaInset(edge: .bottom, spacing: 0) { foot }
                // The page shown keeps its row in sight: a window that reopens on a project far down the list (the kept
                // place), or a page opened from elsewhere (⌘1–⌘9, a link). Again once the row is listed (a project's row
                // comes with the board).
                .onChange(of: "\(pick.saved)|\(rowOrder.contains(pick))", initial: true) {
                    if rowOrder.contains(pick) { proxy.scrollTo(pick) }
                }
            }
        }

        private var listSelection: Binding<Set<MacPick>> {
            Binding(get: { SidebarSelection.shown(pick: pick, selection: selection) }, set: { new in
                let next = SidebarSelection.apply(new, old: SidebarSelection.shown(pick: pick, selection: selection), pick: pick, order: rowOrder)
                if next.pick != pick { pick = next.pick }
                if next.selection != selection { selection = next.selection }
            })
        }

        /// The rows top to bottom, as the list draws them (a project's agents under it, whether or not they are folded).
        private var rowOrder: [MacPick] {
            let (shown, archived) = SidebarOrder.split(store.board?.projects ?? [], filter: filter)
            let projects = (shown + archived).flatMap { p in [MacPick.project(p.id)] + (p.agents ?? []).map { MacPick.chat($0.chatId) } }
            let chats = (store.board?.chats ?? []).map { MacPick.chat($0.chatId) }
            let top: [MacPick] = [.tab(.orchestrator), .tab(.board), .tab(.inbox), .tab(.ideas)]
            let bottom: [MacPick] = [.tab(.schedules), .tab(.graph), .tab(.costs), .tab(.how)]
            return top + projects + chats + bottom
        }

        // MARK: Pinned

        /// A screen's row: its symbol (one tint, the secondary grey) and its name, and what it says on the right.
        /// The list's selection reads the tag, so it is the row's last modifier.
        private func navRow(_ tab: AppTab, _ title: String, _ symbol: String, badge: Int = 0, onHover: @escaping (Bool) -> Void = { _ in },
                            @ViewBuilder meta: () -> some View = { EmptyView() }) -> some View {
            HStack(spacing: 6) {
                Label { RowTitleA(title: title) } icon: {
                    Image(systemName: symbol).foregroundStyle(LookA.secondary)
                }
                Spacer(minLength: 6)
                meta()
            }
            .onHover(perform: onHover)
            .accessibilityElement(children: .combine)
            .badge(badge)
            .id(MacPick.tab(tab))
            .tag(MacPick.tab(tab))
        }

        private var orchestratorRow: some View {
            // Blue while it is answering or any task it started is open, as its toolbar says.
            let thinking = store.awaitsReply(HubStore.orchestratorDraftKey)
            let open = ((store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])).contains { !$0.ended }
            return navRow(.orchestrator, "Orchestrator", AppSymbol.orchestrator) {
                // How far its plan for his work has got ("3/8"), only when it has one.
                StrainMarkA(strain: store.board?.orchestrator?.strain)
                PlanCountA(plan: store.board?.orchestrator?.plan, title: "Orchestrator", strain: store.board?.orchestrator?.strain)
                // The same still status mark a working project's row has: the moving dots are kept for the waits in a conversation.
                if thinking || open { StatusGlyphA(mark: StatusTable.mark(ProjectState.working), size: 9) }
            }
        }

        private var boardRow: some View { navRow(.board, "Board", AppSymbol.board, badge: SidebarBadge.board(store.board)) }

        private var inboxRow: some View {
            let suggestible = store.inbox.contains { $0.suggestedAnswer != nil }
            return navRow(.inbox, "Inbox", AppSymbol.inbox, badge: store.inbox.count, onHover: { hoverInbox = $0 }) {
                if hoverInbox || confirmingInbox, suggestible { InboxClearA(confirming: $confirmingInbox) }
            }
        }

        /// Ideas from the standing roles: no count and no badge (nothing here is waiting on a deadline).
        private var ideasRow: some View { navRow(.ideas, "Ideas", AppSymbol.ideas) }

        // MARK: Projects

        private var projectsHeader: some View {
            ProjectsHeaderA(filter: filter, filterOpen: $filterOpen,
                            canFilter: !(store.board?.projects ?? []).isEmpty || !(store.board?.chats ?? []).isEmpty)
        }

        /// The filter strip, the projects with their agents (inactive ones dimmed at the end), the Archived fold and, with
        /// several selected, the bar that changes them together.
        @ViewBuilder private var projects: some View {
            let all = store.board?.projects ?? []
            let chats = store.board?.chats ?? []
            let (shown, archived) = SidebarOrder.split(all, filter: filter)
            if filterOpen, !all.isEmpty || !chats.isEmpty {
                StatusFilterStripA(filter: $filter, projects: all, chats: chats).selectionDisabled()
            }
            if !selection.isEmpty {
                BulkBarA(ids: all.map(\.id).filter(selection.contains)) { selection = [] }.selectionDisabled()
            }
            ForEach(shown) { tree($0, order: shown + archived) }
            if !archived.isEmpty {
                ArchivedFoldA(count: archived.count, open: $archivedOpen) { EmptyView() }.selectionDisabled()
                if archivedOpen { ForEach(archived) { tree($0, order: shown + archived) } }
            }
        }

        /// A project's row and, under it, its other chats.
        @ViewBuilder private func tree(_ p: ProjectRow, order: [ProjectRow]) -> some View {
            let agents = (p.agents ?? []).filter { SidebarOrder.keeps($0, filter: filter) }
            // A quiet count and a disclosure; the chats show when one waits (or he opened them), and always while one is open.
            let summary = agents.isEmpty ? nil : WorkerSummary(agents)
            let open = summary?.isOpen(chosen: chosen[p.id], holdingPick: agents.contains { pick == .chat($0.chatId) }) ?? false
            let selected = selection.contains(p.id)
            ProjectRowA(project: p, targets: selected && selection.count > 1 ? order.map(\.id).filter(selection.contains) : [p.id],
                        workers: summary, expanded: open, toggle: { chosen[p.id] = !open },
                        selected: selected || (selection.isEmpty && pick == .project(p.id)))
                .id(MacPick.project(p.id))
                .tag(MacPick.project(p.id))
            if open {
                ForEach(Array(agents.enumerated()), id: \.element.chatId) { i, a in
                    AgentRowA(agent: a, last: i == agents.count - 1, selected: selection.isEmpty && pick == .chat(a.chatId))
                        .id(MacPick.chat(a.chatId)).tag(MacPick.chat(a.chatId))
                }
            }
        }

        // MARK: Chats

        /// CHATS: one-off chats, a concept of their own (not projects). Its header carries the + that starts one; with none
        /// yet the section shows only that.
        private var chatsHeader: some View {
            ChatsHeaderA(sending: store.sending.contains("new-chat"), onNew: onNew)
        }

        private var chats: some View {
            ForEach((store.board?.chats ?? []).filter { SidebarOrder.keeps($0, filter: filter) }, id: \.chatId) { c in
                FreeChatRowA(chat: c).id(MacPick.chat(c.chatId)).tag(MacPick.chat(c.chatId))
            }
        }

        // MARK: Foot

        /// Usage, always (the gauge Claude Code keeps in view; a click opens Costs). While the hub can't be reached, a
        /// line says so (until the shell's notice takes over); a new version waiting says it restarts into it.
        @ViewBuilder private var foot: some View {
            let reconnecting = !store.live && !offline
            let usage = store.board.flatMap { UsageFooter.compact($0.spend) == nil ? nil : $0.spend }
            if reconnecting || AppUpdate.shared.ready || usage != nil {
                VStack(alignment: .leading, spacing: 8) {
                    if let usage { UsageGaugeA(spend: usage) { pick = .tab(.costs) }.frame(maxWidth: .infinity, alignment: .leading) }
                    if reconnecting {
                        HStack(spacing: 8) {
                            DotA(color: LookA.waiting)
                            Text("Reconnecting to the hub…").textRole(.caption).foregroundStyle(LookA.waiting)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    if AppUpdate.shared.ready {
                        Button { AppUpdate.shared.restartNow() } label: {
                            Text(AppUpdate.line).textRole(.caption).foregroundStyle(LookA.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .help("Quits Hecate and opens the new version")
                    }
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
            }
        }
    }

    private extension View {
        /// The list fades under the window's bottom edge as it scrolls (macOS 26), so a long list at the smallest window
        /// reads as cut by the edge, not by a hard line.
        @ViewBuilder func sidebarScrollEdge() -> some View {
            if #available(macOS 26, *) { scrollEdgeEffectStyle(.soft, for: .bottom) } else { self }
        }
    }

    /// A screen row's name, readable on the list's accent fill when the row is selected (TreeLook.title).
    private struct RowTitleA: View {
        let title: String
        @Environment(\.backgroundProminence) private var prominence

        var body: some View { Text(title).textRole(.body).foregroundStyle(TreeLook.title(prominence)).lineLimit(1) }
    }

    /// A label style chosen at run time (icon alone, or the title and icon).
    struct AnyLabelStyle: LabelStyle {
        private let make: (Configuration) -> AnyView
        init(_ style: some LabelStyle) { make = { AnyView(style.makeBody(configuration: $0)) } }
        func makeBody(configuration: Configuration) -> some View { make(configuration) }
    }

    extension InboxItem {
        /// The suggested answer of an open question that has one (a question whose default names none of its options has none,
        /// and a risky question has none).
        var suggestedAnswer: Option? {
            guard kind == .question, status == .open else { return nil }
            return usualAnswer
        }
    }

    extension HubStore {
        /// Answers exactly these questions with their suggestions, one call each (the list he confirmed). An item that has no
        /// suggestion, or is not an open question (an approval), is skipped here too, so no list can make this allow or deny.
        func useSuggested(_ items: [InboxItem]) async {
            for item in items where item.suggestedAnswer != nil { await useDefault(item) }
        }
    }

    /// Inbox's hover button: "Use suggested answers". It opens a one-step confirm that lists each question it will answer and
    /// the suggestion; nothing is sent until he confirms. Approvals and questions without a suggestion are never touched.
    struct InboxClearA: View {
        @Environment(HubStore.self) private var store
        /// Held by the sidebar, so the row keeps showing the button while the confirm is open.
        @Binding var confirming: Bool

        var body: some View {
            let items = store.inbox.filter { $0.suggestedAnswer != nil }
            Button { confirming = true } label: {
                Text("Use suggested answers").textRole(.caption, weight: .semibold).foregroundStyle(LookA.ink)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(StatusLook.control, in: RoundedRectangle(cornerRadius: Radius.xs, style: .continuous))
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help("Answer the open questions that have a suggestion with it. You confirm the list first; approvals are never touched.")
            .accessibilityLabel("Use suggested answers")
            .popover(isPresented: $confirming, arrowEdge: .trailing) {
                SuggestedAnswersConfirmA(items: items, cancel: { confirming = false }) {
                    confirming = false
                    Task { await store.useSuggested(items) }
                }
            }
        }
    }

    /// The confirm: each question and the answer it gets, one line each, then Cancel and "Answer N".
    struct SuggestedAnswersConfirmA: View {
        let items: [InboxItem]
        let cancel: () -> Void
        let confirm: () -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                Text("Answer \(items.count) with the suggestion").textRole(.secondary, weight: .semibold).foregroundStyle(LookA.ink)
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(items) { item in
                        HStack(spacing: 4) {
                            Text(item.title).foregroundStyle(LookA.row)
                            Image(systemName: "arrow.right").foregroundStyle(LookA.secondary).accessibilityLabel("gets")
                            Text(AnswerLabel.shown(item.suggestedAnswer?.label ?? "", suggested: false)).textRole(.secondary, weight: .semibold).foregroundStyle(LookA.ink).layoutPriority(1)
                        }
                        .textRole(.secondary).lineLimit(1).truncationMode(.tail)
                        .accessibilityElement(children: .combine)
                    }
                }
                HStack {
                    Spacer()
                    Button("Cancel", action: cancel).buttonStyle(SchedButtonStyle(kind: .secondary))
                    Button("Answer \(items.count)", action: confirm).buttonStyle(SchedButtonStyle(kind: .primary))
                }
            }
            .padding(12).frame(width: 300)
        }
    }
#endif
