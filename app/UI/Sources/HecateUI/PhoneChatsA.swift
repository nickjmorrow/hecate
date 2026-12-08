import Foundation
import SharedUI
import SwiftUI
import UniformTypeIdentifiers

/// The words on the iPhone's chat list (design/juice/setup-schedules-phone.html, "iPhone — Project chats"): one line
/// of last activity per project, a short time, and the header's spend. Plain logic, so the tests can reach it.
enum PhoneChatLine {
    /// "Asks: …", "Verdict passed · Ready to ship", "Failed: …", "Queued · …": where a project stands, in one line.
    /// `asking` is the open question or approval of the project, if it has one.
    static func preview(_ p: ProjectRow, asking: InboxItem?) -> String {
        if let asking { return "Asks: \(asking.title)" }
        let said = [p.doing, p.lastDone].compactMap { $0 }.first { !$0.isEmpty }
        switch p.state {
        case .failed:
            return "Failed: \(p.endReason ?? said ?? "the task did not finish")"
        case .stopped:
            return p.endReason.map { "Stopped · \($0)" } ?? "Stopped"
        case .queued:
            return said.map { "Queued · \($0)" } ?? "Queued"
        case .stuck:
            return "Stuck: \(p.endReason ?? said ?? "no progress")"
        case .paused:
            return said.map { "Paused · \($0)" } ?? "Paused"
        case .waiting:
            return "Waiting on you"
        case .checking:
            return said.map { "Checking · \($0)" } ?? "Checking the work"
        case .working:
            return said ?? "Working"
        case .done, .idle:
            if let v = p.verdict { return v.passed ? "Verdict passed · Ready to ship" : "Verdict failed: \(v.text)" }
            return said ?? "No conversation yet"
        }
    }

    /// "now", "2m", "1h", "3d", "2w": the list's time column.
    static func short(_ date: Date, now: Date = .now) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "now"
        case ..<3600: return "\(Int(s / 60))m"
        case ..<86400: return "\(Int(s / 3600))h"
        case ..<1_209_600: return "\(Int(s / 86400))d"
        default: return "\(Int(s / 604_800))w"
        }
    }

    /// When a project last did something: its state's time, else its last finished work.
    static func time(_ p: ProjectRow) -> Date? { p.stateAt ?? p.lastDoneAt }

    /// The orchestrator's row: what it last said (or, with nothing yet, what it is for), on one line.
    static func orchestratorPreview(_ chat: [ChatMessage]) -> String {
        guard let last = chat.last(where: { !$0.isStep }) else { return "Ask for anything" }
        return last.text.split(whereSeparator: \.isNewline).first.map(String.init) ?? last.text
    }

    /// "$4.12 / $25": the month's spend against its cap, the list header's right side.
    static func spend(month: Double, cap: Double) -> String {
        let capText = cap == cap.rounded() ? String(format: "$%.0f", cap) : Money.usd(cap)
        return "\(Money.usd(month)) / \(capText)"
    }

    /// "1 active task", "2 active tasks", nil for none: the orchestrator header's subtitle.
    static func activeTasks(_ n: Int) -> String? {
        n == 0 ? nil : n == 1 ? "1 active task" : "\(n) active tasks"
    }
}

extension HubStore {
    /// Tasks the orchestrator has open (started and not ended): its header's "2 active tasks", and what makes its dot blue.
    var openTaskCount: Int {
        let all = (graph?.requests.flatMap(\.tasks) ?? []) + (graph?.unprompted ?? [])
        return all.filter { !$0.ended }.count
    }
}

#if !os(macOS)

    // MARK: Look

    /// The iPhone's look for chats: the Mac's look A grounds, lines and status colors (the .hecate theme's extras),
    /// at the sizes of the drawing's phone frames, with text as Dynamic Type styles.
    enum PhoneLook {
        static let window = LookA.window
        static let bubble = LookA.bubble
        static let input = LookA.input
        static let tool = LookA.tool
        static let card = LookA.card
        static let pinned = LookA.newButton
        static let cardBorder = LookA.cardBorder
        static let pinnedBorder = LookA.rule
        static let headerRule = LookA.headerRule
        static let inputBorder = LookA.inputBorder
        static let ink = LookA.ink
        static let row = LookA.row
        static let secondary = LookA.secondary
        static let header = LookA.header
        static let label = LookA.label
        static let placeholder = LookA.placeholder
        static let time = LookA.time
        static let muted = LookA.muted
        static let working = LookA.working
        static let waiting = LookA.waiting
        static let done = LookA.done
        static let failed = LookA.failed

        /// A project's dot: working blue, waiting amber, done green, failed red, else grey.
        static func color(_ state: ProjectState) -> ThemeExtra {
            switch state {
            case .working, .checking: working
            case .waiting, .stuck: waiting
            case .done: done
            case .failed: failed
            case .idle, .queued, .paused, .stopped: muted
            }
        }
    }

    /// The drawing's status dot: 8 pt, pulsing while live.
    private struct PhoneDot: View {
        let color: ThemeExtra
        var live = false
        @State private var dim = false
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        var body: some View {
            Circle().fill(color).frame(width: Look.dot, height: Look.dot)
                .opacity(live && dim ? 0.45 : 1)
                .onAppear {
                    guard live, !reduceMotion else { return }
                    withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) { dim = true }
                }
                .accessibilityHidden(true)
        }
    }

    /// Where a push in the Chats tab goes.
    enum PhoneChatRoute: Hashable {
        case orchestrator
        case project(String)
    }

    // MARK: Chats list

    /// 04b: the list of conversations: the orchestrator pinned, then every project with its status.
    struct PhoneChatsTab: View {
        @Environment(HubStore.self) private var store
        /// The pushed chats, kept by the root so picking the Chats tab again can pop them.
        @Binding var path: [PhoneChatRoute]
        @Environment(\.tabIsVisible) private var tabIsVisible
        @State private var archivedOpen = false

        var body: some View {
            let busy = store.chat.awaitsReply || store.openTaskCount > 0
            return NavigationStack(path: $path) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        row(.orchestrator, dot: busy ? PhoneLook.working : PhoneLook.muted, live: busy,
                            name: "Orchestrator", time: store.chat.last.map { PhoneChatLine.short($0.at) },
                            preview: PhoneChatLine.orchestratorPreview(store.chat), pinned: true)
                        Text("Projects").lookARole(.footnote).foregroundStyle(PhoneLook.label)
                            .padding(.horizontal, 2).padding(.top, 4)
                            .accessibilityAddTraits(.isHeader)
                        let (shown, archived) = SidebarOrder.split(store.board?.projects ?? [], filter: nil)
                        ForEach(shown) { projectRow($0, dimmed: $0.shownStatus.resting) }
                        if !archived.isEmpty {
                            let toggleArchived = { withAnimation(.easeOut(duration: 0.15)) { archivedOpen.toggle() } }
                            Button(action: toggleArchived) {
                                HStack(spacing: 6) {
                                    Image(systemName: "chevron.right").font(LookA.icon(11, .semibold))
                                        .rotationEffect(.degrees(archivedOpen ? 90 : 0))
                                    Text("Archived (\(archived.count))").lookARole(.footnote)
                                    Spacer(minLength: 0)
                                }
                                .foregroundStyle(PhoneLook.label)
                                .padding(.horizontal, 2).padding(.vertical, 6)
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .tapTarget(action: toggleArchived)
                            .accessibilityValue(archivedOpen ? "Showing" : "Hidden")
                            if archivedOpen { ForEach(archived) { projectRow($0, dimmed: true) } }
                        }
                    }
                    .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
                    .tapTargets()
                }
                .background(PhoneLook.window)
                .safeAreaInset(edge: .top, spacing: 0) { header }
                .toolbar(.hidden, for: .navigationBar)
                .task(id: tabIsVisible) {
                    guard tabIsVisible else { return }
                    await store.loadGraph()
                }
                .watchesGraph()
                .navigationDestination(for: PhoneChatRoute.self) { route in
                    switch route {
                    case .orchestrator: PhoneOrchestratorChat(open: { path.append(.project($0)) })
                    case let .project(id): PhoneProjectChat(projectID: id)
                    }
                }
            }
        }

        /// The brand mark and name on the left, the month's spend on the right.
        private var header: some View {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        BrandMarkA()
                        Text("Hecate").lookARole(.secondary, .semibold)
                    }
                    .foregroundStyle(PhoneLook.ink)
                    .accessibilityElement(children: .combine)
                    Spacer(minLength: 10)
                    if let spend = store.board?.spend {
                        Text(PhoneChatLine.spend(month: spend.monthUsd, cap: spend.monthCapUsd))
                            .lookARole(.caption).monospacedDigit().foregroundStyle(PhoneLook.header)
                            .accessibilityLabel("\(Money.usd(spend.monthUsd)) of \(Money.usd(spend.monthCapUsd)) this month")
                    }
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                Rectangle().fill(PhoneLook.headerRule).frame(height: 1)
            }
            .background(PhoneLook.window)
        }

        private func projectRow(_ p: ProjectRow, dimmed: Bool) -> some View {
            let asking = store.inbox.first { $0.projectId == p.id }
            return row(.project(p.id), dot: PhoneLook.color(p.state), live: p.state == .working || p.state == .checking,
                       name: p.name, time: PhoneChatLine.time(p).map { PhoneChatLine.short($0) },
                       preview: PhoneChatLine.preview(p, asking: asking), pinned: false)
                .opacity(dimmed ? 0.6 : 1)
        }

        private func row(_ route: PhoneChatRoute, dot: ThemeExtra, live: Bool, name: String, time: String?, preview: String, pinned: Bool) -> some View {
            NavigationLink(value: route) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        HStack(spacing: 8) {
                            PhoneDot(color: dot, live: live)
                            Text(name).lookARole(.secondary, .medium).foregroundStyle(PhoneLook.ink).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        if let time { Text(time).lookARole(.fine).foregroundStyle(PhoneLook.time) }
                    }
                    Text(preview).lookAText(12.5, line: 17).foregroundStyle(PhoneLook.secondary).lineLimit(1).truncationMode(.tail)
                }
                .padding(.horizontal, 12).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(pinned ? PhoneLook.pinned : PhoneLook.card, in: .rect(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(pinned ? PhoneLook.pinnedBorder : PhoneLook.cardBorder))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
        }
    }

    // MARK: More

    /// The screens the four-tab bar's first three have no room for. The list is `PhoneMoreScreen`; this wires it to the
    /// hub's numbers, the push switch and the pushed pages.
    struct PhoneMoreTab: View {
        @Environment(HubStore.self) private var store
        @Environment(\.tabIsVisible) private var tabIsVisible
        @Binding var path: NavigationPath
        private var push = Push.shared

        init(path: Binding<NavigationPath>) { _path = path }

        var body: some View {
            NavigationStack(path: $path) {
                PhoneMoreScreen(summary: PhoneMoreSummary(store: store),
                                notifications: Binding(get: { push.enabled }, set: { on in Task { await push.set(on) } }),
                                note: push.note)
                    .toolbar(.hidden, for: .navigationBar)
                    .task(id: tabIsVisible) {
                        guard tabIsVisible else { return }
                        await store.loadGraph()
                    }
                    .watchesGraph()
                    .navigationDestination(for: AppTab.self) { tab in
                        switch tab {
                        case .graph: GraphView()
                        case .board: BoardView(open: { id in open(project: id) })
                        case .costs: CostsView()
                        case .how: HowItWorksView()
                        case .orchestrator, .inbox, .schedules: EmptyView()
                        }
                    }
                    .navigationDestination(for: PhoneChatRoute.self) { route in
                        if case let .project(id) = route { PhoneProjectChat(projectID: id) }
                    }
            }
        }

        /// A project picked on Board opens its chat, the same one the Chats tab opens, not a second project page.
        private func open(project id: String) {
            path.append(PhoneChatRoute.project(id))
        }
    }

    // MARK: Orchestrator chat

    /// 04a: the orchestrator's chat. Its title, its open tasks and model above; his messages as bubbles and its replies
    /// as flat text; what it did as tool rows; the tasks it started and their questions under each request; the box.
    struct PhoneOrchestratorChat: View {
        @Environment(HubStore.self) private var store
        @Environment(\.tabIsVisible) private var tabIsVisible
        let open: (String) -> Void
        private var draft: Binding<String> { Binding(get: { store.drafts[HubStore.orchestratorDraftKey] ?? "" }, set: { store.drafts[HubStore.orchestratorDraftKey] = $0.isEmpty ? nil : $0 }) }

        private var thinking: Bool { store.chat.awaitsReply }

        private var activeCount: Int { store.openTaskCount }

        var body: some View {
            let subtitle = PhoneChatLine.activeTasks(activeCount)
            let busy = thinking || activeCount > 0
            return PhoneChatScroll(trailingKey: "\(store.chat.count)-\(store.inbox.count)", empty: store.chat.isEmpty,
                                   emptyTitle: "Ask for anything",
                                   emptyMessage: "Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.") {
                ForEach(turns) { turn in
                    switch turn {
                    case let .owner(m): PhoneBubble(text: m.text, time: m.at)
                    case let .reply(m): PhoneAgentText(text: Transcript.styled(m.text))
                    case let .work(_, tasks, steps): work(tasks, steps)
                    }
                }
                if thinking {
                    Label(store.board?.runner.online == false ? "The runner is off: it will answer once it's back" : "Thinking…",
                          systemImage: store.board?.runner.online == false ? "pause.circle" : "ellipsis")
                        .lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: "Ask the orchestrator…", fieldName: "Message to the orchestrator",
                              busy: store.sending.contains("chat"), stop: nil, send: send)
            }
            .phoneChatTitle(title: "Orchestrator", subtitle: subtitle, dot: busy ? PhoneLook.working : PhoneLook.muted, live: busy) {
                PhoneModelMenu(label: ModelText.label(choice: store.models?.orchestrator, used: store.models?.orchestratorUsed),
                               title: "Model for the orchestrator", choice: store.models?.orchestrator ?? "auto",
                               note: "Automatic: Sonnet, or Opus when a request asks for planning, design or research.") { m in
                    Task { await store.setOrchestratorModel(m) }
                }
            }
            .task(id: tabIsVisible) {
                guard tabIsVisible else { return }
                await store.loadGraph()
                await store.loadModels()
            }
            .onChange(of: store.chat.count) { if tabIsVisible { Task { await store.loadModels() } } }
            .watchesGraph()
        }

        /// What it did for a request: its steps as tool rows, the tasks it started, and their open questions.
        private func work(_ tasks: [GraphTask], _ steps: [ChatMessage]) -> some View {
            VStack(alignment: .leading, spacing: 10) {
                if !steps.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(steps) { PhoneToolRow(symbol: PhoneToolRow.symbol(forStep: $0.text), title: $0.text, detail: $0.detail) }
                    }
                }
                if !tasks.isEmpty {
                    PhoneTaskList(tasks: tasks, open: open)
                }
                // A project has one open task at a time, so an open item of a project whose task here is open is that task's.
                ForEach(store.inbox.filter { item in tasks.contains { !$0.ended && $0.projectId == item.projectId } }) { InboxCard(item: $0) }
            }
        }

        /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
        /// before his next message (as on the Mac).
        private var turns: [Turn] {
            let byRequest = Dictionary((store.graph?.requests ?? []).map { ($0.id, $0.tasks) }, uniquingKeysWith: { a, _ in a })
            var out: [Turn] = []
            var request: String?
            var steps: [ChatMessage] = []
            func close() {
                let tasks = request.flatMap { byRequest[$0] } ?? []
                if !tasks.isEmpty || !steps.isEmpty { out.append(.work(request ?? steps[0].id, tasks, steps)) }
                steps = []
            }
            for m in store.chat {
                if m.isOwner {
                    close()
                    request = m.id
                    out.append(.owner(m))
                } else if m.isStep {
                    steps.append(m)
                } else {
                    out.append(.reply(m))
                }
            }
            close()
            return out
        }

        private enum Turn: Identifiable {
            case owner(ChatMessage)
            case reply(ChatMessage)
            case work(String, [GraphTask], [ChatMessage])

            var id: String {
                switch self {
                case let .owner(m), let .reply(m): m.id
                case let .work(r, _, _): "work-\(r)"
                }
            }
        }

        private func send() {
            let text = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft.wrappedValue = ""
            // Refused (the hub is down, or the text is too long): give the text back so nothing is lost. It goes to the
            // store's draft, so it arrives even if the chat was closed meanwhile.
            Task { if await !store.say(text) { store.putBack(text, chat: HubStore.orchestratorDraftKey) } }
        }
    }

    // MARK: Project chat

    /// One project's conversation with its agent: the transcript as on the Mac, in the phone's size, and the box.
    /// Typing to a running agent hands it the message; with no task open the text starts a new one.
    struct PhoneProjectChat: View {
        @Environment(HubStore.self) private var store
        @Environment(\.tabIsVisible) private var tabIsVisible
        let projectID: String
        @State private var feed: ConversationFeed
        private var draft: Binding<String> {
            Binding(get: { store.drafts[projectID] ?? "" }, set: { text in
                store.drafts[projectID] = text.isEmpty ? nil : text
                // The "not sent" warning is about the text it returned: with the box emptied by hand it no longer applies.
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { store.returnedWarnings.remove(projectID) }
            })
        }
        /// Files he attached to the message being written; they go with it.
        @State private var attachments: [AttachedFile] = []
        /// Set when the draft holds a message the agent never read (the task stopped first).
        private var returned: Bool { store.returnedWarnings.contains(projectID) }

        /// `feed` is for the render test: a conversation already read.
        init(projectID: String, feed: ConversationFeed = ConversationFeed()) {
            self.projectID = projectID
            _feed = State(initialValue: feed)
        }

        var body: some View {
            Group {
                if let p = store.project(projectID) {
                    chat(p)
                } else {
                    EmptyStateA("Project not found", systemImage: "questionmark.folder", message: "The hub no longer lists this project.") {}
                }
            }
            .background(PhoneLook.window)
            .task(id: "\(projectID)-\(store.board?.seq ?? 0)-\(store.board?.epoch ?? "")-\(tabIsVisible)") {
                guard tabIsVisible, let client = store.client else { return }
                let seq = store.board?.seq ?? 0
                let epoch = store.board?.epoch
                let plan = feed.plan(project: projectID, boardSeq: seq, epoch: epoch)
                guard let (done, e) = await ConversationFeed.fetch(plan, client: client, project: projectID) else { return }
                if feed.apply(done, project: projectID, boardSeq: seq, epoch: epoch, events: e) { putBackUnsent() }
            }
        }

        private func taskOpen(_ p: ProjectRow) -> Bool { p.state.isLive || p.state == .queued || p.state == .stuck }

        private func chat(_ p: ProjectRow) -> some View {
            let items = feed.items
            let open = taskOpen(p)
            var stop: (() -> Void)?
            if open, let task = p.taskId, !store.sending.contains("stop-\(task)") { stop = { Task { await store.stop(task: task) } } }
            let detail: ProjectState? = [.failed, .stuck, .stopped, .queued].contains(p.state) ? p.state : nil
            return PhoneChatScroll(trailingKey: "\(items.count)-\(p.state.rawValue)", empty: items.isEmpty,
                                   emptyTitle: "No conversation yet", emptyMessage: "Type below to give \(p.name) a task.") {
                if let suggestion = p.suggestion {
                    Text("Suggested status: \(suggestion.status.label). \(suggestion.why)").lookARole(.footnote).foregroundStyle(PhoneLook.secondary)
                }
                ForEach(items) { item in
                    row(item, project: p)
                }
                if p.state.isLive {
                    HStack(spacing: 8) {
                        PhoneDot(color: PhoneLook.color(p.state), live: true)
                        Text(p.state == .checking ? "Checking the work…" : p.state == .waiting ? "Waiting on you" : "Working…")
                    }
                    .lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: open ? "Message \(p.name)…" : "New task for \(p.name)…",
                              fieldName: open ? "Message to \(p.name)" : "New task for \(p.name)",
                              busy: store.sending.contains("message-\(projectID)"), stop: stop, send: send,
                              attachments: $attachments,
                              warning: returned ? "Not sent: the task stopped before the agent read it. Send it again, or edit it first." : nil)
            }
            .phoneChatTitle(title: p.name, subtitle: detail?.label.lowercased(), dot: PhoneLook.color(p.state), live: p.state == .working || p.state == .checking) {
                HStack(spacing: 4) {
                    Text([Money.usd(p.costUsd), model(p)].compactMap { $0 }.joined(separator: " · "))
                        .lookARole(.caption).foregroundStyle(PhoneLook.header).lineLimit(1)
                    Menu {
                        NavigationLink { ProjectDetailView(projectID: p.id) } label: { Label("Project details", systemImage: "info.circle") }
                        NavigationLink { ShipRecipePage(projectId: p.id) } label: { Label("Ship recipe", systemImage: "shippingbox") }
                        if let task = p.taskId, !open, p.state.canRetry {
                            Button { Task { await store.retry(task: task) } } label: { Label("Retry", systemImage: "arrow.clockwise") }
                                .disabled(store.sending.contains("retry-\(task)"))
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle").font(LookA.icon(15)).foregroundStyle(PhoneLook.secondary)
                            .frame(width: TapTargets.minimum, height: TapTargets.minimum).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, -12)
                    .accessibilityLabel("More for \(p.name)")
                }
            }
        }

        private func model(_ p: ProjectRow) -> String? {
            p.taskId == nil ? nil : ModelText.label(choice: p.taskModel, used: p.taskModelUsed)
        }

        @ViewBuilder private func row(_ item: TranscriptItem, project _: ProjectRow) -> some View {
            switch item {
            case let .owner(_, text):
                PhoneBubble(text: text, time: nil)
            case let .agent(_, text):
                PhoneAgentText(text: feed.styled[item.id] ?? Transcript.styled(text))
            case let .tool(_, title, result, failed):
                PhoneToolRow(symbol: result == nil ? "circle.dotted" : failed ? "xmark" : PhoneToolRow.symbol(forTool: title), title: title, detail: result)
            case let .asked(_, itemId, approval, title, answer):
                if answer == nil, let open = store.inbox.first(where: { $0.id == itemId }) {
                    InboxCard(item: open)
                } else {
                    PhoneToolRow(symbol: approval ? "hand.raised" : "questionmark", title: "\(approval ? "Approval" : "Asked you") — \(title)",
                                 detail: answer.map { approval ? "You chose \($0)" : "You answered \u{201C}\($0)\u{201D}" } ?? "Withdrawn")
                }
            case let .verdict(id, passed, text, _):
                VStack(alignment: .leading, spacing: 4) {
                    PhoneToolRow(symbol: passed ? "checkmark.seal" : "xmark.seal", title: passed ? "Check passed" : "Check failed", detail: text)
                    if let task = feed.event(id)?.taskId { openResult(task) }
                }
            case let .note(id, title, detail, kind):
                VStack(alignment: .leading, spacing: 4) {
                    PhoneToolRow(symbol: Self.noteSymbol(kind), title: title, detail: detail)
                    if kind == "task_done", let task = feed.event(id)?.taskId { openResult(task) }
                }
            }
        }

        private func openResult(_ task: String) -> some View {
            ResultLink(taskId: task, title: "Open result").lookARole(.caption, .medium).foregroundStyle(PhoneLook.working).padding(.leading, 10)
        }

        private static func noteSymbol(_ kind: String) -> String {
            switch kind {
            case "task_stopped": "stop"
            case "task_done": "checkmark"
            case "ship_started", "ship_done": "shippingbox"
            default: "exclamationmark.triangle"
            }
        }

        /// A message the agent never read comes back into the box, once, ahead of anything he has typed since.
        private func putBackUnsent() {
            guard let unsent = Transcript.unsent(feed.events) else { return }
            let fresh = unsent.seqs.filter { !store.returnedUnsent.contains($0) }
            guard !fresh.isEmpty else { return }
            store.returnedUnsent.formUnion(fresh)
            store.putBack(unsent.text, chat: projectID)
            store.returnedWarnings.insert(projectID)
        }

        private func send() {
            let text = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft.wrappedValue = ""
            store.returnedWarnings.remove(projectID)
            let id = projectID
            let files = attachments
            attachments = []
            Task {
                if await !store.message(project: id, text: text, attachments: files) {
                    store.putBack(text, chat: id)
                    attachments = files + attachments
                }
            }
        }
    }

    // MARK: Pieces

    private extension View {
        /// The chat's header, drawn as the design's (padding 8, 16, 12 and a hairline): a back chevron (the design's chat
        /// sits at the top of its tabs; here it is pushed), a dot, the title and a grey subtitle on the left, a fact at
        /// the right. Drawn in the screen, not in the navigation bar: the bar gave the right-hand text a glass button
        /// that recoloured it, and let the transcript pass under the title. The edge swipe still goes back.
        func phoneChatTitle(title: String, subtitle: String?, dot: ThemeExtra, live: Bool, @ViewBuilder trailing: () -> some View) -> some View {
            let trailing = trailing()
            return toolbar(.hidden, for: .navigationBar)
                .background(PhoneEdgeSwipeBack())
                .safeAreaInset(edge: .top, spacing: 0) {
                    PhoneChatHeader(title: title, subtitle: subtitle, dot: dot, live: live) { trailing }
                }
        }
    }

    private struct PhoneChatHeader<Trailing: View>: View {
        let title: String
        let subtitle: String?
        let dot: ThemeExtra
        let live: Bool
        @ViewBuilder var trailing: Trailing
        @Environment(\.dismiss) private var dismiss

        var body: some View {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Button { dismiss() } label: {
                        FeatherIcon(name: .chevron, size: 16, stroke: 1.8).rotationEffect(.degrees(180)).foregroundStyle(PhoneLook.secondary)
                            .frame(width: TapTargets.minimum, height: TapTargets.minimum).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .padding(.leading, -14).padding(.trailing, -14) // the 44 pt frame, without moving the dot
                    .accessibilityLabel("Back")
                    HStack(spacing: 8) {
                        PhoneDot(color: dot, live: live)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(title).lookAText(15, .semibold, line: 20).foregroundStyle(PhoneLook.ink).lineLimit(1)
                            if let subtitle { Text(subtitle).lookAText(12, line: LookA.line(12)).foregroundStyle(PhoneLook.header).lineLimit(1) }
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 10)
                    trailing
                }
                .padding(.horizontal, 16).padding(.vertical, 2)
                .padding(.bottom, 8)
                Rectangle().fill(PhoneLook.headerRule).frame(height: 1)
            }
            .background(PhoneLook.window)
        }
    }

    /// With the navigation bar hidden UIKit turns the edge swipe off; this turns it back on for the screen it sits behind.
    private struct PhoneEdgeSwipeBack: UIViewControllerRepresentable {
        final class Controller: UIViewController {
            override func viewDidAppear(_ animated: Bool) {
                super.viewDidAppear(animated)
                navigationController?.interactivePopGestureRecognizer?.delegate = nil
                navigationController?.interactivePopGestureRecognizer?.isEnabled = true
            }
        }

        func makeUIViewController(context _: Context) -> Controller { Controller() }
        func updateUIViewController(_: Controller, context _: Context) {}
    }

    /// The model, as the drawing's grey name at the header's right, with a menu to pick another: Automatic first, then
    /// each model Claude Code offers with what it is for (the Mac's list, as a menu).
    private struct PhoneModelMenu: View {
        @Environment(HubStore.self) private var store
        let label: String
        let title: String
        /// "auto" or a model id.
        let choice: String
        var note: String?
        let pick: (String) -> Void

        var body: some View {
            Menu {
                Section(title) {
                    row("auto", "Automatic", "Hecate picks per task from the kind and size of the work")
                    ForEach(store.models?.models ?? []) { m in row(m.value, m.displayName, m.description) }
                    if let note { Text(note) }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(label).lookARole(.caption)
                    Image(systemName: "chevron.down").font(LookA.icon(8, .bold))
                }
                .foregroundStyle(PhoneLook.header)
                .lineLimit(1)
                .padding(.horizontal, 8).frame(minHeight: TapTargets.minimum)
                .contentShape(.rect)
            }
            .buttonStyle(.plain) // the system's own button look would recolour the label
            .accessibilityLabel("\(title): \(label)")
            .task { await store.loadModels() }
        }

        private func row(_ value: String, _ name: String, _ about: String) -> some View {
            let on = value == choice || store.models?.models.first(where: { $0.value == value })?.resolvedModel == choice
            return Button { if !on { pick(value) } } label: {
                Text(name)
                Text(about)
                if on { Image(systemName: "checkmark") }
            }
        }
    }

    /// The tasks the orchestrator started, as the drawing's one card: a row each (dot, project, what it was asked, and
    /// where it stands at the right). A tap opens the project's chat.
    private struct PhoneTaskList: View {
        let tasks: [GraphTask]
        let open: (String) -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(tasks) { t in
                    let action = { open(t.projectId) }
                    Button(action: action) { row(t) }
                        .buttonStyle(.plain)
                        .tapTarget(shareGap: true, action: action)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint("Opens the project's chat")
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PhoneLook.card, in: .rect(cornerRadius: Radius.small, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(PhoneLook.cardBorder))
        }

        private func row(_ task: GraphTask) -> some View {
            let stage = task.current
            let (word, color, live): (String, ThemeExtra, Bool) = switch (stage?.key, stage?.status) {
            case (_, .waiting?): ("waiting on you", PhoneLook.waiting, false)
            case (.done?, .done?): ("done", PhoneLook.done, false)
            case (_, .failed?): ("failed", PhoneLook.failed, false)
            case (_, .halted?): ("stopped", PhoneLook.muted, false)
            case (.check?, _): ("checking", PhoneLook.working, true)
            case (.work?, .active?): ("working", PhoneLook.working, true)
            default: ("queued", PhoneLook.muted, false)
            }
            let queued = word == "queued"
            return HStack(spacing: 12) {
                HStack(spacing: 9) {
                    PhoneDot(color: color, live: live)
                    Text(task.project).lookAText(14, .medium, line: 20).foregroundStyle(queued ? PhoneLook.secondary : PhoneLook.ink).lineLimit(1)
                        .layoutPriority(1)
                    Text("—").lookAText(14, line: 20).foregroundStyle(PhoneLook.muted)
                    Text(task.objective).lookAText(14, line: 20).foregroundStyle(queued ? PhoneLook.muted : PhoneLook.row).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 0)
                Text(word).lookAText(12, line: 16).monospacedDigit().foregroundStyle(PhoneLook.time).lineLimit(1).fixedSize()
            }
            .contentShape(.rect)
        }
    }

    /// A transcript that opens at its end, follows new lines, lets a drag down hide the keyboard, and keeps the box
    /// (which rides above the keyboard) under it.
    private struct PhoneChatScroll<Content: View, Composer: View>: View {
        let trailingKey: String
        let empty: Bool
        let emptyTitle: String
        let emptyMessage: String
        @ViewBuilder var content: Content
        @ViewBuilder var composer: Composer
        private static var end: String { "end" }

        var body: some View {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        content
                        Color.clear.frame(height: 0).id(Self.end)
                    }
                    .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
                    .tapTargets()
                }
                .scrollDismissesKeyboard(.interactively)
                .defaultScrollAnchor(.bottom)
                .overlay { if empty { EmptyStateA(emptyTitle, systemImage: "bubble.left.and.bubble.right", message: emptyMessage) {} } }
                .onChange(of: trailingKey) { withAnimation { proxy.scrollTo(Self.end, anchor: .bottom) } }
                .onAppear { proxy.scrollTo(Self.end, anchor: .bottom) }
            }
            .background(PhoneLook.window)
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        }
    }

    /// His message: a bubble on the right, at most 88% wide, with the time under it.
    private struct PhoneBubble: View {
        let text: String
        let time: Date?

        var body: some View {
            VStack(alignment: .trailing, spacing: 4) {
                Text(text).lookAText(13.5, line: 20).foregroundStyle(PhoneLook.ink).textSelection(.enabled)
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(PhoneLook.bubble, in: .rect(cornerRadius: Radius.card, style: .continuous))
                    .containerRelativeFrame(.horizontal, alignment: .trailing) { w, _ in w * 0.88 }
                if let time { Text(time.formatted(date: .omitted, time: .shortened)).lookARole(.fine).foregroundStyle(PhoneLook.time) }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("You: \(text)")
        }
    }

    /// Its words: flat text on the window, no bubble.
    private struct PhoneAgentText: View {
        let text: AttributedString

        var body: some View {
            Text(text).lookAText(13.5, line: 21).foregroundStyle(PhoneLook.ink).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// A tool call or step: an icon and a line, a chevron when there is more, which opens in mono underneath.
    private struct PhoneToolRow: View {
        let symbol: String
        let title: String
        var detail: String?
        @State private var expanded = false

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                let toggle = { if detail?.isEmpty == false { withAnimation(.easeOut(duration: 0.15)) { expanded.toggle() } } }
                Button(action: toggle) {
                    HStack(spacing: 8) {
                        HStack(spacing: 7) {
                            Image(systemName: symbol).font(LookA.icon(11)).foregroundStyle(PhoneLook.muted).frame(width: 14)
                            Text(title).lookAText(12.5, line: 17).foregroundStyle(PhoneLook.row).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 8)
                        if detail?.isEmpty == false {
                            Image(systemName: "chevron.right").font(LookA.icon(11)).foregroundStyle(PhoneLook.muted)
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                    }
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .tapTarget(shareGap: true, enabled: detail?.isEmpty == false, action: toggle)
                if expanded, let detail {
                    Text(detail).lookAMono(12, line: 18).foregroundStyle(PhoneLook.muted).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 31).padding(.trailing, 10).padding(.top, 7).padding(.bottom, 9)
                        .overlay(alignment: .top) { Rectangle().fill(PhoneLook.cardBorder).frame(height: 1) }
                }
            }
            .background(PhoneLook.tool, in: .rect(cornerRadius: Radius.small, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityValue(detail?.isEmpty == false ? (expanded ? "Expanded" : "Collapsed") : "")
        }

        static func symbol(forStep step: String) -> String {
            if step.hasPrefix("Started") { return "chevron.forward" }
            if step.hasPrefix("Read") || step.hasPrefix("Looked") { return "checkmark" }
            if step.hasPrefix("Stopped") { return "stop" }
            if step.hasPrefix("Asked") { return "questionmark" }
            return "text.bubble"
        }

        static func symbol(forTool title: String) -> String {
            title.hasPrefix("Edit") || title.hasPrefix("Write") ? "pencil" : title.hasPrefix("Ran") || title.hasPrefix("Bash") ? "apple.terminal" : "checkmark"
        }
    }

    /// The message box as the drawing has it: an attach button, the field, and a send button (stop beside it while a task
    /// runs). Attach shows where the hub takes files: a project's messages, not the orchestrator's.
    private struct PhoneComposer: View {
        @Binding var draft: String
        let placeholder: String
        let fieldName: String
        let busy: Bool
        let stop: (() -> Void)?
        let send: () -> Void
        /// The files attached to this message; nil where the hub takes none (the orchestrator's chat).
        var attachments: Binding<[AttachedFile]>?
        var warning: String?
        @FocusState private var focused: Bool
        @State private var picking = false
        @State private var attachError: String?

        private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                if let warning = attachError ?? warning { Text(warning).lookARole(.caption).foregroundStyle(PhoneLook.waiting).padding(.horizontal, 4) }
                if let files = attachments?.wrappedValue, !files.isEmpty { chips(files) }
                HStack(alignment: .bottom, spacing: 8) {
                    if attachments != nil {
                        Button { picking = true } label: {
                            FeatherIcon(name: .paperclip, size: 15).foregroundStyle(PhoneLook.secondary)
                                .frame(width: 28, height: 28)
                        }
                        .buttonStyle(.plain)
                        .tapTarget(grow: .horizontal(leading: 10, trailing: 0)) { picking = true }
                        .accessibilityLabel("Attach a file")
                    }
                    TextField(fieldName, text: $draft, prompt: Text(placeholder).foregroundStyle(PhoneLook.placeholder), axis: .vertical)
                        .lookARole(.footnote).foregroundStyle(PhoneLook.ink)
                        .lineLimit(1...6)
                        .focused($focused)
                        .submitLabel(.send)
                        .padding(.vertical, 5)
                    if let stop {
                        Button(action: stop) {
                            Image(systemName: "stop.fill").font(LookA.icon(11, .bold))
                                .frame(width: 28, height: 28)
                                .foregroundStyle(PhoneLook.ink)
                                .background(PhoneLook.bubble, in: .rect(cornerRadius: Radius.control, style: .continuous))
                        }
                        .tapTarget(action: stop)
                        .accessibilityLabel("Stop the task")
                    }
                    Button(action: send) {
                        FeatherIcon(name: .sendArrow, size: 14, stroke: 2.2)
                            .frame(width: 28, height: 28)
                            .foregroundStyle(PhoneLook.window)
                            .background(PhoneLook.ink, in: .rect(cornerRadius: Radius.control, style: .continuous))
                    }
                    .disabled(empty || busy)
                    .tapTarget(enabled: !(empty || busy), action: send)
                    .opacity(empty || busy ? 0.4 : 1)
                    .accessibilityLabel("Send")
                }
                .padding(.leading, 10).padding(.trailing, 6).padding(.vertical, 6)
                .background(PhoneLook.input, in: .rect(cornerRadius: Radius.card, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(PhoneLook.inputBorder))
            }
            .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 10)
            .tapTargets()
            .background(PhoneLook.window.opacity(0.96))
            .overlay(alignment: .top) { Rectangle().fill(PhoneLook.headerRule).frame(height: 1) }
            .fileImporter(isPresented: $picking, allowedContentTypes: Self.kinds, allowsMultipleSelection: true) { result in
                if case let .success(urls) = result { add(urls) }
            }
        }

        /// What the hub accepts: images, PDFs and plain text.
        private static let kinds: [UTType] = [.png, .jpeg, .gif, .webP, .pdf, .plainText, .json, .commaSeparatedText,
                                              UTType(filenameExtension: "md"), UTType(filenameExtension: "log")].compactMap(\.self)

        /// The picked files read in (the hub checks the kinds again from their bytes); too many, too big or unreadable
        /// ones are skipped and said so.
        private func add(_ urls: [URL]) {
            guard let attachments else { return }
            var problems: [String] = []
            for url in urls {
                guard attachments.wrappedValue.count < AttachedFile.limit else { problems.append("At most \(AttachedFile.limit) files"); break }
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url), !data.isEmpty else { problems.append("\(url.lastPathComponent) couldn't be read"); continue }
                guard data.count <= AttachedFile.maxBytes else { problems.append("\(url.lastPathComponent) is over 5 MB"); continue }
                let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                attachments.wrappedValue.append(AttachedFile(name: url.lastPathComponent, type: type, data: data))
            }
            attachError = problems.isEmpty ? nil : problems.joined(separator: ". ") + "."
        }

        private func chips(_ files: [AttachedFile]) -> some View {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(files) { f in
                        HStack(spacing: 6) {
                            FeatherIcon(name: .paperclip, size: 11).foregroundStyle(PhoneLook.muted)
                            Text(f.name).lookARole(.caption).foregroundStyle(PhoneLook.row).lineLimit(1)
                            Button { attachments?.wrappedValue.removeAll { $0.id == f.id }; attachError = nil } label: {
                                Image(systemName: "xmark").font(LookA.icon(9, .bold)).foregroundStyle(PhoneLook.muted).frame(width: 20, height: 20)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove \(f.name)")
                        }
                        .padding(.leading, 8).padding(.trailing, 2).padding(.vertical, 2)
                        .background(PhoneLook.tool, in: .rect(cornerRadius: Radius.small, style: .continuous))
                    }
                }
            }
            .padding(.horizontal, 2)
        }
    }
#endif
