import Foundation
import Synchronization
import Testing
@testable import HecateUI

private func event(_ seq: Int, _ kind: String = "assistant_text", _ data: String = #"{"role":"worker","text":"hi **there**"}"#) throws -> HubEvent {
    let json = #"{"seq":\#(seq),"at":"2026-12-06T10:00:00Z","taskId":"t","kind":"\#(kind)","data":\#(data)}"#
    return try HubJSON.decoder.decode(HubEvent.self, from: Data(json.utf8))
}

@Test func conversationFeedAppendsOnlyNewEvents() throws {
    var feed = ConversationFeed()
    #expect(feed.plan(project: "a", boardSeq: 5) == .full)
    feed.load(project: "a", boardSeq: 5, events: try [event(1), event(3)])
    #expect(feed.items.count == 2)
    #expect(feed.plan(project: "a", boardSeq: 9) == .after(3))
    let before = feed
    let changed = feed.append(boardSeq: 9, events: [])
    #expect(!changed, "nothing new: nothing changes")
    #expect(feed.items == before.items && feed.events == before.events)
    let again = feed.append(boardSeq: 9, events: try [event(3)])
    #expect(!again, "an event already held is not added twice")
    let grew = feed.append(boardSeq: 10, events: try [event(7), event(8, "user_message", #"{"text":"ok"}"#)])
    #expect(grew)
    #expect(feed.events.map(\.seq) == [1, 3, 7, 8])
    #expect(feed.items.map(\.id) == [1, 3, 7, 8])
    #expect(feed.styled[7] != nil, "agent text is styled once and kept")
}

@Test func conversationFeedLaterEventsUpdateEarlierRows() throws {
    var feed = ConversationFeed()
    feed.load(project: "a", boardSeq: 1, events: try [event(1, "tool_use", #"{"role":"worker","name":"Bash","summary":"Run it"}"#)])
    let updated = feed.append(boardSeq: 2, events: try [event(2, "tool_result", #"{"role":"worker","text":"done"}"#)])
    #expect(updated)
    #expect(feed.items == [.tool(id: 1, title: "Run it", result: "done", failed: false)])
}

@Test func conversationFeedProjectSwitchResetAndCap() throws {
    var feed = ConversationFeed()
    feed.load(project: "a", boardSeq: 50, events: try [event(1), event(2)])
    #expect(feed.plan(project: "b", boardSeq: 51) == .full, "another project reads its own conversation")
    #expect(feed.plan(project: "a", boardSeq: 10) == .full, "the hub's seq went backwards: it started over")
    let loaded = feed.apply(.full, project: "b", boardSeq: 51, events: try [event(9)])
    #expect(loaded)
    #expect(feed.project == "b" && feed.events.map(\.seq) == [9], "nothing of project a is left")
    let many = try (1...400).map { try event($0) }
    feed.load(project: "b", boardSeq: 60, events: many)
    #expect(feed.events.count == ConversationFeed.cap && feed.events.first?.seq == 101)
    let slid = feed.append(boardSeq: 61, events: try [event(401)])
    #expect(slid)
    #expect(feed.events.count == ConversationFeed.cap && feed.events.first?.seq == 102 && feed.events.last?.seq == 401)
    #expect(feed.styled.count == ConversationFeed.cap, "styled text of rows that left the window is dropped")
}

@Test func conversationFeedDropsALateReadForAProjectItLeft() throws {
    var feed = ConversationFeed()
    feed.load(project: "b", boardSeq: 5, events: try [event(4)])
    let changed = feed.apply(.after(1), project: "a", boardSeq: 6, events: try [event(5)])
    #expect(!changed)
    #expect(feed.project == "b" && feed.events.map(\.seq) == [4])
}

@Test func aSentCommentsAgeIsWorkedOutFromTheClockItIsGiven() {
    let sent = Date(timeIntervalSince1970: 1_000_000)
    #expect(CommentCard.sentDetail(sent, now: sent.addingTimeInterval(30)) == "Sent · Just now")
    #expect(CommentCard.sentDetail(sent, now: sent.addingTimeInterval(125)) == "Sent · 2 min ago")
    #expect(CommentCard.sentDetail(sent, now: sent.addingTimeInterval(3 * 3600)) == "Sent · 3 h ago")
    #expect(CommentCard.sentDetail(nil, now: sent) == "Sent")
}

@Test func aFailedReadIsTriedAgainWithBackoffUntilItWorks() async {
    #expect((0...7).map { ConversationFeed.backoff(after: $0) } == [1, 2, 4, 8, 16, 30, 30, 30].map { .seconds($0) })
    let waits = Mutex<[Duration]>([])
    let tries = Mutex(0)
    let got = await ConversationFeed.retrying(sleep: { d in waits.withLock { $0.append(d) } }) { () -> ConversationFeed.Attempt<String> in
        tries.withLock { n in n += 1; return n < 4 ? .retry : .done("events") }
    }
    #expect(got == "events")
    #expect(tries.withLock { $0 } == 4)
    #expect(waits.withLock { $0 } == [.seconds(1), .seconds(2), .seconds(4)])
}

@Test func onlyNetworkErrorsAndServerErrorsAreRetried() {
    #expect(ConversationFeed.shouldRetry(URLError(.notConnectedToInternet)))
    #expect(ConversationFeed.shouldRetry(URLError(.timedOut)))
    #expect(ConversationFeed.shouldRetry(HubClient.Failure.http(500, "")))
    #expect(ConversationFeed.shouldRetry(HubClient.Failure.http(503, "")))
    for code in [400, 401, 403, 404] { #expect(!ConversationFeed.shouldRetry(HubClient.Failure.http(code, "")), "\(code) won't change by asking again") }
    #expect(!ConversationFeed.shouldRetry(DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: ""))))
}

@Test func aRefusedReadIsNotTriedAgain() async {
    let tries = Mutex(0)
    let got = await ConversationFeed.retrying(sleep: { _ in }) { () -> ConversationFeed.Attempt<Int> in
        tries.withLock { $0 += 1 }
        return .giveUp
    }
    #expect(got == nil)
    #expect(tries.withLock { $0 } == 1)
}

@Test func aReadThatKeepsFailingStopsWhenTheViewMovesOn() async {
    let tries = Mutex(0)
    let task = Task {
        await ConversationFeed.retrying(sleep: { _ in try? await Task.sleep(for: .milliseconds(5)) }) { () -> ConversationFeed.Attempt<Int> in
            tries.withLock { $0 += 1 }
            return .retry
        }
    }
    try? await Task.sleep(for: .milliseconds(60))
    task.cancel()
    #expect(await task.value == nil)
    let after = tries.withLock { $0 }
    try? await Task.sleep(for: .milliseconds(40))
    #expect(tries.withLock { $0 } == after, "no more tries once cancelled")
}

@Test func everySentCommentCardCarriesItsTimeSoItsAgeTicks() throws {
    let c = try HubJSON.decoder.decode(SentComment.self, from: Data(#"{"id":"c1","on":"task","text":"Kiln: keep this","createdAt":"2026-12-06T10:00:00Z"}"#.utf8))
    #expect(c.createdAt != nil)
    #expect(CommentCard.sent(author: "You", c).sentAt == c.createdAt)
}

@Test func aNewHubIdMeansAFullReadEvenWhenItsSeqIsAboveTheSavedOne() throws {
    var feed = ConversationFeed()
    feed.load(project: "a", boardSeq: 5, epoch: "hub-1", events: try [event(1), event(3)])
    #expect(feed.plan(project: "a", boardSeq: 9, epoch: "hub-1") == .after(3))
    #expect(feed.plan(project: "a", boardSeq: 9, epoch: "hub-2") == .full, "the hub started over and happens to be above 5")
    _ = feed.apply(.full, project: "a", boardSeq: 9, epoch: "hub-2", events: try [event(2), event(4)])
    #expect(feed.events.map(\.seq) == [2, 4], "what was held is replaced")
    #expect(feed.plan(project: "a", boardSeq: 10, epoch: "hub-2") == .after(4))
    var old = ConversationFeed()
    old.load(project: "a", boardSeq: 5, events: try [event(1)])
    #expect(old.plan(project: "a", boardSeq: 6, epoch: nil) == .after(1), "a hub that sends no id reads as before")
}
