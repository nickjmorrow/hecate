import Foundation
import Security

/// Talks to the hub with this install's app token. The token can read the board and answer the inbox.
public struct HubClient: Sendable {
    public let baseURL: URL
    let token: String
    let session: URLSession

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
        var items = [URLQueryItem(name: "status", value: status)]
        if let limit { items.append(URLQueryItem(name: "limit", value: String(limit))) }
        r.url = r.url?.appending(queryItems: items)
        return try await send(r, as: [InboxItem].self)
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
    public func message(project: String, text: String, model: String? = nil) async throws -> MessageResult {
        var body: [String: Any] = ["text": text]
        if let model { body["model"] = model }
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
    public func useDefault(_ id: String) async throws -> InboxItem {
        try await send(request("POST", "/v1/inbox/\(id)/answer", body: ["useDefault": true]), as: InboxItem.self)
    }
    /// Questions only: the hub never grants an approval by default.
    public func useAllDefaults(project: String? = nil) async throws {
        struct Count: Decodable { let answered: Int }
        _ = try await send(request("POST", "/v1/inbox/defaults", body: project.map { ["projectId": $0] } ?? [:]), as: Count.self)
    }

    /// His conversation with the orchestrator, oldest first.
    public func chat() async throws -> [ChatMessage] { try await send(request("GET", "/v1/chat"), as: [ChatMessage].self) }
    /// Text to the orchestrator; it answers in the conversation.
    public func say(_ text: String) async throws -> ChatMessage {
        try await send(request("POST", "/v1/chat", body: ["text": text]), as: ChatMessage.self)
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

    public func setup() async throws -> Setup { try await send(request("GET", "/v1/setup"), as: Setup.self) }
    public func graph() async throws -> Graph { try await send(request("GET", "/v1/graph"), as: Graph.self) }

    /// What one line of the stream says: the hub's seq and id, and whether it is the first line (the hello on connect).
    struct StreamNotice: Equatable, Sendable {
        var seq: Int?
        var epoch: String?
        var hello: Bool
    }

    /// Calls `onChange` each time the hub says something changed, until the task is cancelled or the stream drops.
    func stream(onChange: @Sendable (StreamNotice) async -> Void) async throws {
        var r = request("GET", "/v1/stream")
        r.timeoutInterval = 60 * 60
        let (bytes, response) = try await session.bytes(for: r)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure.http((response as? HTTPURLResponse)?.statusCode ?? 0, "stream") }
        var first = true
        for try await line in bytes.lines where line.hasPrefix("data:") {
            struct Line: Decodable { var seq: Int?; var epoch: String? }
            let parsed = try? JSONDecoder().decode(Line.self, from: Data(line.dropFirst(5).utf8))
            await onChange(StreamNotice(seq: parsed?.seq, epoch: parsed?.epoch, hello: first))
            first = false
        }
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

/// Where this install keeps its hub address and app token.
/// iPhone: the token in the Keychain. Mac: a mode-600 file in ~/.hecate, the folder the runner keeps agents out of;
/// the Mac app is rebuilt and re-signed often, and a Keychain item would then prompt on every new build.
public enum Credentials {
    static let service = "com.nicholai.hecate.hub"
    static let hubKey = "hecate.hubURL"

    public static func save(_ p: Pairing) {
        UserDefaults.standard.set(p.hub.absoluteString, forKey: hubKey)
        #if os(macOS)
        let dir = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".hecate")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = dir.appending(path: "mac-app-token")
        FileManager.default.createFile(atPath: file.path, contents: Data(p.token.utf8), attributes: [.posixPermissions: 0o600])
        #else
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "app"]
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = Data(p.token.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
        #endif
    }

    public static func load() -> (URL, String)? {
        guard let s = UserDefaults.standard.string(forKey: hubKey), let url = URL(string: s) else { return nil }
        #if os(macOS)
        let file = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".hecate/mac-app-token")
        guard let data = FileManager.default.contents(atPath: file.path), let token = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !token.isEmpty else { return nil }
        return (url, token)
        #else
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "app",
                                    kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data, let token = String(data: data, encoding: .utf8) else { return nil }
        return (url, token)
        #endif
    }
}

public struct MessageResult: Decodable, Sendable {
    public var taskId: String
    /// True when the text started a new task, false when a running one took it.
    public var started: Bool
}
