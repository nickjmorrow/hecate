import Foundation

/// The hub's JSON, as the app reads it. The hub works out every state; the app only shows it.
public struct Board: Codable, Equatable, Sendable {
    public var at: Date
    public var seq: Int
    /// The hub's id, kept with its database: a different one means the hub started over, whatever its seq says now.
    public var epoch: String?
    public var runner: Runner
    public var spend: Spend
    public var projects: [ProjectRow]
    public var goals: [GoalRow]
    /// His open questions, oldest first (missing from an older hub).
    public var questions: [BoardQuestion]?
    /// Free-standing chats that are not over (missing from an older hub).
    public var chats: [FreeChat]?
    /// Whether the orchestrator is in a turn now (missing from an older hub).
    public var orchestrator: OrchestratorRun?
    /// Problems agents reported in the last day, newest first: information only (missing from an older hub).
    public var problems: [BoardProblem]?

    public struct OrchestratorRun: Codable, Equatable, Sendable {
        public var running: Bool
        /// Its plan for the work he gave it (missing from an older hub, nil when it has none).
        public var plan: PlanProgress?
        /// A quiet hint when it keeps starting afresh (nil otherwise).
        public var strain: String?
    }

    public struct Runner: Codable, Equatable, Sendable {
        public var online: Bool
        public var lastSeen: Date?
    }

    /// Equal apart from `at` (the hub's clock at the read) and `runner.lastSeen`, which differ on every read.
    public func sameShown(as other: Board?) -> Bool {
        guard var o = other else { return false }
        o.at = at
        o.runner.lastSeen = runner.lastSeen
        return o == self
    }

    public struct Spend: Codable, Equatable, Sendable {
        public var monthUsd: Double
        public var monthCapUsd: Double
        public var totalUsd: Double
        /// This month by model, biggest first (Claude Code's /usage view, on a key).
        public var byModel: [ModelUse]
        /// The latest sessions' costs, newest first.
        public var recent: [SessionUse]
        /// What his Claude plan covered this month, valued at API prices (never counted against the caps).
        public var planMonthUsd: Double
        /// Which credential pays now.
        public var billing: Billing?
        /// How full his plan's 5-hour and 7-day windows are, as Claude Code last reported them; nil when not known.
        public var plan: PlanUse?
        /// What Hecate measured of the plan's use this month.
        public var planMonth: PlanMonth?
        /// The API key's spend per UTC day this month, oldest first, days with none left out; they add up to `monthUsd`.
        /// Nil from a hub that doesn't send it.
        public var byDay: [DaySpend]?
        /// The same per UTC hour, for the owner's local days; nil from an older hub (the chart then uses `byDay`).
        public var byHour: [HourSpend]?

        enum CodingKeys: String, CodingKey { case monthUsd, monthCapUsd, totalUsd, byModel, recent, planMonthUsd, billing, plan, planMonth, byDay, byHour }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            monthUsd = try c.decode(Double.self, forKey: .monthUsd)
            monthCapUsd = try c.decode(Double.self, forKey: .monthCapUsd)
            totalUsd = try c.decode(Double.self, forKey: .totalUsd)
            byModel = try c.decodeIfPresent([ModelUse].self, forKey: .byModel) ?? []
            recent = try c.decodeIfPresent([SessionUse].self, forKey: .recent) ?? []
            planMonthUsd = try c.decodeIfPresent(Double.self, forKey: .planMonthUsd) ?? 0
            billing = try c.decodeIfPresent(Billing.self, forKey: .billing)
            plan = try c.decodeIfPresent(PlanUse.self, forKey: .plan)
            planMonth = try c.decodeIfPresent(PlanMonth.self, forKey: .planMonth)
            byDay = try c.decodeIfPresent([DaySpend].self, forKey: .byDay)
            byHour = try c.decodeIfPresent([HourSpend].self, forKey: .byHour)
        }
    }

    /// One UTC hour's spend on the API key ("2026-12-03T18:00:00Z").
    public struct HourSpend: Codable, Equatable, Sendable { public var hour: String; public var usd: Double }

    /// One UTC day's spend on the API key ("2026-12-03").
    public struct DaySpend: Codable, Equatable, Sendable {
        public var day: String
        public var usd: Double
    }

    /// The plan's windows as a percent (0-100); a window that is not known is nil.
    public struct PlanUse: Codable, Equatable, Sendable {
        public var fiveHourPct: Double?
        public var sevenDayPct: Double?
        public var fiveHourResetsAt: Date?
        public var sevenDayResetsAt: Date?
        public var at: Date?
    }

    public struct PlanMonth: Codable, Equatable, Sendable {
        public var tokens: Int
        public var sessions: Int
    }

    /// Which credential pays: his Claude plan first ("ready"), the API key while the plan is used up ("limited", until
    /// a time), or the API key alone ("none": no plan token saved, or one that can't be used, with why).
    public struct Billing: Codable, Equatable, Sendable {
        public var plan: String
        public var until: Date?
        public var problem: String?

        public init(plan: String, until: Date? = nil, problem: String? = nil) {
            self.plan = plan
            self.until = until
            self.problem = problem
        }
    }

    public struct ModelUse: Codable, Equatable, Sendable {
        public var model: String
        /// "plan" or "api".
        public var paidBy: String?
        public var usd: Double
        public var inputTokens: Int
        public var outputTokens: Int
        public var sessions: Int
    }

    public struct SessionUse: Codable, Equatable, Sendable {
        public var projectId: String
        public var role: String
        public var model: String?
        /// "plan" or "api".
        public var paidBy: String?
        public var usd: Double
        public var inputTokens: Int
        public var outputTokens: Int
        public var startedAt: Date?
        public var at: Date
    }
}

public enum ProjectState: String, Codable, Sendable, CaseIterable {
    /// capped: its last task was stopped at one of its limits (turns, work time, silence), not failed.
    case idle, queued, working, waiting, checking, done, failed, paused, stuck, stopped, capped
}

public struct Verdict: Codable, Equatable, Sendable {
    public var result: String
    public var text: String
    public var at: Date
    public var passed: Bool { result == "pass" }
}

public struct ProjectRow: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    /// An SF Symbol name he picked for it in the sidebar; nil until he does (missing from an older hub).
    public var icon: String?
    /// Whether the hub found an app icon in its folder (GET /v1/projects/:id/icon.png), and that file's modification time in ms
    /// (missing from an older hub).
    public var appIcon: Bool?
    public var appIconAt: Double?
    /// How full its Main chat's context window is (nil until the runner reports it).
    public var context: ChatContext?
    /// Its orchestrator's plan (missing from an older hub, nil when it has none): the row shows done/total only then.
    public var plan: PlanProgress?
    /// A quiet hint when its orchestrator keeps starting afresh, a limit compaction can't help with (nil otherwise).
    public var strain: String?
    /// Its other chats that are not over, each an agent with its own state (missing from an older hub).
    public var agents: [ChatAgent]?
    public var state: ProjectState
    public var stateAt: Date?
    public var doing: String?
    public var lastDone: String?
    public var lastDoneAt: Date?
    public var verdict: Verdict?
    public var needsYou: Bool
    public var openItems: Int
    public var costUsd: Double
    public var monthCostUsd: Double
    /// How many sessions it has run, all time, whoever paid; nil from an older hub.
    public var sessions: Int?
    public var budgetUsd: Double?
    /// The newest task, to stop or retry it.
    public var taskId: String?
    /// Why the last task ended without finishing.
    public var endReason: String?
    /// The model its new tasks start on ("auto" or an id); the newest task's choice, and what it really ran on.
    public var model: String?
    public var taskModel: String?
    public var taskModelUsed: String?
    /// Its kept status (who set it, which rule, why, when), and a status Hecate proposes for him to accept.
    public var status: KeptStatus?
    public var suggestion: StatusSuggestion?
    /// What it is on (Now), or what it did last, worked out by the hub (src/hub/nownext.ts); nil from an older hub.
    public var now: NowLine?
    /// At most three next steps he could start, only while nothing is live or waits on him; nil from an older hub.
    public var next: [NextCard]?

    /// What it is set to, else what a rule would set from its state (a project the rules haven't reached yet).
    public var shownStatus: ProjectStatus { status?.status ?? ProjectStatus.from(state) }
    /// Inactive or archived: no new work from the orchestrator, no notifications.
    public var resting: Bool { status.map { $0.status.resting } ?? false }
}

/// A project's status, kept by the hub. Working, waiting and checking follow its tasks; done, paused, inactive and
/// archived are where he (or a rule) left it.
public enum ProjectStatus: String, Codable, Sendable, CaseIterable, Identifiable {
    case working, waiting, checking, done, paused, inactive, archived

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .working: "Working"
        case .waiting: "Waiting on you"
        case .checking: "Checking"
        case .done: "Done"
        case .paused: "Paused"
        case .inactive: "Inactive"
        case .archived: "Archived"
        }
    }

    /// The filter's short name.
    public var short: String { self == .waiting ? "Waiting" : label }

    public var resting: Bool { self == .inactive || self == .archived }

    /// The hub's rule for a state (src/hub/status.ts ruleFor), for a project with no status yet; idle reads as done.
    public static func from(_ state: ProjectState) -> ProjectStatus {
        switch state {
        case .queued, .working, .stuck: .working
        case .waiting, .failed, .capped: .waiting
        case .checking: .checking
        case .done, .idle: .done
        case .paused, .stopped: .paused
        }
    }
}

public struct KeptStatus: Codable, Equatable, Sendable {
    public var status: ProjectStatus
    /// "owner", "orchestrator" or "rule".
    public var by: String
    public var rule: String?
    public var why: String?
    public var at: Date

    /// "set by you", "set by the orchestrator", or the rule's words.
    public var who: String {
        switch by {
        case "owner": "set by you"
        case "orchestrator": "set by the orchestrator"
        default: rule ?? "set by a rule"
        }
    }
}

public struct StatusSuggestion: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var projectId: String
    public var status: ProjectStatus
    /// "first_run", "inactive" or "reactivate".
    public var kind: String
    public var why: String
}

/// One project's status before a change, so Undo can put it back.
public struct StatusChange: Codable, Equatable, Sendable {
    public var projectId: String
    public var prev: KeptStatus?
}

public struct GoalRow: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var budgetUsd: Double?
    public var costUsd: Double
    public var projects: [Member]
    /// Set only for a goal that spans projects: the one progress bar the board allows.
    public var progress: Double?

    public struct Member: Codable, Equatable, Sendable {
        public var projectId: String
        public var done: Bool
    }
}

public struct Option: Codable, Equatable, Hashable, Sendable {
    public var label: String
    public var text: String
    /// A picture of this answer (a mockup, a chart), fetched from the hub by id.
    public var image: String?
}

public struct InboxItem: Codable, Equatable, Identifiable, Sendable {
    /// `information` is something he should know, with nothing to answer: it is dismissed with one tap and is never counted.
    /// `other` is any kind this build doesn't know (the hub's agent-setup row, say): it decodes, and is left out of lists.
    public enum Kind: String, Codable, Sendable {
        case question, approval, information, other

        public init(from decoder: Decoder) throws {
            self = try Kind(rawValue: decoder.singleValueContainer().decode(String.self)) ?? .other
        }
    }

    /// The items this build can show.
    public static func shown(_ items: [InboxItem]) -> [InboxItem] { items.filter { $0.kind != .other } }

    /// The items from the hub split into what needs an answer (questions and approvals: every count and badge reads these)
    /// and the information to read (never counted). A kind this build doesn't know is in neither.
    public static func split(_ items: [InboxItem]) -> (asking: [InboxItem], notices: [InboxItem]) {
        let shown = shown(items)
        return (shown.filter { $0.kind != .information }, shown.filter { $0.kind == .information })
    }
    public enum Status: String, Codable, Sendable { case open, answered, cancelled }

    public var id: String
    /// The project it came from; for a one-off chat's item (which the hub sends with no project) the chat's id, so a
    /// row, a thread and a lookup still have something that names where it belongs.
    public var projectId: String
    /// The one-off chat that asked; nil for a project's item.
    public var chatId: String?
    public var kind: Kind
    public var title: String
    public var detail: String?
    public var command: String?
    public var options: [Option]
    public var defaultLabel: String
    public var status: Status
    public var answer: String?
    public var usedDefault: Bool
    public var createdAt: Date
    public var answeredAt: Date?
    /// A picture the question is about, fetched from the hub by id.
    public var image: String?
    /// Set while the question is snoozed (the hub leaves a snoozed question out of this list until then).
    public var snoozedUntil: Date?
    /// The hub's word that no answer is the usual one (a ship, a secret, a path outside the project, a delete...). An older hub
    /// sends none: see `isRisky`.
    public var risky: Bool?
    /// The task that asked (nil from an older hub): which worker of the project the question belongs to.
    public var taskId: String?
    /// The hub's group for the item ("land:<chat>" for a landing question, read by which answer he picks).
    public var group: String?

    /// Whether he may answer in his own words: a question an agent or the orchestrator reads as text. An approval, a
    /// risky question and a landing question take one of their answers (the hub refuses words for them too).
    public var takesWords: Bool { kind == .question && !isRisky && !(group?.hasPrefix("land:") ?? false) }

    /// What the item's heading calls where it came from when no project of his is named.
    public var fallbackName: String { chatId != nil ? "Chats" : projectId }

    private enum Keys: String, CodingKey {
        case id, projectId, chatId, kind, title, detail, command, options, defaultLabel, status, answer, usedDefault, createdAt, answeredAt, image, snoozedUntil, risky, taskId, group
    }

    /// projectId is optional on the wire (a one-off chat's item has none; an older hub always sent one).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        chatId = try c.decodeIfPresent(String.self, forKey: .chatId)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId) ?? chatId ?? ""
        kind = try c.decode(Kind.self, forKey: .kind)
        title = try c.decode(String.self, forKey: .title)
        detail = try c.decodeIfPresent(String.self, forKey: .detail)
        command = try c.decodeIfPresent(String.self, forKey: .command)
        options = try c.decode([Option].self, forKey: .options)
        defaultLabel = try c.decode(String.self, forKey: .defaultLabel)
        status = try c.decode(Status.self, forKey: .status)
        answer = try c.decodeIfPresent(String.self, forKey: .answer)
        usedDefault = try c.decode(Bool.self, forKey: .usedDefault)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        answeredAt = try c.decodeIfPresent(Date.self, forKey: .answeredAt)
        image = try c.decodeIfPresent(String.self, forKey: .image)
        snoozedUntil = try c.decodeIfPresent(Date.self, forKey: .snoozedUntil)
        risky = try c.decodeIfPresent(Bool.self, forKey: .risky)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        group = try c.decodeIfPresent(String.self, forKey: .group)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(id, forKey: .id)
        try c.encode(projectId, forKey: .projectId)
        try c.encodeIfPresent(chatId, forKey: .chatId)
        try c.encode(kind, forKey: .kind)
        try c.encode(title, forKey: .title)
        try c.encodeIfPresent(detail, forKey: .detail)
        try c.encodeIfPresent(command, forKey: .command)
        try c.encode(options, forKey: .options)
        try c.encode(defaultLabel, forKey: .defaultLabel)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(answer, forKey: .answer)
        try c.encode(usedDefault, forKey: .usedDefault)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(answeredAt, forKey: .answeredAt)
        try c.encodeIfPresent(image, forKey: .image)
        try c.encodeIfPresent(snoozedUntil, forKey: .snoozedUntil)
        try c.encodeIfPresent(risky, forKey: .risky)
        try c.encodeIfPresent(taskId, forKey: .taskId)
        try c.encodeIfPresent(group, forKey: .group)
    }
}

extension HubEvent {
    /// When each event happened, by its seq (the first, should one repeat): built once for a transcript's rows.
    static func times(_ events: [HubEvent]) -> [Int: Date] {
        Dictionary(events.map { ($0.seq, $0.at) }, uniquingKeysWith: { first, _ in first })
    }
}

public struct HubEvent: Codable, Equatable, Identifiable, Sendable {
    public var seq: Int
    public var at: Date
    public var taskId: String?
    public var kind: String
    public var data: [String: JSONValue]
    public var id: Int { seq }
}

/// Just enough of JSON to read an event's data.
public enum JSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), null, other

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null } else if let b = try? c.decode(Bool.self) { self = .bool(b) } else if let n = try? c.decode(Double.self) { self = .number(n) } else if let s = try? c.decode(String.self) { self = .string(s) } else { self = .other }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case let .string(s): try c.encode(s)
        case let .number(n): try c.encode(n)
        case let .bool(b): try c.encode(b)
        case .null, .other: try c.encodeNil()
        }
    }

    public var string: String? { if case let .string(s) = self { s } else { nil } }
    public var number: Double? { if case let .number(n) = self { n } else { nil } }
}

/// One line of his conversation with the orchestrator.
public struct ChatMessage: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var at: Date
    /// "owner" (him), "orchestrator", or "step": something it did with a tool, with what came of it in `detail`.
    public var from: String
    public var text: String
    public var detail: String?
    /// Files he attached to this message (his messages only).
    public var attachments: [ChatAttachment]?

    public var isOwner: Bool { from == "owner" }
    public var isStep: Bool { from == "step" }
    /// A Next card he started: the hub's words ("Pick up "…" (its source)"), quoting an agent's. Shown quietly, as plain text.
    public var isSuggestion: Bool { from == "suggestion" }
}

/// A file he attached to a message to the orchestrator, as the hub lists it.
public struct ChatAttachment: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var type: String
    public var size: Int
}

public extension [ChatMessage] {
    /// He wrote last and the orchestrator hasn't replied yet (its steps so far aren't a reply).
    var awaitsReply: Bool { last { !$0.isStep }.map { $0.isOwner || $0.isSuggestion } ?? false }
}

/// The loop a task goes through and the harness around it, with the hub's live settings.
public struct Setup: Codable, Equatable, Sendable {
    public var loop: [LoopStep]
    public var harness: [HarnessRule]
    /// The models each kind of agent runs on (missing from an older hub).
    public var models: Models?
    /// How Automatic picks a model, one rule a line.
    public var automatic: [String]?

    public struct Models: Codable, Equatable, Sendable {
        public var worker: String?
        public var verifier: String?
        public var orchestrator: String?
    }

    public struct LoopStep: Codable, Equatable, Sendable {
        public var title: String
        public var what: String
        public var value: String?
    }

    public struct HarnessRule: Codable, Equatable, Sendable {
        public var rule: String
        /// Held by code (the sandbox, the hub, a hook), or only guidance the agent reads.
        public var enforced: Bool
        public var how: String
    }
}

/// The graph of work: his requests to the orchestrator, the tasks started for each, and each task's place in the loop.
public struct Graph: Codable, Equatable, Sendable {
    public var requests: [Request]
    /// Tasks the orchestrator started on its own (after a task ended, or for an answer he gave).
    public var unprompted: [GraphTask]
    /// Tasks he started himself from a project's page.
    public var yours: [GraphTask]

    public struct Request: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var at: Date
        public var text: String
        public var tasks: [GraphTask]
    }

    public var isEmpty: Bool { requests.allSatisfy(\.tasks.isEmpty) && unprompted.isEmpty && yours.isEmpty }
}

public struct GraphTask: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var projectId: String
    public var project: String
    public var objective: String
    public var origin: String
    public var createdAt: Date
    public var ended: Bool
    public var round: Int
    public var stages: [Stage]
    public var costUsd: Double
    /// The model chosen for it ("auto" or an id), and the one it really ran on.
    public var model: String?
    public var modelUsed: String?
    /// When the runner took it up; nil while it waits (and from a hub that doesn't say).
    public var claimedAt: Date?

    public struct Stage: Codable, Equatable, Sendable {
        public enum Key: String, Codable, Sendable { case brief, work, check, done }
        public enum Status: String, Codable, Sendable { case pending, active, waiting, done, failed, halted }
        public var key: Key
        public var status: Status
        public var note: String?
    }

    /// The last stage that has started: where the task is now, or where it ended.
    public var current: Stage? { stages.last { $0.status != .pending } }
}

public enum HubJSON {
    /// The hub writes ISO 8601 times with milliseconds.
    public static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            if let date = parse(s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "bad date \(s)"))
        }
        return d
    }()

    private static let withFraction = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let plain = Date.ISO8601FormatStyle()

    static func parse(_ s: String) -> Date? {
        (try? Date(s, strategy: withFraction)) ?? (try? Date(s, strategy: plain))
    }
}

/// All his projects: each folder in his projects folder with the Claude Code sessions run in it, read-only.
public struct Workspace: Codable, Equatable, Sendable {
    public var root: String
    public var projects: [Project]
    /// What the hub could not read, so an empty list is not mistaken for none.
    public var problems: [String]

    public struct Project: Codable, Equatable, Sendable, Identifiable {
        public var name: String
        public var path: String
        /// The hub's project at this path, when there is one.
        public var hecateId: String?
        public var sessionCount: Int
        public var lastActivity: Date?
        public var recent: [Session]
        public var id: String { path }
    }

    public struct Session: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var title: String
        public var lastActivity: Date
        public var branch: String?
    }
}

/// The models the hub's runner reported from Claude Code, and the orchestrator's choice.
public struct ModelsInfo: Codable, Equatable, Sendable {
    public var models: [ModelOption]
    /// "auto" or a model id.
    public var orchestrator: String
    /// The model the orchestrator's last turn really ran on.
    public var orchestratorUsed: String?
    /// Its latest wake-up's pick: the model, why, and which engine decided it.
    public var orchestratorPicked: Picked?

    public struct Picked: Codable, Equatable, Sendable {
        public var model: String?
        public var why: String?
        public var engine: String?
    }
}

public struct ModelOption: Codable, Equatable, Sendable, Identifiable {
    public var value: String
    public var displayName: String
    public var description: String
    public var resolvedModel: String?
    public var id: String { value }
}

/// How often a schedule starts its task (the hub's `repeat`).
public enum ScheduleRepeat: String, Codable, Sendable, CaseIterable {
    case once, daily, weekdays, weekly, hours
}

/// A task the hub starts on a timetable. Times of day (`at`) are the hub Mac's local time; the other times are instants.
public struct Schedule: Decodable, Equatable, Identifiable, Sendable {
    /// How the schedule's last task ended, or that it is still going.
    public struct LastRun: Decodable, Equatable, Sendable {
        public var taskId: String
        /// queued, running, done, failed, blocked or stopped.
        public var state: String
        public var finishedAt: Date?
    }

    public var id: String
    public var projectId: String
    public var projectName: String
    public var brief: String
    /// The brief was made from a fixed-form spec, which a plain-text save would drop.
    public var hasSpec: Bool
    public var model: String
    public var repeatKind: ScheduleRepeat
    /// HH:MM (daily, weekdays, weekly).
    public var at: String?
    /// 0 (Sunday) to 6 (weekly).
    public var weekday: Int?
    /// 1 to 168 (hours).
    public var everyHours: Int?
    public var onceAt: Date?
    public var enabled: Bool
    public var nextRunAt: Date?
    public var lastRunAt: Date?
    public var lastTaskId: String?
    /// Why the last time it came round did not start a task ("skipped: …").
    public var lastNote: String?
    public var lastRun: LastRun?
    public var createdAt: Date
    public var updatedAt: Date

    enum CodingKeys: String, CodingKey {
        case id, projectId, projectName, brief, spec, model, at, weekday, everyHours, onceAt, enabled, nextRunAt, lastRunAt
        case lastTaskId, lastNote, lastRun, createdAt, updatedAt
        case repeatKind = "repeat"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        projectId = try c.decode(String.self, forKey: .projectId)
        projectName = try c.decode(String.self, forKey: .projectName)
        brief = try c.decode(String.self, forKey: .brief)
        hasSpec = try !c.decodeNil(forKey: .spec)
        model = try c.decode(String.self, forKey: .model)
        repeatKind = try c.decode(ScheduleRepeat.self, forKey: .repeatKind)
        at = try c.decodeIfPresent(String.self, forKey: .at)
        weekday = try c.decodeIfPresent(Int.self, forKey: .weekday)
        everyHours = try c.decodeIfPresent(Int.self, forKey: .everyHours)
        onceAt = try c.decodeIfPresent(Date.self, forKey: .onceAt)
        enabled = try c.decode(Bool.self, forKey: .enabled)
        nextRunAt = try c.decodeIfPresent(Date.self, forKey: .nextRunAt)
        lastRunAt = try c.decodeIfPresent(Date.self, forKey: .lastRunAt)
        lastTaskId = try c.decodeIfPresent(String.self, forKey: .lastTaskId)
        lastNote = try c.decodeIfPresent(String.self, forKey: .lastNote)
        lastRun = try c.decodeIfPresent(LastRun.self, forKey: .lastRun)
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        updatedAt = try c.decode(Date.self, forKey: .updatedAt)
    }
}

// MARK: Ideas (the standing roles' board)

/// A standing role: the lead engineer or the product manager.
public enum RoleKind: String, Sendable, CaseIterable {
    case engineer, pm

    /// "Engineer" and "Product" as the cards say them.
    var short: String { self == .pm ? "Product" : "Engineer" }
    /// "the engineer" and "the product manager", in a sentence.
    var spoken: String { self == .pm ? "the product manager" : "the engineer" }
}

/// One piece of an idea's evidence, as the hub checked it (code: a file and line; history: an event; web: an address).
/// A kind this build does not know decodes as `other` and is left out of the card.
public enum IdeaEvidence: Decodable, Equatable, Sendable {
    case code(file: String, line: Int)
    case history(seq: Int, eventKind: String)
    case web(url: String)
    case other

    enum Keys: String, CodingKey { case kind, file, line, seq, eventKind, url }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "code": self = try .code(file: c.decode(String.self, forKey: .file), line: c.decode(Int.self, forKey: .line))
        case "history": self = try .history(seq: c.decode(Int.self, forKey: .seq), eventKind: c.decode(String.self, forKey: .eventKind))
        case "web": self = try .web(url: c.decode(String.self, forKey: .url))
        default: self = .other
        }
    }
}

/// An idea a role filed (GET /v1/ideas). Every word of it is an agent's, shown as plain text.
public struct Idea: Decodable, Equatable, Identifiable, Sendable {
    public var id: String
    /// "engineer" or "pm".
    public var role: String
    public var projectId: String
    public var project: String?
    public var title: String
    public var why: String
    public var evidence: [IdeaEvidence]
    /// "S", "M" or "L".
    public var size: String
    /// "new" (waiting for him), "approved", "dismissed" or "expired".
    public var state: String
    /// For an approved idea, where the work on it stands (from the hub's tasks): "none", "in_work" or "done".
    public var work: String
    public var createdAt: Date
    public var decidedAt: Date?

    enum CodingKeys: String, CodingKey { case id, role, projectId, project, title, why, evidence, size, state, work, createdAt, decidedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(String.self, forKey: .role)
        projectId = try c.decode(String.self, forKey: .projectId)
        project = try c.decodeIfPresent(String.self, forKey: .project)
        title = try c.decode(String.self, forKey: .title)
        why = try c.decode(String.self, forKey: .why)
        evidence = try c.decode([IdeaEvidence].self, forKey: .evidence)
        size = try c.decode(String.self, forKey: .size)
        state = try c.decode(String.self, forKey: .state)
        // A hub that doesn't say yet: nothing is known to be started.
        work = try c.decodeIfPresent(String.self, forKey: .work) ?? "none"
        createdAt = try c.decode(Date.self, forKey: .createdAt)
        decidedAt = try c.decodeIfPresent(Date.self, forKey: .decidedAt)
    }

    public init(id: String, role: String, projectId: String, project: String?, title: String, why: String, evidence: [IdeaEvidence],
                size: String, state: String, createdAt: Date, decidedAt: Date? = nil, work: String = "none") {
        self.work = work
        self.id = id
        self.role = role
        self.projectId = projectId
        self.project = project
        self.title = title
        self.why = why
        self.evidence = evidence
        self.size = size
        self.state = state
        self.createdAt = createdAt
        self.decidedAt = decidedAt
    }

    /// The Next card an approved idea becomes (src/hub/nownext.ts: key `idea:<id>`).
    public var nextKey: String { "idea:\(id)" }
}

/// What GET /v1/ideas says: the ideas, and whether the roles are paused because he has not opened the page in a while.
public struct IdeasFeed: Decodable, Equatable, Sendable {
    public var ideas: [Idea]
    public var paused: Bool

    public init(ideas: [Idea], paused: Bool) {
        self.ideas = ideas
        self.paused = paused
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // One idea of a shape this build cannot read never hides the rest.
        ideas = try c.decode([Lossy<Idea>].self, forKey: .ideas).compactMap(\.value)
        paused = try c.decodeIfPresent(Bool.self, forKey: .paused) ?? false
    }

    enum CodingKeys: String, CodingKey { case ideas, paused }

    private struct Lossy<T: Decodable>: Decodable {
        let value: T?
        init(from decoder: Decoder) throws { value = try? T(from: decoder) }
    }
}
