import Foundation
import Observation

// A task's result page and its ship: what the hub says (GET /v1/tasks/:id/result, /ships, POST /ship, and a project's
// ship recipe), the unified diff cut into files, hunks and numbered lines, and the model the two screens share
// (ResultA.swift, ShipA.swift).

/// A task's result: the verdict, what ran, what changed.
public struct TaskResult: Decodable, Equatable, Sendable {
    public struct Info: Decodable, Equatable, Sendable {
        public var id: String
        public var projectId: String
        public var projectName: String
        public var brief: String
        /// running, waiting, passed, failed, stopped, paused, queued, stuck or idle.
        public var state: String
        public var finishedAt: Date?
        public var commit: String?
        public var branch: String?
        public var merged: Bool?

        public var passed: Bool { state == "passed" }
        /// The commit as people write it: the first seven characters.
        public var shortCommit: String? { commit.map { String($0.prefix(7)) } }
    }

    public struct Verdict: Decodable, Equatable, Sendable {
        public var pass: Bool
        public var reasons: [String]
        public var checked: [String]

        /// The reasons as one paragraph. Each is a sentence, but the verifier often leaves off the full stop, so one that
        /// lacks a closing mark gets it before the next follows, except after ":", ",", ";" or a backtick, which lead on.
        /// A reason of several lines gets its stop at the end of the last line. The hub's `joinReasons` (src/shared/sentences.ts)
        /// does the same for the text it stores; both are tested with the same cases.
        public var summary: String {
            let parts = reasons.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            return parts.enumerated().map { i, r in
                i < parts.count - 1 && !Self.endsSentence(r) ? r + "." : r
            }.joined(separator: " ")
        }

        /// True when the text ends with ".", "!", "?", "\u{2026}", ":", ";", "," or a backtick, optionally followed by closing
        /// brackets or quotes (the TS side's /[.!?…:;,`][)"'”’\]]*$/).
        private static func endsSentence(_ text: String) -> Bool {
            let closers: Set<Character> = [")", "\"", "'", "\u{201D}", "\u{2019}", "]"]
            let enders: Set<Character> = [".", "!", "?", "\u{2026}", ":", ";", ",", "`"]
            guard let last = text.reversed().first(where: { !closers.contains($0) }) else { return false }
            return enders.contains(last)
        }
    }

    public struct Check: Decodable, Equatable, Sendable, Identifiable {
        public var name: String
        public var command: String
        public var passed: Bool
        public var tail: String
        /// How long it ran, in milliseconds; absent from results made before the runner timed checks.
        public var ms: Int?
        public var id: String { name + "\u{0}" + command }
        /// As the design names them: the project check by its command, the acceptance check as "Acceptance: …".
        public var label: String { name == "acceptance" ? "Acceptance: \(command)" : command.isEmpty ? name : command }
        /// Shown in monospace when the label is the bare command.
        public var isCommand: Bool { name != "acceptance" && !command.isEmpty }
    }

    public struct File: Decodable, Equatable, Sendable, Identifiable {
        public var path: String
        public var added: Int?
        public var removed: Int?
        public var outsideOwned: Bool
        /// Absent in older answers: no.
        var hadOwnerEdits: Bool?
        public var id: String { path }
        public var hadEdits: Bool { hadOwnerEdits ?? false }

        public init(path: String, added: Int?, removed: Int?, outsideOwned: Bool, hadOwnerEdits: Bool? = nil) {
            self.path = path
            self.added = added
            self.removed = removed
            self.outsideOwned = outsideOwned
            self.hadOwnerEdits = hadOwnerEdits
        }
    }

    public struct Diff: Decodable, Equatable, Sendable {
        public var base: String
        public var text: String
        public var truncated: Bool
    }

    public var task: Info
    public var verdict: Verdict?
    public var checks: [Check]
    public var files: [File]
    public var diff: Diff?
    /// The screenshots the task's proof command made; may be empty.
    public var screenshots: [Screenshot]
    /// Why there are none, or what went wrong making them, when the hub says.
    public var screenshotNote: String?
    /// What he already sent back on this task.
    public var comments: [SentComment]
    /// The new task his latest send back started; nil when he has not sent it back, or did before the hub kept the link.
    public var sentBackTo: String?

    /// A picture the hub holds, with the name it was given.
    public struct Screenshot: Decodable, Equatable, Sendable, Identifiable {
        public var picture: String
        public var name: String
        public var id: String { picture }

        public init(picture: String, name: String) {
            self.picture = picture
            self.name = name
        }

        /// Older hubs sent bare picture ids.
        public init(from decoder: Decoder) throws {
            if let id = try? decoder.singleValueContainer().decode(String.self) {
                self.init(picture: id, name: "")
                return
            }
            let c = try decoder.container(keyedBy: Keys.self)
            self.init(picture: try c.decode(String.self, forKey: .picture), name: try c.decodeIfPresent(String.self, forKey: .name) ?? "")
        }

        private enum Keys: String, CodingKey { case picture, name }
    }

    enum CodingKeys: String, CodingKey { case task, verdict, checks, files, diff, screenshots, screenshotNote, comments, sentBackTo }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        task = try c.decode(Info.self, forKey: .task)
        verdict = try c.decodeIfPresent(Verdict.self, forKey: .verdict)
        checks = try c.decodeIfPresent([Check].self, forKey: .checks) ?? []
        files = try c.decodeIfPresent([File].self, forKey: .files) ?? []
        diff = try c.decodeIfPresent(Diff.self, forKey: .diff)
        screenshots = try c.decodeIfPresent([Screenshot].self, forKey: .screenshots) ?? []
        screenshotNote = try c.decodeIfPresent(String.self, forKey: .screenshotNote)
        comments = try c.decodeIfPresent([SentComment].self, forKey: .comments) ?? []
        sentBackTo = try c.decodeIfPresent(String.self, forKey: .sentBackTo)
    }

    /// The totals over the files that have counts.
    public var totals: (added: Int, removed: Int) {
        (files.compactMap(\.added).reduce(0, +), files.compactMap(\.removed).reduce(0, +))
    }
}

/// One try at shipping a task: the recipe's steps run in order, or the privacy check refused the push.
public struct Ship: Decodable, Equatable, Sendable, Identifiable {
    public struct Step: Decodable, Equatable, Sendable {
        public var run: String
        public var exit: Int?
        public var tail: String
        public var ms: Int

        /// Exited 0; nil while it hasn't run (or never did).
        public var passed: Bool? { exit.map { $0 == 0 } }
    }

    public var id: String
    public var taskId: String
    public var projectId: String
    /// button (he pressed Ship) or auto (the project ships on its own).
    public var trigger: String
    /// queued, running, passed, failed or refused.
    public var state: String
    public var plan: [String]
    public var steps: [Step]
    public var note: String?
    public var createdAt: Date
    public var startedAt: Date?
    public var finishedAt: Date?

    public var isActive: Bool { state == "queued" || state == "running" }

    /// "2m 10s" from start to finish; nil until both are known.
    public var took: String? {
        guard let a = startedAt, let b = finishedAt else { return nil }
        return ShipText.duration(ms: Int(b.timeIntervalSince(a) * 1000))
    }
}

/// A project's ship recipe: the commands, the switch, the privacy check.
public struct ShipRecipe: Decodable, Equatable, Sendable {
    public var steps: [String]
    public var autoShip: Bool
    public var privacyCheck: String?
    /// Variables a step gets from the runner's environment (nil from an older hub).
    public var passEnv: [String]?
    /// Emails (or @domains) the privacy scan lets through (nil from an older hub).
    public var allowEmails: [String]?
    public var updatedAt: Date?
    public var ships: [Ship]
}

/// A file the task changed that can change what its ship runs (the hub's shipWarning): shown before Ship runs.
public struct ShipWarningFile: Decodable, Equatable, Sendable {
    public var file: String
    public var why: String
    /// For a file that landed on his setting without his OK: the landing that brought it and the file's blob there. Ship
    /// sends back exactly what it showed, so a landing that arrived since is never taken as seen.
    public var autoLanded: AutoLandedRef?

    public struct AutoLandedRef: Decodable, Equatable, Sendable {
        public var landing: String
        public var digest: String
    }
}

extension ShipWarningFile {
    /// What the hub gets back for the auto-landed entries shown: (path, landing id, digest), exactly as listed.
    static func seen(_ files: [ShipWarningFile]) -> [[String: String]] {
        files.compactMap { f in f.autoLanded.map { ["file": f.file, "landing": $0.landing, "digest": $0.digest] } }
    }
}

/// The words the ship screens use, apart from the views so tests can reach them.
public enum ShipText {
    /// "4.1s", "28.4s", "1m 31s", "2m 10s", "120ms".
    public static func duration(ms: Int) -> String {
        let ms = max(0, ms)
        if ms < 1000 { return "\(ms)ms" }
        if ms < 60000 { return String(format: "%.1fs", Double(ms) / 1000) }
        let s = Int((Double(ms) / 1000).rounded())
        return "\(s / 60)m \(s % 60)s"
    }

    /// The line over a ship's steps: "Shipped by you · 4 steps · passed in 2m 10s".
    public static func summary(_ s: Ship) -> String {
        let n = s.steps.isEmpty ? s.plan.count : s.steps.count
        let steps = "\(n) \(n == 1 ? "step" : "steps")"
        let took = s.took
        switch s.state {
        case "queued": return "Waiting to ship · \(steps)"
        case "running":
            let done = s.steps.filter { $0.exit != nil }.count
            return "Shipping · \(done) of \(max(n, done)) \(n == 1 ? "step" : "steps") done"
        case "passed": return ["Shipped \(s.trigger == "auto" ? "on its own" : "by you")", steps, took.map { "passed in \($0)" } ?? "passed"].joined(separator: " · ")
        case "refused": return "Refused · \(steps)"
        default: return ["Ship failed", steps, took.map { "in \($0)" }].compactMap(\.self).joined(separator: " · ")
        }
    }

    /// Why the Ship button is off, or nil when it can be pressed.
    public static func blocked(state: String, active: Bool) -> String? {
        if active { return "A ship is already running for this task." }
        if state != "passed" { return "Only a task that passed can be shipped." }
        return nil
    }
}

// MARK: Diff

/// One line of a diff: what kind, its numbers on the old and new side, and its text with the leading + - or space.
public struct DiffLine: Equatable, Sendable {
    public enum Kind: Sendable { case context, add, del }
    public var kind: Kind
    public var old: Int?
    public var new: Int?
    public var text: String
}

public struct DiffHunk: Equatable, Sendable {
    /// "@@ -12,11 +12,17 @@ export type ThemeMode", as git wrote it.
    public var header: String
    public var lines: [DiffLine]
}

public struct DiffFile: Equatable, Sendable, Identifiable {
    public var path: String
    public var hunks: [DiffHunk]
    public var id: String { path }
    public var added: Int { hunks.reduce(0) { $0 + $1.lines.filter { $0.kind == .add }.count } }
    public var removed: Int { hunks.reduce(0) { $0 + $1.lines.filter { $0.kind == .del }.count } }
}

public enum DiffParser {
    /// A unified diff (git's) as files with hunks and numbered lines. Lines outside a hunk (index, mode and rename
    /// lines, binary notes, "\ No newline at end of file") are skipped. A cut-off last hunk is kept as far as it goes.
    public static func parse(_ text: String) -> [DiffFile] {
        var files: [DiffFile] = []
        var current: DiffFile?
        var hunk: DiffHunk?
        var old = 0, new = 0
        func closeHunk() {
            if let h = hunk { current?.hunks.append(h) }
            hunk = nil
        }
        func closeFile() {
            closeHunk()
            if let f = current { files.append(f) }
            current = nil
        }
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(raw)
            if line.hasPrefix("diff --git ") {
                closeFile()
                current = DiffFile(path: pathFromGitLine(line) ?? "", hunks: [])
            } else if hunk == nil, line.hasPrefix("--- ") {
                // A diff without "diff --git" lines starts each file with ---/+++.
                if current == nil || !(current?.hunks.isEmpty ?? true) { closeFile(); current = DiffFile(path: "", hunks: []) }
                if let p = strip(line.dropFirst(4), "a/"), current?.path.isEmpty ?? true { current?.path = p }
            } else if hunk == nil, line.hasPrefix("+++ ") {
                if current == nil { current = DiffFile(path: "", hunks: []) }
                if let p = strip(line.dropFirst(4), "b/") { current?.path = p }
            } else if line.hasPrefix("@@") {
                closeHunk()
                guard current != nil else { continue }
                let n = hunkNumbers(line)
                old = n.old
                new = n.new
                hunk = DiffHunk(header: line, lines: [])
            } else if hunk != nil {
                if line.hasPrefix("+") {
                    hunk?.lines.append(DiffLine(kind: .add, old: nil, new: new, text: line))
                    new += 1
                } else if line.hasPrefix("-") {
                    hunk?.lines.append(DiffLine(kind: .del, old: old, new: nil, text: line))
                    old += 1
                } else if line.hasPrefix("\\") {
                    continue
                } else if line.hasPrefix(" ") || line.isEmpty {
                    // An empty line inside a hunk is a context line whose space was trimmed; the text's last empty
                    // piece (after the final newline) is not.
                    if line.isEmpty, raw.endIndex == text.endIndex { continue }
                    hunk?.lines.append(DiffLine(kind: .context, old: old, new: new, text: line.isEmpty ? " " : line))
                    old += 1
                    new += 1
                }
            }
        }
        closeFile()
        return files.filter { !$0.hunks.isEmpty || !$0.path.isEmpty }
    }

    /// "@@ -12,11 +12,17 @@" gives (12, 12); "@@ -0,0 +1 @@" gives (0, 1).
    static func hunkNumbers(_ header: String) -> (old: Int, new: Int) {
        let parts = header.split(separator: " ")
        func start(_ p: Substring?, _ sign: Character) -> Int {
            guard let p, p.first == sign else { return 0 }
            return Int(p.dropFirst().split(separator: ",").first ?? "0") ?? 0
        }
        return (start(parts.dropFirst().first, "-"), start(parts.dropFirst(2).first, "+"))
    }

    private static func strip(_ s: Substring, _ prefix: String) -> String? {
        let t = s.split(separator: "\t").first.map(String.init) ?? String(s)
        if t == "/dev/null" { return nil }
        return t.hasPrefix(prefix) ? String(t.dropFirst(prefix.count)) : t
    }

    /// "diff --git a/src/x.ts b/src/x.ts" gives "src/x.ts" (the new name).
    private static func pathFromGitLine(_ line: String) -> String? {
        guard let r = line.range(of: " b/", options: .backwards) else { return nil }
        return String(line[r.upperBound...])
    }
}

// MARK: Comments

/// A comment he already sent back on a task: on a diff line, a screenshot, or the task as a whole.
public struct SentComment: Decodable, Equatable, Sendable, Identifiable {
    public var id: String
    /// diff, screenshot or task.
    public var on: String
    public var file: String?
    public var line: Int?
    /// old or new: which side of the diff the line number counts on.
    public var side: String?
    public var picture: String?
    public var text: String
    public var createdAt: Date?

    enum Keys: String, CodingKey { case id, on, file, line, side, picture, text, createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        if let s = try? c.decode(String.self, forKey: .id) {
            id = s
        } else {
            id = (try? c.decode(Int.self, forKey: .id)).map(String.init) ?? UUID().uuidString
        }
        on = try c.decode(String.self, forKey: .on)
        file = try c.decodeIfPresent(String.self, forKey: .file)
        line = try c.decodeIfPresent(Int.self, forKey: .line)
        side = try c.decodeIfPresent(String.self, forKey: .side)
        picture = try c.decodeIfPresent(String.self, forKey: .picture)
        text = try c.decode(String.self, forKey: .text)
        createdAt = try c.decodeIfPresent(Date.self, forKey: .createdAt)
    }
}

/// Where a comment on the diff sits: a file's line, counted on the old or the new side.
struct LineKey: Hashable {
    var file: String
    var line: Int
    var side: String

    init(file: String, line: Int, side: String) {
        self.file = file
        self.line = line
        self.side = side
    }

    /// A deleted line is counted on the old side, every other line on the new.
    init?(file: String, _ line: DiffLine) {
        if line.kind == .del, let n = line.old { self.init(file: file, line: n, side: "old") }
        else if let n = line.new { self.init(file: file, line: n, side: "new") }
        else { return nil }
    }
}

/// A comment he has written and not sent yet.
struct CommentDraft: Identifiable, Equatable {
    enum Target: Equatable {
        case line(LineKey)
        case screenshot(String)
    }

    let id = UUID()
    var target: Target
    var text: String
}

/// What sending a task back says to the hub, and what comes back.
public enum SendBack {
    /// The POST body: the drafts as comments, then the overall note (if any) as a comment on the task. The hub takes 1 to 30.
    static func body(drafts: [CommentDraft], note: String) -> [[String: Any]] {
        var out: [[String: Any]] = drafts.compactMap { d in
            let text = d.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            switch d.target {
            case let .line(k): return ["on": "diff", "file": k.file, "line": k.line, "side": k.side, "text": text]
            case let .screenshot(picture): return ["on": "screenshot", "picture": picture, "text": text]
            }
        }
        let overall = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !overall.isEmpty { out.append(["on": "task", "text": overall]) }
        return out
    }

    public static let maxComments = 30

    public struct Result: Decodable, Equatable, Sendable {
        public var taskId: String
        public var comments: Int
    }
}

// MARK: Hub

extension HubClient {
    func taskResult(_ id: String) async throws -> TaskResult { try await send(request("GET", "/v1/tasks/\(id)/result"), as: TaskResult.self) }

    func ships(task id: String) async throws -> [Ship] {
        try await shipsAndWarning(task: id).ships
    }

    /// This task's ships, and the changed files the Ship button warns about (none from an older hub).
    func shipsAndWarning(task id: String) async throws -> (ships: [Ship], warning: [ShipWarningFile]) {
        struct Out: Decodable { let ships: [Ship]; let warning: [ShipWarningFile]? }
        let out = try await send(request("GET", "/v1/tasks/\(id)/ships"), as: Out.self)
        return (out.ships, out.warning ?? [])
    }

    /// Starts a ship for a task, naming the warned files he confirmed (the hub refuses, 409, while any warned file
    /// isn't named). The hub says in plain words why it can't.
    func ship(task id: String, confirmed: [ShipWarningFile] = []) async throws -> Ship {
        struct Out: Decodable { let ship: Ship }
        let body: [String: Any] = ["confirmed": confirmed.map(\.file), "seen": ShipWarningFile.seen(confirmed)]
        return try await send(request("POST", "/v1/tasks/\(id)/ship", body: body), as: Out.self).ship
    }

    /// Sends a task back with comments: the hub starts a new task from them.
    func sendBack(task id: String, comments: [[String: Any]]) async throws -> SendBack.Result {
        try await send(request("POST", "/v1/tasks/\(id)/sendback", body: ["comments": comments]), as: SendBack.Result.self)
    }

    /// The project's screenshot command; empty or nil is off.
    func proofCommand(project id: String) async throws -> String? {
        struct Out: Decodable { let command: String? }
        return try await send(request("GET", "/v1/projects/\(id)/proof"), as: Out.self).command
    }

    func setProofCommand(project id: String, _ command: String?) async throws {
        struct Out: Decodable { let command: String? }
        _ = try await send(request("PUT", "/v1/projects/\(id)/proof", body: ["command": command ?? NSNull()]), as: Out.self)
    }

    func shipRecipe(project id: String) async throws -> ShipRecipe {
        try await send(request("GET", "/v1/projects/\(id)/ship"), as: ShipRecipe.self)
    }

    func setShipRecipe(project id: String, steps: [String], autoShip: Bool, privacyCheck: String?, passEnv: [String]? = nil, allowEmails: [String]? = nil) async throws -> ShipRecipe {
        var body: [String: Any] = ["steps": steps, "autoShip": autoShip, "privacyCheck": privacyCheck ?? NSNull()]
        if let passEnv { body["passEnv"] = passEnv }
        if let allowEmails { body["allowEmails"] = allowEmails }
        return try await send(request("PUT", "/v1/projects/\(id)/ship", body: body), as: ShipRecipe.self)
    }
}

extension Error {
    /// What to show beside a button: the hub's own plain words when it sent some, else the error's.
    var plainWords: String {
        if let failure = self as? HubClient.Failure, case let .http(_, message) = failure, !message.isEmpty { return message }
        return localizedDescription
    }
}

/// The task whose result page is open as a sheet on the Mac (set by Work, the conversation; shown by the shell).
public struct ResultTarget: Identifiable, Equatable, Sendable {
    public let id: String
    public init(_ id: String) { self.id = id }
}

/// One result page's data: the result, this task's ships (polled every 2 s while one is queued or running), and the
/// words to show when Ship was refused.
@MainActor @Observable
final class ResultModel {
    private(set) var result: TaskResult? {
        didSet {
            diffFiles = DiffParser.parse(result?.diff?.text ?? "")
            sentByLine = Self.index(sent: result?.comments ?? [])
        }
    }
    /// The result's diff, cut into files once when the result arrives.
    private(set) var diffFiles: [DiffFile] = []
    /// The comments already sent, and the drafts, by the line they sit on (so a line reads only its own).
    private(set) var sentByLine: [LineKey: [SentComment]] = [:]
    private(set) var draftsByLine: [LineKey: [CommentDraft]] = [:]
    private(set) var ships: [Ship] = []
    /// Changed files that can change what the ship runs; Ship asks before running when there are any.
    private(set) var shipWarning: [ShipWarningFile] = []
    private(set) var loadError: String?
    private(set) var shipError: String?
    private(set) var starting = false
    /// Bumped to restart the polling task after Ship.
    private(set) var kick = 0

    var active: Bool { ships.contains(where: \.isActive) }

    /// What he has written and not sent: comments on lines and screenshots, the overall note, and the line being written.
    private(set) var drafts: [CommentDraft] = [] {
        didSet {
            var byLine: [LineKey: [CommentDraft]] = [:]
            for d in drafts { if case let .line(key) = d.target { byLine[key, default: []].append(d) } }
            draftsByLine = byLine
            syncHold()
        }
    }
    var overallNote = "" { didSet { syncHold() } }
    /// The diff line a comment is being written on, and its text so far.
    var composing: LineKey?
    /// Set when a composer is opened and cleared once it has taken focus, so a composer rebuilt by the lazy diff
    /// after scrolling back doesn't grab focus (and raise the iPhone keyboard) again.
    @ObservationIgnored var composerWantsFocus = false
    var composerText = "" { didSet { syncHold() } }
    private(set) var sent: SendBack.Result?
    /// Whether this task was sent back: from this page just now, or, after a reload, because the hub holds comments he
    /// sent on it (the hub stores a comment only when a send back goes through).
    var wasSentBack: Bool { sent != nil || !(result?.comments.isEmpty ?? true) }
    /// The new task to open: the one just started from this page, or the hub's `sentBackTo` after a reload.
    var sentTaskId: String? { sent?.taskId ?? result?.sentBackTo }
    private(set) var sendError: String?
    private(set) var sending = false
    /// What an automatic reload is held by while any of this exists (AppActivity), so it never drops it.
    let holdKey: String

    init(holdKey: String = "result") { self.holdKey = holdKey }

    /// A model already holding a result, for rendering the page from fixtures.
    init(result: TaskResult, ships: [Ship], holdKey: String = "result", sent: SendBack.Result? = nil, sendError: String? = nil) {
        self.holdKey = holdKey
        self.sent = sent
        self.sendError = sendError
        self.result = result
        diffFiles = DiffParser.parse(result.diff?.text ?? "")
        sentByLine = Self.index(sent: result.comments)
        self.ships = ships
    }

    /// Whether there is something written that a reload would lose.
    var holdsReload: Bool { !drafts.isEmpty || !overallNote.isEmpty || !composerText.isEmpty }

    private func syncHold() {
        #if os(macOS)
            AppActivity.shared.mark(holdKey, holdsReload)
        #endif
    }

    /// Lets go of the hold when the page closes.
    func releaseHold() {
        #if os(macOS)
            AppActivity.shared.mark(holdKey, false)
        #endif
    }

    func addDraft(_ target: CommentDraft.Target, _ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        drafts.append(CommentDraft(target: target, text: t))
    }

    func removeDraft(_ id: UUID) { drafts.removeAll { $0.id == id } }

    /// Starts or closes the composer on a line (the same line again closes it).
    func toggleComposer(_ key: LineKey) {
        composing = composing == key ? nil : key
        composerWantsFocus = composing != nil
        composerText = ""
    }

    /// Adds the written text as a draft on the line being written.
    func commitComposer() {
        guard let key = composing else { return }
        addDraft(.line(key), composerText)
        composing = nil
        composerText = ""
    }

    /// The comments written but not sent that sit on a line / on a picture.
    func drafts(on key: LineKey) -> [CommentDraft] { draftsByLine[key] ?? [] }
    func drafts(onPicture id: String) -> [CommentDraft] { drafts.filter { $0.target == .screenshot(id) } }

    func sentComments(on key: LineKey) -> [SentComment] { sentByLine[key] ?? [] }

    private static func index(sent: [SentComment]) -> [LineKey: [SentComment]] {
        var byLine: [LineKey: [SentComment]] = [:]
        for c in sent where c.on == "diff" {
            guard let file = c.file, let line = c.line else { continue }
            byLine[LineKey(file: file, line: line, side: c.side ?? "new"), default: []].append(c)
        }
        return byLine
    }

    /// Sends the drafts and the overall note back; the hub starts a new task from them.
    func sendBack(_ client: HubClient?, task id: String) async {
        guard let client, !sending else { return }
        let comments = SendBack.body(drafts: drafts, note: overallNote)
        guard !comments.isEmpty else {
            sendError = "Add a comment or a note first."
            return
        }
        guard comments.count <= SendBack.maxComments else {
            sendError = "Send back at most \(SendBack.maxComments) comments at once."
            return
        }
        sending = true
        defer { sending = false }
        do {
            sent = try await client.sendBack(task: id, comments: comments)
            sendError = nil
            drafts = []
            overallNote = ""
            composing = nil
            composerText = ""
            if let r = try? await client.taskResult(id) { result = r }
        } catch {
            sendError = "Couldn't send back: \(error.plainWords)"
        }
    }

    func load(_ client: HubClient?, task id: String) async {
        guard let client else { return }
        do {
            result = try await client.taskResult(id)
            loadError = nil
        } catch {
            loadError = error.plainWords
        }
        if let s = try? await client.shipsAndWarning(task: id) {
            ships = s.ships
            shipWarning = s.warning
        }
    }

    /// Reads the ships again every 2 s for as long as one is queued or running, then the result once more (a ship
    /// that passed may have changed what the page says).
    func watch(_ client: HubClient?, task id: String) async {
        guard let client else { return }
        var polled = false
        while !Task.isCancelled, active {
            try? await Task.sleep(for: .seconds(2))
            if Task.isCancelled { return }
            if let s = try? await client.ships(task: id) { ships = s }
            polled = true
        }
        if polled, !Task.isCancelled, let r = try? await client.taskResult(id) { result = r }
    }

    /// Ship. Without `confirmed` it reads the warning fresh first and, when there is one, returns true without
    /// shipping so the view can ask; if the warning can't be read it shows the error and doesn't ship.
    @discardableResult
    func ship(_ client: HubClient?, task id: String, confirmed: [ShipWarningFile]? = nil) async -> Bool {
        guard let client, !starting else { return false }
        starting = true
        defer { starting = false }
        do {
            if confirmed == nil {
                shipWarning = try await client.shipsAndWarning(task: id).warning
                if !shipWarning.isEmpty { return true }
            }
            let s = try await client.ship(task: id, confirmed: confirmed ?? [])
            shipError = nil
            ships.removeAll { $0.id == s.id }
            ships.insert(s, at: 0)
            kick += 1
        } catch {
            shipError = error.plainWords
            // Whatever the hub refused (something new landed, say), the sheet shows what it lists now.
            if let fresh = try? await client.shipsAndWarning(task: id).warning { shipWarning = fresh }
        }
        return false
    }
}
