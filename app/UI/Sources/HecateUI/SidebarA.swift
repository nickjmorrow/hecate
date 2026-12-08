#if os(macOS)
    import SharedUI
    import SwiftUI

    /// What the Mac's main column shows: the orchestrator, one project's conversation, or one of the other screens.
    enum MacPick: Hashable {
        case tab(AppTab)
        case project(String)

        /// As kept across an automatic reload.
        var saved: String {
            switch self {
            case let .tab(t): "tab:\(t.rawValue)"
            case let .project(id): "project:\(id)"
            }
        }

        init?(saved: String) {
            if saved.hasPrefix("project:") { self = .project(String(saved.dropFirst(8))) } else if saved.hasPrefix("tab:"),
                                                                                                    let t = AppTab(rawValue: String(saved.dropFirst(4))) {
                self = .tab(t)
            } else { return nil }
        }
    }

    /// Look A's sidebar (design/juice/orch-a.html): the window controls' row with "Hecate" on the right, New, the
    /// orchestrator pinned, every project with its state, Inbox with its count, then the costs line at the foot.
    struct SidebarA: View {
        @Environment(HubStore.self) private var store
        @Binding var pick: MacPick
        /// Projects selected for a change of status together (⌘-click, ⇧-click or a row's checkbox).
        @Binding var selection: Set<String>
        let onNew: () -> Void
        @State private var filter: ProjectStatus?
        @AppStorage("hecate.archivedOpen") private var archivedOpen = false
        /// The row a ⇧-click range starts from.
        @State private var anchor: String?

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Spacer()
                    HStack(spacing: 6) {
                        BrandHA().stroke(LookA.secondary, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                            .frame(width: 14, height: 16)
                        Text("Hecate").lookAText(12, .medium, line: LookA.line(12)).tracking(-0.2).foregroundStyle(LookA.muted)
                    }
                    .accessibilityHidden(true)
                }
                .frame(height: 20)
                .padding(.horizontal, 2)
                .padding(.bottom, 16)
                Button(action: onNew) {
                    HStack(spacing: 8) {
                        Image(systemName: "plus").font(LookA.icon(12)).foregroundStyle(LookA.secondary)
                        Text("New").lookAText(14, line: LookA.line(14)).foregroundStyle(LookA.ink)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .background(LookA.newButton, in: RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous).strokeBorder(LookA.rule))
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .help("Ask the orchestrator for something new")
                .accessibilityLabel("New request to the orchestrator")
                ScrollView {
                    VStack(alignment: .leading, spacing: 2) {
                        orchestratorRow
                        Text("Projects").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.label)
                            .padding(.horizontal, 10).padding(.top, 14).padding(.bottom, 6)
                            .accessibilityAddTraits(.isHeader)
                        projects
                        VStack(alignment: .leading, spacing: 2) {
                            iconRow(.inbox, "Inbox", "tray") {
                                if !store.inbox.isEmpty {
                                    Text("\(store.inbox.count)").lookAText(12, .medium, line: LookA.line(12)).foregroundStyle(LookA.waiting)
                                        .padding(.horizontal, 7).padding(.vertical, 1)
                                        .background(LookA.waiting.opacity(0.12), in: Capsule())
                                        .accessibilityLabel("\(store.inbox.count) waiting")
                                }
                            }
                            iconRow(.schedules, "Schedules", "clock") {
                                if !store.schedules.isEmpty {
                                    Text("\(store.schedules.count)").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.time)
                                }
                            }
                            iconRow(.graph, "Work", "flowchart") { EmptyView() }
                            iconRow(.board, "Board", "square.grid.2x2") { EmptyView() }
                            iconRow(.how, "How it works", "point.3.connected.trianglepath.dotted") { EmptyView() }
                        }
                        .padding(.top, 10)
                        .overlay(alignment: .top) { Rectangle().fill(LookA.rule).frame(height: 1) }
                        .padding(.top, 10)
                    }
                }
                .scrollIndicators(.never)
                .padding(.top, 14)
                costs
            }
            .padding(.horizontal, 14)
            .padding(.top, 16)
            .padding(.bottom, 16)
            .frame(width: LookA.sidebarWidth)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(LookA.sidebar)
            .overlay(alignment: .trailing) { Rectangle().fill(LookA.rule).frame(width: 1) }
        }

        /// The filter strip, the projects (inactive ones dimmed at the end), the Archived fold and, with several
        /// selected, the bar that changes them together.
        @ViewBuilder private var projects: some View {
            let all = store.board?.projects ?? []
            let (shown, archived) = SidebarOrder.split(all, filter: filter)
            if !all.isEmpty { StatusFilterStripA(filter: $filter, projects: all) }
            ForEach(shown) { row($0, order: shown + archived) }
            if !archived.isEmpty {
                ArchivedFoldA(count: archived.count, open: $archivedOpen) {
                    ForEach(archived) { row($0, order: shown + archived) }
                }
            }
            if !selection.isEmpty {
                BulkBarA(ids: all.map(\.id).filter(selection.contains)) { selection = [] }
            }
        }

        private func row(_ p: ProjectRow, order: [ProjectRow]) -> some View {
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
                               })
        }

        private var orchestratorRow: some View {
            // Blue while it is answering or any task it started is open, as its header says (orch-a.html).
            let thinking = store.chat.awaitsReply
            let open = ((store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])).contains { !$0.ended }
            return NavRowA(picked: pick == .tab(.orchestrator), action: { pick = .tab(.orchestrator) }) {
                DotA(color: thinking || open ? LookA.working : LookA.stopped, live: thinking || open)
            } name: {
                "Orchestrator"
            } meta: {
                // orch-a.html says "now" beside the Orchestrator; a reply or work in the last minute reads that way too.
                if thinking || open || (store.chat.last.map { Date.now.timeIntervalSince($0.at) < 60 } ?? false) {
                    Text("now").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.time)
                } else if let last = store.chat.last {
                    Text(AgoA.text(last.at)).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.time)
                }
            }
        }

        private func iconRow(_ tab: AppTab, _ title: String, _ symbol: String, @ViewBuilder meta: () -> some View) -> some View {
            NavRowA(picked: pick == .tab(tab), action: { pick = .tab(tab) }) {
                Image(systemName: symbol).font(LookA.icon(12)).foregroundStyle(LookA.secondary).frame(width: 15)
            } name: {
                title
            } meta: {
                meta()
            }
        }

        /// The foot: what this month has cost against the cap, with a thin bar; opens Costs.
        /// The foot: what this month has cost against the cap, with a thin bar; opens Costs. While the hub can't be
        /// reached, a line says so above it (Juice drew no such state).
        private var costs: some View {
            let spend = store.board?.spend
            let summary = spend.map { "\(Money.usd($0.monthUsd)) of \(Money.usd($0.monthCapUsd)) this month" }
            return VStack(alignment: .leading, spacing: 0) {
                if !store.live {
                    HStack(spacing: 8) {
                        DotA(color: LookA.waiting, live: true)
                        Text("Reconnecting to the hub…").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.waiting)
                    }
                    .padding(.horizontal, 10).padding(.bottom, 10)
                    .accessibilityElement(children: .combine)
                }
                if AppUpdate.shared.ready {
                    Button { AppUpdate.shared.restartNow() } label: {
                        Text(AppUpdate.line).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10).padding(.bottom, 10)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .help("Quits Hecate and opens the new version")
                }
                Button { pick = .tab(.costs) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Costs").lookAText(12, line: LookA.line(12)).foregroundStyle(pick == .tab(.costs) ? LookA.ink : LookA.costs)
                        if let spend, let summary {
                            Text(summary).lookAText(12, line: LookA.line(12)).monospacedDigit().foregroundStyle(LookA.secondary)
                            // While the plan is used up, the sidebar says the API key is paying.
                            if spend.billing?.plan == "limited" {
                                Text("Plan limit: the API key pays\(spend.billing?.until.map { " until \($0.formatted(date: .omitted, time: .shortened))" } ?? "")")
                                    .font(LookA.text(12)).foregroundStyle(LookA.waiting)
                            }
                            GeometryReader { g in
                                ZStack(alignment: .leading) {
                                    RoundedRectangle(cornerRadius: Radius.xxs).fill(LookA.inputBorder)
                                    RoundedRectangle(cornerRadius: Radius.xxs).fill(LookA.secondary)
                                        .frame(width: g.size.width * min(1, spend.monthCapUsd > 0 ? spend.monthUsd / spend.monthCapUsd : 0))
                                }
                            }
                            .frame(height: 3)
                            .padding(.top, 6)
                        }
                    }
                    .padding(.horizontal, 10).padding(.top, 14).padding(.bottom, 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .overlay(alignment: .top) { Rectangle().fill(LookA.rule).frame(height: 1) }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(summary.map { "Costs: \($0)" } ?? "Costs")
                .accessibilityAddTraits(.isButton)
            }
            .padding(.top, 10)
        }
    }

    /// A's sidebar row: 8 by 10 pt in, 5 pt corners, black when picked, a faint fill on hover.
    struct NavRowA<Leading: View, Meta: View>: View {
        let picked: Bool
        let action: () -> Void
        @ViewBuilder var leading: Leading
        var name: () -> String
        @ViewBuilder var meta: Meta
        @State private var hovering = false

        var body: some View {
            Button(action: action) {
                HStack(spacing: 8) {
                    HStack(spacing: 9) {
                        leading
                        Text(name()).lookAText(14, line: LookA.line(14)).lineLimit(1).truncationMode(.tail)
                            .foregroundStyle(picked || hovering ? LookA.ink : LookA.row)
                    }
                    Spacer(minLength: 8)
                    meta
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .background(picked ? AnyShapeStyle(LookA.activeRow) : hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none,
                            in: RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.14), value: hovering)
            .accessibilityAddTraits(picked ? .isSelected : [])
        }
    }
#endif
