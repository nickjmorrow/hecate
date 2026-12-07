import Foundation

/// A project's conversation as in B1 Mac (design/juice/b1-mac-talk.html), built from its events: what he said on
/// the right, the agent's words, its tool calls with their results, what it asked him, and the check's verdict.
/// The verifier's own chatter is left out; only its verdict shows.
public enum TranscriptItem: Equatable, Identifiable, Sendable {
    case owner(id: Int, text: String)
    case agent(id: Int, text: String)
    case tool(id: Int, title: String, result: String?, failed: Bool)
    /// A question or approval: open (answer it here) or answered.
    case asked(id: Int, itemId: String, approval: Bool, title: String, answer: String?)
    case verdict(id: Int, passed: Bool, text: String, at: Date)
    /// The task's end or a turn in it: done, failed, stopped, sent back, capped.
    case note(id: Int, title: String, detail: String?, kind: String)

    public var id: Int {
        switch self {
        case let .owner(id, _), let .agent(id, _), let .tool(id, _, _, _), let .asked(id, _, _, _, _), let .verdict(id, _, _, _), let .note(id, _, _, _): id
        }
    }
}

public enum Transcript {
    public static func items(_ events: [HubEvent]) -> [TranscriptItem] {
        var out: [TranscriptItem] = []
        var asked: [String: Int] = [:] // inbox item id -> its index in `out`
        for e in events {
            let d = e.data
            let verifier = d["role"]?.string == "verifier"
            switch e.kind {
            case "task_queued":
                // A task made of messages he typed after the last one ended: those already show, once.
                if d["fromMessages"] != .bool(true), let brief = d["brief"]?.string { out.append(.owner(id: e.seq, text: brief)) }
            case "user_message":
                if let text = d["text"]?.string { out.append(.owner(id: e.seq, text: text)) }
            case "assistant_text" where !verifier:
                if let text = d["text"]?.string { out.append(.agent(id: e.seq, text: text)) }
            case "tool_use" where !verifier:
                out.append(.tool(id: e.seq, title: d["summary"]?.string ?? d["name"]?.string ?? "Tool", result: nil, failed: false))
            case "tool_result" where !verifier:
                // The result belongs to the newest call still without one.
                if let i = out.lastIndex(where: { if case .tool(_, _, nil, _) = $0 { true } else { false } }),
                   case let .tool(id, title, _, _) = out[i] {
                    let text = d["text"]?.string.flatMap { $0.split(separator: "\n").first.map(String.init) } ?? ""
                    out[i] = .tool(id: id, title: title, result: text, failed: d["isError"] == .bool(true))
                }
            case "inbox_opened":
                guard let itemId = d["itemId"]?.string else { continue }
                asked[itemId] = out.count
                out.append(.asked(id: e.seq, itemId: itemId, approval: d["kind"]?.string == "approval", title: d["title"]?.string ?? "", answer: nil))
            case "inbox_answered":
                if let itemId = d["itemId"]?.string, let i = asked[itemId], case let .asked(id, _, approval, title, _) = out[i] {
                    out[i] = .asked(id: id, itemId: itemId, approval: approval, title: title, answer: d["answer"]?.string ?? "")
                }
            case "verdict":
                out.append(.verdict(id: e.seq, passed: d["result"]?.string == "pass", text: d["text"]?.string ?? "", at: e.at))
            case "task_failed", "task_stopped", "task_sent_back", "budget_blocked", "tool_denied", "message_unsent", "check_files_changed", "task_interrupted", "agent_nudged", "ship_started", "ship_done", "ship_failed", "ship_refused":
                let line = EventText.line(e)
                out.append(.note(id: e.seq, title: line.title, detail: line.detail, kind: e.kind))
            default:
                continue
            }
        }
        return out
    }

    /// What he typed that the agent never read because the task stopped first, if he has typed nothing since: the
    /// app puts it back in the message box. A stop can hand back more than once; all of it comes back, oldest first.
    public static func unsent(_ events: [HubEvent]) -> (seqs: [Int], text: String)? {
        var found: [HubEvent] = []
        for e in events.reversed() {
            if e.kind == "task_queued" || e.kind == "user_message" { break }
            if e.kind == "message_unsent" { found.insert(e, at: 0) }
        }
        let texts = found.compactMap { $0.data["text"]?.string }
        return texts.isEmpty ? nil : (found.map(\.seq), texts.joined(separator: "\n\n"))
    }

    /// An agent's words with their inline Markdown (`code`, **bold**, links) as styled text; plain if it does not parse.
    public static func styled(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

/// What an open conversation keeps between refreshes: its latest events, the transcript built from them and each
/// agent row's styled text. A refresh that brings nothing new changes nothing, so the view does no work.
public struct ConversationFeed: Equatable, Sendable {
    public enum Plan: Equatable, Sendable {
        /// Read the latest events again (a different project, nothing yet, or the hub's seq went backwards).
        case full
        /// Read only what came after this seq.
        case after(Int)
    }

    public static let cap = 300

    public private(set) var project: String?
    public private(set) var events: [HubEvent] = []
    public private(set) var items: [TranscriptItem] = []
    public private(set) var styled: [Int: AttributedString] = [:]
    /// The board's seq when the events were last read: a smaller one later means the hub started over.
    private var hubSeq = 0

    public init() {}

    public func plan(project: String, boardSeq: Int) -> Plan {
        guard self.project == project, let last = events.last?.seq, boardSeq >= hubSeq else { return .full }
        return .after(last)
    }

    /// Replaces everything with a fresh read of the latest events.
    public mutating func load(project: String, boardSeq: Int, events fresh: [HubEvent]) {
        self.project = project
        hubSeq = boardSeq
        events = Array(fresh.suffix(Self.cap))
        rebuild()
    }

    /// Adds events newer than the last one held; returns whether anything changed.
    @discardableResult
    public mutating func append(boardSeq: Int, events new: [HubEvent]) -> Bool {
        hubSeq = boardSeq
        let last = events.last?.seq ?? 0
        let fresh = new.filter { $0.seq > last }
        guard !fresh.isEmpty else { return false }
        events = Array((events + fresh).suffix(Self.cap))
        rebuild()
        return true
    }

    private mutating func rebuild() {
        items = Transcript.items(events)
        var next: [Int: AttributedString] = [:]
        for case let .agent(id, text) in items { next[id] = styled[id] ?? Transcript.styled(text) }
        styled = next
    }

    public func event(_ seq: Int) -> HubEvent? { events.first { $0.seq == seq } }

    /// Reads from the hub what the plan calls for, with the plan it ended up following; nil if the read failed
    /// (nothing changes then). A gap of a window or more (the hub pages `after` reads) is read as the latest instead,
    /// so the newest events always show.
    public static func fetch(_ plan: Plan, client: HubClient, project: String) async -> (Plan, [HubEvent])? {
        if case let .after(seq) = plan {
            guard let new = try? await client.events(project: project, after: seq) else { return nil }
            if new.count < cap { return (plan, new) }
        }
        guard let all = try? await client.latestEvents(project: project, count: cap) else { return nil }
        return (.full, all)
    }

    /// Applies what `fetch` returned for `plan`; true if the events changed.
    public mutating func apply(_ plan: Plan, project: String, boardSeq: Int, events fetched: [HubEvent]) -> Bool {
        switch plan {
        case .full:
            load(project: project, boardSeq: boardSeq, events: fetched)
            return true
        case .after:
            // A late read for a project this feed has since left is dropped.
            guard self.project == project else { return false }
            return append(boardSeq: boardSeq, events: fetched)
        }
    }
}

extension HubClient {
    /// A project's events after a seq, oldest first: what a conversation has not read yet.
    func events(project: String, after seq: Int) async throws -> [HubEvent] {
        var r = request("GET", "/v1/projects/\(project)/events")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "after", value: String(seq))])
        return try await send(r, as: [HubEvent].self)
    }
}
