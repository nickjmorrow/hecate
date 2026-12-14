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
    /// What the runner's hook says (src/runner/session.ts, PARKED) when it has put a call to the owner as a question or an
    /// approval: the call ends there and resumes with his answer.
    static let parkedMarker = "Hecate has put this to the owner"

    /// The tool a parked call's reply names, from "PreToolUse:<Name> hook error: …".
    static func parkedTool(_ text: String) -> String? {
        guard let start = text.range(of: "PreToolUse:"), let end = text.range(of: " hook", range: start.upperBound..<text.endIndex) else { return nil }
        let name = String(text[start.upperBound..<end.lowerBound])
        return name.isEmpty ? nil : name
    }

    /// The open inbox items the conversation does not already show as a card among `shown`: a question the transcript
    /// carries as its own row is not listed again below it.
    static func unlisted(_ inbox: [InboxItem], shown: [TranscriptItem]) -> [InboxItem] {
        let ids = Set(shown.compactMap { item -> String? in if case let .asked(_, itemId, _, _, nil) = item { itemId } else { nil } })
        return inbox.filter { !ids.contains($0.id) }
    }

    public static func items(_ events: [HubEvent]) -> [TranscriptItem] {
        var out: [TranscriptItem] = []
        var asked: [String: Int] = [:] // inbox item id -> its index in `out`
        // Calls still without a result, oldest first (a message's results come back in the order of its calls).
        var pending: [(index: Int, name: String)] = []
        var hidden: Set<Int> = [] // rows of calls the runner parked to the owner: the question or approval card says it
        var parkedNames: Set<String> = []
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
            case "tool_denied" where d["name"]?.string.map(parkedNames.contains) == true:
                // The refusal that went with a call parked to the owner: putting it to him is not a refusal.
                continue
            case "tool_use" where !verifier:
                pending.append((out.count, d["name"]?.string ?? ""))
                out.append(.tool(id: e.seq, title: d["summary"]?.string ?? d["name"]?.string ?? "Tool", result: nil, failed: false))
            case "tool_result" where !verifier:
                // The result belongs to the oldest call still without one.
                guard !pending.isEmpty else { continue }
                let text = d["text"]?.string ?? ""
                // A parked call's reply names its tool ("PreToolUse:<Name> hook error: …"): pair it with that call, so an
                // earlier call left without a result doesn't take it.
                let named = text.contains(parkedMarker) ? parkedTool(text).flatMap { name in pending.firstIndex { $0.name == name } } : nil
                let call = pending.remove(at: named ?? 0)
                if text.contains(parkedMarker) {
                    // The hook's reply to a call put to the owner (a question or an approval) is not an error to show.
                    hidden.insert(call.index)
                    parkedNames.insert(call.name)
                } else if case let .tool(id, title, _, _) = out[call.index] {
                    let text = d["text"]?.string.flatMap { $0.split(separator: "\n").first.map(String.init) } ?? ""
                    out[call.index] = .tool(id: id, title: title, result: text, failed: d["isError"] == .bool(true))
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
            case "task_failed", "task_stopped", "task_capped", "agent_problem", "task_sent_back", "budget_blocked", "tool_denied", "message_unsent", "check_files_changed", "task_interrupted", "agent_nudged", "ship_started", "ship_done", "ship_failed", "ship_refused":
                let line = EventText.line(e)
                out.append(.note(id: e.seq, title: line.title, detail: line.detail, kind: e.kind))
            case "landed":
                // A chat's work came into his folder: a row of its own, naming the files that landed on his setting, with
                // a way to the landing's detail (every file, and Undo): `landingId(_:)` is what the row opens.
                let line = EventText.line(e)
                let tap = landingId(e) == nil ? nil : "Use the link below to see every file, and Undo."
                out.append(.note(id: e.seq, title: line.title, detail: [line.detail, tap].compactMap { $0 }.joined(separator: "\n"), kind: e.kind))
            default:
                continue
            }
        }
        return hidden.isEmpty ? out : out.enumerated().filter { !hidden.contains($0.offset) }.map(\.element)
    }

    /// The landing a `landed` event is about, for the row's tap.
    public static func landingId(_ e: HubEvent) -> String? {
        e.kind == "landed" ? e.data["landingId"]?.string : nil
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
    /// The hub's id when the events were last read: a different one means the hub started over, and its seq may by
    /// now be above the one held, so nothing held can be trusted.
    private var hubEpoch: String?

    public init() {}

    public func plan(project: String, boardSeq: Int, epoch: String? = nil) -> Plan {
        guard self.project == project, let last = events.last?.seq, boardSeq >= hubSeq, epoch == hubEpoch else { return .full }
        return .after(last)
    }

    /// Replaces everything with a fresh read of the latest events.
    public mutating func load(project: String, boardSeq: Int, epoch: String? = nil, events fresh: [HubEvent]) {
        self.project = project
        hubSeq = boardSeq
        hubEpoch = epoch
        events = Array(fresh.suffix(Self.cap))
        rebuild()
    }

    /// Adds events newer than the last one held; returns whether anything changed.
    @discardableResult
    public mutating func append(boardSeq: Int, epoch: String? = nil, events new: [HubEvent]) -> Bool {
        hubSeq = boardSeq
        hubEpoch = epoch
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
        await retrying { await fetchOnce(plan, client: client, project: project) }
    }

    /// One try of a read: done, worth trying again, or not worth it.
    enum Attempt<T: Sendable>: Sendable {
        case done(T)
        case retry
        case giveUp
    }

    /// A network error or a 5xx may pass; a refusal (401, 403, 404, any other 4xx) or an unreadable answer will not.
    static func shouldRetry(_ error: Error) -> Bool {
        if error is URLError { return true }
        if case let HubClient.Failure.http(code, _) = error { return code >= 500 }
        return false
    }

    /// How long to wait before the next try after `failures` failed ones: 1 s, 2 s, 4 s ... never more than 30 s.
    static func backoff(after failures: Int) -> Duration { .seconds(min(30, 1 << min(failures, 5))) }

    /// Tries until `attempt` is done, waiting with backoff between tries; nil if it says give up, or the task is
    /// cancelled (the view left, or the board changed and a new read began).
    static func retrying<T: Sendable>(sleep: (Duration) async -> Void = { try? await Task.sleep(for: $0) },
                                      _ attempt: () async -> Attempt<T>) async -> T? {
        var failures = 0
        while !Task.isCancelled {
            switch await attempt() {
            case let .done(value): return value
            case .giveUp: return nil
            case .retry:
                await sleep(backoff(after: failures))
                failures += 1
            }
        }
        return nil
    }

    static func fetchOnce(_ plan: Plan, client: HubClient, project: String) async -> Attempt<(Plan, [HubEvent])> {
        do {
            if case let .after(seq) = plan {
                let new = try await client.events(project: project, after: seq)
                if new.count < cap { return .done((plan, new)) }
            }
            return .done((.full, try await client.latestEvents(project: project, count: cap)))
        } catch {
            return shouldRetry(error) ? .retry : .giveUp
        }
    }

    /// Applies what `fetch` returned for `plan`; true if the events changed.
    public mutating func apply(_ plan: Plan, project: String, boardSeq: Int, epoch: String? = nil, events fetched: [HubEvent]) -> Bool {
        switch plan {
        case .full:
            load(project: project, boardSeq: boardSeq, epoch: epoch, events: fetched)
            return true
        case .after:
            // A late read for a project this feed has since left is dropped.
            guard self.project == project else { return false }
            return append(boardSeq: boardSeq, epoch: epoch, events: fetched)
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
