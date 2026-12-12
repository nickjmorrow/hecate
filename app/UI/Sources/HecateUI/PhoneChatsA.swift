import Foundation
import SharedUI
import SwiftUI

/// The words on the iPhone's chat list (design/juice/setup-schedules-phone.html, "iPhone — Project chats"): one line
/// of last activity per project, a short time, and the header's spend. Plain logic, so the tests can reach it.
enum PhoneChatLine {
    /// "Asks: …", "Verdict passed · Ready to ship", "Failed: …", "Queued · …": where a project stands, in one line.
    /// `asking` is the open question or approval of the project, if it has one.
    static func preview(_ p: ProjectRow, asking: InboxItem?, now date: Date = .now) -> String {
        if let asking { return "Asks: \(asking.title)" }
        // The hub's Now line ("Now: …", "Last: … · 2h", "No work yet"); an older hub sends none and the line reads as before.
        // Only the state word (the hub couldn't read more): the line below says more than that.
        if let now = p.now, now.kind != "state", let line = NowNextText.line(now, at: date) { return line }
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
        case .capped:
            return "Hit a limit: \(p.endReason ?? "it stopped at one of its limits")"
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
            case .waiting, .stuck, .capped: waiting
            case .done: done
            case .failed: failed
            case .idle, .queued, .paused, .stopped: muted
            }
        }
    }

    /// The drawing's status dot: 8 pt, pulsing while live.
    struct PhoneDot: View {
        let color: ThemeExtra
        var live = false
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        /// Set by the render tests: a still frame is drawn (a pulsing layer renders at the wrong place in a snapshot).
        @MainActor static var still = false
        private var dot: some View { Circle().fill(color).frame(width: Look.dot, height: Look.dot) }

        var body: some View {
            Group {
                if live && !reduceMotion && !Self.still {
                    // The pulse changes the dot's opacity and nothing else: a repeating animation put on the view itself
                    // also took the header's layout settling and left the dot drifting.
                    dot.phaseAnimator([1.0, 0.45]) { content, phase in content.opacity(phase) } animation: { _ in .easeInOut(duration: 1.1) }
                } else {
                    dot
                }
            }
                .accessibilityHidden(true)
        }
    }

    /// Where a push in the Chats tab goes.
    enum PhoneChatRoute: Hashable {
        case orchestrator
        case project(String)
        /// One of a project's other chats (a worker), from its row under the project.
        case chat(String)
    }

    // MARK: Chats list

    /// 04b: the list of conversations: the orchestrator pinned, then every project with its status.
    struct PhoneChatsTab: View {
        @Environment(HubStore.self) private var store
        /// The pushed chats, kept by the root so picking the Chats tab again can pop them.
        @Binding var path: [PhoneChatRoute]
        @Environment(\.tabIsVisible) private var tabIsVisible
        @State private var archivedOpen = false
        /// Projects whose workers he opened (or folded) against the default.
        @State private var chosen: [String: Bool] = [:]
        /// The plan whose steps he tapped open.
        @State private var shownPlan: PhonePlanShown?

        var body: some View {
            let busy = store.chat.awaitsReply || store.openTaskCount > 0
            let orchestrator = store.board?.orchestrator
            return NavigationStack(path: $path) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        row(.orchestrator, dot: busy ? PhoneLook.working : PhoneLook.muted, live: busy,
                            name: "Orchestrator", time: store.chat.last.map { PhoneChatLine.short($0.at) },
                            preview: PhoneChatLine.orchestratorPreview(store.chat), pinned: true,
                            plan: orchestrator?.plan.map { PhonePlanShown(title: "Orchestrator", plan: $0, strain: orchestrator?.strain) })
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
                .sheet(item: $shownPlan) { shown in PhonePlanSheet(shown: shown) }
                .navigationDestination(for: PhoneChatRoute.self) { route in
                    switch route {
                    case .orchestrator: PhoneOrchestratorChat()
                    case let .project(id): PhoneProjectChat(projectID: id)
                    case let .chat(id): PhoneAgentChat(chatID: id)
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
                    if let line = store.board.flatMap({ UsageFooter.headline($0.spend) }) {
                        Text(line)
                            .lookARole(.caption).monospacedDigit().foregroundStyle(PhoneLook.header)
                            .lineLimit(1).minimumScaleFactor(0.7)
                            .accessibilityLabel("Usage: \(line)")
                    }
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                Rectangle().fill(PhoneLook.headerRule).frame(height: 1)
            }
            .background(PhoneLook.window)
        }

        private func projectRow(_ p: ProjectRow, dimmed: Bool) -> some View {
            let asking = store.inbox.first { $0.projectId == p.id }
            let agents = p.agents ?? []
            return VStack(alignment: .leading, spacing: 4) {
                row(.project(p.id), dot: PhoneLook.color(p.state), live: p.state == .working || p.state == .checking,
                    name: p.name, time: PhoneChatLine.time(p).map { PhoneChatLine.short($0) },
                    preview: PhoneChatLine.preview(p, asking: asking), pinned: false, project: p,
                    plan: p.plan.map { PhonePlanShown(title: p.name, plan: $0, strain: p.strain) })
                // Its other chats: one quiet count with a disclosure, open when one waits.
                if !agents.isEmpty {
                    PhoneWorkers(agents: agents, chosen: chosen[p.id], choose: { chosen[p.id] = $0 }, showPlan: { shownPlan = $0 })
                }
            }
            .opacity(dimmed ? 0.6 : 1)
        }

        private func row(_ route: PhoneChatRoute, dot: ThemeExtra, live: Bool, name: String, time: String?, preview: String, pinned: Bool, project: ProjectRow? = nil, plan: PhonePlanShown? = nil) -> some View {
            NavigationLink(value: route) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        HStack(spacing: 8) {
                            PhoneDot(color: dot, live: live)
                            if let project { ProjectIconA(project: project) }
                            Text(name).lookARole(.secondary, .medium).foregroundStyle(PhoneLook.ink).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        // Its plan's done/total, only when it has one: a tap shows the steps.
                        if let plan { PhonePlanCount(shown: plan) { shownPlan = plan } }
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
                                note: push.note,
                                rules: Binding(get: { store.ownerSetupOn }, set: { on in Task { await store.setOwnerSetup(on) } }),
                                rulesHelp: PhoneToolsText.rulesHelp(store.ownerSetupPreview),
                                riskyAuto: Binding(get: { store.riskyLandAuto ?? false }, set: { on in Task { await store.setRiskyLanding(auto: on) } }),
                                riskyLoaded: store.riskyLandAuto != nil,
                                riskyWaits: RiskyLandingText.alwaysWaits(store.riskyAlwaysWaits))
                    .toolbar(.hidden, for: .navigationBar)
                    .task(id: tabIsVisible) {
                        guard tabIsVisible else { return }
                        await store.loadGraph()
                        await store.loadOwnerSetup()
                        await store.loadRiskyLanding()
                    }
                    .watchesGraph()
                    .navigationDestination(for: AppTab.self) { tab in
                        switch tab {
                        case .graph: GraphView()
                        case .board: BoardView(open: { id in open(project: id) })
                        case .costs: CostsView()
                        case .how: HowItWorksView()
                        case .orchestrator, .inbox, .ideas, .schedules: PhoneMorePage(tab: tab)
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
        private var draft: Binding<String> { Binding(get: { store.drafts[HubStore.orchestratorDraftKey] ?? "" }, set: { store.drafts[HubStore.orchestratorDraftKey] = $0.isEmpty ? nil : $0 }) }

        private var thinking: Bool { store.chat.awaitsReply }
        /// Files he attached to the message being written; the orchestrator can pass them on to the tasks it starts. Kept
        /// in the store with the text, so a refused send after the chat closed doesn't lose them.
        private var attachments: Binding<[HubClient.OutgoingFile]> {
            Binding(get: { store.draftFiles[HubStore.orchestratorDraftKey] ?? [] }, set: { store.draftFiles[HubStore.orchestratorDraftKey] = $0.isEmpty ? nil : $0 })
        }

        private var activeCount: Int { store.openTaskCount }

        var body: some View {
            let subtitle = PhoneChatLine.activeTasks(activeCount)
            let busy = thinking || activeCount > 0
            return PhoneChatScroll(trailingKey: store.chat.last(where: \.isOwner)?.id ?? "", empty: store.chat.isEmpty,
                                   emptyTitle: "Ask for anything",
                                   emptyMessage: "Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.") {
                ForEach(turns) { turn in
                    switch turn {
                    case let .owner(m): PhoneBubble(text: m.text, time: m.at, files: m.attachments ?? [])
                    case let .suggestion(m): SuggestionMessageA(message: m, phone: true)
                    // A reply and its live row go through one view, so the stored reply takes the live one's place.
                    case .reply, .live: TurnReplyA(turn: turn, phone: true)
                    case let .work(_, tasks, steps): work(tasks, steps)
                    }
                }
                if thinking, store.liveRows(.orchestrator).isEmpty {
                    Label(store.board?.runner.online == false ? "The runner is off: it will answer once it's back" : "Thinking…",
                          systemImage: store.board?.runner.online == false ? "pause.circle" : "ellipsis")
                        .lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: "Ask the orchestrator…", fieldName: "Message to the orchestrator",
                              busy: store.sending.contains("chat"), stop: nil, send: send, attachments: attachments)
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
            .watchesLive(tabIsVisible ? .orchestrator : nil, store: store)
        }

        /// What it did for a request: its steps as tool rows, the tasks it started, and their open questions.
        private func work(_ tasks: [GraphTask], _ steps: [ChatMessage]) -> some View {
            VStack(alignment: .leading, spacing: 10) {
                if !steps.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(steps) { PhoneToolRow(symbol: PhoneToolRow.symbol(forStep: $0.text), title: $0.text, detail: $0.detail) }
                    }
                }
                // A project has one open task at a time, so an open item of a project whose task here is open is that task's.
                ForEach(store.inbox.filter { item in tasks.contains { !$0.ended && $0.projectId == item.projectId } }) { InboxCard(item: $0) }
            }
        }

        /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
        /// before his next message (as on the Mac).
        private var turns: [ChatTurn] { ChatTurn.build(store.chat, graph: store.graph, live: store.liveRows(.orchestrator)) }

        private func send() {
            let text = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            draft.wrappedValue = ""
            // Refused (the hub is down, or the text is too long): the store puts the text and files back in the box, so
            // they arrive even if the chat was closed meanwhile.
            let files = attachments.wrappedValue
            attachments.wrappedValue = []
            Task { _ = await store.sendOrchestratorBox(text, files: files) }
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
        /// The landing whose detail (every file, and Undo) is open, from a Landed row: the sheet is the conversation's own.
        @State private var openLanding: LandingRef?
        private var draft: Binding<String> {
            Binding(get: { store.drafts[projectID] ?? "" }, set: { text in
                store.drafts[projectID] = text.isEmpty ? nil : text
                // The "not sent" warning is about the text it returned: with the box emptied by hand it no longer applies.
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { store.returnedWarnings.remove(projectID) }
            })
        }
        /// Files he attached to the message being written; they go with it, and stay in the store like the text.
        private var attachments: Binding<[HubClient.OutgoingFile]> {
            Binding(get: { store.draftFiles[projectID] ?? [] }, set: { store.draftFiles[projectID] = $0.isEmpty ? nil : $0 })
        }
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
            .sheet(item: $openLanding) { LandingDetailSheetA(landingId: $0.id).environment(store) }
            .task(id: "\(projectID)-\(tabIsVisible)") {
                guard tabIsVisible else { return }
                store.watchProjectChat(projectID, true)
                await store.loadProjectChat(projectID)
                await store.loadGraph()
            }
            .onDisappear { store.watchProjectChat(projectID, false) }
            .watchesLive(tabIsVisible ? .projectOrchestrator(projectID) : nil, store: store)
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
            let turns = ChatTurn.build(store.projectChats[projectID] ?? [], graph: store.graph, live: store.liveRows(.projectOrchestrator(projectID)))
            let open = taskOpen(p)
            var stop: (() -> Void)?
            if open, let task = p.taskId, !store.sending.contains("stop-\(task)") { stop = { Task { await store.stop(task: task) } } }
            let detail: ProjectState? = [.failed, .stuck, .stopped, .capped, .queued].contains(p.state) ? p.state : nil
            let nowNext = NowNextText.strip(p) != nil || !NowNextText.cards(p, hidden: store.hiddenNext).isEmpty
            return PhoneChatScroll(trailingKey: (store.projectChats[projectID] ?? []).last { $0.isOwner || $0.isSuggestion }?.id ?? "",
                                   empty: items.isEmpty && turns.isEmpty && !nowNext,
                                   emptyTitle: "No conversation yet",
                                   emptyMessage: "Ask \(p.name)'s orchestrator for a change: a small edit runs in place, a bigger one becomes a task.",
                                   // What it is on (or did last), and its next steps only when there are any (src/hub/nownext.ts).
                                   top: nowNext ? AnyView(PhoneNowNextCard(project: p)) : nil) {
                if let suggestion = p.suggestion {
                    Text("Suggested status: \(suggestion.status.label). \(suggestion.why)").lookARole(.footnote).foregroundStyle(PhoneLook.secondary)
                }
                // Main's turns from before this project had its own orchestrator stay readable, folded.
                if !items.isEmpty {
                    DisclosureGroup("Before the orchestrator (\(items.count))") {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(items) { item in row(item, project: p) }
                        }
                        .padding(.top, 8)
                    }
                    .lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
                // Its conversation with this project's orchestrator; a quick edit's result is posted here as a reply.
                ForEach(turns) { turn in
                    switch turn {
                    case let .owner(m): PhoneBubble(text: m.text, time: m.at, files: m.attachments ?? [])
                    case let .suggestion(m): SuggestionMessageA(message: m, phone: true)
                    case .reply, .live: TurnReplyA(turn: turn, phone: true)
                    case let .work(_, _, steps):
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(steps) { PhoneToolRow(symbol: PhoneToolRow.symbol(forStep: $0.text), title: $0.text, detail: $0.detail) }
                        }
                    }
                }
                ForEach(store.inbox.filter { $0.projectId == projectID }) { InboxCard(item: $0) }
                if p.state.isLive {
                    HStack(spacing: 8) {
                        PhoneDot(color: PhoneLook.color(p.state), live: true)
                        Text(p.state == .checking ? "Checking the work…" : p.state == .waiting ? "Waiting on you" : "Working…")
                    }
                    .lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: "Ask \(p.name)'s orchestrator…",
                              fieldName: "Message to \(p.name)'s orchestrator",
                              busy: store.sending.contains("message-\(projectID)"), stop: stop, send: send,
                              attachments: attachments,
                              warning: returned ? "Not sent: the task stopped before the agent read it. Send it again, or edit it first." : nil)
            }
            .phoneChatTitle(title: p.name, subtitle: detail?.label.lowercased(), dot: PhoneLook.color(p.state), live: p.state == .working || p.state == .checking, icon: p) {
                HStack(spacing: 4) {
                    // The task's model and the Ship recipe are his asks after the designs; Connected tools is the Mac design's
                    // Project Settings list. Nothing else is drawn here.
                    if let m = model(p) { Text(m).lookARole(.caption).foregroundStyle(PhoneLook.header).lineLimit(1) }
                    Menu {
                        NavigationLink { ShipRecipePage(projectId: p.id) } label: { Label("Ship recipe", systemImage: "shippingbox") }
                        NavigationLink { PhoneConnectedTools(projectID: p.id) } label: { Label("Connected tools", systemImage: "wrench.and.screwdriver") }
                    } label: {
                        Image(systemName: "ellipsis.circle").font(LookA.icon(15)).foregroundStyle(PhoneLook.secondary)
                            .frame(width: TapTargets.minimum, height: TapTargets.minimum).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, -12)
                    .accessibilityLabel("Ship recipe and tools for \(p.name)")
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
                ReplyBodyA(source: .fixed(text), phone: true)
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
                    if kind == "task_done" || kind == "task_failed" || kind == "task_capped", let task = feed.event(id)?.taskId { openResult(task) }
                    if let landing = feed.event(id).flatMap(Transcript.landingId) { LandingLink(landingId: landing, selected: $openLanding).padding(.leading, 10) }
                }
            }
        }

        private func openResult(_ task: String) -> some View {
            ResultLink(taskId: task, title: "Open result").lookARole(.caption, .medium).foregroundStyle(PhoneLook.working).padding(.leading, 10)
        }

        private static func noteSymbol(_ kind: String) -> String {
            switch kind {
            case "task_stopped": "stop"
            case "task_done", "landed": "checkmark"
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
            let files = attachments.wrappedValue
            attachments.wrappedValue = []
            Task { _ = await store.sendProjectBox(id, text: text, files: files) }
        }
    }

    // MARK: Pieces

    /// A transcript that opens at its end, follows new lines while he is at the end, lets a drag down hide the keyboard,
    /// and keeps the box (which rides above the keyboard) under it.
    struct PhoneChatScroll<Content: View, Composer: View>: View {
        /// Changes with his own new message: the view goes to the end wherever he is.
        let trailingKey: String
        let empty: Bool
        let emptyTitle: String
        let emptyMessage: String
        /// Drawn first, outside the lazy list, so its height is known from the start (a project's Now and Next card).
        var top: AnyView?
        @ViewBuilder var content: Content
        @ViewBuilder var composer: Composer
        private static var end: String { "end" }

        var body: some View {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let top { top }
                        LazyVStack(alignment: .leading, spacing: 14) {
                            content
                            Color.clear.frame(height: 0).id(Self.end)
                        }
                    }
                    .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
                    .tapTargets()
                }
                .scrollDismissesKeyboard(.interactively)
                // A short conversation starts at the top, as the design draws it; a long one opens at its end.
                .defaultScrollAnchor(.top, for: .alignment)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                // New text takes the view down only while he is at the end (the Mac's rule too).
                .followBottom(proxy, anchor: Self.end, force: trailingKey)
                .overlay { if empty { EmptyStateA(emptyTitle, systemImage: "bubble.left.and.bubble.right", message: emptyMessage) {} } }
                .onAppear { proxy.scrollTo(Self.end, anchor: .bottom) }
            }
            .background(PhoneLook.window)
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        }
    }

    /// The message box as the drawing has it: an attach button, the field, and a send button (stop beside it while a task
    /// runs). Attach shows when the screen gives it `attachments`: the project chat and the orchestrator's both do.
    struct PhoneComposer: View {
        @Binding var draft: String
        let placeholder: String
        let fieldName: String
        let busy: Bool
        let stop: (() -> Void)?
        let send: () -> Void
        /// The files attached to this message; nil leaves the attach button out.
        var attachments: Binding<[HubClient.OutgoingFile]>?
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
                    .buttonStyle(PhoneSendButtonStyle()) // the design draws it solid in the empty state too, not dimmed
                    .disabled(empty || busy)
                    .tapTarget(enabled: !(empty || busy), action: send)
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
            .fileImporter(isPresented: $picking, allowedContentTypes: HubClient.OutgoingFile.pickerTypes, allowsMultipleSelection: true) { result in
                if case let .success(urls) = result { add(urls) }
            }
        }

        /// The picked files read in (the hub checks the kinds again from their bytes); too many, too big or unreadable
        /// ones are skipped and said so.
        private func add(_ urls: [URL]) {
            guard let attachments else { return }
            let (files, problems) = HubClient.OutgoingFile.load(urls: urls, alreadyAttached: attachments.wrappedValue.count, alreadyBytes: attachments.wrappedValue.reduce(0) { $0 + $1.data.count })
            attachments.wrappedValue += files
            attachError = problems.isEmpty ? nil : problems.joined(separator: ". ") + "."
        }

        private func chips(_ files: [HubClient.OutgoingFile]) -> some View {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Array(files.enumerated()), id: \.offset) { i, f in
                        HStack(spacing: 6) {
                            FeatherIcon(name: .paperclip, size: 11).foregroundStyle(PhoneLook.muted)
                            Text(f.name).lookARole(.caption).foregroundStyle(PhoneLook.row).lineLimit(1)
                            Button { if attachments?.wrappedValue.indices.contains(i) == true { attachments?.wrappedValue.remove(at: i) }; attachError = nil } label: {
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

    /// A button that keeps its look when it can't be used: the design's send button is solid ink with nothing typed.
    struct PhoneSendButtonStyle: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label.opacity(configuration.isPressed ? 0.8 : 1)
        }
    }
#endif
