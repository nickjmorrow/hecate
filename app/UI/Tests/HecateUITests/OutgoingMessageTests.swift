// His message is in the conversation the moment he sends it, before the hub answers; the hub's stored copy takes its
// place; a refused one stays marked "Not sent" with Retry (in place) and Edit (back into the box). Against the real
// store and a stand-in hub in memory (URLProtocol) that can hold, refuse or answer the send; his own hub is not touched.
import Foundation
import Synchronization
import Testing
@testable import HecateUI

/// A hub in memory: the orchestrator's chat (what it has stored) and POST /v1/chat, which can be held or refused.
private final class ChatHub: URLProtocol, @unchecked Sendable {
    struct State {
        var stored: [String] = []
        var hold = false
        var refuse = false
        var posts = 0
    }

    static let state = Mutex(State())
    static func reset() { state.withLock { $0 = State() } }

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    private static func message(_ i: Int, _ text: String) -> String {
        #"{"id":"m-\#(i)","at":"2026-12-18T12:00:0\#(i).000Z","from":"owner","text":"\#(text)"}"#
    }

    override func startLoading() {
        guard let url = request.url else { return }
        let key = "\(request.httpMethod ?? "GET") \(url.path)"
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
        switch key {
        case "GET /v1/chat":
            let stored = Self.state.withLock { $0.stored }
            reply(200, "[" + stored.enumerated().map { Self.message($0.offset + 1, $0.element) }.joined(separator: ",") + "]")
        case "POST /v1/chat":
            let text = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["text"] as? String ?? ""
            DispatchQueue.global().async {
                while Self.state.withLock({ $0.hold }) { usleep(5000) }
                let (refused, n) = Self.state.withLock { s -> (Bool, Int) in
                    s.posts += 1
                    if s.refuse { return (true, 0) }
                    s.stored.append(text)
                    return (false, s.stored.count)
                }
                if refused { reply(503, #"{"error":"the hub is restarting"}"#) } else { reply(200, Self.message(n, text)) }
            }
        default:
            reply(404, #"{"error":"not found"}"#)
        }
    }
}

@MainActor
@Suite(.serialized) struct OutgoingMessageTests {
    private let key = HubStore.orchestratorDraftKey

    private func store() -> HubStore {
        ChatHub.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ChatHub.self]
        return HubStore(client: HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config)))
    }

    private func until(_ what: String, _ ok: () -> Bool) async {
        for _ in 0..<500 {
            if ok() { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        Issue.record("timed out waiting for \(what)")
    }

    @Test func hisMessageIsInTheChatTheMomentHeSendsItAndTheHubsCopyTakesItsPlace() async {
        let store = store()
        ChatHub.state.withLock { $0.hold = true }
        let sending = Task { await store.post("Glaze the mugs blue", chat: key) }
        // Before the hub has answered: his message is there, on its way, and the thinking row is due.
        await until("his message to show") { store.chat.last?.text == "Glaze the mugs blue" }
        #expect(store.chat.count == 1)
        #expect(store.chat.last?.isOwner == true)
        #expect(store.outgoing[store.chat.last!.id]?.failed == false, "on its way")
        #expect(store.awaitsReply(key), "the waiting row shows at once")
        #expect(store.waitWord(key) == "Sending…")
        // A refresh while it is on its way keeps it (the hub's chat doesn't have it yet).
        await store.refresh()
        #expect(store.chat.map(\.text) == ["Glaze the mugs blue"])
        ChatHub.state.withLock { $0.hold = false }
        #expect(await sending.value)
        #expect(store.chat.map(\.id) == ["m-1"], "the hub's copy took its place, once")
        #expect(store.outgoing.isEmpty)
        #expect(store.waitWord(key) == "Thinking…", "the hub has it: now it is the orchestrator's turn")
    }

    @Test func aRefusedMessageStaysMarkedNotSentAndRetrySendsItAgainInItsPlace() async {
        let store = store()
        ChatHub.state.withLock { $0.refuse = true }
        #expect(await !store.post("Fire the kiln at noon", chat: key))
        let local = store.chat.last!
        #expect(local.text == "Fire the kiln at noon")
        #expect(store.outgoing[local.id]?.failed == true, "marked Not sent")
        #expect(!store.awaitsReply(key), "no thinking row for a message the hub refused")
        #expect(store.drafts[key] == nil, "it is not also put back in the box")
        await store.refresh()
        #expect(store.chat.map(\.id) == [local.id], "a refresh keeps it")
        ChatHub.state.withLock { $0.refuse = false }
        #expect(await store.retry(local.id))
        #expect(store.chat.map(\.id) == ["m-1"])
        #expect(store.chat.map(\.text) == ["Fire the kiln at noon"])
        #expect(store.outgoing.isEmpty)
    }

    @Test func editTakesARefusedMessageOutAndPutsItAndItsFilesBackAheadOfWhatWasTypedSince() async {
        let store = store()
        ChatHub.state.withLock { $0.refuse = true }
        let file = HubClient.OutgoingFile(name: "notes.txt", type: "text/plain", data: Data("kiln".utf8))
        #expect(await !store.sendProjectBox("kiln", text: "Look at this", files: [file]))
        let local = store.projectChats["kiln"]!.last!
        #expect(local.attachments?.map(\.name) == ["notes.txt"])
        store.drafts["kiln"] = "typed since"
        store.edit(local.id)
        #expect(store.projectChats["kiln"]!.isEmpty)
        #expect(store.drafts["kiln"] == "Look at this\n\ntyped since")
        #expect(store.draftFiles["kiln"] == [file])
        #expect(store.outgoing.isEmpty)
    }

    @Test func withNoHubTheMessageStillShowsAndIsMarkedNotSent() async {
        let store = HubStore(board: nil, inbox: [])
        #expect(await !store.sendOrchestratorBox("Hello", files: []))
        #expect(store.chat.map(\.text) == ["Hello"])
        #expect(store.outgoing[store.chat[0].id]?.failed == true)
    }
}
