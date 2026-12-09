import Foundation

/// One turn of an orchestrator's conversation: his message, its reply, or what it did for a request (its tasks and steps).
/// The orchestrator's page and a project's own chat (that project's orchestrator), on the Mac and the phone, read their
/// conversation this way.
enum ChatTurn: Identifiable {
    case owner(ChatMessage)
    case reply(ChatMessage)
    /// One request's tasks and the steps the orchestrator took for it.
    case work(String, [GraphTask], [ChatMessage])

    var id: String {
        switch self {
        case let .owner(m), let .reply(m): m.id
        case let .work(r, _, _): "work-\(r)"
        }
    }

    /// The conversation with each request's tasks and the orchestrator's steps for it placed after its replies,
    /// before his next message.
    static func build(_ chat: [ChatMessage], graph: Graph?) -> [ChatTurn] {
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
            if m.isOwner {
                close()
                request = m.id
                out.append(.owner(m))
            } else if m.isStep {
                steps.append(m)
            } else {
                out.append(.reply(m))
            }
        }
        close()
        return out
    }
}
