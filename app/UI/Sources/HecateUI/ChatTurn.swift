import Foundation

/// One turn of an orchestrator's conversation: his message, its reply, or what it did for a request (its tasks and steps).
/// The orchestrator's page and a project's own chat (that project's orchestrator), on the Mac and the phone, read their
/// conversation this way.
enum ChatTurn: Identifiable {
    case owner(ChatMessage)
    /// A Next card he started: a request like his own message (its tasks follow it), drawn quietly as plain text.
    case suggestion(ChatMessage)
    case reply(ChatMessage)
    /// One request's tasks and the steps the orchestrator took for it.
    case work(String, [GraphTask], [ChatMessage])
    /// A reply (or its thinking, or a tool call's input) still being written. Its id is the stream's, which is the id
    /// its stored reply will have, so the stored row takes its place.
    case live(LiveRow)

    var id: String {
        switch self {
        case let .owner(m), let .suggestion(m), let .reply(m): m.id
        case let .work(r, _, _): "work-\(r)"
        case let .live(row): row.sid
        }
    }

    /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
    /// before his next message. Live rows go where their stored replies will: after the last request's replies, before
    /// its tasks and steps; one whose stored reply is already here is left out.
    static func build(_ chat: [ChatMessage], graph: Graph?, live rows: [LiveRow] = []) -> [ChatTurn] {
        let byRequest = Dictionary((graph?.requests ?? []).map { ($0.id, $0.tasks) }, uniquingKeysWith: { a, _ in a })
        var out: [ChatTurn] = []
        var request: String?
        var steps: [ChatMessage] = []
        func close() {
            let tasks = request.flatMap { byRequest[$0] } ?? []
            if !tasks.isEmpty || !steps.isEmpty { out.append(.work(request ?? steps[0].id, tasks, steps)) }
            steps = []
        }
        for m in chat {
            if m.isOwner || m.isSuggestion {
                close()
                request = m.id
                out.append(m.isOwner ? .owner(m) : .suggestion(m))
            } else if m.isStep {
                steps.append(m)
            } else {
                out.append(.reply(m))
            }
        }
        let stored = Set(chat.map(\.id))
        for row in rows where !stored.contains(row.sid) { out.append(.live(row)) }
        close()
        return out
    }
}
