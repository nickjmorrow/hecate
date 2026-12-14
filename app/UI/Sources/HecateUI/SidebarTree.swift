#if os(macOS)
    import SharedUI
    import SwiftUI

    // The rows of the sidebar list (design/juice/window-b.html): the project row, an agent under it with its tree connector,
    // a free-standing chat, and the small SF Symbol picker.

    /// The counts the sidebar's rows carry as the list's badges.
    enum SidebarBadge {
        /// The Board row's badge (window-b.html's "4"): the open questions; 0 (no badge) before the board has loaded.
        static func board(_ board: Board?) -> Int { board?.questions?.count ?? 0 }
    }

    enum TreeLook {
        /// The icon picker's chosen symbol: the theme's selection (the violet accent at 18%).
        static let selectedFill = ThemeOverlay.selection
        static let agentIndent: CGFloat = 22
        /// The middle of the project row's status symbol, where the line down to its workers runs.
        static let connectorX: CGFloat = 7

        /// The mark of an agent: blue while it works (pulsing once a runner has it), amber waiting on him, green done.
        static func color(_ s: AgentState) -> AnyShapeStyle { StatusTable.mark(s).color }

        /// A worker held behind another reads amber like one waiting on him; the rest by their state.
        static func color(_ agent: ChatAgent) -> AnyShapeStyle { WorkerLook.color(agent) }

        /// A row's title: on the list's accent fill (a selected row while the list has focus, which the list marks with
        /// `backgroundProminence` `.increased`) the theme's ink for the accent, so it keeps its contrast; else the ink.
        static func title(_ prominence: BackgroundProminence) -> ThemeColor { prominence == .increased ? ThemeColor.onAccent : LookA.ink }

        /// A row's supporting line: as the title on the accent fill; on a quieter selection `ThemeColor.text`, as SharedUI
        /// asks of a selected row's supporting line; otherwise the quiet time colour.
        static func supporting(selected: Bool, _ prominence: BackgroundProminence) -> ThemeColor {
            prominence == .increased ? ThemeColor.onAccent : selected ? ThemeColor.text : LookA.time
        }
    }

    /// A project in the sidebar list (window-b.html's two-line rows): its status symbol, its name, and under the name what it
    /// is on ("Now: …", "Last: …") or else its status word; on the right its workers, its plan's done/total and a raised
    /// hand when something of it waits on him. The list does the picking: a click opens it, ⌘-click and ⇧-click select
    /// several, the arrow keys move. The right-click menu sets its status and its icon.
    struct ProjectRowA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        /// Applied to: the selection when this row is in it, else this row.
        let targets: [String]
        /// Its other chats in one quiet line ("3 working · 1 waiting"), with a disclosure for them; nil when it has none.
        var workers: WorkerSummary?
        var expanded = false
        var toggle: () -> Void = {}
        /// Selected in the list (its page shown, or among the projects picked together).
        var selected = false
        @State private var choosingIcon = false
        @Environment(\.backgroundProminence) private var prominence

        private var status: ProjectStatus { project.shownStatus }

        /// What it is on ("Now: …", "Last: … · 2h", "No work yet"); none from an older hub, on a resting project, or when its
        /// only worker, shown below (the row open), says the same.
        private var nowLine: String? { NowNextText.sidebar(project, workersShown: workers != nil && expanded) }

        /// The row's second line: what it is on, else the status in words ("Waiting on you", "Idle", "Paused · 14d ago").
        var secondLine: String {
            if let nowLine { return nowLine }
            if status.resting {
                return status == .inactive ? "Inactive" + (project.status.map { " · \(Self.quiet($0.at))" } ?? "") : status.label
            }
            let word = project.sidebarMark.word
            return word.prefix(1).uppercased() + word.dropFirst()
        }

        /// Something of it waits on him while its own mark says something else (a working project with a question open).
        private var asksToo: Bool { project.needsYou && project.sidebarMark.symbol != StatusTable.mark(ProjectState.waiting).symbol }

        var body: some View {
            HStack(alignment: .top, spacing: 8) {
                StatusDotA(status: status, color: status.resting ? nil : project.sidebarMark.color,
                           symbol: status.resting ? nil : project.sidebarMark.symbol, size: 9)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 1) {
                    Text(project.name).textRole(.body).foregroundStyle(TreeLook.title(prominence)).lineLimit(1).truncationMode(.tail)
                    Text(secondLine).textRole(.secondary).foregroundStyle(TreeLook.supporting(selected: selected, prominence))
                        .lineLimit(1).truncationMode(.tail)
                }
                .layoutPriority(1)
                Spacer(minLength: 6)
                meta.padding(.top, 2)
            }
            .padding(.vertical, 2)
            .opacity(status.resting ? StatusLook.dimmed + 0.2 : 1)
            .contextMenu {
                if targets.count > 1 { Text("\(targets.count) projects") }
                StatusMenuItems(ids: targets, current: targets.count == 1 ? project.status?.status : nil)
                if targets.count == 1 {
                    Divider()
                    Button("Set Icon…") { choosingIcon = true }
                    Button("Use Default Icon") { useDefaultIcon() }.disabled(project.icon == nil)
                }
            }
            .popover(isPresented: $choosingIcon, arrowEdge: .trailing) { IconPickerA(project: project) { choosingIcon = false }.environment(store) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(project.name), \(status.resting ? status.label : project.sidebarMark.word)\(project.plan.map { ", \($0.spoken)" } ?? "")\(workers?.text.map { ", \($0)" } ?? "")\(nowLine.map { ". \($0)" } ?? "")")
            .accessibilityAction(named: expanded ? "Hide workers" : "Show workers") { if workers != nil { toggle() } }
            .accessibilityAction(named: "Set icon") { choosingIcon = true }
            .accessibilityAction(named: "Use default icon") { useDefaultIcon() }
        }

        private var meta: some View {
            HStack(spacing: 6) {
                if let text = workers?.text {
                    // The name keeps its room first: the worker count gives way (the open tree names each worker).
                    Text(text).textRole(.secondary).foregroundStyle(TreeLook.supporting(selected: selected, prominence)).lineLimit(1).truncationMode(.tail)
                        .accessibilityHidden(true)
                    Button(action: toggle) {
                        Image(systemName: "chevron.right").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                            .frame(width: 16, height: 16).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .help(expanded ? "Hide its other chats" : "Show its other chats")
                    .accessibilityHidden(true)
                }
                // How far its orchestrator's plan has got ("3/8"), only when it has one; no context percentage here.
                // The quiet fresh-start mark where the row has room; the hover list says it too.
                if workers?.text == nil || project.plan == nil { StrainMarkA(strain: project.strain) }
                PlanCountA(plan: project.plan, title: project.name, strain: project.strain)
                if asksToo {
                    let waiting = StatusTable.mark(ProjectState.waiting)
                    Image(systemName: waiting.symbol).font(LookA.icon(11, .bold)).foregroundStyle(waiting.color)
                        .help(project.openItems == 1 ? "1 item for you" : "\(project.openItems) items for you")
                        .accessibilityHidden(true)
                }
            }
        }

        /// Clears the symbol he picked: the project shows its app icon, else its letter tile.
        private func useDefaultIcon() {
            guard project.icon != nil else { return }
            Task { _ = await store.setIcon(project: project.id, icon: nil) }
        }

        /// The header's age, as status.html writes it: "2 min ago", then "3h ago" and "14d ago".
        static func headerAge(_ date: Date, now: Date = .now) -> String {
            let s = max(0, now.timeIntervalSince(date))
            return s < 3600 ? "\(max(1, Int(s / 60))) min ago" : quiet(date, now: now)
        }

        /// How long it has been quiet, as status.html writes it: "14d ago".
        static func quiet(_ date: Date, now: Date = .now) -> String {
            let s = max(0, now.timeIntervalSince(date))
            switch s {
            case ..<3600: return "\(max(1, Int(s / 60)))m ago"
            case ..<86400: return "\(Int(s / 3600))h ago"
            default: return "\(Int(s / 86400))d ago"
            }
        }
    }

    /// A project's other chat, a list row indented under it with the tree connector (a 1 pt line at the project's status
    /// symbol, an elbow into the row).
    struct AgentRowA: View {
        let agent: ChatAgent
        let last: Bool
        /// Its page shown.
        var selected = false
        @Environment(\.backgroundProminence) private var prominence

        @Environment(HubStore.self) private var store
        private var worker: WorkerState { agent.workerState }
        /// The question its project has open, which a worker waiting on him names.
        private var asking: String? { agent.question(in: store.inbox) }

        var body: some View {
            HStack(alignment: .top, spacing: 6) {
                // The mark comes before the name, as in the design.
                DotA(color: TreeLook.color(agent), live: agent.state == .working && !agent.queued)
                    .frame(width: 6, height: 6).padding(.top, 4)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        // The title has the room it needs; the state word goes on the line below with the reason.
                        Text(agent.title).textRole(.secondary).lineLimit(1).truncationMode(.tail)
                            .foregroundStyle(TreeLook.title(prominence)).layoutPriority(1)
                        Spacer(minLength: 6)
                        // Its plan's done/total, only when its worker set one.
                        PlanCountA(plan: agent.plan, title: agent.title)
                    }
                    // Working is the usual and says nothing; every other state is named, then why, in the hub's words:
                    // "Waiting for B · both change a.ts", "Merging with A: both changed a.ts".
                    let note = agent.workerNote(asking: asking)
                    if worker != .working || note != nil {
                        stateLine(note)
                    }
                }
            }
            .padding(.leading, TreeLook.agentIndent).padding(.vertical, 2)
            .overlay(alignment: .leading) { Connector(last: last).stroke(LookA.rule, lineWidth: 1).frame(width: TreeLook.agentIndent) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(agent.title), \(worker.word)\(agent.plan.map { ", \($0.spoken)" } ?? "")\(agent.workerNote(asking: asking).map { ". \($0)" } ?? "")")
        }

        /// The state word (not for working, the usual) then the reason, on the line under the title.
        private func stateLine(_ note: String?) -> some View {
            let tint = WorkerLook.wordColor(worker)
            let word = Text(worker != .working ? worker.word : "").foregroundStyle(tint)
            let rest = Text((worker != .working && note != nil ? " · " : "") + (note ?? "")).foregroundStyle(TreeLook.supporting(selected: selected, prominence))
            return Text("\(word)\(rest)").textRole(.secondary).lineLimit(3).fixedSize(horizontal: false, vertical: true)
        }

        /// The vertical line at the project's icon, down to the row's middle for the last agent, and the elbow into the row.
        private struct Connector: Shape {
            let last: Bool
            func path(in r: CGRect) -> Path {
                var p = Path()
                p.move(to: CGPoint(x: TreeLook.connectorX, y: r.minY - 2))
                p.addLine(to: CGPoint(x: TreeLook.connectorX, y: last ? r.midY : r.maxY + 2))
                p.move(to: CGPoint(x: TreeLook.connectorX, y: r.midY))
                p.addLine(to: CGPoint(x: TreeLook.agentIndent - 5, y: r.midY))
                return p
            }
        }
    }

    /// A one-off chat under CHATS, a list row: its symbol, its title and its mark. No project, so no Ship, Land or Undo.
    struct FreeChatRowA: View {
        let chat: FreeChat
        @Environment(\.backgroundProminence) private var prominence

        var body: some View {
            HStack(spacing: 6) {
                Label { Text(chat.title).textRole(.body).foregroundStyle(TreeLook.title(prominence)).lineLimit(1).truncationMode(.tail) } icon: {
                    Image(systemName: AppSymbol.chat).foregroundStyle(LookA.secondary)
                }
                Spacer(minLength: 6)
                DotA(color: TreeLook.color(chat.state), live: chat.state == .working && !chat.queued)
                    .frame(width: 6, height: 6)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(chat.title), \(chat.state.word)")
        }
    }

    /// The small SF Symbol picker: a grid of common symbols and "Use default icon". The hub checks the name's shape.
    struct IconPickerA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let done: () -> Void

        static let symbols = [
            "folder", "hammer", "wrench.and.screwdriver", "terminal", "chevron.left.forwardslash.chevron.right", "globe",
            "doc.text", "book", "paintbrush", "camera", "music.note", "gamecontroller",
            "cart", "creditcard", "chart.bar", "map", "airplane", "house",
            "heart", "star", "leaf", "flame", "bolt", "cpu",
        ]

        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                Text("Icon for \(project.name)").textRole(.secondary, weight: .medium).foregroundStyle(LookA.secondary)
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(30), spacing: 4), count: 6), spacing: 4) {
                    ForEach(Self.symbols, id: \.self) { name in
                        Button { set(name) } label: {
                            Image(systemName: name).font(LookA.icon(13))
                                .foregroundStyle(project.icon == name ? AnyShapeStyle(LookA.white) : AnyShapeStyle(LookA.row))
                                .frame(width: 30, height: 28)
                                .background(project.icon == name ? AnyShapeStyle(TreeLook.selectedFill) : LookA.none, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .help(name)
                        .accessibilityLabel(name)
                    }
                }
                Button("Use default icon") { set(nil) }.buttonStyle(.plain).textRole(.secondary).foregroundStyle(LookA.muted)
                    .disabled(project.icon == nil)
            }
            .padding(12)
        }

        private func set(_ name: String?) {
            Task {
                _ = await store.setIcon(project: project.id, icon: name)
                done()
            }
        }
    }
#endif
