// Every open question can be answered from the Board: its buttons (the Inbox's own card) and, for a question an agent
// reads as text, his own words. Which questions take words, and that the words reach the hub as `text`, against the
// real store and a stand-in hub in memory (URLProtocol); his own hub is not touched.
import Foundation
import Synchronization
import Testing
@testable import HecateUI

/// A hub in memory that takes POST /v1/inbox/<id>/answer, keeps the body it was sent, and can refuse.
private final class AnswerHub: URLProtocol, @unchecked Sendable {
    struct State {
        var bodies: [String: [String: String]] = [:]
        var refuse = false
    }

    static let state = Mutex(State())
    static func reset() { state.withLock { $0 = State() } }

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let body = request.httpBody ?? request.httpBodyStream.map { s in
            s.open()
            defer { s.close() }
            var data = Data()
            var buf = [UInt8](repeating: 0, count: 4096)
            while s.hasBytesAvailable { let n = s.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
            return data
        } ?? Data()
        func reply(_ code: Int, _ text: String) {
            let head = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(text.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        let parts = url.path.split(separator: "/")
        guard request.httpMethod == "POST", parts.count == 4, parts[1] == "inbox", parts[3] == "answer" else {
            return reply(404, #"{"error":"not found"}"#)
        }
        let id = String(parts[2])
        let sent = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?.compactMapValues { $0 as? String } ?? [:]
        let refused = Self.state.withLock { s -> Bool in
            s.bodies[id] = sent
            return s.refuse
        }
        if refused { return reply(400, #"{"error":"this one takes one of its answers, not words of your own"}"#) }
        reply(200, BoardAnswerTests.json(id, status: "answered", answer: sent["text"] ?? ""))
    }
}

@MainActor
@Suite(.serialized) struct BoardAnswerTests {
    nonisolated static func json(_ id: String, kind: String = "question", status: String = "open", answer: String? = nil, risky: Bool? = nil,
                                 group: String? = nil) -> String {
        let extra = [risky.map { #""risky":\#($0)"# }, group.map { #""group":"\#($0)""# }].compactMap(\.self).map { "," + $0 }.joined()
        // An approval's options as the hub stores them: Deny first and its default.
        let (first, second) = kind == "approval" ? ("Deny", "Allow") : ("Celadon", "Tenmoku")
        return """
        {"id":"\(id)","projectId":"kiln","kind":"\(kind)","title":"Which glaze?","detail":null,"command":null,
         "options":[{"label":"\(first)","text":""},{"label":"\(second)","text":""}],"defaultLabel":"\(first)","status":"\(status)",
         "answer":\(answer.map { "\"\($0)\"" } ?? "null"),"usedDefault":false,"createdAt":"2026-12-18T12:00:00.000Z","answeredAt":null\(extra)}
        """
    }

    private func item(_ id: String, kind: String = "question", risky: Bool? = nil, group: String? = nil) throws -> InboxItem {
        try fxDecode(InboxItem.self, Self.json(id, kind: kind, risky: risky, group: group))
    }

    private func store() -> HubStore {
        AnswerHub.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AnswerHub.self]
        return HubStore(client: HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config)))
    }

    @Test func anOrdinaryQuestionTakesHisOwnWords() throws {
        #expect(try item("q", risky: false).takesWords)
        #expect(try item("old").takesWords, "an older hub sends no risky flag: a question counts as ordinary, as the hub's own rule has it")
    }

    @Test func approvalsRiskyAndLandingQuestionsTakeOnlyTheirAnswers() throws {
        #expect(try !item("a", kind: "approval").takesWords)
        #expect(try !item("r", risky: true).takesWords)
        #expect(try !item("l", risky: false, group: "land:c1").takesWords, "a landing question is read by which answer he picks")
        #expect(try item("g", risky: false, group: "tasks").takesWords)
    }

    @Test func hisWordsGoToTheHubAsText() async {
        let s = store()
        #expect(await s.answer("q1", inWords: "Neither: a shino on one test tile first"))
        #expect(AnswerHub.state.withLock { $0.bodies["q1"] } == ["text": "Neither: a shino on one test tile first"])
    }

    @Test func aRefusedAnswerSaysSoAndReturnsFalse() async {
        let s = store()
        AnswerHub.state.withLock { $0.refuse = true }
        #expect(await !s.answer("q1", inWords: "Ship it"))
        #expect(s.lastError != nil)
    }

    @Test func theBoardAnswersTheInboxsQuestionsWithTheirButtons() throws {
        // The Board lists the inbox's open questions (each drawn on the Inbox's card, with its buttons).
        let inbox = try [item("q1", risky: false), item("q2", risky: true)]
        let asks = PhoneBoard.waiting(inbox: inbox, projects: [])
        #expect(asks.map(\.id) == ["q1", "q2"])
        #expect(asks.map { a in a.options.map { a.tone(for: $0) } } == [[.suggested, .plain], [.plain, .plain]],
                "the usual answer is filled; a risky question has none")
    }

    @Test func theBoardAnswersApprovalsWithTheInboxsAllowAndDeny() throws {
        // Everything waiting on him is answerable from the board: an approval keeps the Inbox's Allow/Deny, filled Allow
        // when ordinary; a risky one has no default, its Allow outlined, its warning shown, and no words in place of it.
        let inbox = try [item("a1", kind: "approval", risky: false), item("a2", kind: "approval", risky: true), item("a3", kind: "approval", risky: nil)]
        let asks = PhoneBoard.waiting(inbox: inbox, projects: [])
        #expect(asks.map(\.id) == ["a1", "a2", "a3"])
        #expect(asks.map { a in a.answersInOrder.map { a.tone(for: $0) } } == [[.suggested, .plain], [.careful, .plain], [.careful, .plain]])
        #expect(asks.map(\.riskNote).map { $0 != nil } == [false, true, true], "a risky approval says why it has no default")
        #expect(asks.allSatisfy { !$0.takesWords }, "an approval takes only Allow or Deny, never words")
        #expect(asks.map(\.usualAnswer?.label) == ["Allow", nil, nil])
    }
}
