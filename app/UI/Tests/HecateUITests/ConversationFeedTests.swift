import Foundation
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
