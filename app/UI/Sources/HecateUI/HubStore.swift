import Foundation
import Observation

/// The app's live copy of the hub: refreshed whenever the hub's stream says something changed,
/// and every few seconds when the stream is down.
@MainActor @Observable
public final class HubStore {
    public private(set) var client: HubClient?
    public private(set) var board: Board?
    /// What waits for an answer: questions and approvals. Every count and badge reads this, so information is never in one.
    public private(set) var inbox: [InboxItem] = []
    /// Information for him to read (nothing to answer, dismissed with one tap); never counted.
    public private(set) var notices: [InboxItem] = []
    public private(set) var answered: [InboxItem] = []
    /// His conversation with the orchestrator.
    public private(set) var chat: [ChatMessage] = []
    /// Each open project chat's conversation with that project's own orchestrator, by project id (read while its page is open).
    public private(set) var projectChats: [String: [ChatMessage]] = [:]
    /// Project chats on screen now (a count each, for a Mac window and a phone tab both showing one): these are re-read with the board.
    @ObservationIgnored var projectChatWatchers: [String: Int] = [:]
    public internal(set) var setup: Setup?
    public private(set) var graph: Graph?
    /// Tasks the hub starts on a timetable (Schedules).
    public private(set) var schedules: [Schedule] = []
    /// The ideas the standing roles filed (the Ideas page). Read only while that page is open: the hub counts the read as
    /// his looking, which keeps the roles from pausing.
    public private(set) var ideas: [Idea] = []
    /// The hub says the roles are paused, since he had not opened Ideas in two weeks.
    public private(set) var ideasPaused = false
    /// False until the first read of the Ideas page has answered, so an empty board is not drawn while it is still loading.
    public private(set) var ideasLoaded = false
    /// Ideas he answered that the hub said were already answered: hidden at once, before the next read confirms it.
    public private(set) var hiddenIdeas: Set<String> = []
    /// The line after his last Approve, Dismiss or Run now (or the hub's refusal), until the next one.
    public private(set) var ideaNote: IdeaNote?
    /// How many Ideas screens are open: while any is, the ideas are read again with everything else.
    var ideasWatchers = 0
    public private(set) var models: ModelsInfo?
    /// Notes about new versions (newest first) and whether Hecate reloads on its own (Updates.swift).
    public internal(set) var updates: [UpdateNote] = []
    public internal(set) var autoReload = true
    /// Whether workers get his Claude Code setup, and what that would be (OwnerSetup.swift).
    public internal(set) var ownerSetupOn = false
    public internal(set) var ownerSetupPreview: OwnerSetupPreview?
    /// Whether files that run on their own (CI workflows, hooks, package scripts) land without his OK (LandingSetting.swift).
    /// Unknown (nil) until the hub has answered: the switch is then off-limits, never shown as on.
    public internal(set) var riskyLandAuto: Bool?
    /// What always waits for his OK, whatever the setting says: the hub's one list.
    public internal(set) var riskyAlwaysWaits: [String] = []
    /// How many screens showing the graph are open: while any is, it is refreshed with everything else.
    var graphWatchers = 0
    /// The task whose result page is open as a sheet on the Mac (Results.swift).
    public var openResult: ResultTarget?
    public private(set) var live = false
    public private(set) var lastError: String?
    /// Why the last read of everything failed; nil once one succeeds. Unlike `lastError`, an action the hub refused
    /// (a 409) never sets it, so it alone says the hub can't be reached.
    public internal(set) var readError: String?
    public private(set) var sending: Set<String> = []
    /// Unsent messages already put back in a message box, so each comes back once.
    var returnedUnsent: Set<Int> = []
    /// What is typed in the iPhone's chat boxes, by chat (the project's id; the orchestrator's is `HubStore.orchestratorDraftKey`), so a draft
    /// survives its chat closing (a tab picked again pops back to the list).
    var drafts: [String: String] = [:]
    /// The files attached to what is typed in those boxes, by the same keys: kept with the text, so a refused send after
    /// its chat closed gives both back.
    var draftFiles: [String: [HubClient.OutgoingFile]] = [:]
    /// The orchestrator's box in `drafts` (a project's is its id, which never starts with a number sign).
    static let orchestratorDraftKey = "#orchestrator"
    /// Chats whose box holds a message the agent never read (the warning under the box).
    var returnedWarnings: Set<String> = []

    /// Gives a message back to a chat's box after the hub refused it, ahead of anything typed since.
    func putBack(_ text: String, files: [HubClient.OutgoingFile] = [], chat key: String) {
        let typed = drafts[key] ?? ""
        drafts[key] = typed.isEmpty ? text : text + "\n\n" + typed
        if !files.isEmpty { draftFiles[key] = files + (draftFiles[key] ?? []) }
    }

    /// Sends the orchestrator's box (text and files): his message shows at once; refused, it stays marked "Not sent".
    public func sendOrchestratorBox(_ text: String, files: [HubClient.OutgoingFile]) async -> Bool {
        await post(text, files: files, chat: Self.orchestratorDraftKey)
    }

    /// Sends a project's box to that project's own orchestrator (a project's chat is one), as `sendOrchestratorBox` does.
    public func sendProjectBox(_ project: String, text: String, files: [HubClient.OutgoingFile]) async -> Bool {
        await post(text, files: files, chat: project)
    }

    /// One of his messages the hub hasn't stored yet: on its way, or refused (`failed`), with the files to send again.
    public struct Outgoing: Equatable, Sendable {
        public var chat: String
        public var files: [HubClient.OutgoingFile]
        public var failed: Bool
    }

    /// His messages shown before the hub stored them, by their local id (`local-…`).
    public private(set) var outgoing: [String: Outgoing] = [:]

    /// A chat's messages by its box's key: the orchestrator's (`orchestratorDraftKey`) or a project's (its id).
    func messages(_ key: String) -> [ChatMessage] { key == Self.orchestratorDraftKey ? chat : projectChats[key] ?? [] }

    private func setMessages(_ key: String, _ list: [ChatMessage]) {
        if key == Self.orchestratorDraftKey { chat = list } else { projectChats[key] = list }
    }

    /// A chat read from the hub, with his messages it hasn't stored yet kept at the end.
    private func withOutgoing(_ read: [ChatMessage], _ key: String) -> [ChatMessage] {
        read + messages(key).filter { outgoing[$0.id]?.chat == key && !read.contains($0) }
    }

    /// He wrote last and no reply has come yet; a message the hub refused is not waiting on a reply.
    public func awaitsReply(_ key: String) -> Bool { messages(key).filter { outgoing[$0.id]?.failed != true }.awaitsReply }

    /// What the chat's waiting row says: "Sending…" until the hub has his message, then "Thinking…".
    public func waitWord(_ key: String) -> String {
        outgoing.values.contains { $0.chat == key && !$0.failed } ? "Sending…" : "Thinking…"
    }

    /// Sends his message to a chat (`orchestratorDraftKey`, or a project's id): it is in the conversation the moment he
    /// presses Return, so the thinking row and the scroll follow at once; the hub's copy takes its place when it answers.
    /// Refused, it stays, marked "Not sent", for Retry or Edit. False if refused.
    public func post(_ text: String, files: [HubClient.OutgoingFile] = [], chat key: String) async -> Bool {
        let local = ChatMessage(id: "local-\(UUID().uuidString)", at: Date(), from: "owner", text: text, detail: nil,
                                attachments: files.isEmpty ? nil : files.enumerated().map { i, f in
                                    ChatAttachment(id: "local-\(i)", name: f.name, type: f.type, size: f.data.count)
                                })
        outgoing[local.id] = Outgoing(chat: key, files: files, failed: false)
        setMessages(key, messages(key) + [local])
        return await deliver(local.id)
    }

    /// Sends a refused message again, in its place.
    @discardableResult
    public func retry(_ id: String) async -> Bool { await deliver(id) }

    /// Takes a refused message out of the conversation and back into its box (ahead of anything typed since), to change it.
    public func edit(_ id: String) {
        guard let o = outgoing[id], o.failed, let m = messages(o.chat).first(where: { $0.id == id }) else { return }
        outgoing[id] = nil
        setMessages(o.chat, messages(o.chat).filter { $0.id != id })
        putBack(m.text, files: o.files, chat: o.chat)
    }

    private func deliver(_ id: String) async -> Bool {
        guard var o = outgoing[id], let m = messages(o.chat).first(where: { $0.id == id }) else { return false }
        o.failed = false
        outgoing[id] = o
        let key = o.chat == Self.orchestratorDraftKey ? "chat" : "message-\(o.chat)"
        sending.insert(key)
        defer { sending.remove(key) }
        do {
            guard let client else { throw HubClient.Failure.http(0, "Not connected to the hub.") }
            let stored = try await client.chat(text: m.text, files: o.files, scope: o.chat == Self.orchestratorDraftKey ? nil : o.chat)
            outgoing[id] = nil
            var list = messages(o.chat)
            if let i = list.firstIndex(where: { $0.id == id }) {
                if list.contains(where: { $0.id == stored.id }) { list.remove(at: i) } else { list[i] = stored }
            }
            setMessages(o.chat, list)
            lastError = nil
        } catch {
            outgoing[id]?.failed = true
            lastError = error.localizedDescription
            return false
        }
        if o.chat == Self.orchestratorDraftKey { await refresh() } else { await loadProjectChat(o.chat) }
        return true
    }
    /// Pictures in questions, by id: a picture never changes once stored, so each is fetched once.
    @ObservationIgnored private var pictures: [String: Data] = [:]
    private var streamTask: Task<Void, Never>?
    private var minuteTask: Task<Void, Never>?
    /// A refresh is running / another notice came while it ran (the stream's notices are folded into one more run).
    private var refreshing = false
    private var refreshAgain = false
    /// How long the stream waits before connecting again after it drops (the tests shorten it).
    @ObservationIgnored var reconnectDelay: Duration = .seconds(3)
    /// How often everything is read again for the clock's sake (`start`); tests that count reads set it out of reach.
    @ObservationIgnored var minuteEvery: Duration = .seconds(60)
    /// Reads again after a read failed (`readAgainSoon`).
    @ObservationIgnored private var readRetry: Task<Void, Never>?

    public init() {
        if let (url, token) = Credentials.load() { client = HubClient(baseURL: url, token: token) }
    }

    /// For previews and tests.
    public init(board: Board?, inbox: [InboxItem], answered: [InboxItem] = [], schedules: [Schedule] = [], chat: [ChatMessage] = [],
                graph: Graph? = nil, updates: [UpdateNote] = [], live: Bool = false, pictures: [String: Data] = [:], statusUndo: StatusUndo? = nil,
                notices: [InboxItem] = [], projectChats: [String: [ChatMessage]] = [:], ideas: [Idea]? = nil, ideaNote: IdeaNote? = nil) {
        self.ideas = ideas ?? []
        ideasLoaded = ideas != nil
        self.ideaNote = ideaNote
        self.statusUndo = statusUndo
        self.projectChats = projectChats
        self.board = board
        // Information handed in with the rest still keeps out of the counts.
        self.inbox = inbox.filter { $0.kind != .information }
        self.notices = inbox.filter { $0.kind == .information } + notices
        self.answered = answered
        self.schedules = schedules
        self.chat = chat
        self.graph = graph
        self.updates = updates
        self.live = live
        self.pictures = pictures
    }

    /// For tests: a store talking to a stand-in hub.
    init(client: HubClient) { self.client = client }

    public var isPaired: Bool { client != nil }

    /// Why the last pairing was not kept (the token could not be saved); nil when it was, or none was tried.
    public private(set) var pairError: String?
    /// Keeps the token; the tests answer it.
    @ObservationIgnored var saveCredentials: (Pairing) -> Result<Void, CredentialsError> = Credentials.save

    public func dismissPairError() { pairError = nil }

    /// Pairs only once the token is kept: a pairing that would be lost at the next launch is not claimed as done.
    public func pair(_ p: Pairing) {
        if case let .failure(error) = saveCredentials(p) {
            pairError = error.message
            return
        }
        pairError = nil
        client = HubClient(baseURL: p.hub, token: p.token)
        start()
    }

    public func project(_ id: String) -> ProjectRow? { board?.projects.first { $0.id == id } }

    /// Starts the stream unless it is running (the menu bar item and the window share one).
    public func startIfNeeded() {
        if streamTask == nil { start() }
    }

    public func start() {
        streamTask?.cancel()
        minuteTask?.cancel()
        guard let client else { return }
        // Times the hub works out from its clock (a stale question, "limited until", the month's spend) and the "2 min ago"
        // texts change with no write, and idle polling no longer makes the hub say so. So once a minute everything is read
        // again and the board is put in even when nothing but the clock changed, which redraws the views reading it.
        minuteTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: self?.minuteEvery ?? .seconds(60))
                if !Task.isCancelled { await self?.refreshOnce(force: true) }
            }
        }
        streamTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let topics = self?.liveQuery else { return }
                // The connection runs as its own task, so a change in the conversations on screen can end it and connect
                // again at once with the new `?live=` list (`watchLive`).
                let connection = Task { [weak self] in
                    try await client.stream(live: topics) { [weak self] line in await self?.streamLine(line) }
                }
                self?.connection = connection
                let result = await withTaskCancellationHandler { await connection.result } onCancel: { connection.cancel() }
                guard let self, !Task.isCancelled else { return }
                self.connection = nil
                if reconnectNow {
                    reconnectNow = false
                    continue
                }
                // No stream to say when something changes: read now, and again after each wait while it is down.
                if case .failure = result { await refresh() }
                setLive(false)
                // A stream that was up and dropped connects again at once (a reply being written carries on from its
                // snapshot); one that keeps failing waits longer each time, up to `reconnectDelay`.
                failedConnects += 1
                let wait = Self.reconnectWait(failures: failedConnects, cap: reconnectDelay)
                if wait > .zero { try? await Task.sleep(for: wait) }
            }
        }
    }

    /// Connections that ended since the stream last brought a line.
    @ObservationIgnored private var failedConnects = 0

    /// The wait before connecting again: none after the first drop, a quarter second after the second, then the cap.
    static func reconnectWait(failures: Int, cap: Duration) -> Duration {
        switch failures {
        case ...1: .zero
        case 2: min(.milliseconds(250), cap)
        default: cap
        }
    }

    public func stop() {
        streamTask?.cancel()
        streamTask = nil
        minuteTask?.cancel()
        minuteTask = nil
        readRetry?.cancel()
        readRetry = nil
        live = false
    }

    /// A failed read makes the app offline (Send off) until a read works. With the stream up and nothing changing no
    /// notice comes to read again (the minute's read at wake, before the network is back, failed), so it is tried again
    /// after each `reconnectDelay` until one works, not a minute later.
    private func readAgainSoon() {
        guard readRetry == nil, streamTask != nil else { return }
        readRetry = Task { [weak self] in
            while let self, readError != nil, streamTask != nil, !Task.isCancelled {
                try? await Task.sleep(for: reconnectDelay)
                if Task.isCancelled || readError == nil { break }
                await refreshOnce()
            }
            self?.readRetry = nil
        }
    }

    private func setLive(_ value: Bool) { if live != value { live = value } }

    /// A line from the stream; the hello on connect counts too. The refresh it asks for starts after the connection
    /// is up, so nothing that changed before the connection can be missed (a change with no event, such as a row or the
    /// runner going offline, would not show in the seq), and a read that failed meanwhile is made up for.
    func streamNotice(_ notice: HubClient.StreamNotice) {
        if let hello = notice.live {
            liveState.reset(hello.snapshots, epoch: hello.epoch)
            syncLive()
        }
        noticeArrived()
    }

    /// One message of the stream. A live frame changes only the live rows: it never reads everything again (a `stored`
    /// op reads the conversations again, so the stored row can take the live row's place).
    func streamLine(_ line: HubClient.StreamLine) {
        setLive(true)
        failedConnects = 0
        switch line {
        case let .notice(n): streamNotice(n)
        case let .live(frame): applyLive(frame)
        case let .liveCatchUp(c):
            liveState.reset(c.snapshots, epoch: c.epoch)
            syncLive()
        case .ignored: break
        }
    }

    // MARK: Live replies

    /// Every live stream the stream has sent (the rules for applying them are `LiveReplies`').
    @ObservationIgnored private(set) var liveState = LiveReplies()
    /// Each stream's changing text, observed on its own (`LiveBox`).
    @ObservationIgnored private var liveBoxes: [String: LiveBox] = [:]
    /// The live streams as panes list them: changes when one opens, ends, is stored or goes, not with each piece of text.
    public private(set) var liveRows: [LiveRow] = []
    /// The conversations on screen that want live replies, a count each (a Mac window and a phone tab can both show one).
    @ObservationIgnored private var liveWatchers: [LiveTopic: Int] = [:]
    @ObservationIgnored private var connection: Task<Void, Error>?
    @ObservationIgnored private var reconnectNow = false
    @ObservationIgnored private var reconnectSoon: Task<Void, Never>?

    /// The `?live=` list for the conversations on screen.
    var liveQuery: [String] { liveWatchers.keys.map(\.query).sorted() }

    /// A pane showing a conversation opened (`true`) or closed. When the set of conversations changes, the stream
    /// connects again (a moment later, so moving between panes connects once) asking for the new set.
    public func watchLive(_ topic: LiveTopic, _ on: Bool) {
        let before = liveQuery
        let n = (liveWatchers[topic] ?? 0) + (on ? 1 : -1)
        liveWatchers[topic] = n > 0 ? n : nil
        guard liveQuery != before, streamTask != nil else { return }
        reconnectSoon?.cancel()
        reconnectSoon = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, !Task.isCancelled, let connection else { return }
            reconnectNow = true
            connection.cancel()
        }
    }

    /// The live rows one conversation shows, in the order they began.
    public func liveRows(_ topic: LiveTopic) -> [LiveRow] { liveRows.filter { topic.reads($0.owner) && $0.shown } }

    func applyLive(_ frame: LiveFrame, now: Date = .now) {
        let out = liveState.apply(frame, now: now)
        if out.changed { syncLive() }
        if out.gap { fillGap(frame.sid) }
        if out.stored { noticeArrived() }
    }

    /// Text came past what is held (a frame was missed): the stream is read again from the hub.
    private func fillGap(_ sid: String) {
        guard let client else { return }
        let epoch = liveState.epoch
        Task { [weak self] in
            // A snapshot read from a hub that has since started again is from the old one: dropped.
            guard let snap = try? await client.liveSnapshot(sid: sid), let self, liveState.epoch == epoch else { return }
            liveState.apply(snap)
            syncLive()
        }
    }

    /// His Stop on a task or an orchestrator: its live rows keep what arrived at once, before the hub answers.
    func freezeLive(_ which: (LiveStream) -> Bool) {
        liveState.freeze(which)
        syncLive()
    }

    /// For tests and renders: live streams as they stand.
    func setLiveStreams(_ snapshots: [LiveSnapshot]) {
        liveState.reset(snapshots)
        syncLive()
    }

    /// Puts the held streams into the boxes and the list; the list is assigned only when a row changed other than its text.
    private func syncLive() {
        let streams = liveState.ordered { _ in true }
        var boxes: [String: LiveBox] = [:]
        var rows: [LiveRow] = []
        for s in streams {
            let box = liveBoxes[s.sid] ?? LiveBox(s)
            box.update(s)
            boxes[s.sid] = box
            rows.append(LiveRow(sid: s.sid, owner: s.owner, kind: s.kind, name: s.name, ended: s.ended, stored: s.storedAt != nil, order: s.order, box: box))
        }
        liveBoxes = boxes
        if rows != liveRows { liveRows = rows }
    }

    /// A notice from the stream. It returns at once, so the stream keeps being read: notices that come while a refresh
    /// runs are folded into one more run when it ends (a burst costs one refresh and one trailing one).
    func noticeArrived() {
        refreshAgain = true
        guard !refreshing else { return }
        refreshing = true
        Task { [weak self] in
            while let self, refreshAgain, streamTask != nil {
                refreshAgain = false
                // A read that fails (the hub is reloading) is tried again, so a stale board doesn't stay.
                if await !refreshOnce() {
                    refreshAgain = true
                    try? await Task.sleep(for: reconnectDelay)
                }
            }
            self?.refreshing = false
        }
    }

    /// Reads everything again, now (pull to refresh, after his own change).
    public func refresh() async { await refreshOnce() }

    /// Puts a freshly read board in, unless nothing shown changed (and `force` is off).
    func adopt(_ board: Board, force: Bool) {
        if force || !board.sameShown(as: self.board) { self.board = board }
    }

    /// `force`: the board goes in even when nothing shown changed (its clock moved, so views redraw).
    @discardableResult
    func refreshOnce(force: Bool = false) async -> Bool {
        guard let client else { return false }
        do {
            async let b = client.board()
            async let open = client.inbox(status: "open")
            async let done = client.inbox(status: "answered", limit: 20)
            async let talk = client.chat()
            let (board, everything, answered, chat) = try await (b, open, done, talk)
            let (inbox, notices) = InboxItem.split(everything)
            let shown = withOutgoing(chat, Self.orchestratorDraftKey)
            if shown != self.chat { self.chat = shown }
            for project in projectChatWatchers.keys { await loadProjectChat(project) }
            // `at` and `runner.lastSeen` change on every read and are drawn nowhere: ignoring them, an unchanged
            // board is not assigned, so views reading it are not redrawn for nothing.
            adopt(board, force: force)
            if inbox != self.inbox { self.inbox = inbox }
            if notices != self.notices { self.notices = notices }
            let recent = Array(answered.prefix(20))
            if recent != self.answered { self.answered = recent }
            lastError = nil
            readError = nil
            if let s = try? await client.schedules(), s != schedules { schedules = s }
            await refreshUpdates(client)
            if ideasWatchers > 0 { await loadIdeas() }
            // After the board, so a task's Retry is judged against the same refresh.
            if graphWatchers > 0, let g = try? await client.graph(), g != graph { graph = g }
            return true
        } catch {
            lastError = error.localizedDescription
            readError = error.localizedDescription
            readAgainSoon()
            return false
        }
    }

    public func answer(_ item: InboxItem, with label: String) async {
        await send(item.id) { try await $0.answer(item.id, with: label) }
    }

    /// Answers a question in his own words; false if the hub refused (the words stay where he typed them).
    @discardableResult
    public func answer(_ id: String, inWords text: String) async -> Bool {
        await send(id) { try await $0.answer(id, inWords: text) }
    }

    public func useDefault(_ item: InboxItem) async {
        await send(item.id) { try await $0.useDefault(item.id) }
    }

    /// Sends text to a project's agent; false if the hub refused it (the text stays for him to send again).
    public func message(project: String, text: String, model: String? = nil, files: [HubClient.OutgoingFile] = []) async -> Bool {
        await send("message-\(project)") { try await $0.message(project: project, text: text, model: model, files: files) }
    }

    /// The models to pick from and the orchestrator's choice, read when a picker or the orchestrator shows.
    public func loadModels() async {
        guard let client else { return }
        if let m = try? await client.models(), m != models { models = m }
    }

    public func setOrchestratorModel(_ model: String) async {
        await send("model-orchestrator") { try await $0.setOrchestratorModel(model) }
        await loadModels()
    }

    public func setProjectModel(_ project: String, _ model: String) async {
        await send("model-\(project)") { try await $0.setProjectModel(project, model) }
    }

    /// Sends text to the orchestrator; false if the hub refused it (the text stays for him to send again).
    public func say(_ text: String, files: [HubClient.OutgoingFile] = []) async -> Bool {
        await send("chat") { try await $0.chat(text: text, files: files) }
    }

    /// Sends text to one project's orchestrator (a project's chat): a small edit becomes a quick task that runs in place, and
    /// its result is posted in that chat. False if the hub refused it (the text stays for him to send again).
    public func say(_ text: String, files: [HubClient.OutgoingFile] = [], in project: String) async -> Bool {
        let sent = await send("message-\(project)") { try await $0.chat(text: text, files: files, scope: project) }
        if sent { await loadProjectChat(project) }
        return sent
    }

    /// A project chat's conversation, read from the hub (an older hub that has no project chats leaves it empty).
    public func loadProjectChat(_ project: String) async {
        guard let client, let c = try? await client.chat(scope: project) else { return }
        let shown = withOutgoing(c, project)
        if shown != projectChats[project] { projectChats[project] = shown }
    }

    /// A project chat's page opened (`true`) or closed: while open, its conversation is re-read with the board.
    public func watchProjectChat(_ project: String, _ on: Bool) {
        let n = (projectChatWatchers[project] ?? 0) + (on ? 1 : -1)
        projectChatWatchers[project] = n > 0 ? n : nil
    }

    /// A picture in a question, from the cache or the hub; nil when the hub can't give it.
    public func picture(_ id: String) async -> Data? {
        if let data = pictures[id] { return data }
        guard let client, let data = try? await client.picture(id) else { return nil }
        pictures[id] = data
        return data
    }

    /// The loop and harness, read when the screen opens (they change only with the hub's settings).
    public func loadSetup() async {
        guard let client else { return }
        if let s = try? await client.setup(), s != setup { setup = s }
    }

    public func loadGraph() async {
        guard let client else { return }
        if let g = try? await client.graph(), g != graph { graph = g }
    }

    /// Reads the Ideas board (only while the Ideas page is open; the read tells the hub he looked).
    public func loadIdeas() async {
        guard let client, let feed = try? await client.ideas() else { return }
        if feed.ideas != ideas { ideas = feed.ideas }
        if feed.paused != ideasPaused { ideasPaused = feed.paused }
        ideasLoaded = true
    }

    /// The ideas to draw: those he has not just answered for good.
    public var shownIdeas: [Idea] { ideas.filter { !hiddenIdeas.contains($0.id) } }

    /// Approve: the idea becomes a Next card in its project. A 409 means it was already answered (the other device, a
    /// second tap, or it expired): the card goes and the board is read again.
    @discardableResult
    public func approveIdea(_ idea: Idea) async -> Bool {
        await answerIdea(idea, done: "Approved. It is on \(idea.project ?? "the project")'s Next list.") { try await $0.approveIdea(idea.id) }
    }

    /// Dismiss: it goes and is not suggested again, in any wording.
    @discardableResult
    public func dismissIdea(_ idea: Idea) async -> Bool {
        await answerIdea(idea, done: "Dismissed. It will not be suggested again.") { try await $0.dismissIdea(idea.id) }
    }

    private func answerIdea(_ idea: Idea, done: String, _ call: (HubClient) async throws -> Void) async -> Bool {
        guard let client else { return false }
        sending.insert("idea-\(idea.id)")
        defer { sending.remove("idea-\(idea.id)") }
        var ok = true
        do {
            try await call(client)
            ideaNote = IdeaNote(text: done, failed: false)
            lastError = nil
        } catch {
            ok = false
            lastError = error.localizedDescription
            if case HubClient.Failure.http(409, _) = error {
                hiddenIdeas.insert(idea.id)
                ideaNote = IdeaNote(text: "That idea was already answered, so it is gone from the board.", failed: true)
            } else {
                ideaNote = IdeaNote(text: Self.hubWords(error), failed: true)
            }
        }
        await loadIdeas()
        await refresh()
        return ok
    }

    /// Run now: queues one look by a role at one project. The hub's own words say why when it won't (a run already waiting,
    /// the week's budget used, the project set aside).
    @discardableResult
    public func runRole(project: ProjectRow, role: RoleKind) async -> Bool {
        guard let client else { return false }
        let key = "role-\(project.id)-\(role.rawValue)"
        sending.insert(key)
        defer { sending.remove(key) }
        var ok = true
        do {
            try await client.runRole(project: project.id, role: role)
            ideaNote = IdeaNote(text: "Queued: \(role.spoken) will look at \(project.name). Any ideas it files appear here.", failed: false)
            lastError = nil
        } catch {
            ok = false
            lastError = error.localizedDescription
            ideaNote = IdeaNote(text: Self.hubWords(error), failed: true)
        }
        return ok
    }

    /// What the hub said, without the status code in front, with its first letter capital.
    nonisolated static func hubWords(_ error: Error) -> String {
        guard case let HubClient.Failure.http(_, message) = error, !message.isEmpty else { return error.localizedDescription }
        return message.prefix(1).uppercased() + message.dropFirst() + (message.hasSuffix(".") ? "" : ".")
    }

    /// Saves a new schedule (`id` nil) or a change to one; false if the hub refused it (`lastError` says why).
    public func saveSchedule(_ id: String?, _ fields: [String: Any]) async -> Bool {
        await send("schedule-\(id ?? "new")") { try await $0.saveSchedule(id, fields) }
    }

    public func setScheduleEnabled(_ id: String, _ on: Bool) async {
        await send("schedule-\(id)") { try await $0.saveSchedule(id, ["enabled": on]) }
    }

    public func deleteSchedule(_ id: String) async {
        await send("schedule-\(id)") { try await $0.deleteSchedule(id) }
    }

    /// Starts a schedule's task now; false if the hub would not (`lastError` says why, e.g. the project was busy).
    public func runSchedule(_ id: String) async -> Bool {
        await send("run-\(id)") { try await $0.runSchedule(id) }
    }

    public func stop(task: String) async {
        // What arrived stays where it is; the hub stores it once and says so.
        freezeLive { $0.owner.taskId == task }
        await send("stop-\(task)") { try await $0.stop(task: task) }
    }

    @discardableResult
    public func retry(task: String, model: String? = nil) async -> Bool {
        await send("retry-\(task)") { try await $0.retry(task: task, model: model) }
    }

    /// Next cards he tapped Start or × on: hidden at once, before the hub's next board (which no longer offers them).
    public private(set) var hiddenNext: Set<String> = []

    /// Start on a Next card: the hub puts a message from the suggestion in the project's chat, which its orchestrator
    /// picks up. False if the hub refused (the card is no longer offered, or five items wait for him).
    @discardableResult
    public func startNext(project: String, key: String) async -> Bool {
        let ok = await nextCall(key) { try await $0.startNext(project: project, key: key) }
        if ok { await loadProjectChat(project) }
        return ok
    }

    /// × on a Next card: it goes for good (the hub never offers it again for that event or those words).
    @discardableResult
    public func dismissNext(project: String, key: String) async -> Bool {
        await nextCall(key) { try await $0.dismissNext(project: project, key: key) }
    }

    /// Hides the card at once and makes the call. A refusal that says the card is gone (409 "not offered": already
    /// started, say by a second tap) keeps it hidden; it comes back only when the hub might still offer it (no answer,
    /// a 5xx, or a 409 because five items wait for him).
    private func nextCall(_ key: String, _ call: (HubClient) async throws -> some Any) async -> Bool {
        guard let client else { return false }
        hiddenNext.insert(key)
        sending.insert("next-\(key)")
        defer { sending.remove("next-\(key)") }
        var ok = true
        do {
            _ = try await call(client)
            lastError = nil
        } catch {
            ok = false
            lastError = error.localizedDescription
            if !Self.cardGone(after: error) { hiddenNext.remove(key) }
        }
        await refresh()
        return ok
    }

    /// Whether a refused Start or × means the hub no longer offers the card (it stays hidden): any 4xx but the 409 for
    /// five items waiting. Network errors and 5xx: no.
    nonisolated static func cardGone(after error: Error) -> Bool {
        guard case let HubClient.Failure.http(code, message) = error else { return false }
        if code == 409 { return !message.contains("waiting for you") }
        return (400..<500).contains(code)
    }

    /// A line on the Ideas page after an answer: what happened, or why it did not.
    public struct IdeaNote: Equatable, Sendable {
        public var text: String
        public var failed: Bool
    }

    /// The last status change, for the toast and Undo: what it said and what each project was before.
    public struct StatusUndo: Equatable, Sendable {
        public var id = UUID()
        public var text: String
        public var before: [StatusChange]
    }
    public private(set) var statusUndo: StatusUndo?

    /// Sets the status of one or more projects, as his own change; the toast offers Undo.
    public func setStatus(_ ids: [String], _ status: ProjectStatus) async {
        guard !ids.isEmpty else { return }
        let names = ids.compactMap { project($0)?.name }
        await changeStatus("status") { try await $0.setStatuses(ids.map { ($0, status) }) } said: { Self.said(status, names) }
    }

    /// The toast's words: "Archived Orchard and Demo." or "Anvil set to done."
    nonisolated static func said(_ status: ProjectStatus, _ names: [String]) -> String {
        let shown = names.count > 3 ? Array(names.prefix(2)) + ["\(names.count - 2) more"] : names
        let list = ListFormatter.localizedString(byJoining: shown)
        switch status {
        case .archived: return "Archived \(list)."
        case .inactive: return "Marked \(list) inactive."
        case .paused: return "Paused \(list)."
        default: return "\(list) set to \(status.label.lowercased())."
        }
    }

    /// Accepts or skips suggestions (all of them when ids is nil).
    public func decideSuggestions(_ ids: [String]? = nil, accept: Bool) async {
        let all = (board?.projects ?? []).compactMap(\.suggestion).map(\.id)
        let chosen = ids ?? all
        guard !chosen.isEmpty else { return }
        if accept {
            await changeStatus("suggestions") { try await $0.decideSuggestions(chosen, accept: true) } said: {
                chosen.count == 1 ? "Accepted the suggestion." : "Accepted \(chosen.count) suggestions."
            }
        } else {
            await send("suggestions") { try await $0.decideSuggestions(chosen, accept: false) }
        }
    }

    /// Puts back what the last change replaced (a status a rule had set comes back as the rule's, his and the
    /// orchestrator's as his). With an id, only if that change is still the last one.
    public func undoStatus(_ id: UUID? = nil) async {
        guard let undo = statusUndo, id == nil || id == undo.id else { return }
        statusUndo = nil
        let rules = Dictionary(undo.before.compactMap { c in c.prev.flatMap { $0.by == "rule" ? $0.rule.map { (c.projectId, $0) } : nil } }, uniquingKeysWith: { a, _ in a })
        await send("status") { try await $0.setStatuses(undo.before.map { ($0.projectId, $0.prev?.status) }, rules: rules) }
    }

    private func changeStatus(_ key: String, _ call: (HubClient) async throws -> [StatusChange], said: () -> String) async {
        guard let client else { return }
        sending.insert(key)
        defer { sending.remove(key) }
        do {
            let before = try await call(client)
            lastError = nil
            if !before.isEmpty { statusUndo = StatusUndo(text: said(), before: before) }
        } catch {
            lastError = error.localizedDescription
        }
        await refresh()
    }

    /// Stop on the orchestrator's box: ends its current turn. Its reply so far stays, frozen here at once; the hub keeps it
    /// with "(stopped)" after it.
    /// The orchestrator's Stop (its box's button and ⌘.): there while its turn runs and no stop is on its way.
    func stopOrchestratorTurn() -> (() -> Void)? {
        guard board?.orchestrator?.running == true, !sending.contains("stop-orchestrator") else { return nil }
        return { Task { await self.stopOrchestrator() } }
    }

    public func stopOrchestrator() async {
        freezeLive { $0.owner.scope == "" }
        await send("stop-orchestrator") { try await $0.stopOrchestrator() }
    }

    /// One tap on an information item: it goes.
    public func dismiss(_ item: InboxItem) async {
        notices.removeAll { $0.id == item.id } // at once; the refresh after the call is the hub's word
        await send(item.id) { try await $0.dismiss(item.id) }
    }

    public func snooze(_ item: InboxItem) async {
        await send(item.id) { try await $0.snooze(item.id) }
    }

    public func useAllDefaults() async {
        await send("all") { try await $0.useAllDefaults() }
    }

    @discardableResult
    func send(_ key: String, _ call: @escaping (HubClient) async throws -> some Any) async -> Bool {
        guard let client else { return false }
        sending.insert(key)
        defer { sending.remove(key) }
        var ok = true
        do {
            _ = try await call(client)
            lastError = nil
        } catch {
            lastError = error.localizedDescription
            ok = false
        }
        await refresh()
        return ok
    }
}
