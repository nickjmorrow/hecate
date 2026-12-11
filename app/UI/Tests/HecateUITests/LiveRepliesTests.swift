import Foundation
import Synchronization
import Testing
@testable import HecateUI

// Live replies: frames applied by their text offset, the stored row taking the live row's place, the stream's lines
// told apart (a live frame never reads everything again; an old-style data line still does). Made-up data only.

private let sid = "task:t1/msg_1/0"

private func frame(_ seq: Int, _ ops: [String], sid: String = sid, chat: String? = "c1", scope: String? = nil) -> LiveFrame {
    let owner = scope.map { #""scope":"\#($0)","projectId":null,"taskId":null,"chatId":null"# }
        ?? #""scope":null,"projectId":"kiln","taskId":"t1","chatId":\#(chat.map { "\"\($0)\"" } ?? "null")"#
    let json = #"{"sid":"\#(sid)","seq":\#(seq),\#(owner),"ops":[\#(ops.joined(separator: ","))]}"#
    return decoded(json)
}

/// A fixture decoded; a broken one stops the run (it is the test that is wrong).
private func decoded<T: Decodable>(_ json: String) -> T {
    guard let value = try? JSONDecoder().decode(T.self, from: Data(json.utf8)) else { fatalError("bad fixture: \(json)") }
    return value
}

private func quoted(_ s: String) -> String {
    guard let data = try? JSONEncoder().encode(s), let text = String(data: data, encoding: .utf8) else { fatalError("unencodable") }
    return text
}

private func open(_ kind: String = "text", name: String? = nil) -> String { #"{"op":"open","kind":"\#(kind)","name":\#(name.map { "\"\($0)\"" } ?? "null")}"# }
private func text(_ at: Int, _ s: String) -> String { #"{"op":"text","at":\#(at),"s":\#(quoted(s))}"# }

private func snapshot(_ text: String, seq: Int, sid: String = sid, ended: String? = nil) -> LiveSnapshot {
    decoded(#"{"sid":"\#(sid)","seq":\#(seq),"projectId":"kiln","taskId":"t1","chatId":"c1","scope":null,"kind":"text","name":null,"text":\#(quoted(text)),"bytes":0,"ended":\#(ended.map { "\"\($0)\"" } ?? "null")}"#)
}

// MARK: Applying frames

@Test func textIsAppliedByItsOffsetAndARepeatAddsNothing() {
    var live = LiveReplies()
    #expect(live.apply(frame(1, [open(), text(0, "Hel")])).changed)
    #expect(live.apply(frame(2, [text(3, "lo, ")])).changed)
    #expect(live.streams[sid]?.text == "Hello, ")
    // The same batch again (a resend): its seq is old, so it is dropped whole.
    #expect(live.apply(frame(2, [text(3, "lo, ")])) == LiveReplies.Outcome())
    // A newer frame that starts inside what is held adds only the part past it.
    #expect(live.apply(frame(3, [text(5, ", world")])).changed)
    #expect(live.streams[sid]?.text == "Hello, world")
    // Text entirely inside what is held adds nothing.
    #expect(!live.apply(frame(4, [text(0, "Hello")])).changed)
    #expect(live.streams[sid]?.text == "Hello, world")
}

@Test func offsetsCountUTF16LikeTheHub() {
    var live = LiveReplies()
    live.apply(frame(1, [open(), text(0, "Done 🎉")]))
    #expect(live.streams[sid]?.length == 7, "the emoji is two UTF-16 units, as the hub counts it")
    live.apply(frame(2, [text(5, "🎉 ok")]))
    #expect(live.streams[sid]?.text == "Done 🎉 ok")
}

@Test func aGapAsksForTheStreamAgainAndTheSnapshotFillsIt() {
    var live = LiveReplies()
    live.apply(frame(1, [open(), text(0, "Hello")]))
    let gap = live.apply(frame(3, [text(12, "after a lost frame")]))
    #expect(gap.gap)
    #expect(live.streams[sid]?.text == "Hello", "text past a gap is never stuck on")
    // GET /v1/live?sid= answers with the stream as it stands.
    live.apply(snapshot("Hello, world after a lost frame", seq: 3))
    #expect(live.streams[sid]?.text == "Hello, world after a lost frame")
    // A snapshot older than what is held changes nothing.
    live.apply(snapshot("Hello", seq: 2))
    #expect(live.streams[sid]?.text == "Hello, world after a lost frame")
    // Frames go on from there.
    live.apply(frame(4, [text(31, ".")]))
    #expect(live.streams[sid]?.text == "Hello, world after a lost frame.")
}

@Test func textForAStreamNeverOpenedHereIsAGap() {
    var live = LiveReplies()
    #expect(live.apply(frame(5, [text(10, "late")])).gap)
    #expect(live.streams.isEmpty)
}

@Test func aReSnapshotReplacesEverythingAndKeepsTheOrder() {
    var live = LiveReplies()
    live.apply(frame(1, [open(), text(0, "First")]))
    live.apply(frame(2, [open(), text(0, "Second")], sid: "task:t1/msg_1/1"))
    live.apply(frame(3, [open(), text(0, "Gone soon")], sid: "task:t1/msg_1/2"))
    // A slow client catches up: the hub sends every stream as it stands; one that isn't there is over.
    live.reset([snapshot("Second, longer", seq: 9, sid: "task:t1/msg_1/1"), snapshot("First, longer", seq: 8)])
    #expect(live.streams.count == 2)
    #expect(live.ordered { _ in true }.map(\.text) == ["First, longer", "Second, longer"], "streams keep the order they began in")
    // Frames at or below a stream's snapshot are old.
    #expect(!live.apply(frame(8, [text(13, "!")])).changed)
    #expect(live.apply(frame(10, [text(13, "!")])).changed)
    #expect(live.streams[sid]?.text == "First, longer!")
}

@Test func endStoredAndDrop() {
    var live = LiveReplies()
    let t0 = Date(timeIntervalSince1970: 1000)
    live.apply(frame(1, [open(), text(0, "Hi")]), now: t0)
    live.apply(frame(2, [#"{"op":"end","reason":"done"}"#]), now: t0)
    #expect(live.streams[sid]?.ended == .done)
    let stored = live.apply(frame(3, [#"{"op":"stored"}"#]), now: t0)
    #expect(stored.stored, "the conversation is read again so the stored row can take the live row's place")
    #expect(live.streams[sid]?.storedAt == t0, "the live row stays until the stored row is read")
    // Let go a while later.
    live.apply(frame(4, [open()], sid: "task:t1/msg_2/0"), now: t0.addingTimeInterval(LiveReplies.keepStored + 1))
    #expect(live.streams[sid] == nil)
    live.apply(frame(5, [#"{"op":"drop"}"#], sid: "task:t1/msg_2/0"))
    #expect(live.streams.isEmpty)
    // An op from a newer hub is passed over.
    live.apply(frame(6, [open(), #"{"op":"sparkle"}"#, text(0, "ok")], sid: "task:t1/msg_3/0"))
    #expect(live.streams["task:t1/msg_3/0"]?.text == "ok")
}

@Test func hisStopKeepsWhatArrived() {
    var live = LiveReplies()
    live.apply(frame(1, [open(), text(0, "Half a thou")]))
    live.freeze { $0.owner.taskId == "t1" }
    #expect(live.streams[sid]?.ended == .stopped)
    live.apply(frame(2, [text(11, "ght, and more")]))
    #expect(live.streams[sid]?.text == "Half a thou", "nothing is added after his Stop")
    live.apply(frame(3, [#"{"op":"end","reason":"stopped"}"#]))
    #expect(live.streams[sid]?.ended == .stopped)
}

@Test func aHubThatStartedAgainLeavesNothingOfTheOldOne() {
    var live = LiveReplies()
    live.reset([snapshot("Old hub's text", seq: 900)], epoch: "e1")
    live.freeze { _ in true }
    // The same hub again (a reconnect): what was held carries on.
    live.reset([snapshot("Old hub's text, more", seq: 950)], epoch: "e1")
    #expect(live.streams[sid]?.frozen == true)
    // A new hub: its seq starts over at 0, and nothing of the old hub's is kept.
    live.reset([snapshot("New", seq: 2)], epoch: "e2")
    #expect(live.streams[sid]?.text == "New" && live.streams[sid]?.frozen == false && live.streams[sid]?.seq == 2)
    #expect(live.apply(frame(3, [text(3, " hub")])).changed, "a low seq from the new hub is not taken for an old frame")
    #expect(live.streams[sid]?.text == "New hub")
}

@Test func streamLinesSplitOnNewlinesOnly() async throws {
    // A reply's text can hold U+2028, U+2029 and U+0085; the frame must stay one line.
    let raw = "event: live\r\ndata: {\"s\":\"a\u{2028}b\u{2029}c\u{0085}d\"}\n\ndata: {\"seq\":2}"
    var lines: [String] = []
    for try await line in HubClient.sseLines(ByteStream(bytes: Array(raw.utf8))) { lines.append(line) }
    #expect(lines == ["event: live", "data: {\"s\":\"a\u{2028}b\u{2029}c\u{0085}d\"}", "", "data: {\"seq\":2}"])
}

private struct ByteStream: AsyncSequence, Sendable {
    typealias Element = UInt8
    let bytes: [UInt8]
    struct AsyncIterator: AsyncIteratorProtocol {
        var rest: ArraySlice<UInt8>
        mutating func next() async -> UInt8? { rest.popFirst() }
    }

    func makeAsyncIterator() -> AsyncIterator { AsyncIterator(rest: bytes[...]) }
}

// MARK: The stored row takes the live row's place

private func message(_ id: String, _ from: String, _ text: String) -> ChatMessage {
    ChatMessage(id: id, at: Date(timeIntervalSince1970: 0), from: from, text: text)
}

@MainActor @Test func theOrchestratorsStoredReplyTakesTheLiveRowsPlaceAndIdentity() throws {
    let orchSid = "orch:/msg_9/0"
    let store = HubStore(board: nil, inbox: [])
    store.setLiveStreams([try JSONDecoder().decode(LiveSnapshot.self, from: Data(#"{"sid":"\#(orchSid)","seq":4,"projectId":null,"taskId":null,"chatId":null,"scope":"","kind":"text","name":null,"text":"Kiln is green.","bytes":0,"ended":null}"#.utf8))])
    // He asked; the orchestrator started a task (a step) and is writing its reply.
    let before = [message("m1", "owner", "Is Kiln green?"), message("s1", "step", "Started Kiln")]
    let live = ChatTurn.build(before, graph: nil, live: store.liveRows(.orchestrator))
    #expect(live.map(\.id) == ["m1", orchSid, "work-m1"], "the live row sits where its stored reply will")
    // The stored reply lands with the stream's id.
    let after = before + [message(orchSid, "orchestrator", "Kiln is green.")]
    let stored = ChatTurn.build(after, graph: nil, live: store.liveRows(.orchestrator))
    #expect(stored.map(\.id) == live.map(\.id), "same ids in the same places: nothing moves")
    guard case .reply = stored[1] else { Issue.record("the stored reply is a reply"); return }
    #expect(stored[1].replySource.text == live[1].replySource.text)
    // Another project's orchestrator never shows it.
    #expect(store.liveRows(.projectOrchestrator("kiln")).isEmpty)
}

@MainActor @Test func aWorkersStoredReplyKeepsTheLiveRowsIdentity() {
    let store = HubStore(board: nil, inbox: [])
    store.setLiveStreams([snapshot("Reading the tests.", seq: 2), snapshot("", seq: 3, sid: "task:t1/msg_1/1")])
    #expect(store.liveRows(.chat("c1")).count == 2)
    #expect(store.liveRows(.chat("c2")).isEmpty, "another chat's stream isn't shown here")
    let asked = HubEvent(seq: 10, at: .now, taskId: "t1", kind: "user_message", data: ["text": .string("Fix the parser")])
    let live = TranscriptLine.build(Transcript.items([asked]), events: [asked], live: store.liveRows(.chat("c1")))
    #expect(live.map(\.id) == ["e10", sid, "task:t1/msg_1/1"])
    let reply = HubEvent(seq: 11, at: .now, taskId: "t1", kind: "assistant_text", data: ["text": .string("Reading the tests."), "sid": .string(sid)])
    let stored = TranscriptLine.build(Transcript.items([asked, reply]), events: [asked, reply], live: store.liveRows(.chat("c1")))
    #expect(stored.map(\.id) == live.map(\.id), "the stored reply has the live row's id, in the same place")
    #expect(stored[1].item == .agent(id: 11, text: "Reading the tests.") && stored[1].live == nil)
}

@MainActor @Test func liveRowsChangeOnlyWhenARowDoesNotWithEachPieceOfText() {
    let store = HubStore(board: nil, inbox: [])
    store.applyLive(frame(1, [open(), text(0, "Hel")]))
    let rows = store.liveRows
    let box = rows.first?.box
    store.applyLive(frame(2, [text(3, "lo")]))
    #expect(store.liveRows == rows, "a piece of text changes the row's box, not the list panes read")
    #expect(box?.text == "Hello")
    store.applyLive(frame(3, [#"{"op":"end","reason":"done"}"#]))
    #expect(store.liveRows != rows)
    // A thinking row shows while it lasts; a tool row while its input is written.
    store.applyLive(frame(4, [open("thinking")], sid: "task:t1/msg_1/1"))
    store.applyLive(frame(5, [open("tool", name: "Edit"), #"{"op":"tool","bytes":3277}"#], sid: "task:t1/msg_1/2"))
    #expect(store.liveRows(.chat("c1")).map(\.kind) == [.text, .thinking, .tool])
    #expect(LiveText.toolTitle("Edit", bytes: 3277) == "Writing Edit input… 3.2 KB")
    #expect(LiveText.toolTitle("Bash", bytes: 0) == "Writing Bash input…")
    store.applyLive(frame(6, [#"{"op":"end","reason":"done"}"#], sid: "task:t1/msg_1/1"))
    store.applyLive(frame(7, [#"{"op":"end","reason":"done"}"#], sid: "task:t1/msg_1/2"))
    #expect(store.liveRows(.chat("c1")).map(\.kind) == [.text])
}

@MainActor @Test func aDroppedStreamConnectsAgainAtOnceThenBacksOff() {
    #expect(HubStore.reconnectWait(failures: 1, cap: .seconds(3)) == .zero, "a stream that was up connects again at once")
    #expect(HubStore.reconnectWait(failures: 2, cap: .seconds(3)) == .milliseconds(250))
    #expect(HubStore.reconnectWait(failures: 3, cap: .seconds(3)) == .seconds(3))
    #expect(HubStore.reconnectWait(failures: 2, cap: .milliseconds(20)) == .milliseconds(20), "never past the cap")
}

// MARK: Following the end

@Test func theViewFollowsTheEndOnlyWhileHeIsAtIt() {
    typealias Geo = ScrollFollow.Geometry
    let atEnd = Geo(contentHeight: 1000, visibleBottom: 1000, offset: 400)
    let grown = Geo(contentHeight: 1080, visibleBottom: 1000, offset: 400)
    #expect(ScrollFollow.atBottom(atEnd))
    #expect(ScrollFollow.next(was: true, old: atEnd, new: grown, scrolling: false), "text coming in doesn't move him off the end")
    #expect(ScrollFollow.follows(following: true, scrolling: false, new: grown))
    // A lazy list re-measured rows above: offset and height both moved, far from the end. Not his scroll.
    let remeasured = Geo(contentHeight: 2337, visibleBottom: 1000, offset: 400)
    #expect(ScrollFollow.next(was: true, old: grown, new: remeasured, scrolling: false))
    #expect(ScrollFollow.next(was: true, old: grown, new: Geo(contentHeight: 1400, visibleBottom: 870, offset: 270), scrolling: false))
    // He scrolled up (a drag, or a wheel notch with nothing else changing): new text leaves him where he is.
    let up = Geo(contentHeight: 1000, visibleBottom: 700, offset: 100)
    #expect(!ScrollFollow.next(was: true, old: atEnd, new: up, scrolling: true))
    #expect(!ScrollFollow.next(was: true, old: atEnd, new: up, scrolling: false), "a wheel notch")
    let upGrown = Geo(contentHeight: 1080, visibleBottom: 700, offset: 100)
    #expect(!ScrollFollow.next(was: false, old: up, new: upGrown, scrolling: false))
    #expect(!ScrollFollow.follows(following: false, scrolling: false, new: upGrown))
    #expect(!ScrollFollow.follows(following: true, scrolling: true, new: upGrown), "never pulled away under his finger")
    // He scrolled back down to the end: following again.
    #expect(ScrollFollow.next(was: false, old: up, new: atEnd, scrolling: true))
    // Within the slack of the end still counts as the end.
    #expect(ScrollFollow.atBottom(Geo(contentHeight: 1000, visibleBottom: 980, offset: 380)))
}

// MARK: The stream's lines

@Test func aLiveLineIsAFrameAndAPlainDataLineIsANotice() {
    let f = HubClient.streamLine(event: "live", data: #"{"sid":"orch:/m/0","seq":3,"projectId":null,"taskId":null,"chatId":null,"scope":"","ops":[{"op":"text","at":0,"s":"Hi"}]}"#[...], first: false)
    guard case let .live(frame) = f else { Issue.record("a live frame"); return }
    #expect(frame.ops == [.text(at: 0, s: "Hi")])
    let caught = HubClient.streamLine(event: "live", data: #"{"seq":40,"snapshots":[]}"#[...], first: false)
    #expect(caught == .liveCatchUp(LiveCatchUp(seq: 40, snapshots: [])))
    #expect(HubClient.streamLine(event: "live", data: "not json"[...], first: false) == .ignored, "a live line never becomes a refresh")
    #expect(HubClient.streamLine(event: nil, data: #"{"seq":22}"#[...], first: false) == .notice(.init(seq: 22, epoch: nil, hello: false)))
    let hello = HubClient.streamLine(event: nil, data: #"{"seq":21,"epoch":"e","live":{"epoch":"L","seq":7,"snapshots":[]}}"#[...], first: true)
    #expect(hello == .notice(.init(seq: 21, epoch: "e", hello: true, live: LiveCatchUp(epoch: "L", seq: 7, snapshots: []))))
    let restarted = HubClient.streamLine(event: "live", data: #"{"epoch":"L2","seq":0,"snapshots":[]}"#[...], first: false)
    #expect(restarted == .liveCatchUp(LiveCatchUp(epoch: "L2", seq: 0, snapshots: [])))
}

// MARK: Against a stand-in hub

/// A hub in memory: a board, a stream held open that the test writes lines to, and one live stream to read whole.
private final class LiveStandIn: URLProtocol, @unchecked Sendable {
    struct State {
        var boardReads = 0
        var streamQueries: [String] = []
        var open: [LiveStandIn] = []
        var snapshotReads = 0
    }
    static let state = Mutex(State())
    static let hello = #"data: {"seq":21,"epoch":"e1","live":{"epoch":"L1","seq":4,"snapshots":[{"sid":"orch:/msg_1/0","seq":4,"projectId":null,"taskId":null,"chatId":null,"scope":"","kind":"text","name":null,"text":"Hel","bytes":0,"ended":null}]}}"# + "\n\n"

    static func send(_ text: String) {
        for p in state.withLock({ $0.open }) { p.client?.urlProtocol(p, didLoad: Data(text.utf8)) }
    }

    static func finish() {
        let streams = state.withLock { s in defer { s.open = [] }; return s.open }
        for p in streams { p.client?.urlProtocolDidFinishLoading(p) }
    }

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        func reply(_ code: Int, _ body: String, stream: Bool = false) {
            let head = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
            client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            if !stream { client?.urlProtocolDidFinishLoading(self) }
        }
        switch url.path {
        case "/v1/stream":
            Self.state.withLock { s in
                s.streamQueries.append(url.query ?? "")
                s.open.append(self)
            }
            reply(200, Self.hello, stream: true)
        case "/v1/board":
            Self.state.withLock { $0.boardReads += 1 }
            reply(200, boardJSON)
        case "/v1/live":
            Self.state.withLock { $0.snapshotReads += 1 }
            reply(200, #"{"sid":"orch:/msg_1/0","seq":9,"projectId":null,"taskId":null,"chatId":null,"scope":"","kind":"text","name":null,"text":"Hello, the whole reply so far","bytes":0,"ended":null}"#)
        case "/v1/inbox", "/v1/chat", "/v1/schedules": reply(200, "[]")
        default: reply(404, #"{"error":"not found"}"#)
        }
    }
}

private func waitFor(_ what: String, _ ok: @MainActor () -> Bool) async throws {
    for _ in 0..<400 {
        if await ok() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("timed out waiting for \(what)")
}

@MainActor @Test func liveFramesChangeOnlyTheLiveRowAndAnOldStyleLineStillRefreshes() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [LiveStandIn.self]
    let client = HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config))
    let store = HubStore(client: client)
    store.reconnectDelay = .milliseconds(20)
    defer {
        store.stop()
        LiveStandIn.finish()
    }
    store.watchLive(.orchestrator, true)
    store.start()
    try await waitFor("the hello and its board") { store.board != nil && store.liveRows(.orchestrator).first?.box.text == "Hel" }
    #expect(LiveStandIn.state.withLock { $0.streamQueries } == ["live=orch"], "it asks for the conversations on screen")
    try await Task.sleep(for: .milliseconds(100))
    #expect(LiveStandIn.state.withLock { $0.boardReads } == 1)

    // Frames: the live row grows; nothing else is read.
    LiveStandIn.send("event: live\n" + #"data: {"sid":"orch:/msg_1/0","seq":5,"projectId":null,"taskId":null,"chatId":null,"scope":"","ops":[{"op":"text","at":3,"s":"lo"}]}"# + "\n\n")
    LiveStandIn.send("event: live\n" + #"data: {"sid":"orch:/msg_1/0","seq":6,"projectId":null,"taskId":null,"chatId":null,"scope":"","ops":[{"op":"text","at":5,"s":", the"}]}"# + "\n\n")
    try await waitFor("the frames") { store.liveRows(.orchestrator).first?.box.text == "Hello, the" }
    try await Task.sleep(for: .milliseconds(100))
    #expect(LiveStandIn.state.withLock { $0.boardReads } == 1, "a live frame never reads everything again")

    // A gap: the stream is read whole.
    LiveStandIn.send("event: live\n" + #"data: {"sid":"orch:/msg_1/0","seq":8,"projectId":null,"taskId":null,"chatId":null,"scope":"","ops":[{"op":"text","at":20,"s":" so far"}]}"# + "\n\n")
    try await waitFor("the gap filled") { store.liveRows(.orchestrator).first?.box.text == "Hello, the whole reply so far" }
    #expect(LiveStandIn.state.withLock { $0.snapshotReads } == 1)

    // The old-style line (what every hub sends when something changed) still reads everything.
    LiveStandIn.send(#"data: {"seq":22}"# + "\n\n")
    try await waitFor("the refresh") { LiveStandIn.state.withLock { $0.boardReads } == 2 }

    // His Stop froze the reply. A catch-up from the same hub start (`live.epoch` L1) keeps it frozen; one from a hub
    // that started again (L2, the hello's own database `epoch` unchanged) drops it for the new snapshot.
    store.freezeLive { _ in true }
    let snap = #"{"sid":"orch:/msg_1/0","seq":1,"projectId":null,"taskId":null,"chatId":null,"scope":"","kind":"text","name":null,"text":"New","bytes":0,"ended":null}"#
    LiveStandIn.send("event: live\n" + #"data: {"epoch":"L1","seq":1,"snapshots":["# + snap + "]}\n\n")
    try await Task.sleep(for: .milliseconds(100))
    #expect(store.liveRows(.orchestrator).first?.box.text == "Hello, the whole reply so far", "the same hub start keeps what he stopped")
    LiveStandIn.send("event: live\n" + #"data: {"epoch":"L2","seq":1,"snapshots":["# + snap + "]}\n\n")
    try await waitFor("the new hub's snapshot") { store.liveRows(.orchestrator).first?.box.text == "New" }
    #expect(store.liveState.epoch == "L2")

    // A pane for a project's chat opens: the stream connects again asking for both.
    store.watchLive(.projectOrchestrator("kiln"), true)
    try await waitFor("the second connect") { LiveStandIn.state.withLock { $0.streamQueries.count } == 2 }
    #expect(LiveStandIn.state.withLock { $0.streamQueries.last } == "live=orch,orch:kiln")
}

/// A hub that only records Stops (every other call fails, which a Stop's refresh shrugs off).
private final class StopStandIn: URLProtocol, @unchecked Sendable {
    static let stops = Mutex<[String]>([])

    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let stop = request.httpMethod == "POST" && url.path.hasPrefix("/v1/tasks/") && url.path.hasSuffix("/stop")
        if stop { Self.stops.withLock { $0.append(url.path) } }
        let head = HTTPURLResponse(url: url, statusCode: stop ? 200 : 404, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((stop ? #"{"ok":true}"# : #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor @Test func aWorkerChatsStopEndsItsTurnAndKeepsWhatArrived() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StopStandIn.self]
    let client = HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config))
    let store = HubStore(client: client)
    // Only an open turn with a task has Stop.
    #expect(store.stopTurn(state: .done, task: "t1") == nil)
    #expect(store.stopTurn(state: .waiting, task: "t1") == nil)
    #expect(store.stopTurn(state: .working, task: nil) == nil)
    let stop = try #require(store.stopTurn(state: .working, task: "t1"))
    store.setLiveStreams([snapshot("Half a re", seq: 2)])
    stop()
    #expect(store.liveRows(.chat("c1")).first?.box.text == "Half a re")
    try await waitFor("the stop") { StopStandIn.stops.withLock { $0 } == ["/v1/tasks/t1/stop"] }
    #expect(store.liveState.streams[sid]?.ended == .stopped, "what arrived is frozen at once")
}
