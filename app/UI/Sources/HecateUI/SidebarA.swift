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

    /// The Mac sidebar, a dense tree with status marks (Juice direction B, design/juice/gen2.html): the
    /// orchestrator, Board (with its open questions), Inbox (with its count and a hover Clear), then PROJECTS (each with its
    /// icon, its plan's done/total and status, its other chats indented under it as agents), the Archived fold, CHATS (with a small
    /// + for a one-off chat), and the foot:
    /// Schedules, Work and How it works, and the month's usage.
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
        /// The row a ⇧-click range starts from.
        @State private var anchor: String?
        /// What he chose for a project's chats (shown or folded); it stands. With no choice: shown when one waits, else folded.
        @State private var chosen: [String: Bool] = [:]
        @State private var hoverInbox = false
        @State private var confirmingInbox = false

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                // The window has no title bar, so its three buttons sit over the sidebar's top: this is their room. The design
                // has no brand line here.
                Color.clear.frame(height: 20).padding(.bottom, 12).accessibilityHidden(true)
                ScrollView {
                    VStack(alignment: .leading, spacing: 2) {
                        orchestratorRow
                        boardRow
                        inboxRow
                        ideasRow
                        divider
                        projectsHeader
                        projects
                        divider
                        chatsSection
                    }
                    .padding(.top, 8).padding(.bottom, 12)
                }
                .scrollIndicators(.never)
                .onExitCommand { selection = [] }
                foot
            }
            .padding(.horizontal, 8)
            .padding(.top, 16)
            .frame(width: LookA.sidebarWidth)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(LookA.sidebar)
            .overlay(alignment: .trailing) { Rectangle().fill(LookA.rule).frame(width: 1) }
        }

        private var divider: some View {
            Rectangle().fill(LookA.rule).frame(height: 1).padding(.horizontal, 8).padding(.vertical, 6)
        }

        // MARK: Pinned

        private var orchestratorRow: some View {
            // Blue while it is answering or any task it started is open, as its header says (orch-a.html).
            let thinking = store.chat.awaitsReply
            let open = ((store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])).contains { !$0.ended }
            return NavRowB(picked: pick == .tab(.orchestrator), action: { pick = .tab(.orchestrator) }, name: "Orchestrator") {
                // The design's broadcast mark, in its purple.
                Image(systemName: "wifi").font(LookA.icon(11)).foregroundStyle(StatusLook.orchestrator).frame(width: 16)
            } meta: {
                // How far its plan for his work has got ("3/8"), only when it has one.
                StrainMarkA(strain: store.board?.orchestrator?.strain)
                PlanCountA(plan: store.board?.orchestrator?.plan, title: "Orchestrator", strain: store.board?.orchestrator?.strain)
                if thinking || open { DotA(color: LookA.working, live: true).frame(width: 6, height: 6).accessibilityLabel("working") }
            }
        }

        private var boardRow: some View {
            let questions = store.board?.questions?.count ?? 0
            return NavRowB(picked: pick == .tab(.board), action: { pick = .tab(.board) }, name: "Board") {
                Image(systemName: "square.grid.2x2").font(LookA.icon(11)).foregroundStyle(LookA.secondary).frame(width: 16)
            } meta: {
                if questions > 0 { PillTag(text: SidebarText.questionBadge(questions), color: LookA.waiting).accessibilityLabel("\(questions) open questions") }
            }
        }

        private var inboxRow: some View {
            let suggestible = store.inbox.contains { $0.suggestedAnswer != nil }
            return NavRowB(picked: pick == .tab(.inbox), action: { pick = .tab(.inbox) }, name: "Inbox", onHover: { hoverInbox = $0 }) {
                Image(systemName: "tray").font(LookA.icon(11)).foregroundStyle(LookA.secondary).frame(width: 16)
            } meta: {
                if hoverInbox || confirmingInbox, suggestible { InboxClearA(confirming: $confirmingInbox) }
                if !store.inbox.isEmpty {
                    PillTag(text: "\(store.inbox.count)", color: ThemeColor.accent).accessibilityLabel("\(store.inbox.count) waiting")
                }
            }
        }

        /// Ideas from the standing roles: no count and no badge (nothing here is waiting on a deadline).
        private var ideasRow: some View {
            NavRowB(picked: pick == .tab(.ideas), action: { pick = .tab(.ideas) }, name: "Ideas") {
                Image(systemName: "lightbulb").font(LookA.icon(11)).foregroundStyle(LookA.secondary).frame(width: 16)
            } meta: {
                EmptyView()
            }
        }

        // MARK: Projects

        private var projectsHeader: some View {
            let all = store.board?.projects ?? []
            return HStack {
                Text("PROJECTS").textRole(.label).foregroundStyle(LookA.muted)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if !all.isEmpty || !(store.board?.chats ?? []).isEmpty {
                    Button { filterOpen.toggle() } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "line.3.horizontal.decrease").font(LookA.icon(8, .semibold))
                            Text(filter.map { "Filter: \($0.short)" } ?? "Filter").textRole(.caption, weight: .semibold)
                        }
                        .foregroundStyle(filter == nil ? LookA.muted : ThemeColor.accent)
                        .padding(.horizontal, 5).padding(.vertical, 2)
                        .background(filterOpen ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: RoundedRectangle(cornerRadius: Radius.xs, style: .continuous))
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .help("Show only the projects in one status")
                    .accessibilityLabel(filter.map { "Filter, showing \($0.label)" } ?? "Filter projects by status")
                }
            }
            .padding(.horizontal, 8).padding(.top, 4).padding(.bottom, 2)
        }

        /// The filter strip, the projects with their agents (inactive ones dimmed at the end), the Archived fold and, with
        /// several selected, the bar that changes them together.
        @ViewBuilder private var projects: some View {
            let all = store.board?.projects ?? []
            let chats = store.board?.chats ?? []
            let (shown, archived) = SidebarOrder.split(all, filter: filter)
            if filterOpen, !all.isEmpty || !chats.isEmpty { StatusFilterStripA(filter: $filter, projects: all, chats: chats) }
            if !selection.isEmpty {
                BulkBarA(ids: all.map(\.id).filter(selection.contains)) { selection = [] }.padding(.bottom, 4)
            }
            ForEach(shown) { tree($0, order: shown + archived) }
            if !archived.isEmpty {
                ArchivedFoldA(count: archived.count, open: $archivedOpen) {
                    ForEach(archived) { tree($0, order: shown + archived) }
                }
            }
        }

        /// A project's row and, under it, its other chats.
        @ViewBuilder private func tree(_ p: ProjectRow, order: [ProjectRow]) -> some View {
            let agents = (p.agents ?? []).filter { SidebarOrder.keeps($0, filter: filter) }
            // A quiet count and a disclosure; the chats show when one waits (or he opened them), and always while one is open.
            let summary = agents.isEmpty ? nil : WorkerSummary(agents)
            let open = summary?.isOpen(chosen: chosen[p.id], holdingPick: agents.contains { pick == .chat($0.chatId) }) ?? false
            row(p, order: order, workers: summary, expanded: open)
            if open {
                ForEach(Array(agents.enumerated()), id: \.element.chatId) { i, a in
                    AgentRowA(agent: a, picked: pick == .chat(a.chatId), last: i == agents.count - 1) {
                        selection = []
                        pick = .chat(a.chatId)
                    }
                }
            }
        }

        private func row(_ p: ProjectRow, order: [ProjectRow], workers: WorkerSummary?, expanded: Bool) -> some View {
            let selected = selection.contains(p.id)
            return ProjectRowA(project: p, picked: pick == .project(p.id), selected: selected,
                               targets: selected && selection.count > 1 ? order.map(\.id).filter(selection.contains) : [p.id],
                               open: {
                                   selection = []
                                   anchor = p.id
                                   pick = .project(p.id)
                               },
                               select: { range in
                                   let ids = order.map(\.id)
                                   if range, let anchor, let a = ids.firstIndex(of: anchor), let b = ids.firstIndex(of: p.id) {
                                       selection.formUnion(ids[min(a, b)...max(a, b)])
                                   } else if selected {
                                       selection.remove(p.id)
                                   } else {
                                       selection.insert(p.id)
                                   }
                                   anchor = p.id
                               },
                               workers: workers, expanded: expanded,
                               toggle: { chosen[p.id] = !expanded })
        }

        // MARK: Chats

        private var chatsSection: some View {
            ChatsSectionA(chats: store.board?.chats ?? [], filter: filter, picked: { if case let .chat(id) = pick { id } else { nil } }(),
                          creating: store.sending.contains("new-chat"), onNew: onNew) { id in
                selection = []
                pick = .chat(id)
            }
        }

        // MARK: Foot

        /// The foot: Schedules, Work and How it works (the design drops them; they stay one click away), then the month's
        /// usage against the cap with a thin bar (opens Costs). While the hub can't be reached, a line says so above it.
        private var foot: some View {
            let spend = store.board?.spend
            let summary = spend.map { UsageFooter.lines($0).joined(separator: ", ") }.flatMap { $0.isEmpty ? nil : $0 }
            return VStack(alignment: .leading, spacing: 0) {
                // Said once: the shell's notice takes over after the grace, so the line steps aside then.
                if !store.live, !offline {
                    HStack(spacing: 8) {
                        DotA(color: LookA.waiting, live: true)
                        Text("Reconnecting to the hub…").textRole(.caption).foregroundStyle(LookA.waiting)
                    }
                    .padding(.horizontal, 8).padding(.bottom, 8)
                    .accessibilityElement(children: .combine)
                }
                if AppUpdate.shared.ready {
                    Button { AppUpdate.shared.restartNow() } label: {
                        Text(AppUpdate.line).textRole(.caption).foregroundStyle(LookA.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8).padding(.bottom, 8)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .help("Quits Hecate and opens the new version")
                }
                // The three links fit the 260 pt sidebar at the 11 pt floor (about 234 pt of the 244 inside the padding,
                // with a two-digit badge and the semibold one picked); if a long badge still squeezes them, Work gives way first.
                HStack(spacing: 0) {
                    footLink(.schedules, "Schedules", "clock", badge: store.schedules.isEmpty ? nil : "\(store.schedules.count)").layoutPriority(1)
                    footLink(.graph, "Work", "flowchart")
                    footLink(.how, "How it works", "point.3.connected.trianglepath.dotted").layoutPriority(1)
                }
                .padding(.bottom, 8)
                Button { pick = .tab(.costs) } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Usage").textRole(.caption).foregroundStyle(pick == .tab(.costs) ? LookA.ink : LookA.costs)
                        if let spend {
                            // The plan's windows (else what was measured this month), and the API key's dollars only if it paid.
                            ForEach(UsageFooter.lines(spend), id: \.self) { line in
                                Text(line).textRole(.figureSmall).foregroundStyle(LookA.secondary)
                            }
                            // The bar shows the API key's cap while it has paid; else the plan's 5-hour window.
                            let fill = spend.monthUsd > 0 ? (spend.monthCapUsd > 0 ? spend.monthUsd / spend.monthCapUsd : 0) : (spend.plan?.fiveHourPct.map { $0 / 100 })
                            if let fill {
                                GeometryReader { g in
                                    ZStack(alignment: .leading) {
                                        Capsule().fill(LookA.inputBorder)
                                        Capsule().fill(LookA.done).frame(width: g.size.width * min(1, max(0, fill)))
                                    }
                                }
                                .frame(height: 3)
                            }
                            // While the plan is used up, the sidebar says the API key is paying.
                            if spend.billing?.plan == "limited" {
                                Text("Plan limit: the API key pays\(spend.billing?.until.map { " until \($0.formatted(date: .omitted, time: .shortened))" } ?? "")")
                                    .textRole(.caption).foregroundStyle(LookA.waiting)
                            }
                        }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .overlay(alignment: .top) { Rectangle().fill(LookA.rule).frame(height: 1) }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(summary.map { "Usage: \($0)" } ?? "Usage")
                .accessibilityAddTraits(.isButton)
            }
            .padding(.top, 4)
        }

        private func footLink(_ tab: AppTab, _ title: String, _ symbol: String, badge: String? = nil) -> some View {
            let on = pick == .tab(tab)
            return Button { pick = .tab(tab) } label: {
                HStack(spacing: 2) {
                    Image(systemName: symbol).font(LookA.icon(10))
                    Text(title).textRole(.caption, weight: on ? .semibold : .regular).lineLimit(1)
                    if let badge { Text(badge).textRole(.figureSmall).foregroundStyle(LookA.time) }
                }
                .foregroundStyle(on ? LookA.ink : LookA.secondary)
                .padding(.horizontal, 4).padding(.vertical, 4)
                .background(on ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(title)
            .accessibilityLabel(title)
            .accessibilityAddTraits(on ? .isSelected : [])
        }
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
                            Text("→").foregroundStyle(LookA.muted)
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

    /// A small tag in a row ("2 Q", "7"): the small figure role, bold, on a tint of its colour.
    struct PillTag<Tint: ShapeStyle>: View {
        let text: String
        let color: Tint
        var body: some View {
            Text(text).textRole(.figureSmall, weight: .bold).foregroundStyle(color)
                .padding(.horizontal, 6).padding(.vertical, 1)
                .background(color.opacity(SoftTint.chip.opacity), in: Capsule(style: .circular))
        }
    }

    /// A pinned row of the tree sidebar: an icon, the name and a tag, body size, 8 pt corners, the selected look when picked.
    struct NavRowB<Leading: View, Meta: View>: View {
        let picked: Bool
        let action: () -> Void
        let name: String
        var onHover: ((Bool) -> Void)?
        @ViewBuilder var leading: Leading
        @ViewBuilder var meta: Meta
        @State private var hovering = false

        var body: some View {
            HStack(spacing: 6) {
                leading
                Text(name).textRole(.body, weight: picked ? .medium : .regular).lineLimit(1)
                    .foregroundStyle(picked || hovering ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.row))
                Spacer(minLength: 6)
                meta
            }
            .padding(.horizontal, 7).padding(.vertical, 5)
            .modifier(TreeRowBackground(picked: picked, selected: false, hovering: hovering))
            .contentShape(.rect)
            .onTapGesture(perform: action)
            .onHover {
                hovering = $0
                onHover?($0)
            }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(name)
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityAction(.default, action)
        }
    }
#endif
