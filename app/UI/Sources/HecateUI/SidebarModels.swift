import Foundation

// What the sidebar reads beyond the board (src/hub/sidebar.ts): a project's chats as separate agents, free-standing
// chats, and how much of a chat's context window is used. Model types and calls only; no layout.

/// An open question as the board lists it (the inbox has the full item, with its detail and pictures).
public struct BoardQuestion: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var projectId: String
    /// The project's name; "Chats" for a free-standing chat.
    public var project: String?
    public var title: String
    public var options: [String]
    public var defaultLabel: String
    public var createdAt: Date
    /// Open longer than the hub's stale-after hours.
    public var stale: Bool
}

/// How much of its context window a chat's latest turn used, as the runner last reported it.
public struct ChatContext: Codable, Equatable, Sendable {
    public var usedTokens: Int
    /// The model's window; nil until the runner has reported it.
    public var windowTokens: Int?
    public var at: Date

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

/// GET /v1/chats: the free-standing chats, which belong to a built-in home project (nil until the first is made). A turn
/// is added to one with the ordinary task call for `projectId` and the chat's id.
public struct FreeChats: Codable, Equatable, Sendable {
    public var projectId: String?
    public var chats: [ChatAgent]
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
    func newFreeChat(kind: String, title: String) async throws -> ChatAgent {
        struct Made: Decodable { var chat: ChatAgent }
        return try await send(request("POST", "/v1/chats", body: ["kind": kind, "title": title]), as: Made.self).chat
    }

    /// Sets a project's icon (an SF Symbol name such as "hammer.fill"), or clears it with nil. His devices only.
    func setIcon(project: String, icon: String?) async throws {
        struct Done: Decodable {}
        _ = try await send(request("PUT", "/v1/projects/\(project)/icon", body: ["icon": icon ?? NSNull()]), as: Done.self)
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
