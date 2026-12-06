#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The Mac app as in B1 Mac (design/juice/b1-mac.html): a sidebar of the Orchestrator, Work (its graph), Board, Inbox, Costs and How it works with the hub's state at
    /// its foot, and the picked screen beside it. The window has no title bar; each pane draws its own toolbar line.
    struct MacShell: View {
        @Binding var tab: AppTab

        var body: some View {
            HStack(spacing: 0) {
                MacSidebar(tab: $tab).frame(width: Look.sidebarWidth)
                Divider().overlay(ThemeColor.line)
                Group {
                    switch tab {
                    case .orchestrator: MacOrchestrator()
                    case .graph: MacGraph()
                    case .board: MacBoard()
                    case .inbox: MacInbox()
                    case .costs: MacCosts()
                    case .how: MacHowItWorks()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(ThemeColor.background)
            }
            .ignoresSafeArea()
            .background(ThemeColor.background)
        }
    }

    private struct MacSidebar: View {
        @Environment(HubStore.self) private var store
        @Binding var tab: AppTab

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                VStack(spacing: Space.xxs) {
                    row(.orchestrator, "Orchestrator", "sparkles")
                    row(.graph, "Work", "flowchart")
                    row(.board, "Board", "square.grid.2x2")
                    row(.inbox, "Inbox", "tray", badge: store.inbox.count)
                    row(.costs, "Costs", "dollarsign")
                    row(.how, "How it works", "point.3.connected.trianglepath.dotted")
                }
                Spacer(minLength: Space.l)
                Divider().overlay(ThemeColor.line)
                HStack {
                    Text("Hub").textRole(.fine, weight: .medium).foregroundStyle(ThemeColor.dim)
                    Spacer(minLength: Space.s)
                    Chip(store.live ? "Live" : "Reconnecting", systemImage: "circle.fill", tone: store.live ? .done : .warning)
                }
                .padding(.horizontal, Space.s)
                .padding(.top, Space.s + Space.xxs)
                .accessibilityElement(children: .combine)
            }
            .padding(.top, Look.titleBarRoom)
            .padding(.horizontal, Space.m)
            .padding(.bottom, Space.m)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(ThemeColor.bar)
        }

        private func row(_ value: AppTab, _ title: String, _ symbol: String, badge: Int = 0) -> some View {
            let picked = tab == value
            return Button { tab = value } label: {
                HStack(spacing: Space.s) {
                    Image(systemName: symbol).frame(width: Space.l).accessibilityHidden(true)
                    Text(title).textRole(.callout, weight: .medium)
                    Spacer(minLength: Space.s)
                    if badge > 0 {
                        Chip("\(badge)", tone: .danger, filled: true).accessibilityLabel("\(badge) waiting")
                    }
                }
                .foregroundStyle(picked ? ThemeColor.text : ThemeColor.dim)
                .padding(.horizontal, Space.s + Space.xxs)
                .padding(.vertical, Space.s)
                .background(picked ? AnyShapeStyle(ThemeColor.raised) : AnyShapeStyle(Color.clear),
                            in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .accessibilityAddTraits(picked ? .isSelected : [])
        }
    }

    /// A pane's toolbar line: its title (or a breadcrumb) on the left, one control or fact on the right.
    struct PaneBar<Leading: View, Trailing: View>: View {
        @ViewBuilder let leading: Leading
        @ViewBuilder let trailing: Trailing

        var body: some View {
            VStack(spacing: 0) {
                HStack(spacing: Space.s) {
                    leading
                    Spacer(minLength: Space.s)
                    trailing
                }
                .padding(.horizontal, Space.xl - Space.xs)
                .frame(height: Look.toolbarHeight)
                Divider().overlay(ThemeColor.line)
            }
        }
    }

    private struct PaneTitle: View {
        let text: String
        init(_ text: String) { self.text = text }
        var body: some View {
            Text(text).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text).accessibilityAddTraits(.isHeader)
        }
    }

    /// Board as two panes: goals and projects, and the picked agent's conversation beside them.
    private struct MacBoard: View {
        @Environment(HubStore.self) private var store
        @State private var picked: String?

        private var current: String? {
            guard let projects = store.board?.projects else { return nil }
            if let picked, projects.contains(where: { $0.id == picked }) { return picked }
            return projects.first?.id
        }

        var body: some View {
            HStack(spacing: 0) {
                VStack(spacing: 0) {
                    PaneBar {
                        PaneTitle("Board")
                    } trailing: {
                        if let n = store.board?.projects.count {
                            Text(n == 1 ? "1 project" : "\(n) projects").textRole(.caption).foregroundStyle(ThemeColor.dim)
                        }
                    }
                    ScrollView {
                        if let board = store.board {
                            BoardSections(board: board, selection: Binding(get: { current }, set: { picked = $0 }))
                                .padding(Space.l + Space.xxs)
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
                .frame(width: Look.listWidth)
                .background(ThemeColor.bar)
                Divider().overlay(ThemeColor.line)
                Group {
                    if let id = current {
                        ConversationPane(projectID: id).id(id)
                    } else {
                        VStack(spacing: 0) {
                            PaneBar { PaneTitle("Board") } trailing: { EmptyView() }
                            Spacer()
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    /// Inbox as one centred column of cards, with "Use all suggestions" in the toolbar line.
    private struct MacInbox: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                PaneBar {
                    PaneTitle("Inbox")
                } trailing: {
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

    /// The orchestrator: the one agent he talks to, full width.
    private struct MacOrchestrator: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                PaneBar { PaneTitle("Orchestrator") } trailing: {
                    Text("Starts and checks your project agents; approvals stay yours").textRole(.caption).foregroundStyle(ThemeColor.dim)
                }
                OrchestratorChat().frame(maxWidth: Look.columnWidth + Space.xxl * 2).frame(maxWidth: .infinity)
            }
        }
    }

    /// The graph of work, as a centred column.
    private struct MacGraph: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                PaneBar { PaneTitle("Work") } trailing: {
                    Text("What you asked for, and where each task is").textRole(.caption).foregroundStyle(ThemeColor.dim)
                }
                ScrollView { GraphContent().lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
            }
        }
    }

    /// The loop and the harness, as a centred column.
    private struct MacHowItWorks: View {
        var body: some View {
            VStack(spacing: 0) {
                PaneBar { PaneTitle("How it works") } trailing: { EmptyView() }
                ScrollView { HowItWorksContent().lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
            }
        }
    }

    /// Costs in the same shell: Juice drew no Mac Costs, so this is the iPhone B1 Costs as a centred column.
    private struct MacCosts: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                PaneBar { PaneTitle("Costs") } trailing: {
                    if let spend = store.board?.spend {
                        Text("\(Money.usd(spend.monthUsd)) this month").textRole(.caption).monospacedDigit().foregroundStyle(ThemeColor.dim)
                    }
                }
                ScrollView {
                    if let board = store.board { CostsContent(board: board).lookScreen(maxWidth: Look.columnWidth).padding(.vertical, Space.l) }
                }
                .overlay { if store.board == nil { LoadingOrError() } }
            }
        }
    }
#endif
