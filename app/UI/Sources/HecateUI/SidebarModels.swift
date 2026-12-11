import Foundation

// What the sidebar reads beyond the board (src/hub/sidebar.ts): a project's chats as separate agents, free-standing
// chats, and how much of a chat's context window is used. Model types and calls only; no layout.

/// An open question as the board lists it (the inbox has the full item, with its detail and pictures).
public struct BoardQuestion: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    /// The project that asked; nil for a one-off chat (and for an older hub, which sent its private id: see chatId).
    public var projectId: String?
    /// The one-off chat that asked; nil for a project's question.
    public var chatId: String?
    /// The project's name; "Chats" for a free-standing chat.
    public var project: String?
    public var title: String
    public var options: [String]
    public var defaultLabel: String
    public var createdAt: Date
    /// Open longer than the hub's stale-after hours.
    public var stale: Bool
    /// The hub's word that no answer is the usual one, when it sends it with the board; else the inbox item says.
    public var risky: Bool?
}

/// A problem an agent reported (its report_problem tool), as the board lists it for a day: information, never a
/// question, and nothing waits on it.
public struct BoardProblem: Codable, Equatable, Identifiable, Sendable {
    public var seq: Int
    public var at: Date
    public var projectId: String
    /// The project's name; null when the project is gone (the heading then names its id).
    public var project: String?
    public var taskId: String?
    /// "worker" or "verifier".
    public var role: String
    /// environment, tool, permissions, brief or other.
    public var kind: String
    public var text: String
    public var id: Int { seq }

    /// "Kiln · environment · reviewer".
    public var heading: String { [project ?? projectId, kind, role == "verifier" ? "reviewer" : "agent"].joined(separator: " · ") }
}

/// How much of its context window a chat's latest turn used, as the runner last reported it.
public struct ChatContext: Codable, Equatable, Sendable {
    public var usedTokens: Int
    /// The model's window; nil until the runner has reported it.
    public var windowTokens: Int?
    public var at: Date

    /// The exact share used, a whole percent (nil when the window is not known): "62".
    public var percent: Int? { fraction.map { Int(($0 * 100).rounded()) } }

    /// "62% · 124k / 200k" (the chat header's pill), or "124k used" when the window is not known.
    public var pill: String {
        guard let percent, let windowTokens else { return summary }
        return "\(percent)% · \(Self.short(usedTokens)) / \(Self.short(windowTokens))"
    }

    /// 0 to 1, or nil when the window is not known.
    public var fraction: Double? {
        guard let windowTokens, windowTokens > 0 else { return nil }
        return min(1, max(0, Double(usedTokens) / Double(windowTokens)))
    }

    /// "63k of 200k", or "63k used" when the window is not known.
    public var summary: String {
        guard let windowTokens else { return "\(Self.short(usedTokens)) used" }
        return "\(Self.short(usedTokens)) of \(Self.short(windowTokens))"
    }

    static func short(_ n: Int) -> String {
        n >= 1000 ? "\((Double(n) / 1000).formatted(.number.precision(.fractionLength(0))))k" : "\(n)"
    }
}

/// How far an orchestrator or a worker has got with the work it took on (src/hub/plans.ts): the steps it set with
/// set_plan, each ticked by the hub when it saw that step's event. Nobody types a tick: the hub reads them from its records.
public struct PlanProgress: Codable, Equatable, Sendable {
    public struct Step: Codable, Equatable, Sendable {
        public var name: String
        public var done: Bool

        public init(name: String, done: Bool) {
            self.name = name
            self.done = done
        }
    }

    public var version: Int
    public var done: Int
    public var total: Int
    public var steps: [Step]
    public var at: Date
    /// When a re-plan made this version; nil for a first plan.
    public var changedAt: Date?
    /// Steps of the version before that this re-plan left out unfinished. Not empty: the row shows a quiet "changed"
    /// mark, so a re-plan that drops work never reads as more done.
    public var dropped: [String]

    public init(version: Int = 1, steps: [Step], at: Date = .now, changedAt: Date? = nil, dropped: [String] = []) {
        self.version = version
        self.steps = steps
        done = steps.filter(\.done).count
        total = steps.count
        self.at = at
        self.changedAt = changedAt
        self.dropped = dropped
    }

    private enum CodingKeys: String, CodingKey { case version, done, total, steps, at, changedAt, dropped }

    /// An older hub sends no `dropped`: nothing was dropped.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decode(Int.self, forKey: .version)
        done = try c.decode(Int.self, forKey: .done)
        total = try c.decode(Int.self, forKey: .total)
        steps = try c.decode([Step].self, forKey: .steps)
        at = try c.decode(Date.self, forKey: .at)
        changedAt = try c.decodeIfPresent(Date.self, forKey: .changedAt)
        dropped = try c.decodeIfPresent([String].self, forKey: .dropped) ?? []
    }

    /// A re-plan dropped steps that weren't done.
    public var droppedWork: Bool { !dropped.isEmpty }

    /// "3/8": the row's number.
    public var short: String { "\(done)/\(total)" }
    /// "3 of 8": the hover list's and the tap view's heading.
    public var long: String { "\(done) of \(total)" }
    /// Every step done.
    public var finished: Bool { total > 0 && done >= total }
    /// "3 of 8 steps done", for VoiceOver.
    public var spoken: String {
        let base = "\(done) of \(total) step\(total == 1 ? "" : "s") done"
        return droppedWork ? "\(base); plan changed, \(dropped.count) unfinished step\(dropped.count == 1 ? "" : "s") dropped" : base
    }

    /// "Plan changed 10:42" (or with the day when it wasn't today); nil for a first plan.
    public func changedLine(now: Date = .now, calendar: Calendar = .current) -> String? {
        guard let changedAt else { return nil }
        let time = changedAt.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(changedAt, inSameDayAs: now) { return "Plan changed \(time)" }
        return "Plan changed \(changedAt.formatted(.dateTime.month(.abbreviated).day())), \(time)"
    }
}

/// What one chat (an agent) is doing now: working (a turn is queued or running), waiting on him, or done.
public enum AgentState: String, Codable, Sendable, CaseIterable {
    case working, waiting, done

    /// A state this build doesn't know reads as done rather than failing the whole list.
    public init(from decoder: Decoder) throws {
        self = try AgentState(rawValue: decoder.singleValueContainer().decode(String.self)) ?? .done
    }
}

/// One chat of a project, or a free-standing chat, as the sidebar lists it.
public struct ChatAgent: Codable, Equatable, Identifiable, Sendable {
    public struct Turn: Codable, Equatable, Sendable {
        public var id: String
        public var brief: String
    }

    public var chatId: String
    public var projectId: String
    public var title: String
    /// "build", "ask", "artifact" or "folder".
    public var kind: String
    public var state: AgentState
    /// Working, but its turn has not started yet.
    public var queued: Bool
    /// The chat's own state: "open", "ready", "landing", "catching_up", "landed" or "closed".
    public var chatState: String
    public var inPlace: Bool
    public var startedBy: String
    /// The turn that is open, if any.
    public var task: Turn?
    public var lastActiveAt: Date
    public var context: ChatContext?
    /// The files and folders ("src/") this worker owns (missing from an older hub).
    public var owns: [String]?
    /// Why it waits or what it is doing about its landing, in words: "Waiting for B · both change a.ts", "Merging with A: both
    /// changed a.ts" (missing from an older hub, and nil when nothing holds it).
    public var landNote: String?
    /// Its worker's plan (missing from an older hub, nil when it set none): the row shows done/total only then.
    public var plan: PlanProgress?

    public var id: String { chatId }
}

/// How many agents are in each state, for a badge.
public struct AgentCounts: Codable, Equatable, Sendable {
    public var working: Int
    public var waiting: Int
    public var done: Int
}

/// GET /v1/projects/:id/agents.
public struct ProjectAgents: Codable, Equatable, Sendable {
    public var projectId: String
    public var agents: [ChatAgent]
    public var counts: AgentCounts
}

/// A one-off chat: a concept of its own, not a project. It has no project, no folder, nothing to ship or land; the hub
/// reaches it only through /v1/chats (a turn: POST /v1/chats/:id/messages).
public struct FreeChat: Codable, Equatable, Identifiable, Sendable {
    public var chatId: String
    public var title: String
    /// "ask" (questions) or "artifact" (makes a file to publish).
    public var kind: String
    public var state: AgentState
    /// Working, but its turn has not started yet.
    public var queued: Bool
    /// The chat's own state: "open", "closed"...
    public var chatState: String
    public var startedBy: String
    /// The turn that is open, if any.
    public var task: ChatAgent.Turn?
    public var lastActiveAt: Date
    public var context: ChatContext?

    public var id: String { chatId }
}

/// GET /v1/chats: the one-off chats (none before the first is made).
public struct FreeChats: Codable, Equatable, Sendable {
    public var chats: [FreeChat]
    public var counts: AgentCounts
}

public extension HubClient {
    /// A project's chats as separate agents, each working, waiting or done.
    func agents(project: String) async throws -> ProjectAgents {
        try await send(request("GET", "/v1/projects/\(project)/agents"), as: ProjectAgents.self)
    }

    /// The free-standing chats.
    func freeChats() async throws -> FreeChats {
        try await send(request("GET", "/v1/chats"), as: FreeChats.self)
    }

    /// A new free-standing chat: `kind` is "ask" (questions) or "artifact" (makes a file to publish).
    func newFreeChat(kind: String, title: String) async throws -> FreeChat {
        struct Made: Decodable { var chat: FreeChat }
        return try await send(request("POST", "/v1/chats", body: ["kind": kind, "title": title]), as: Made.self).chat
    }

    /// One chat's own events, oldest first.
    func chatEvents(chat: String, latest: Int = 200) async throws -> [HubEvent] {
        var r = request("GET", "/v1/chats/\(chat)/events")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "latest", value: String(latest))])
        return try await send(r, as: [HubEvent].self)
    }

    /// Text to one chat: its open turn gets it, or it starts a new turn of that chat.
    func chatMessage(chat: String, text: String) async throws -> MessageResult {
        try await send(request("POST", "/v1/chats/\(chat)/messages", body: ["text": text]), as: MessageResult.self)
    }

    /// A project's own app icon, as the hub found it in its folder (PNG bytes). `at` is the board's `appIconAt`, which keeps a changed file from being served stale.
    func appIcon(project: String, at: Double?) async throws -> Data {
        var r = request("GET", "/v1/projects/\(project)/icon.png")
        if let at { r.url = r.url?.appending(queryItems: [URLQueryItem(name: "v", value: String(Int(at)))]) }
        let (data, response) = try await session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { throw Failure.http(code, "no app icon for \(project)") }
        return data
    }

    /// Sets a project's icon (an SF Symbol name such as "hammer.fill"), or clears it with nil. His devices only.
    func setIcon(project: String, icon: String?) async throws {
        struct Done: Decodable {}
        _ = try await send(request("PUT", "/v1/projects/\(project)/icon", body: ["icon": icon ?? NSNull()]), as: Done.self)
    }
}

/// The sidebar's calls through the store, which refreshes the board after each.
public extension HubStore {
    /// A new free-standing chat; its id, or nil when the hub refused (or has no such route yet).
    func newChat() async -> String? {
        var made: String?
        await send("new-chat") { client in
            let chat = try await client.newFreeChat(kind: "ask", title: "New chat")
            made = chat.chatId
            return chat
        }
        return made
    }

    /// Text to one chat; false if the hub refused it (the text stays for him to send again).
    func message(chat: String, text: String) async -> Bool {
        await send("message-\(chat)") { try await $0.chatMessage(chat: chat, text: text) }
    }

    /// Sets a project's icon, or clears it with nil (the project then shows its app icon, else its letter tile).
    func setIcon(project: String, icon: String?) async -> Bool {
        await send("icon-\(project)") { try await $0.setIcon(project: project, icon: icon) }
    }

    /// A chat's Stop (Mac and iPhone): there while its turn is open (working, queued or running) and no stop is on its
    /// way. It stops the turn's task (`POST /v1/tasks/:id/stop`); what arrived of its reply stays.
    func stopTurn(state: AgentState, task: String?) -> (() -> Void)? {
        guard state == .working, let task, !sending.contains("stop-\(task)") else { return nil }
        return { Task { await self.stop(task: task) } }
    }

    /// A project's other chat the board lists, by id.
    func chat(_ id: String) -> ChatAgent? {
        (board?.projects.flatMap { $0.agents ?? [] } ?? []).first { $0.chatId == id }
    }

    /// A one-off chat the board lists, by id.
    func freeChat(_ id: String) -> FreeChat? {
        (board?.chats ?? []).first { $0.chatId == id }
    }
}

/// An SF Symbol name as the hub accepts it: lower-case words and digits joined by dots, at most 64 characters.
public enum IconName {
    public static let maxLength = 64

    public static func isValid(_ name: String) -> Bool {
        guard !name.isEmpty, name.count <= maxLength else { return false }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        return parts.allSatisfy { !$0.isEmpty && $0.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber) } }
    }
}
