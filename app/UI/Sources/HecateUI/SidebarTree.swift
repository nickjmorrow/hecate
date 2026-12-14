#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The parts of the dense, Linear-like tree sidebar (Juice direction B): the project row, an agent under it with its
    /// tree connector, a free-standing chat, and the small SF Symbol picker.
    /// Words the sidebar's tags use.
    enum SidebarText {
        /// The Board row's tag: "1 question", "4 questions".
        static func questionBadge(_ count: Int) -> String { count == 1 ? "1 question" : "\(count) questions" }
    }

    enum TreeLook {
        static let rowRadius: CGFloat = 8
        /// Picked rows: the theme's selection (the violet accent at 18%) with an accent edge, apart from working blue.
        static let selectedFill = ThemeOverlay.selection
        static let selectedEdge = ThemeColor.accent.soft(.edge)
        static let agentIndent: CGFloat = 22
        static let connectorX: CGFloat = 13

        /// The mark of an agent: blue while it works (pulsing once a runner has it), amber waiting on him, green done.
        static func color(_ s: AgentState) -> AnyShapeStyle { StatusTable.mark(s).color }

        /// A worker held behind another reads amber like one waiting on him; the rest by their state.
        static func color(_ agent: ChatAgent) -> AnyShapeStyle { WorkerLook.color(agent) }
    }

    /// The row's background: selected (picked on the multi-select) is the design's blue fill with its outline; open (the one
    /// shown) is the design's quiet grey with no outline, so the two never look alike.
    struct TreeRowBackground: ViewModifier {
        let picked: Bool
        let selected: Bool
        let hovering: Bool
        var radius: CGFloat = TreeLook.rowRadius

        func body(content: Content) -> some View {
            let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
            content
                .background(selected ? AnyShapeStyle(TreeLook.selectedFill) : picked ? AnyShapeStyle(LookA.hoverRow) : hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: shape)
                // The open row is the hover tint twice over: the design's quiet grey, one step above a hovered row.
                .background(picked && !selected ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: shape)
                .overlay { if selected { shape.strokeBorder(TreeLook.selectedEdge) } }
        }
    }

    /// A project in the sidebar: its icon, name, its orchestrator's plan as done/total (when it has one) and its status mark. A click opens it;
    /// ⌘-click selects it and ⇧-click a range (no checkbox). The right-click menu sets its status and its icon.
    struct ProjectRowA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let picked: Bool
        let selected: Bool
        /// Applied to: the selection when this row is in it, else this row.
        let targets: [String]
        let open: () -> Void
        let select: (_ range: Bool) -> Void
        /// Its other chats in one quiet line ("3 working · 1 waiting"), with a disclosure for them; nil when it has none.
        var workers: WorkerSummary?
        var expanded = false
        var toggle: () -> Void = {}
        @State private var hovering = false
        @State private var choosingIcon = false

        private var status: ProjectStatus { project.shownStatus }

        /// What it is on, under its name ("Now: …", "Last: … · 2h", "No work yet"); none from an older hub, on a resting
        /// project, or when its only worker, shown below (the row open), says the same.
        private var nowLine: String? { NowNextText.sidebar(project, workersShown: workers != nil && expanded) }

        var body: some View {
            VStack(alignment: .leading, spacing: 1) {
                titleRow
                if let nowLine {
                    Text(nowLine).font(LookA.text(10)).foregroundStyle(LookA.time).lineLimit(1).truncationMode(.tail)
                        .padding(.leading, 22)
                }
            }
            .padding(.horizontal, 7).padding(.vertical, 5)
            .modifier(TreeRowBackground(picked: picked, selected: selected, hovering: hovering))
            .opacity(status.resting ? (picked || hovering ? 0.9 : StatusLook.dimmed + 0.2) : 1)
            .contentShape(.rect)
            .onTapGesture {
                let mods = NSEvent.modifierFlags
                if mods.contains(.command) { select(false) } else if mods.contains(.shift) { select(true) } else { open() }
            }
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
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
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(picked || selected ? .isSelected : [])
            .accessibilityAction { open() }
            .accessibilityAction(named: expanded ? "Hide workers" : "Show workers") { if workers != nil { toggle() } }
            .accessibilityAction(named: selected ? "Deselect" : "Select") { select(false) }
            .accessibilityAction(named: "Set icon") { choosingIcon = true }
            .accessibilityAction(named: "Use default icon") { useDefaultIcon() }
        }

        private var titleRow: some View {
            HStack(spacing: 6) {
                ProjectIconA(project: project)
                Text(project.name).font(LookA.text(12, picked ? .medium : .regular)).lineLimit(1).truncationMode(.tail)
                    .foregroundStyle(picked || hovering || selected ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.row))
                    .layoutPriority(1)
                Spacer(minLength: 6)
                if let text = workers?.text {
                    // The name keeps its room first: the worker count gives way (the open tree names each worker).
                    Text(text).font(LookA.text(10)).foregroundStyle(LookA.time).lineLimit(1).truncationMode(.tail)
                        .accessibilityHidden(true)
                    Button(action: toggle) {
                        Image(systemName: "chevron.right").font(LookA.icon(8, .semibold)).foregroundStyle(LookA.muted)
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
                if status.resting {
                    Text(status == .inactive ? (project.status.map { Self.quiet($0.at) } ?? "inactive") : status.label.lowercased())
                        .font(LookA.text(10)).foregroundStyle(LookA.time)
                }
                StatusDotA(status: status, color: status.resting ? nil : project.sidebarMark.color,
                           symbol: status.resting ? nil : project.sidebarMark.symbol, size: 6)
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

    /// A project's other chat, indented under it with the tree connector (a 1 pt line at the project's icon, an elbow into the row).
    struct AgentRowA: View {
        let agent: ChatAgent
        let picked: Bool
        let last: Bool
        let open: () -> Void
        @State private var hovering = false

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
                        Text(agent.title).font(LookA.text(11, picked ? .medium : .regular)).lineLimit(1).truncationMode(.tail)
                            .foregroundStyle(picked || hovering ? LookA.ink : LookA.secondary).layoutPriority(1)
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
            .padding(.leading, TreeLook.agentIndent).padding(.trailing, 7).padding(.vertical, 4)
            .modifier(TreeRowBackground(picked: picked, selected: false, hovering: hovering))
            .overlay(alignment: .leading) { Connector(last: last).stroke(LookA.rule, lineWidth: 1).frame(width: TreeLook.agentIndent) }
            .contentShape(.rect)
            .onTapGesture(perform: open)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(agent.title), \(worker.word)\(agent.plan.map { ", \($0.spoken)" } ?? "")\(agent.workerNote(asking: asking).map { ". \($0)" } ?? "")")
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityAction(.default, open)
        }

        /// The state word (not for working, the usual) then the reason, on the line under the title.
        private func stateLine(_ note: String?) -> some View {
            let tint = WorkerLook.wordColor(worker)
            let word = Text(worker != .working ? worker.word : "").foregroundStyle(tint)
            let rest = Text((worker != .working && note != nil ? " · " : "") + (note ?? "")).foregroundStyle(LookA.time)
            return Text("\(word)\(rest)").font(LookA.text(10)).lineLimit(3).fixedSize(horizontal: false, vertical: true)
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

    /// The CHATS section: one-off chats, a concept of their own (not projects). Its header carries the + that starts one; with
    /// none yet it says so. Its rows have no Ship, Land or Undo, since a one-off chat has no project to ship from.
    struct ChatsSectionA: View {
        let chats: [FreeChat]
        let filter: ProjectStatus?
        let picked: String?
        let creating: Bool
        let onNew: () -> Void
        let open: (String) -> Void

        var body: some View {
            let shown = chats.filter { SidebarOrder.keeps($0, filter: filter) }
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("CHATS").font(LookA.text(10, .bold)).tracking(0.4).foregroundStyle(LookA.muted).accessibilityAddTraits(.isHeader)
                    Spacer()
                    Text("\(shown.count)").font(LookA.text(10)).monospacedDigit().foregroundStyle(LookA.muted)
                    Button(action: onNew) {
                        Image(systemName: "plus").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.muted)
                            .frame(width: 18, height: 14).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(creating)
                    .help("Start a new chat of its own, not tied to a project (⌘N)")
                    .accessibilityLabel("New chat")
                }
                .padding(.horizontal, 8).padding(.top, 4).padding(.bottom, 2)
                if chats.isEmpty {
                    Text("No chats yet. + starts one.").font(LookA.text(11)).foregroundStyle(LookA.muted)
                        .padding(.horizontal, 8).padding(.vertical, 4)
                }
                ForEach(shown, id: \.chatId) { c in
                    FreeChatRowA(chat: c, picked: picked == c.chatId) { open(c.chatId) }
                }
            }
        }
    }

    /// A one-off chat under CHATS: its title and its mark. No project, so no Ship, Land or Undo.
    struct FreeChatRowA: View {
        let chat: FreeChat
        let picked: Bool
        let open: () -> Void
        @State private var hovering = false

        var body: some View {
            HStack(spacing: 6) {
                Image(systemName: "bubble.left").font(LookA.icon(10)).foregroundStyle(LookA.muted).frame(width: 16)
                    .accessibilityHidden(true)
                Text(chat.title).font(LookA.text(12, picked ? .medium : .regular)).lineLimit(1).truncationMode(.tail)
                    .foregroundStyle(picked || hovering ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.row))
                Spacer(minLength: 6)
                DotA(color: TreeLook.color(chat.state), live: chat.state == .working && !chat.queued)
                    .frame(width: 6, height: 6)
            }
            .padding(.horizontal, 7).padding(.vertical, 5)
            .modifier(TreeRowBackground(picked: picked, selected: false, hovering: hovering))
            .contentShape(.rect)
            .onTapGesture(perform: open)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(chat.title), \(chat.state.word)")
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(picked ? .isSelected : [])
            .accessibilityAction(.default, open)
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
                Text("Icon for \(project.name)").font(LookA.text(11, .medium)).foregroundStyle(LookA.secondary)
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
                Button("Use default icon") { set(nil) }.buttonStyle(.plain).font(LookA.text(11)).foregroundStyle(LookA.muted)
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
