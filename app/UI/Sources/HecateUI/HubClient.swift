import Foundation
import Security
import UniformTypeIdentifiers

/// The files that go with a message, picked from a file picker (the iPhone's; the Mac's panel has its own
/// `PendingFile`, which becomes an `OutgoingFile` when sent). The hub takes at most `limit` files, each at most
/// `maxBytes`, `totalMaxBytes` in all: images, PDFs and plain text, told apart by their bytes.
public extension HubClient.OutgoingFile {
    static let limit = 6
    static let maxBytes = 5 * 1024 * 1024
    /// All the files of one message together.
    static let totalMaxBytes = 15 * 1024 * 1024

    /// The kinds the hub takes (it checks them again from their bytes), for a file picker.
    static let pickerTypes: [UTType] = [.png, .jpeg, .gif, .webP, .pdf, .plainText, .json, .commaSeparatedText,
                                        UTType(filenameExtension: "md"), UTType(filenameExtension: "log")].compactMap(\.self)

    /// The files a picker returned, read in. `alreadyAttached` and `alreadyBytes` (what is attached already) count toward
    /// the limits. Files that are too many, too big, empty or unreadable are left out, each named in `problems` (plain
    /// sentences, ready to show).
    static func load(urls: [URL], alreadyAttached: Int = 0, alreadyBytes: Int = 0) -> (files: [HubClient.OutgoingFile], problems: [String]) {
        var files: [HubClient.OutgoingFile] = []
        var problems: [String] = []
        var total = alreadyBytes
        for url in urls {
            guard alreadyAttached + files.count < limit else { problems.append("At most \(limit) files"); break }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url), !data.isEmpty else { problems.append("\(url.lastPathComponent) couldn't be read"); continue }
            guard data.count <= maxBytes else { problems.append("\(url.lastPathComponent) is over 5 MB"); continue }
            guard total + data.count <= totalMaxBytes else { problems.append("\(url.lastPathComponent) would take the files over 15 MB in all"); continue }
            total += data.count
            let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            files.append(HubClient.OutgoingFile(name: url.lastPathComponent, type: type, data: data))
        }
        return (files, problems)
    }

    internal var json: [String: Any] { ["name": name, "type": type, "data": data.base64EncodedString()] }
}

/// Talks to the hub with this install's app token. The token can read the board and answer the inbox.
public struct HubClient: Sendable {
    public let baseURL: URL
    let token: String
    let session: URLSession
    /// Seconds the stream may bring nothing, not even the hub's ping (every 15 s), before it counts as dropped and
    /// connects again. A Mac back from sleep can hold a connection the hub closed long ago, which never ends on its own.
    var streamIdle: TimeInterval = 45

    public init(baseURL: URL, token: String, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
    }

    public enum Failure: Error, Equatable, LocalizedError {
        case http(Int, String)
        public var errorDescription: String? {
            switch self { case let .http(code, message): "The hub said \(code): \(message)" }
        }
    }

    func request(_ method: String, _ path: String, body: [String: Any]? = nil) -> URLRequest {
        var r = URLRequest(url: baseURL.appending(path: path))
        r.httpMethod = method
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.timeoutInterval = 15
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        return r
    }

    func send<T: Decodable>(_ r: URLRequest, as _: T.Type) async throws -> T {
        let (data, response) = try await session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String ?? ""
            throw Failure.http(code, message)
        }
        return try HubJSON.decoder.decode(T.self, from: data)
    }

    public func board() async throws -> Board { try await send(request("GET", "/v1/board"), as: Board.self) }
    /// Every project folder with its Claude Code sessions.
    public func workspace() async throws -> Workspace { try await send(request("GET", "/v1/workspace"), as: Workspace.self) }
    /// `limit` asks the hub for no more than that many (the newest, for answered); nil gives its whole default list.
    public func inbox(status: String = "open", limit: Int? = nil) async throws -> [InboxItem] {
        var r = request("GET", "/v1/inbox")
        // `information=1`: this build knows that kind (the hub sends it to no one else).
        var items = [URLQueryItem(name: "status", value: status), URLQueryItem(name: "information", value: "1")]
        if let limit { items.append(URLQueryItem(name: "limit", value: String(limit))) }
        r.url = r.url?.appending(queryItems: items)
        return try await InboxItem.shown(send(r, as: [InboxItem].self))
    }
    public func events(project: String) async throws -> [HubEvent] {
        try await send(request("GET", "/v1/projects/\(project)/events"), as: [HubEvent].self)
    }
    /// The newest events of a project, oldest first: its conversation.
    public func latestEvents(project: String, count: Int) async throws -> [HubEvent] {
        var r = request("GET", "/v1/projects/\(project)/events")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "latest", value: String(count))])
        return try await send(r, as: [HubEvent].self)
    }
    /// Text to a project's agent: its open task gets it, or it starts a new task.
    /// `model`: for a task this starts, the model he picked (nil: the project's default).
    /// A file sent with a message or a new task: the hub keeps it with the task (src/hub/attachments.ts checks it).
    public struct OutgoingFile: Sendable, Equatable {
        public var name: String
        public var type: String
        public var data: Data
        public init(name: String, type: String, data: Data) {
            self.name = name
            self.type = type
            self.data = data
        }
    }

    public func message(project: String, text: String, model: String? = nil, files: [OutgoingFile] = []) async throws -> MessageResult {
        var body: [String: Any] = ["text": text]
        if let model { body["model"] = model }
        if !files.isEmpty { body["attachments"] = files.map(\.json) }
        return try await send(request("POST", "/v1/projects/\(project)/messages", body: body), as: MessageResult.self)
    }
    public func stop(task: String) async throws {
        struct OK: Decodable { let ok: Bool }
        _ = try await send(request("POST", "/v1/tasks/\(task)/stop", body: [:]), as: OK.self)
    }
    /// `model`: nil keeps the task's own.
    public func retry(task: String, model: String? = nil) async throws {
        struct Queued: Decodable { let id: String }
        _ = try await send(request("POST", "/v1/tasks/\(task)/retry", body: model.map { ["model": $0] } ?? [:]), as: Queued.self)
    }

    /// Start or dismiss one of a project's Next cards: POST /v1/projects/:id/next/:key/start|dismiss with an empty body
    /// (the hub works the card out again itself and takes no words from the app). Nil for a key the hub never makes.
    func nextRequest(project: String, key: String, start: Bool) -> URLRequest? {
        guard NowNextText.validKey(key), NowNextText.validId(project) else { return nil }
        return request("POST", "/v1/projects/\(project)/next/\(key)/\(start ? "start" : "dismiss")", body: [:])
    }

    public func startNext(project: String, key: String) async throws {
        struct Started: Decodable { let messageId: String }
        guard let r = nextRequest(project: project, key: key, start: true) else { throw Failure.http(400, "not a suggestion Hecate made") }
        _ = try await send(r, as: Started.self)
    }

    public func dismissNext(project: String, key: String) async throws {
        struct OK: Decodable { let ok: Bool }
        guard let r = nextRequest(project: project, key: key, start: false) else { throw Failure.http(400, "not a suggestion Hecate made") }
        _ = try await send(r, as: OK.self)
    }

    /// Sets projects' statuses ({projectId: status}, nil clears one); returns what each was before, for Undo.
    /// `rule`: put a rule's status back as that rule's (Undo), so the rules keep it up to date.
    public func setStatuses(_ changes: [(String, ProjectStatus?)], rules: [String: String] = [:]) async throws -> [StatusChange] {
        struct Out: Decodable { let changed: [StatusChange] }
        let body: [String: Any] = ["changes": changes.map { c -> [String: Any] in
            var x: [String: Any] = ["projectId": c.0, "status": c.1?.rawValue ?? NSNull()]
            if let rule = rules[c.0], c.1 != nil { x["rule"] = rule }
            return x
        }]
        return try await send(request("POST", "/v1/projects/status", body: body), as: Out.self).changed
    }
    /// Accepts or skips Hecate's suggested statuses; returns the changes made, for Undo.
    public func decideSuggestions(_ ids: [String], accept: Bool) async throws -> [StatusChange] {
        struct Out: Decodable { let changed: [StatusChange] }
        return try await send(request("POST", "/v1/projects/suggestions", body: ["ids": ids, "accept": accept]), as: Out.self).changed
    }

    public func models() async throws -> ModelsInfo { try await send(request("GET", "/v1/models"), as: ModelsInfo.self) }
    public func setOrchestratorModel(_ model: String) async throws {
        struct Set: Decodable { let model: String }
        _ = try await send(request("PUT", "/v1/orchestrator/model", body: ["model": model]), as: Set.self)
    }
    public func setProjectModel(_ project: String, _ model: String) async throws {
        struct Set: Decodable { let model: String }
        _ = try await send(request("PUT", "/v1/projects/\(project)/model", body: ["model": model]), as: Set.self)
    }
    public func answer(_ id: String, with label: String) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/answer", body: ["answer": label]), as: InboxItem.self)
    }
    /// A question answered in his own words (the hub refuses it for an approval, a risky question or a landing question).
    public func answer(_ id: String, inWords text: String) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/answer", body: ["text": text]), as: InboxItem.self)
    }
    public func useDefault(_ id: String) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/answer", body: ["useDefault": true]), as: InboxItem.self)
    }
    /// Stops the orchestrator's current turn (the hub refuses, 409, when none is running).
    public func stopOrchestrator() async throws {
        struct OK: Decodable { let ok: Bool }
        _ = try await send(request("POST", "/v1/orchestrator/stop", body: [:]), as: OK.self)
    }
    /// "Snooze 1h": the question leaves the list for an hour (questions only).
    public func snooze(_ id: String, minutes: Int = 60) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/snooze", body: ["minutes": minutes]), as: InboxItem.self)
    }
    /// "Got it": an information item goes (the hub refuses anything else).
    public func dismiss(_ id: String) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/dismiss", body: [:]), as: InboxItem.self)
    }
    /// Questions only: the hub never grants an approval by default.
    public func useAllDefaults(project: String? = nil) async throws {
        struct Count: Decodable { let answered: Int }
        _ = try await send(request("POST", "/v1/inbox/defaults", body: project.map { ["projectId": $0] } ?? [:]), as: Count.self)
    }

    /// His conversation with the orchestrator, oldest first.
    public func chat() async throws -> [ChatMessage] { try await send(request("GET", "/v1/chat"), as: [ChatMessage].self) }
    /// A project's own conversation with its orchestrator (the project's chat), oldest first. Its tasks run in place.
    public func chat(scope project: String) async throws -> [ChatMessage] {
        var r = request("GET", "/v1/chat")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "scope", value: project)])
        return try await send(r, as: [ChatMessage].self)
    }
    /// Text to the orchestrator; it answers in the conversation.
    public func say(_ text: String) async throws -> ChatMessage {
        try await chat(text: text)
    }
    /// Text to the orchestrator with files (at most `OutgoingFile.limit`, each at most `OutgoingFile.maxBytes`; the hub
    /// checks the kinds again from their bytes). It answers in the conversation and can pass the files on to the tasks
    /// it starts for this message.
    public func chat(text: String, files: [OutgoingFile] = [], scope: String? = nil) async throws -> ChatMessage {
        var body: [String: Any] = ["text": text]
        if !files.isEmpty { body["attachments"] = files.map(\.json) }
        var r = request("POST", "/v1/chat", body: body)
        if let scope { r.url = r.url?.appending(queryItems: [URLQueryItem(name: "scope", value: scope)]) }
        if !files.isEmpty { r.timeoutInterval = 60 } // up to 15 MB goes up
        return try await send(r, as: ChatMessage.self)
    }
    /// A picture in a question: its bytes (PNG, JPEG, GIF or WebP).
    public func picture(_ id: String) async throws -> Data {
        let (data, response) = try await session.data(for: request("GET", "/v1/pictures/\(id)"))
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { throw Failure.http(code, "no picture \(id)") }
        return data
    }

    public func schedules() async throws -> [Schedule] {
        struct Out: Decodable { let schedules: [Schedule] }
        return try await send(request("GET", "/v1/schedules"), as: Out.self).schedules
    }
    /// A new schedule (`id` nil) or a change to one: the fields the hub's schedule rules take (brief, projectId, repeat, at, ...).
    public func saveSchedule(_ id: String?, _ fields: [String: Any]) async throws -> Schedule {
        try await send(request(id == nil ? "POST" : "PUT", id.map { "/v1/schedules/\($0)" } ?? "/v1/schedules", body: fields), as: Schedule.self)
    }
    public func deleteSchedule(_ id: String) async throws {
        struct OK: Decodable { let ok: Bool }
        _ = try await send(request("DELETE", "/v1/schedules/\(id)"), as: OK.self)
    }
    /// Starts the schedule's task now; the timetable does not move. The hub says in plain words (409) why it can't.
    public func runSchedule(_ id: String) async throws -> Schedule {
        struct Out: Decodable { let schedule: Schedule }
        return try await send(request("POST", "/v1/schedules/\(id)/run", body: [:]), as: Out.self).schedule
    }

    /// The Ideas board. Reading it tells the hub he has looked (the roles stop pausing), so only the open Ideas page asks.
    public func ideas() async throws -> IdeasFeed { try await send(request("GET", "/v1/ideas"), as: IdeasFeed.self) }

    /// Approve or dismiss an idea: POST /v1/ideas/:id/approve|dismiss with an empty body (the hub works the rest out
    /// itself). Nil for an id the hub never makes.
    func ideaRequest(_ id: String, approve: Bool) -> URLRequest? {
        guard NowNextText.validId(id) else { return nil }
        return request("POST", "/v1/ideas/\(id)/\(approve ? "approve" : "dismiss")", body: [:])
    }

    public func approveIdea(_ id: String) async throws {
        struct OK: Decodable { let ok: Bool }
        guard let r = ideaRequest(id, approve: true) else { throw Failure.http(400, "not an idea Hecate made") }
        _ = try await send(r, as: OK.self)
    }

    public func dismissIdea(_ id: String) async throws {
        struct OK: Decodable { let ok: Bool }
        guard let r = ideaRequest(id, approve: false) else { throw Failure.http(400, "not an idea Hecate made") }
        _ = try await send(r, as: OK.self)
    }

    /// Run now: POST /v1/projects/:id/roles/:role/run-now with an empty body. The hub says in plain words (409) why not.
    func runNowRequest(project: String, role: RoleKind) -> URLRequest? {
        guard NowNextText.validId(project) else { return nil }
        return request("POST", "/v1/projects/\(project)/roles/\(role.rawValue)/run-now", body: [:])
    }

    public func runRole(project: String, role: RoleKind) async throws {
        struct Queued: Decodable { let runId: String }
        guard let r = runNowRequest(project: project, role: role) else { throw Failure.http(400, "not a project Hecate knows") }
        _ = try await send(r, as: Queued.self)
    }

    public func setup() async throws -> Setup { try await send(request("GET", "/v1/setup"), as: Setup.self) }
    public func graph() async throws -> Graph { try await send(request("GET", "/v1/graph"), as: Graph.self) }

    /// What one line of the stream says: the hub's seq and id, and whether it is the first line (the hello on connect).
    /// A hello to a client that asked for live replies also holds every live stream it reads.
    struct StreamNotice: Equatable, Sendable {
        var seq: Int?
        var epoch: String?
        var hello: Bool
        var live: LiveCatchUp?
    }

    /// One message of the stream: a notice that something changed (read everything again), or a live reply's frame.
    enum StreamLine: Equatable, Sendable {
        case notice(StreamNotice)
        case live(LiveFrame)
        /// A slow client caught up: every live stream it reads, as it stands.
        case liveCatchUp(LiveCatchUp)
        /// An `event: live` line this build can't read: passed over, never a refresh.
        case ignored
    }

    /// Reads one SSE message: `event` is its `event:` field (nil for a plain `data:` line, which is a notice).
    static func streamLine(event: String?, data: Substring, first: Bool) -> StreamLine {
        let bytes = Data(data.utf8)
        if event == "live" {
            if let f = try? JSONDecoder().decode(LiveFrame.self, from: bytes) { return .live(f) }
            if let c = try? JSONDecoder().decode(LiveCatchUp.self, from: bytes) { return .liveCatchUp(c) }
            return .ignored
        }
        struct Line: Decodable { var seq: Int?; var epoch: String?; var live: LiveCatchUp? }
        let parsed = try? JSONDecoder().decode(Line.self, from: bytes)
        return .notice(StreamNotice(seq: parsed?.seq, epoch: parsed?.epoch, hello: first, live: first ? parsed?.live : nil))
    }

    /// The stream's address: `live` names the conversations whose live replies to send (`orch`, `orch:<project>`,
    /// `chat:<id>`); nil asks for none, as an old client does.
    func streamRequest(live: [String]?) -> URLRequest {
        var r = request("GET", "/v1/stream")
        if let live { r.url = r.url?.appending(queryItems: [URLQueryItem(name: "live", value: live.joined(separator: ","))]) }
        r.timeoutInterval = streamIdle
        return r
    }

    /// Calls `onLine` for each message of the stream, until the task is cancelled or the stream drops.
    func stream(live: [String]? = nil, onLine: @Sendable (StreamLine) async -> Void) async throws {
        let (bytes, response) = try await session.bytes(for: streamRequest(live: live))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.http((response as? HTTPURLResponse)?.statusCode ?? 0, "stream") }
        var first = true
        var event: String?
        for try await line in Self.sseLines(bytes) {
            if line.hasPrefix("event:") {
                event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
                continue
            }
            guard line.hasPrefix("data:") else {
                if line.isEmpty { event = nil }
                continue
            }
            let data = line.dropFirst(5).drop { $0 == " " }
            let parsed = Self.streamLine(event: event, data: data, first: first)
            event = nil
            if case .notice = parsed { first = false }
            await onLine(parsed)
        }
    }

    /// The stream's lines, split on "\n" only (a "\r" before it dropped). `bytes.lines` would also split on U+2028,
    /// U+2029 and U+0085, which a reply's text can hold inside a frame's JSON, and so cut the frame in two.
    static func sseLines<S: AsyncSequence & Sendable>(_ bytes: S) -> AsyncThrowingStream<String, Error> where S.Element == UInt8 {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var line: [UInt8] = []
                    for try await b in bytes {
                        if b == 0x0A {
                            if line.last == 0x0D { line.removeLast() }
                            continuation.yield(String(decoding: line, as: UTF8.self))
                            line.removeAll(keepingCapacity: true)
                        } else {
                            line.append(b)
                        }
                    }
                    if !line.isEmpty { continuation.yield(String(decoding: line, as: UTF8.self)) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// One live stream as the hub holds it, for a client that saw a gap in its text.
    func liveSnapshot(sid: String) async throws -> LiveSnapshot {
        var r = request("GET", "/v1/live")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "sid", value: sid)])
        return try await send(r, as: LiveSnapshot.self)
    }
}

/// A `hecate://pair?hub=…&token=…` link, made by `bin/hecate pair <device>` on the hub's Mac.
public struct Pairing: Equatable, Sendable {
    public var hub: URL
    public var token: String
    public var device: String?

    public init?(url: URL) {
        guard url.scheme == "hecate", url.host() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let hubText = items.first(where: { $0.name == "hub" })?.value, let hub = URL(string: hubText),
              hub.scheme == "http" || hub.scheme == "https",
              let token = items.first(where: { $0.name == "token" })?.value, !token.isEmpty
        else { return nil }
        self.hub = hub
        self.token = token
        device = items.first(where: { $0.name == "device" })?.value
    }
}

/// The Keychain calls the token store makes, so tests can answer them (and a failure can be tried without a signed build).
struct KeychainAPI {
    var add: ([String: Any]) -> OSStatus
    var update: (_ query: [String: Any], _ attributes: [String: Any]) -> OSStatus
    var copy: ([String: Any]) -> (OSStatus, Data?)

    static let system = KeychainAPI(
        add: { SecItemAdd($0 as CFDictionary, nil) },
        update: { SecItemUpdate($0 as CFDictionary, $1 as CFDictionary) },
        copy: { query in
            var out: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &out)
            return (status, out as? Data)
        }
    )
}

/// Why the app token could not be kept.
public enum CredentialsError: Error, Equatable, Sendable {
    case keychain(OSStatus)
    case file(String)

    public var message: String {
        switch self {
        case let .keychain(status):
            "Hecate couldn't save the pairing token to the Keychain (error \(status)), so you would have to pair again after closing the app."
        case let .file(why): "Hecate couldn't save the pairing token (\(why))."
        }
    }
}

/// Where this install keeps its hub address and app token.
/// iPhone: the token in the Keychain. Mac: a mode-600 file in ~/.hecate, the folder the runner keeps agents out of;
/// the Mac app is rebuilt and re-signed often, and a Keychain item would then prompt on every new build.
public enum Credentials {
    static let service = "com.nicholai.hecate.hub"
    static let hubKey = "hecate.hubURL"

    private static var tokenQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "app"]
    }

    /// Adds the token to the Keychain, or updates the item already there. Anything else that goes wrong is returned.
    static func storeToken(_ token: String, in keychain: KeychainAPI) -> Result<Void, CredentialsError> {
        let query = tokenQuery
        var attributes: [String: Any] = [kSecValueData as String: Data(token.utf8), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock]
        var add = query
        add.merge(attributes) { $1 }
        switch keychain.add(add) {
        case errSecSuccess: return .success(())
        case errSecDuplicateItem:
            attributes[kSecClass as String] = nil
            let status = keychain.update(query, attributes)
            return status == errSecSuccess ? .success(()) : .failure(.keychain(status))
        case let status: return .failure(.keychain(status))
        }
    }

    public static func save(_ p: Pairing) -> Result<Void, CredentialsError> {
        #if os(macOS)
        let result = PrivateTokenFile(url: FileManager.default.homeDirectoryForCurrentUser.appending(path: ".hecate/mac-app-token")).save(p.token)
        #else
        var result = storeToken(p.token, in: .system)
        #if DEBUG && targetEnvironment(simulator)
        // An unsigned simulator build has no keychain-access-groups entitlement, so the Keychain refuses it
        // (errSecMissingEntitlement). For that case only, debug simulator builds keep the token in a file in the app's
        // own sandbox. This block is compiled out of device and Release builds, which only ever use the Keychain.
        if case .failure(.keychain(errSecMissingEntitlement)) = result { result = simulatorFile.save(p.token) }
        #endif
        #endif
        if case .success = result { UserDefaults.standard.set(p.hub.absoluteString, forKey: hubKey) }
        return result
    }

    #if DEBUG && targetEnvironment(simulator)
    private static var simulatorFile: PrivateTokenFile { PrivateTokenFile(url: URL.applicationSupportDirectory.appending(path: "hecate-simulator-token")) }
    #endif

    public static func load() -> (URL, String)? {
        guard let s = UserDefaults.standard.string(forKey: hubKey), let url = URL(string: s) else { return nil }
        #if os(macOS)
        guard let token = PrivateTokenFile(url: FileManager.default.homeDirectoryForCurrentUser.appending(path: ".hecate/mac-app-token")).load() else { return nil }
        return (url, token)
        #else
        var query = tokenQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        if case let (status, data?) = KeychainAPI.system.copy(query), status == errSecSuccess, let token = String(data: data, encoding: .utf8) { return (url, token) }
        #if DEBUG && targetEnvironment(simulator)
        if let token = simulatorFile.load() { return (url, token) }
        #endif
        return nil
        #endif
    }
}

/// A token kept in a file only its owner can read: created with mode 600 from the first byte (never world-readable, even
/// for an instant), in a folder of mode 700. The Mac app uses it in ~/.hecate; debug simulator builds use it when the
/// simulator's Keychain refuses an unsigned build.
struct PrivateTokenFile {
    var url: URL

    func save(_ token: String) -> Result<Void, CredentialsError> {
        let dir = url.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch { return .failure(.file(error.localizedDescription)) }
        let fd = open(url.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
        guard fd >= 0 else { return .failure(.file(String(cString: strerror(errno)))) }
        defer { close(fd) }
        // A file left by an older version may have looser permissions; the mode given to open() only applies on creation.
        fchmod(fd, 0o600)
        let bytes = Array(token.utf8)
        guard write(fd, bytes, bytes.count) == bytes.count else { return .failure(.file(String(cString: strerror(errno)))) }
        return .success(())
    }

    /// The token without surrounding whitespace; a missing, unreadable or empty file is no token.
    func load() -> String? {
        guard let data = FileManager.default.contents(atPath: url.path), let text = String(data: data, encoding: .utf8) else { return nil }
        let token = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return token.isEmpty ? nil : token
    }
}

public struct MessageResult: Decodable, Sendable {
    public var taskId: String
    /// True when the text started a new task, false when a running one took it.
    public var started: Bool
}
