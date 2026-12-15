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

        /// A project's colour, from the one status table (StatusTable).
        static func color(_ state: ProjectState) -> AnyShapeStyle { StatusTable.mark(state).color }
    }

    /// A status mark on the phone: the table's symbol in its colour, 8 pt dot-sized slot grown to the symbol, pulsing while
    /// live. The symbol is read as the word, so a status is never colour alone.
    struct PhoneDot: View {
        let mark: StatusMark
        var live = false
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        /// Set by the render tests: a still frame is drawn (a pulsing layer renders at the wrong place in a snapshot).
        @MainActor static var still = false
        private var glyph: some View { StatusGlyphA(mark: mark, live: false, size: 11) }

        var body: some View {
            if live && !reduceMotion && !Self.still {
                // The pulse changes the mark's opacity and nothing else: a repeating animation put on the view itself
                // also took the header's layout settling and left the mark drifting.
                glyph.phaseAnimator([1.0, 0.45]) { content, phase in content.opacity(phase) } animation: { _ in .easeInOut(duration: 1.1) }
            } else {
                glyph
            }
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
                        row(.orchestrator, dot: StatusTable.mark(busy ? ProjectState.working : ProjectState.idle), live: busy,
                            name: "Orchestrator", time: store.chat.last.map { PhoneChatLine.short($0.at) },
                            preview: PhoneChatLine.orchestratorPreview(store.chat), pinned: true,
                            plan: orchestrator?.plan.map { PhonePlanShown(title: "Orchestrator", plan: $0, strain: orchestrator?.strain) })
                        Text("Projects").textRole(.footnote).foregroundStyle(PhoneLook.label)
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
                                    Text("Archived (\(archived.count))").textRole(.footnote)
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
                    Text("Hecate").textRole(.titleSmall)
                        .foregroundStyle(PhoneLook.ink)
                    Spacer(minLength: 10)
                    if let line = store.board.flatMap({ UsageFooter.headline($0.spend) }) {
                        Text(line)
                            .textRole(.figureSmall).foregroundStyle(PhoneLook.header)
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
                row(.project(p.id), dot: StatusTable.mark(p.state), live: p.state == .working || p.state == .checking,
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

        private func row(_ route: PhoneChatRoute, dot: StatusMark, live: Bool, name: String, time: String?, preview: String, pinned: Bool, project: ProjectRow? = nil, plan: PhonePlanShown? = nil) -> some View {
            NavigationLink(value: route) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        HStack(spacing: 8) {
                            PhoneDot(mark: dot, live: live)
                            if let project { ProjectIconA(project: project) }
                            Text(name).textRole(.secondary, weight: .medium).foregroundStyle(PhoneLook.ink).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        // Its plan's done/total, only when it has one: a tap shows the steps.
                        if let plan { PhonePlanCount(shown: plan) { shownPlan = plan } }
                        if let time { Text(time).textRole(.fine).foregroundStyle(PhoneLook.time) }
                    }
                    Text(preview).textRole(.footnote).foregroundStyle(PhoneLook.secondary).lineLimit(1).truncationMode(.tail)
                }
                .padding(.horizontal, 12).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(pinned ? AnyShapeStyle(PhoneLook.pinned) : AnyShapeStyle(PhoneLook.card), in: .rect(cornerRadius: Radius.control, style: .continuous))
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

    /// 04a: the orchestrator's chat, drawn as conversation-1.html's direction A. Its title and open tasks above; his
    /// messages and its replies as bubbles with their time and Copy; what it did as one slim group of steps; the questions
    /// of the tasks it started under each request; the box, with the model menu in it.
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
                                   emptyMessage: "Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.",
                                   arrivals: turns.count + (thinking ? 1 : 0)) {
                ForEach(turns) { turn in
                    Group {
                        switch turn {
                        case let .owner(m): UserBubbleA(text: m.text, time: m.at, files: (m.attachments ?? []).map(\.name))
                        case let .suggestion(m): SuggestionMessageA(message: m, phone: true)
                        // A reply and its live row go through one view, so the stored reply takes the live one's place.
                        case .reply, .live: TurnReplyA(turn: turn, phone: true)
                        case let .work(_, tasks, steps): work(tasks, steps)
                        }
                    }
                    .arrivesA()
                }
                if thinking, store.liveRows(.orchestrator).isEmpty {
                    Label(store.board?.runner.online == false ? "The runner is off: it will answer once it's back" : "Thinking…",
                          systemImage: store.board?.runner.online == false ? "pause.circle" : "ellipsis")
                        .textRole(.caption).foregroundStyle(PhoneLook.muted)
                        .arrivesA()
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: "Ask the orchestrator…", fieldName: "Message to the orchestrator",
                              busy: store.sending.contains("chat"), stop: nil, send: send, attachments: attachments,
                              model: PhoneModelMenu(label: ModelText.label(choice: store.models?.orchestrator, used: store.models?.orchestratorUsed),
                                                    title: "Model for the orchestrator", choice: store.models?.orchestrator ?? "auto",
                                                    note: "Automatic: Sonnet, or Opus when a request asks for planning, design or research.") { m in
                                  Task { await store.setOrchestratorModel(m) }
                              })
            }
            .phoneChatTitle(title: "Orchestrator", subtitle: subtitle, dot: StatusTable.mark(busy ? ProjectState.working : ProjectState.idle), live: busy) { EmptyView() }
            .task(id: tabIsVisible) {
                guard tabIsVisible else { return }
                await store.loadGraph()
                await store.loadModels()
            }
            .onChange(of: store.chat.count) { if tabIsVisible { Task { await store.loadModels() } } }
            .watchesGraph()
            .watchesLive(tabIsVisible ? .orchestrator : nil, store: store)
        }

        /// What it did for a request: its steps folded into one slim group, then the open questions of the tasks it started.
        private func work(_ tasks: [GraphTask], _ steps: [ChatMessage]) -> some View {
            VStack(alignment: .leading, spacing: ConvA.gap) {
                if !steps.isEmpty { StepsGroupA(steps: steps.map { StepLine($0) }) }
                // A project has one open task at a time, so an open item of a project whose task here is open is that task's.
                ForEach(store.inbox.filter { item in tasks.contains { !$0.ended && $0.projectId == item.projectId } }) { item in
                    InboxCardA(item: item, source: tasks.first { $0.projectId == item.projectId }?.project).arrivesA()
                }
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
        /// The older messages above the latest few, shown.
        @State private var showEarlier = false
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
                                   top: nowNext ? AnyView(PhoneNowNextCard(project: p)) : nil,
                                   arrivals: items.count + turns.count + (p.state.isLive ? 1 : 0), earlier: showEarlier) {
                if let suggestion = p.suggestion {
                    Text("Suggested status: \(suggestion.status.label). \(suggestion.why)").textRole(.footnote).foregroundStyle(PhoneLook.secondary)
                }
                // Main's turns from before this project had its own orchestrator: the latest stay open, the rest
                // behind "Show earlier".
                let split = TranscriptFold.split(items, hasTurns: !turns.isEmpty)
                if !split.earlier.isEmpty {
                    Button { showEarlier.toggle() } label: {
                        Text(TranscriptFold.label(earlier: split.earlier.count, expanded: showEarlier))
                            .textRole(.caption).foregroundStyle(PhoneLook.muted)
                            .frame(minHeight: TapTargets.minimum, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                }
                let shown = showEarlier ? items : split.open
                // A run of tool calls folds into one slim group of steps.
                let entries = StepGrouping.entries(shown)
                ForEach(entries) { entry in
                    Group {
                        switch entry {
                        case let .item(item): row(item, project: p)
                        case let .steps(calls):
                            StepsGroupA(steps: calls.compactMap {
                                StepGrouping.line($0, at: feed.event($0.id)?.at, live: p.state.isLive && entry.id == entries.last?.id)
                            })
                        }
                    }
                    .arrivesA()
                }
                // Its conversation with this project's orchestrator; a quick edit's result is posted here as a reply.
                ForEach(turns) { turn in
                    Group {
                        switch turn {
                        case let .owner(m): UserBubbleA(text: m.text, time: m.at, files: (m.attachments ?? []).map(\.name))
                        case let .suggestion(m): SuggestionMessageA(message: m, phone: true)
                        case .reply, .live: TurnReplyA(turn: turn, phone: true)
                        case let .work(_, _, steps): StepsGroupA(steps: steps.map { StepLine($0) })
                        }
                    }
                    .arrivesA()
                }
                ForEach(Transcript.unlisted(store.inbox.filter { $0.projectId == projectID }, shown: shown)) { InboxCardA(item: $0, source: nil).arrivesA() }
                if p.state.isLive {
                    HStack(spacing: Space.s) {
                        PhoneDot(mark: StatusTable.mark(p.state), live: true)
                        Text(p.state == .checking ? "Checking the work…" : p.state == .waiting ? "Waiting on you" : "Working…")
                    }
                    .textRole(.caption).foregroundStyle(PhoneLook.muted)
                    .arrivesA()
                }
            } composer: {
                PhoneComposer(draft: draft, placeholder: "Ask \(p.name)'s orchestrator…",
                              fieldName: "Message to \(p.name)'s orchestrator",
                              busy: store.sending.contains("message-\(projectID)"), stop: stop, send: send,
                              attachments: attachments,
                              warning: returned ? "Not sent: the task stopped before the agent read it. Send it again, or edit it first." : nil,
                              model: modelMenu(p))
            }
            .phoneChatTitle(title: p.name, subtitle: detail?.label.lowercased(), dot: StatusTable.mark(p.state), live: p.state == .working || p.state == .checking, icon: p) {
                HStack(spacing: 4) {
                    // The Ship recipe is his ask after the designs; Connected tools is the Mac design's Project Settings list.
                    // The model moved into the message box (conversation-1.html, A).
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

        /// The model menu in the box: the project's model for new tasks (the phone's box sends no model of its own). The
        /// running task's model, which the header used to show, is in the menu's note.
        private func modelMenu(_ p: ProjectRow) -> PhoneModelMenu {
            let byDefault = p.model ?? "auto"
            var note = "Applies to \(p.name)'s new tasks."
            if p.taskId != nil { note += " The running task keeps \(ModelText.label(choice: p.taskModel, used: p.taskModelUsed))." }
            return PhoneModelMenu(label: ModelName.display(byDefault), title: "Model for \(p.name)'s new tasks", choice: byDefault, note: note) { m in
                Task { await store.setProjectModel(p.id, m) }
            }
        }

        @ViewBuilder private func row(_ item: TranscriptItem, project _: ProjectRow) -> some View {
            switch item {
            case let .owner(id, text):
                UserBubbleA(text: text, time: feed.event(id)?.at)
            case let .agent(id, text):
                AgentBubbleA(source: .fixed(text), time: feed.event(id)?.at, phone: true)
            case let .tool(_, title, result, failed):
                ToolRowA(symbol: result == nil ? "circle.dotted" : failed ? "xmark" : StepSymbol.forTool(title), title: title, detail: result)
            case let .asked(_, itemId, approval, title, answer):
                if answer == nil, let open = store.inbox.first(where: { $0.id == itemId }) {
                    InboxCardA(item: open, source: nil)
                } else {
                    ActionCardA(title: title, approval: approval, resolved: AskedText.resolved(approval: approval, answer: answer))
                }
            case let .verdict(id, passed, text, _):
                VStack(alignment: .leading, spacing: 4) {
                    ToolRowA(symbol: passed ? "checkmark.seal" : "xmark.seal", title: passed ? "Check passed" : "Check failed", detail: text)
                    if let task = feed.event(id)?.taskId { openResult(task) }
                }
            case let .note(id, title, detail, kind):
                VStack(alignment: .leading, spacing: 4) {
                    ToolRowA(symbol: Self.noteSymbol(kind), title: title, detail: detail)
                    if kind == "task_done" || kind == "task_failed" || kind == "task_capped", let task = feed.event(id)?.taskId { openResult(task) }
                    if let landing = feed.event(id).flatMap(Transcript.landingId) { LandingLink(landingId: landing, selected: $openLanding).padding(.leading, 10) }
                }
            }
        }

        private func openResult(_ task: String) -> some View {
            ResultLink(taskId: task, title: "Open result").textRole(.caption, weight: .medium).foregroundStyle(PhoneLook.working).padding(.leading, 10)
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
        /// How many rows the conversation has: a few new ones arrive with A's motion (`arrivalsA`).
        var arrivals = 0
        /// Whether "Show earlier" is open, where the conversation has it: toggling it never animates.
        var earlier = false
        @ViewBuilder var content: Content
        @ViewBuilder var composer: Composer
        private static var end: String { "end" }

        var body: some View {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: ConvA.gap) {
                        if let top { top }
                        LazyVStack(alignment: .leading, spacing: ConvA.gap) {
                            content
                            Color.clear.frame(height: 0).id(Self.end)
                        }
                        .arrivalsA(arrivals, earlier: earlier)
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

#endif
