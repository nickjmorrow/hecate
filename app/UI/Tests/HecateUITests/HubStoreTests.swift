import Foundation
import Observation
import Synchronization
import Testing
@testable import HecateUI

@Test func hubDatesParseWithAndWithoutFractionalSeconds() {
    let a = HubJSON.parse("2026-12-06T04:26:40.123Z")
    let b = HubJSON.parse("2026-12-06T04:26:40Z")
    #expect(a != nil && b != nil)
    #expect(abs(a!.timeIntervalSince(b!) - 0.123) < 0.001)
    #expect(HubJSON.parse("2026-12-06T05:26:40+01:00") == b)
    #expect(HubJSON.parse("2026-12-06T05:26:40.123+01:00") == a)
    #expect(HubJSON.parse("yesterday") == nil)
}

@Test func aBoardReadAgainIsTheSameUnlessSomethingShownChanged() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    var later = board
    later.at = board.at.addingTimeInterval(1)
    later.runner.lastSeen = board.runner.lastSeen?.addingTimeInterval(1)
    #expect(later != board)
    #expect(later.sameShown(as: board))
    var moved = later
    moved.seq += 1
    #expect(!moved.sameShown(as: board))
    var offline = later
    offline.runner.online = false
    #expect(!offline.sameShown(as: board))
    #expect(!board.sameShown(as: nil))
}

@MainActor @Test func theMinuteRefreshPutsTheBoardInEvenWhenNothingShownChanged() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    var later = board
    later.at = board.at.addingTimeInterval(60)
    #expect(later.sameShown(as: board))
    let store = HubStore(board: board, inbox: [])
    let redrawn = Mutex(false)
    withObservationTracking { _ = store.board } onChange: { redrawn.withLock { $0 = true } }
    store.adopt(later, force: false)
    #expect(!redrawn.withLock { $0 }, "an ordinary refresh leaves an unchanged board alone")
    store.adopt(later, force: true)
    #expect(redrawn.withLock { $0 }, "the minute refresh redraws the views reading it")
    #expect(store.board?.at == later.at)
}

// MARK: Stream reconnect catch-up, against a stand-in hub (Kiln's conversation)

/// A hub in memory behind URLProtocol: a board, events, and a stream held open until a test drops it.
private final class StandInHub: URLProtocol, @unchecked Sendable {
    struct State {
        var seq = 21
        var epoch = "epoch-a"
        var events: [Int] = [20, 21]
        var boardReads = 0
        var connects = 0
        var open: [StandInHub] = []
        /// How many of the next board reads fail with a 503 (the hub is reloading).
        var failBoards = 0
    }
    static let state = Mutex(State())

    static func reset() { state.withLock { $0 = State() } }
    static func dropStreams() {
        let streams = state.withLock { s in defer { s.open = [] }; return s.open }
        for p in streams { p.client?.urlProtocolDidFinishLoading(p) }
    }
    /// The hub's keep-alive on every open stream (server.ts writes ": ping" every 15 s).
    static func ping() {
        let streams = state.withLock { $0.open }
        for p in streams { p.client?.urlProtocol(p, didLoad: Data(": ping\n\n".utf8)) }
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
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        switch url.path {
        case "/v1/stream":
            let s = Self.state.withLock { s in s.connects += 1; s.open.append(self); return s }
            reply(200, "data: {\"seq\":\(s.seq),\"epoch\":\"\(s.epoch)\"}\n\n", stream: true)
        case "/v1/board":
            let (s, fail) = Self.state.withLock { s in
                s.boardReads += 1
                defer { if s.failBoards > 0 { s.failBoards -= 1 } }
                return (s, s.failBoards > 0)
            }
            if fail { return reply(503, #"{"error":"reloading"}"#) }
            let json = boardJSON.replacingOccurrences(of: "\"seq\":21,", with: "\"seq\":\(s.seq),\"epoch\":\"\(s.epoch)\",")
            reply(200, json)
        case "/v1/inbox", "/v1/chat", "/v1/schedules": reply(200, "[]")
        case "/v1/projects/demo/events":
            let all = Self.state.withLock { $0.events }
            let after = query.first { $0.name == "after" }?.value.flatMap(Int.init)
            let sent = all.filter { after == nil || $0 > after! }
            let rows = sent.map { #"{"seq":\#($0),"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"assistant_text","data":{"text":"Kiln step \#($0)"}}"# }
            reply(200, "[" + rows.joined(separator: ",") + "]")
        default: reply(404, #"{"error":"not found"}"#)
        }
    }
}

/// The stand-in hub sends no pings, so its streams are silent after the hello. The CI runner can stall for over a
/// minute (no line of output for 100 s): past the app's 45 s idle time the stream counts as dropped, and that failed
/// stream is read for at once and again on the next hello, a read no test counted on. Only the test of that timeout
/// shortens it; the others set it, and the minute's refresh, out of reach.
@MainActor private func standInStore(streamIdle: TimeInterval = 3600) -> (HubStore, HubClient) {
    StandInHub.reset()
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [StandInHub.self]
    var client = HubClient(baseURL: URL(string: "http://kiln.test")!, token: "t", session: URLSession(configuration: config))
    client.streamIdle = streamIdle
    let store = HubStore(client: client)
    store.reconnectDelay = .milliseconds(20)
    // A slow CI runner can take over a minute here: the minute's refresh would be a read no connect asked for.
    store.minuteEvery = .seconds(3600)
    return (store, client)
}

private func until(_ what: String, _ ok: @MainActor () -> Bool) async throws {
    for _ in 0..<400 {
        if await ok() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("timed out waiting for \(what)")
}

/// The stream drops (sleep and wake, or the hub reloading onto a new version) and comes back with the hub changed.
@MainActor private func reconnectCatchUp(newEpoch: String?, newSeq: Int, newEvents: [Int]) async throws {
    let (store, client) = standInStore()
    defer { store.stop() }
    store.start()
    try await until("the first connect") { StandInHub.state.withLock { $0.connects == 1 } && store.live && store.board != nil }
    // An open conversation holds what it read at first.
    var feed = ConversationFeed()
    let first = try #require(await ConversationFeed.fetch(feed.plan(project: "demo", boardSeq: store.board!.seq, epoch: store.board!.epoch), client: client, project: "demo"))
    _ = feed.apply(first.0, project: "demo", boardSeq: store.board!.seq, epoch: store.board!.epoch, events: first.1)
    #expect(feed.events.map(\.seq) == [20, 21])
    try await Task.sleep(for: .milliseconds(150))
    #expect(StandInHub.state.withLock { $0.boardReads } == 1, "the hello that repeats what was just read asks for nothing more")

    StandInHub.state.withLock { s in
        s.seq = newSeq
        s.events = newEvents
        if let newEpoch { s.epoch = newEpoch }
    }
    StandInHub.dropStreams()
    try await until("the second connect and its board") { StandInHub.state.withLock { $0.connects == 2 } && store.board?.seq == newSeq }
    try await Task.sleep(for: .milliseconds(150))
    // One board read per connect: a slow CI runner may drop and reconnect once more, which is its own refresh; a second
    // read for the line that follows a connect is still an extra and fails here.
    let (reads, connects) = StandInHub.state.withLock { ($0.boardReads, $0.connects) }
    #expect(reads == connects, "one refresh for the reconnect, not one for the line that follows it")
    #expect(store.live)

    let board = try #require(store.board)
    let plan = feed.plan(project: "demo", boardSeq: board.seq, epoch: board.epoch)
    let read = try #require(await ConversationFeed.fetch(plan, client: client, project: "demo"))
    let changed = feed.apply(read.0, project: "demo", boardSeq: board.seq, epoch: board.epoch, events: read.1)
    #expect(changed)
    #expect(feed.events.map(\.seq) == newEvents, "the conversation is exactly the new hub's: nothing of the old one is left")
}

@Suite(.serialized) @MainActor struct StreamReconnectTests {
/// One test over both cases, so they run one after the other (the stand-in hub's state is shared).
@MainActor @Test(.serialized, arguments: [
    (newEpoch: String?.none, newSeq: 25, newEvents: [20, 21, 23, 25]), // after sleep and wake: the same hub, further on
    (newEpoch: "epoch-b", newSeq: 24, newEvents: [22, 24]), // started over, seq above the old one: only the id says so
    (newEpoch: "epoch-c", newSeq: 3, newEvents: [1, 3]), // started over, seq below the old one
])
func afterAStreamDropTheStoreRefreshesOnceAndAnOpenConversationCatchesUp(newEpoch: String?, newSeq: Int, newEvents: [Int]) async throws {
    try await reconnectCatchUp(newEpoch: newEpoch, newSeq: newSeq, newEvents: newEvents)
}

/// The hub reloads: the stream drops, and the first board read after it fails while the hub is still starting. A board
/// that matches the new hello would be stale; the store must end up with the new hub's board anyway.
@MainActor @Test func aBoardReadThatFailsWhileTheHubReloadsIsReadAgain() async throws {
    let (store, _) = standInStore()
    defer { store.stop() }
    store.start()
    try await until("the first board") { StandInHub.state.withLock { $0.connects == 1 } && store.board?.seq == 21 }
    StandInHub.state.withLock { s in
        s.seq = 30
        s.epoch = "epoch-b"
        s.failBoards = 1
    }
    StandInHub.dropStreams()
    try await until("the new hub's board") { store.board?.seq == 30 && store.board?.epoch == "epoch-b" }
    #expect(StandInHub.state.withLock { $0.boardReads } >= 3, "the failed read was tried again")
}

/// Back after a while: the minute's read runs the moment the Mac wakes, before the network is up, and fails. The stream
/// is still up and the hub has nothing new to say, so no notice comes to read again. The failed read alone made the app
/// offline (Send and Enter off) until the next minute; it must be read again soon and Send come back.
@MainActor @Test func aReadThatFailsWhileTheStreamIsUpIsReadAgainSoSendComesBack() async throws {
    let (store, _) = standInStore()
    defer { store.stop() }
    store.start()
    try await until("the first board") { StandInHub.state.withLock { $0.connects == 1 } && store.live && store.board != nil }
    try await Task.sleep(for: .milliseconds(100))
    StandInHub.state.withLock { $0.failBoards = 1 }
    await store.refreshOnce(force: true)
    #expect(store.unreachable, "the failed read says the hub can't be reached")
    try await until("the read tried again") { !store.unreachable }
    #expect(store.readError == nil)
    #expect(StandInHub.state.withLock { $0.connects } == 1, "the stream stayed up: only the read was tried again")
}

/// Back from sleep, the Mac can hold a stream the hub closed long ago: no line, no ping and no end. One that brings
/// nothing for the idle time counts as dropped and connects again; one the hub keeps pinging stays.
@MainActor @Test func aStreamThatGoesSilentConnectsAgainAndOneThatPingsStays() async throws {
    let (store, _) = standInStore(streamIdle: 0.5)
    defer { store.stop() }
    store.start()
    try await until("the first connect") { StandInHub.state.withLock { $0.connects == 1 } && store.live && store.board != nil }
    for _ in 0..<15 {
        StandInHub.ping()
        try await Task.sleep(for: .milliseconds(100))
    }
    #expect(StandInHub.state.withLock { $0.connects } == 1, "a stream the hub keeps pinging is left alone")
    try await until("the silent stream connected again") { StandInHub.state.withLock { $0.connects } >= 2 }
    try await until("live again") { store.live }
}
}
