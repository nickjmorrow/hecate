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
    }

    public struct Check: Decodable, Equatable, Sendable, Identifiable {
        public var name: String
        public var command: String
        public var passed: Bool
        public var tail: String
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
    /// Picture ids; may be empty.
    public var screenshots: [String]

    enum CodingKeys: String, CodingKey { case task, verdict, checks, files, diff, screenshots }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        task = try c.decode(Info.self, forKey: .task)
        verdict = try c.decodeIfPresent(Verdict.self, forKey: .verdict)
        checks = try c.decodeIfPresent([Check].self, forKey: .checks) ?? []
        files = try c.decodeIfPresent([File].self, forKey: .files) ?? []
        diff = try c.decodeIfPresent(Diff.self, forKey: .diff)
        screenshots = try c.decodeIfPresent([String].self, forKey: .screenshots) ?? []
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
    public var updatedAt: Date?
    public var ships: [Ship]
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

// MARK: Hub

extension HubClient {
    func taskResult(_ id: String) async throws -> TaskResult { try await send(request("GET", "/v1/tasks/\(id)/result"), as: TaskResult.self) }

    func ships(task id: String) async throws -> [Ship] {
        struct Out: Decodable { let ships: [Ship] }
        return try await send(request("GET", "/v1/tasks/\(id)/ships"), as: Out.self).ships
    }

    /// Starts a ship for a task. The hub says in plain words (409) why it can't.
    func ship(task id: String) async throws -> Ship {
        struct Out: Decodable { let ship: Ship }
        return try await send(request("POST", "/v1/tasks/\(id)/ship"), as: Out.self).ship
    }

    func shipRecipe(project id: String) async throws -> ShipRecipe {
        try await send(request("GET", "/v1/projects/\(id)/ship"), as: ShipRecipe.self)
    }

    func setShipRecipe(project id: String, steps: [String], autoShip: Bool, privacyCheck: String?) async throws -> ShipRecipe {
        let body: [String: Any] = ["steps": steps, "autoShip": autoShip, "privacyCheck": privacyCheck ?? NSNull()]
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
    private(set) var result: TaskResult? { didSet { diffFiles = DiffParser.parse(result?.diff?.text ?? "") } }
    /// The result's diff, cut into files once when the result arrives.
    private(set) var diffFiles: [DiffFile] = []
    private(set) var ships: [Ship] = []
    private(set) var loadError: String?
    private(set) var shipError: String?
    private(set) var starting = false
    /// Bumped to restart the polling task after Ship.
    private(set) var kick = 0

    var active: Bool { ships.contains(where: \.isActive) }

    init() {}

    /// A model already holding a result, for rendering the page from fixtures.
    init(result: TaskResult, ships: [Ship]) {
        self.result = result
        diffFiles = DiffParser.parse(result.diff?.text ?? "")
        self.ships = ships
    }

    func load(_ client: HubClient?, task id: String) async {
        guard let client else { return }
        do {
            result = try await client.taskResult(id)
            loadError = nil
        } catch {
            loadError = error.plainWords
        }
        if let s = try? await client.ships(task: id) { ships = s }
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

    func ship(_ client: HubClient?, task id: String) async {
        guard let client, !starting else { return }
        starting = true
        defer { starting = false }
        do {
            let s = try await client.ship(task: id)
            shipError = nil
            ships.removeAll { $0.id == s.id }
            ships.insert(s, at: 0)
            kick += 1
        } catch {
            shipError = error.plainWords
        }
    }
}
