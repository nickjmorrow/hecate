import Foundation

/// One change to the owner's agent setup (rules, memory, skills and the like) as he reviews it. Card text lives in
/// memory only: nothing here is written to disk or to a log.
public struct HarnessChange: Identifiable, Hashable, Sendable {
    public enum Section: String, CaseIterable, Identifiable, Sendable {
        case rules, memory, skills, manuals, code, guards

        public var id: String { rawValue }

        public var title: String {
            switch self {
            case .rules: "Rules"
            case .memory: "Memory"
            case .skills: "Skills"
            case .manuals: "Manuals"
            case .code: "Code"
            case .guards: "Safety guards"
            }
        }

        /// The word for one thing in this section, as in "Rule changed".
        public var noun: String {
            switch self {
            case .rules: "Rule"
            case .memory: "Memory"
            case .skills: "Skill section"
            case .manuals: "Manual section"
            case .code: "Code file"
            case .guards: "Guard"
            }
        }
    }

    /// How much review a change gets, decided by the review hub from the change's path, never by a model.
    public enum Lane: String, Sendable { case full, light, log }

    public enum Tone: Sendable { case added, changed, removed, guarded }

    /// Where the change came from, which decides what "Why" shows.
    public enum Origin: Hashable, Sendable {
        case you(quote: String)
        case job(reason: String)
        case chat(note: String)

        public var label: String {
            switch self {
            case .you: "You asked for this."
            case .job: "A scheduled job suggested it."
            case .chat: "An agent saved it during a conversation."
            }
        }
    }

    public let id: String
    public let section: Section
    public let kind: String
    public let tone: Tone
    public let location: String
    public let title: String
    /// Old and new wording. A change with neither is described by `summary` instead.
    public let before: String?
    public let after: String?
    public let summary: String?
    public let origin: Origin
    /// The chat behind it also read a web page or an email.
    public let readOutsideText: Bool
    /// Changes that belong together share a group.
    public let group: String?
    public let lane: Lane
    /// What the review hub calls the thing being changed (a rule's id, a section, a file); a decision signs it.
    public let item: String
    /// The hash a decision signs: it names this exact change.
    public let changeHash: String

    public init(id: String, section: Section, kind: String, tone: Tone, location: String, title: String,
                before: String? = nil, after: String? = nil, summary: String? = nil, origin: Origin,
                readOutsideText: Bool = false, group: String? = nil, lane: Lane = .full, item: String = "",
                changeHash: String = "") {
        self.id = id
        self.section = section
        self.kind = kind
        self.tone = tone
        self.location = location
        self.title = title
        self.before = before
        self.after = after
        self.summary = summary
        self.origin = origin
        self.readOutsideText = readOutsideText
        self.group = group
        self.lane = lane
        self.item = item
        self.changeHash = changeHash
    }

    public var needsCloseLook: Bool { readOutsideText || section == .guards }
    public var hasBeforeAndAfter: Bool { before != nil && after != nil }
    public var isRemoval: Bool { before != nil && after == nil && summary == nil }
}

public enum HarnessDecision: Hashable, Sendable {
    case keep
    case drop(reason: String)
    case reword(note: String)

    public var label: String {
        switch self {
        case .keep: "Kept"
        case .drop: "Dropped"
        case .reword: "Rewording"
        }
    }

    public var note: String? {
        switch self {
        case .keep: nil
        case let .drop(text), let .reword(text): text.isEmpty ? nil : text
        }
    }

    /// The word for this decision in a signed statement.
    public var word: String {
        switch self {
        case .keep: "keep"
        case .drop: "drop"
        case .reword: "reword"
        }
    }
}
