import Foundation
import Observation

// Live replies: what the hub sends while a reply is being written (src/shared/live.ts has the hub's side of the wire).
// Nothing here is stored: the finished reply comes as a stored row whose sid (a worker's `data.sid`, the orchestrator's
// row id) is the live row's, and takes its place.

/// What a live stream is: a reply's text, the model thinking, or a tool's input being written.
public enum LiveKind: String, Codable, Equatable, Sendable {
    case text, thinking, tool
}

/// Why a stream ended: its block finished, it reached the reply limit, his Stop, or it went away.
public enum LiveEnd: String, Codable, Equatable, Sendable {
    case done, cut, stopped, gone
}

/// Whose a stream is: a task's (worker or his own chat) or an orchestrator's (`scope` "" the main one, else a project id).
public struct LiveOwner: Equatable, Hashable, Sendable {
    public var projectId: String?
    public var taskId: String?
    public var chatId: String?
    public var scope: String?

    public init(projectId: String? = nil, taskId: String? = nil, chatId: String? = nil, scope: String? = nil) {
        self.projectId = projectId
        self.taskId = taskId
        self.chatId = chatId
        self.scope = scope
    }
}

/// One change in a frame.
public enum LiveFrameOp: Equatable, Sendable, Decodable {
    case open(kind: LiveKind, name: String?)
    /// Text at its UTF-16 offset in the stream.
    case text(at: Int, s: String)
    /// The size of a tool's input so far (the input itself never comes).
    case tool(bytes: Int)
    case end(LiveEnd)
    /// The stored row with this sid exists now: read the conversation again, and it takes the live row's place.
    case stored
    /// No stored row will come: the live row goes.
    case drop
    /// An op this build doesn't know (a newer hub): passed over.
    case unknown

    private enum Key: String, CodingKey { case op, kind, name, at, s, bytes, reason }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        switch try c.decode(String.self, forKey: .op) {
        case "open": self = try .open(kind: c.decode(LiveKind.self, forKey: .kind), name: c.decodeIfPresent(String.self, forKey: .name))
        case "text": self = try .text(at: c.decode(Int.self, forKey: .at), s: c.decode(String.self, forKey: .s))
        case "tool": self = try .tool(bytes: c.decode(Int.self, forKey: .bytes))
        case "end": self = .end((try? c.decode(LiveEnd.self, forKey: .reason)) ?? .gone)
        case "stored": self = .stored
        case "drop": self = .drop
        default: self = .unknown
        }
    }
}

/// `event: live` / `data: {sid, seq, projectId, taskId, chatId, scope, ops}`.
public struct LiveFrame: Decodable, Equatable, Sendable {
    public var sid: String
    public var seq: Int
    public var projectId: String?
    public var taskId: String?
    public var chatId: String?
    public var scope: String?
    public var ops: [LiveFrameOp]

    public var owner: LiveOwner { LiveOwner(projectId: projectId, taskId: taskId, chatId: chatId, scope: scope) }
}

/// A stream as it stands: in the hello, in a catch-up frame, or from `GET /v1/live?sid=`.
public struct LiveSnapshot: Decodable, Equatable, Sendable {
    public var sid: String
    public var seq: Int
    public var projectId: String?
    public var taskId: String?
    public var chatId: String?
    public var scope: String?
    public var kind: LiveKind
    public var name: String?
    public var text: String
    public var bytes: Int
    public var ended: LiveEnd?

    public var owner: LiveOwner { LiveOwner(projectId: projectId, taskId: taskId, chatId: chatId, scope: scope) }
}

/// The hello's `live`, and the frame a slow client gets once it catches up: every stream it reads, as it stands.
public struct LiveCatchUp: Decodable, Equatable, Sendable {
    /// New each time the hub starts (its frame seqs start over with it). Not the hello's own `epoch`, which is the
    /// database's and stays the same across starts.
    public var epoch: String?
    public var seq: Int
    public var snapshots: [LiveSnapshot]

    public init(epoch: String? = nil, seq: Int, snapshots: [LiveSnapshot]) {
        self.epoch = epoch
        self.seq = seq
        self.snapshots = snapshots
    }
}

/// One live stream as the app holds it.
public struct LiveStream: Equatable, Sendable {
    public var sid: String
    public var owner: LiveOwner
    public var kind: LiveKind
    public var name: String?
    public var text: String
    public var bytes: Int
    public var ended: LiveEnd?
    /// The last frame applied (a frame at or below it is old and dropped).
    public var seq: Int
    /// When its stored row was said to exist (the row then takes its place; the stream is let go a while later).
    public var storedAt: Date?
    /// His Stop froze it here before the hub answered: no more text is added.
    public var frozen = false
    /// The order it began in, for showing several of one conversation.
    public var order: Int

    /// The text's length as the hub counts it.
    public var length: Int { text.utf16.count }
}

/// Every live stream the app reads, and the rules for applying frames: text by its offset (a repeat adds nothing, a gap
/// asks for the stream again), an old frame dropped, a catch-up replacing everything.
public struct LiveReplies: Equatable, Sendable {
    public private(set) var streams: [String: LiveStream] = [:]
    private var nextOrder = 0
    /// How long a stream whose stored row exists is kept, so the row can be read before the live one goes.
    static let keepStored: TimeInterval = 120

    public init() {}

    /// What applying a frame did.
    public struct Outcome: Equatable, Sendable {
        /// Something shown changed.
        public var changed = false
        /// Text came past what is held: the stream must be read again (`GET /v1/live?sid=`).
        public var gap = false
        /// The stored row exists now: the conversation must be read again.
        public var stored = false
    }

    /// The hub start's id (`live.epoch`) when the streams were read: a hub that started again has a new one, and its
    /// seq starts over.
    public private(set) var epoch: String?

    /// The hello or a catch-up: everything as it stands now (streams not in it are over). One from a hub with a
    /// different `live.epoch` (it started again, its seq from 0) keeps nothing of what was held: no seq, no frozen text.
    public mutating func reset(_ snapshots: [LiveSnapshot], epoch: String? = nil) {
        if let epoch, epoch != self.epoch {
            if self.epoch != nil { streams = [:] }
            self.epoch = epoch
        }
        let before = streams
        streams = [:]
        for s in snapshots.sorted(by: { $0.seq < $1.seq }) {
            var stream = make(s, order: before[s.sid]?.order)
            if let old = before[s.sid] {
                stream.frozen = old.frozen
                stream.storedAt = old.storedAt
                if old.frozen { stream.text = old.text }
            }
            streams[s.sid] = stream
        }
    }

    /// One stream read again after a gap: it replaces what is held unless what is held is newer.
    public mutating func apply(_ s: LiveSnapshot) {
        if let held = streams[s.sid], held.seq > s.seq { return }
        let old = streams[s.sid]
        var stream = make(s, order: old?.order)
        stream.frozen = old?.frozen ?? false
        stream.storedAt = old?.storedAt
        if stream.frozen, let old { stream.text = old.text }
        streams[s.sid] = stream
    }

    /// Applies one frame; `now` lets stored streams be let go after a while.
    @discardableResult
    public mutating func apply(_ f: LiveFrame, now: Date = .now) -> Outcome {
        var out = Outcome()
        prune(now: now)
        if let held = streams[f.sid], f.seq <= held.seq { return out }
        var s = streams[f.sid]
        for op in f.ops {
            switch op {
            case let .open(kind, name):
                if s == nil {
                    s = LiveStream(sid: f.sid, owner: f.owner, kind: kind, name: name, text: "", bytes: 0, ended: nil, seq: f.seq, order: nextOrder)
                    nextOrder += 1
                } else {
                    s?.kind = kind
                    s?.name = name
                }
                out.changed = true
            case let .text(at, text):
                guard var held = s else {
                    out.gap = true
                    continue
                }
                if held.frozen { continue }
                let have = held.length
                if at > have {
                    out.gap = true
                } else {
                    let skip = have - at
                    let units = text.utf16
                    if units.count > skip {
                        held.text += skip == 0 ? text : String(decoding: units.dropFirst(skip), as: UTF16.self)
                        out.changed = true
                    }
                }
                s = held
            case let .tool(bytes):
                if s?.bytes != bytes, s != nil {
                    s?.bytes = bytes
                    out.changed = true
                }
            case let .end(reason):
                if let held = s, held.ended == nil {
                    s?.ended = held.frozen ? .stopped : reason
                    out.changed = true
                }
            case .stored:
                if s != nil, s?.storedAt == nil { s?.storedAt = now }
                out.stored = true
                out.changed = true
            case .drop:
                s = nil
                streams[f.sid] = nil
                out.changed = true
            case .unknown:
                continue
            }
        }
        // Text for a stream never opened here (joined between its open and the hello) is a gap too: it is read whole.
        if var s {
            s.seq = f.seq
            streams[f.sid] = s
        }
        return out
    }

    /// His Stop, before the hub answers: these streams keep what arrived and take no more text.
    public mutating func freeze(_ which: (LiveStream) -> Bool) {
        for (sid, s) in streams where which(s) && s.ended == nil {
            streams[sid]?.frozen = true
            streams[sid]?.ended = .stopped
        }
    }

    /// The streams `which` keeps, in the order they began.
    public func ordered(_ which: (LiveStream) -> Bool) -> [LiveStream] {
        streams.values.filter(which).sorted { $0.order < $1.order }
    }

    private mutating func make(_ s: LiveSnapshot, order: Int?) -> LiveStream {
        let o: Int
        if let order { o = order } else {
            o = nextOrder
            nextOrder += 1
        }
        return LiveStream(sid: s.sid, owner: s.owner, kind: s.kind, name: s.name, text: s.text, bytes: s.bytes, ended: s.ended, seq: s.seq, order: o)
    }

    private mutating func prune(now: Date) {
        for (sid, s) in streams {
            if let at = s.storedAt, now.timeIntervalSince(at) > Self.keepStored { streams[sid] = nil }
        }
    }
}

/// One live stream's changing parts, observed on their own: a frame redraws only the row reading it, not the pane.
@MainActor @Observable
public final class LiveBox {
    public let sid: String
    public internal(set) var text: String
    public internal(set) var bytes: Int
    public internal(set) var ended: LiveEnd?

    init(_ s: LiveStream) {
        sid = s.sid
        text = s.text
        bytes = s.bytes
        ended = s.ended
    }

    func update(_ s: LiveStream) {
        if text != s.text { text = s.text }
        if bytes != s.bytes { bytes = s.bytes }
        if ended != s.ended { ended = s.ended }
    }
}

/// A live stream as a pane lists it: what it is and whose, with its box for the text. Two rows are the same while
/// nothing but the text changed, so the pane holding the list isn't redrawn per frame.
public struct LiveRow: Identifiable, Equatable {
    public var id: String { sid }
    public let sid: String
    public let owner: LiveOwner
    public let kind: LiveKind
    public let name: String?
    public let ended: LiveEnd?
    public let stored: Bool
    public let order: Int
    public let box: LiveBox

    public static func == (a: LiveRow, b: LiveRow) -> Bool {
        a.sid == b.sid && a.owner == b.owner && a.kind == b.kind && a.name == b.name && a.ended == b.ended && a.stored == b.stored && a.order == b.order && a.box === b.box
    }

    /// Whether a pane shows it: a tool row only while its input is being written, a thinking row only while it lasts;
    /// reply text until its stored row takes its place (the pane leaves out a row whose stored row it already holds).
    public var shown: Bool {
        switch kind {
        case .text: true
        case .thinking, .tool: ended == nil && !stored
        }
    }
}

/// Which conversation's live rows a pane wants, and the `?live=` name it asks the hub for.
public enum LiveTopic: Hashable, Sendable {
    /// The main orchestrator's chat.
    case orchestrator
    /// A project's own orchestrator chat.
    case projectOrchestrator(String)
    /// One chat (a worker of a project, or a one-off chat).
    case chat(String)

    public var query: String {
        switch self {
        case .orchestrator: "orch"
        case let .projectOrchestrator(p): "orch:\(p)"
        case let .chat(c): "chat:\(c)"
        }
    }

    func reads(_ o: LiveOwner) -> Bool {
        switch self {
        case .orchestrator: o.scope == ""
        case let .projectOrchestrator(p): o.scope == p
        case let .chat(c): o.scope == nil && o.chatId == c
        }
    }
}
