import Foundation

// Several workers in one project, as the screens word them: each chat under a project has a state he can read at a
// glance (working, waiting, ready, landing, catching up, needs you), a note saying why, and a project has one quiet
// count ("3 working · 1 waiting"). Pure: the sidebar, the phone and the Board read these and draw them.

/// Where a worker is, in the words of the screens.
public enum WorkerState: String, Sendable, CaseIterable {
    /// A turn is running (or about to run).
    case working
    /// Held behind another worker that owns some of the same files, or can't go on yet.
    case waiting
    /// Its work is checked and waits its turn to land in his folder.
    case ready
    /// Its work is going into his folder now.
    case landing
    /// Another worker landed first: it is merging with that and checking again.
    case catchingUp
    /// It has asked him something and stops until he answers.
    case needsYou

    /// The short word on a row.
    public var word: String {
        switch self {
        case .working: "working"
        case .waiting: "waiting"
        case .ready: "ready"
        case .landing: "landing"
        case .catchingUp: "catching up"
        case .needsYou: "needs you"
        }
    }

    /// Counted as working in a project's summary (it is moving, or about to land).
    public var counts: Count {
        switch self {
        case .working, .ready, .landing, .catchingUp: .working
        case .waiting, .needsYou: .waiting
        }
    }

    public enum Count: Sendable { case working, waiting }
}

public extension ChatAgent {
    /// Its state as the screens word it. A chat the hub says is over reads as `working` never: callers list only live chats.
    var workerState: WorkerState {
        if state == .waiting { return .needsYou }
        switch chatState {
        case "catching_up": return .catchingUp
        case "landing": return .landing
        case "ready": return .ready
        default: break
        }
        // Queued behind another worker (the hub said why in its note): waiting; a turn only waiting for the runner is working.
        if state == .working, queued, landNote?.isEmpty == false { return .waiting }
        return .working
    }

    /// Why, in a line, or nil when nothing needs saying: the hub's note ("Waiting for B · both change a.ts", "Merging with
    /// A: both changed a.ts"), and for a worker that asked him something, the question it waits on (`asking`: the title of
    /// the project's open question; without it, just "waiting for your answer": the row's own title is never repeated).
    func workerNote(asking: String? = nil) -> String? {
        let note = landNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        if workerState == .needsYou {
            if let note, !note.isEmpty { return note }
            let question = asking?.trimmingCharacters(in: .whitespacesAndNewlines)
            return question.map { $0.isEmpty ? "waiting for your answer" : "waiting for your answer on \"\($0)\"" } ?? "waiting for your answer"
        }
        guard var note, !note.isEmpty else { return nil }
        // The row already says "ready": the hub's "Ready to land · waiting for your folder" keeps only its reason.
        if workerState == .ready, note.lowercased().hasPrefix("ready to land") {
            note = String(note.dropFirst("ready to land".count)).trimmingCharacters(in: CharacterSet(charactersIn: " ·.,:;-"))
            if note.isEmpty { return nil }
        }
        return note
    }

    /// The title of the question this worker asked (an open question or approval of its own task), nil when it has none or
    /// the hub does not say which task asked. Two workers waiting in one project each name their own.
    func question(in inbox: [InboxItem]) -> String? {
        guard let taskId = task?.id else { return nil }
        return inbox.first { $0.taskId == taskId && $0.status == .open && $0.kind != .information }?.title
    }
}

/// A project's workers in one line: "3 working · 1 waiting". Nothing for a project with no other chats.
public struct WorkerSummary: Equatable, Sendable {
    public var working: Int
    public var waiting: Int

    public init(_ agents: [ChatAgent]) {
        working = agents.filter { $0.workerState.counts == .working }.count
        waiting = agents.filter { $0.workerState.counts == .waiting }.count
    }

    /// "3 working · 1 waiting", "2 working", "1 waiting"; nil when there are none.
    public var text: String? {
        var parts: [String] = []
        if working > 0 { parts.append("\(working) working") }
        if waiting > 0 { parts.append("\(waiting) waiting") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// Whether the workers show under the project before he opens them: only when one waits (for another worker, or for
    /// him). With nothing waiting the row stays one quiet line.
    public var openByDefault: Bool { waiting > 0 }

    /// Whether the workers show. `chosen` is his own last choice for this project (nil: he never chose), which stands
    /// whatever waits later: folded stays folded until he opens it. Without one, the default. The chat he has open on screen
    /// is never hidden.
    public func isOpen(chosen: Bool?, holdingPick: Bool) -> Bool {
        holdingPick || (chosen ?? openByDefault)
    }
}
