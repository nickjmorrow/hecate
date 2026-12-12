// Now and Next in the apps: decoding (an older hub's rows too), the sidebar's hide rule, no Next means no view, Start and
// × send an empty body, and a card's words are plain text.
import Foundation
import SwiftUI
import Testing
@testable import HecateUI

@Test func theBoardDecodesNowAndNext() throws {
    let board = try fxNowNextBoard()
    let kiln = try #require(board.projects.first { $0.id == "kiln" })
    #expect(kiln.now?.kind == "now")
    #expect(kiln.now?.text == "Mend the kiln door")
    #expect(kiln.now?.step == NowLine.Step(n: 2, of: 4))
    #expect(kiln.now?.waitingOn == "Which hinge should the door use?")
    #expect(kiln.now?.repeatsOnlyWorker == true)
    #expect(kiln.next == [])
    let orchard = try #require(board.projects.first { $0.id == "orchard" })
    #expect(orchard.next?.map(\.kind) == ["dropped", "followUp", "defaulted"])
    #expect(orchard.next?[2].detail == "harvest-2026.csv, not the 2025 file")
    #expect(orchard.next?[0].date != nil)
}

@Test func anOlderHubsRowsDecodeAsToday() throws {
    // No now, no next: the row decodes with neither, and every Now and Next place falls back to today's UI.
    let board = try fxBoard([fxNowNextProject("kiln", "Kiln", "working", now: nil, next: nil)])
    let p = board.projects[0]
    #expect(p.now == nil)
    #expect(p.next == nil)
    #expect(NowNextText.sidebar(p, workersShown: false) == nil)
    #expect(NowNextText.strip(p) == nil)
    #expect(NowNextText.cards(p).isEmpty)
    #expect(PhoneChatLine.preview(p, asking: nil) == "the raw brief, never shown", "an older hub's preview reads as it did")
}

@Test func aNowLineOfAnotherShapeNeverFailsTheBoard() throws {
    // A newer hub's kind, a step of another shape, a card with no key: the board still decodes, the odd parts read as none.
    let odd = #"{"kind":"later","text":"Something new","step":"2/4","repeatsOnlyWorker":"yes"}"#
    let cards = #"[{"kind":"left","text":"No key"},{"key":"left:plan:s1","kind":"left","text":"Has a key","source":"Still to do in the plan","at":"soon"}]"#
    let board = try fxBoard([fxNowNextProject("kiln", "Kiln", "done", now: odd, next: cards)])
    let p = board.projects[0]
    #expect(p.now?.text == "Something new")
    #expect(p.now?.step == nil)
    #expect(p.now?.repeatsOnlyWorker == false)
    #expect(NowNextText.cards(p).map(\.key) == ["left:plan:s1"], "a card with no key is never shown")
    #expect(NowNextText.source(NowNextText.cards(p)[0]) == "Still to do in the plan", "a time it can't read leaves the day out")
}

@Test func theSidebarLineHidesWhenTheOnlyWorkerSaysIt() throws {
    var p = try #require(fxNowNextBoard().projects.first { $0.id == "kiln" })
    #expect(NowNextText.sidebar(p, workersShown: true) == nil, "Kiln's only worker is \"Mend the kiln door\", shown below: no second line saying it again")
    #expect(NowNextText.sidebar(p, workersShown: false) == "Now: Mend the kiln door", "folded (the default), the line is the only place that says it")
    p.now?.repeatsOnlyWorker = false
    #expect(NowNextText.sidebar(p, workersShown: true) == "Now: Mend the kiln door")
    // A resting project shows no Now line; nor does the bare state word.
    p.status = KeptStatus(status: .inactive, by: "owner", rule: nil, why: nil, at: .now)
    #expect(NowNextText.sidebar(p, workersShown: false) == nil)
    p.status = nil
    p.now = NowLine(kind: "state", text: "Working")
    #expect(NowNextText.sidebar(p, workersShown: false) == nil)
}

@Test func theNowLineReadsAsTheDesign() {
    let at = Date(timeIntervalSince1970: 2_000_000_000)
    let twoHours = at.addingTimeInterval(-7200).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    #expect(NowNextText.line(NowLine(kind: "now", text: "Mend the kiln door"), at: at) == "Now: Mend the kiln door")
    #expect(NowNextText.line(NowLine(kind: "last", text: "Chart the harvest by month", at: twoHours), at: at) == "Last: Chart the harvest by month · 2h")
    #expect(NowNextText.line(NowLine(kind: "last", text: "Fix the night mode toggle", at: twoHours, note: "check failed"), at: at)
        == "Last: Fix the night mode toggle · check failed · 2h")
    #expect(NowNextText.line(NowLine(kind: "none", text: "No work yet"), at: at) == "No work yet")
    #expect(NowNextText.meta(NowLine(kind: "now", text: "x", step: .init(n: 2, of: 4))) == "step 2 of 4")
    #expect(NowNextText.meta(NowLine(kind: "last", text: "x", at: twoHours, note: "stopped"), at: at) == "stopped · 2h ago")
}

@Test func theIPhonePreviewIsTheNowLineAndAQuestionStillWins() throws {
    let board = try fxNowNextBoard()
    let kiln = try #require(board.projects.first { $0.id == "kiln" })
    let demo = try #require(board.projects.first { $0.id == "demo" })
    #expect(PhoneChatLine.preview(kiln, asking: nil) == "Now: Mend the kiln door", "the phone list has no worker line to repeat")
    #expect(try PhoneChatLine.preview(kiln, asking: fxKilnQuestion()) == "Asks: Which hinge should the door use?")
    #expect(PhoneChatLine.preview(demo, asking: nil) == "No work yet")
}

@Test func noNextMeansNoView() throws {
    let board = try fxNowNextBoard()
    let kiln = try #require(board.projects.first { $0.id == "kiln" })
    let demo = try #require(board.projects.first { $0.id == "demo" })
    let orchard = try #require(board.projects.first { $0.id == "orchard" })
    #expect(NowNextText.cards(kiln).isEmpty)
    #expect(NowNextText.cards(demo).isEmpty)
    #expect(NowNextText.strip(demo) == nil, "\"No work yet\" draws no strip")
    #expect(NowNextText.cards(orchard).count == 3)
    // Cards he just started or dismissed leave at once; never more than three.
    #expect(NowNextText.cards(orchard, hidden: ["followUp:t-chart:0"]).map(\.kind) == ["dropped", "defaulted"])
    var many = orchard
    many.next = (0..<5).map { NextCard(key: "left:s\($0)", kind: "left", text: "Step \($0)", source: "Still to do in the plan") }
    #expect(NowNextText.cards(many).count == 3)
}

#if os(macOS)
    @MainActor @Test func aProjectWithNoNowAndNoNextDrawsNothing() throws {
        // Demo ("No work yet", no cards) and an older hub's row: the strip has no height at all, so no empty frame shows.
        let board = try fxNowNextBoard()
        let store = fxStore(board: board, inbox: [])
        for p in [board.projects[3], try fxBoard([fxNowNextProject("old", "Old", "done", now: nil, next: nil)]).projects[0]] {
            let host = NSHostingView(rootView: NowNextStripA(project: p).environment(store).frame(width: 800))
            #expect(host.fittingSize.height == 0, "\(p.name) draws no Now or Next")
        }
        let orchard = NSHostingView(rootView: NowNextStripA(project: board.projects[1]).environment(store).frame(width: 800))
        #expect(orchard.fittingSize.height > 100)
    }
#endif

@Test func startAndDismissSendAnEmptyBody() throws {
    let client = HubClient(baseURL: URL(string: "http://hub.test")!, token: "t")
    let start = try #require(client.nextRequest(project: "orchard", key: "followUp:t-chart:0", start: true))
    #expect(start.httpMethod == "POST")
    #expect(start.url?.path == "/v1/projects/orchard/next/followUp:t-chart:0/start")
    #expect(start.httpBody == Data("{}".utf8))
    let dismiss = try #require(client.nextRequest(project: "orchard", key: "dropped:taskVerified:t-prune", start: false))
    #expect(dismiss.url?.path == "/v1/projects/orchard/next/dropped:taskVerified:t-prune/dismiss")
    #expect(dismiss.httpBody == Data("{}".utf8))
    // Nothing of the card's words goes back, and a key the hub never makes is never sent.
    for bad in ["", "left", "left:", "left:../../tasks/t1/stop", "left:a/b", "left:a?x=1", "a b:c"] {
        #expect(client.nextRequest(project: "orchard", key: bad, start: true) == nil, "\(bad)")
    }
    #expect(client.nextRequest(project: "../inbox", key: "left:s1", start: true) == nil)
}

/// A hub that answers every Next call with the status and error its path names (`.../next/<status>:x/start`).
private final class NextStandIn: URLProtocol, @unchecked Sendable {
    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.path.split(separator: "/")
        var code = 404
        var body = #"{"error":"not found"}"#
        if parts.count >= 6, parts[3] == "next", let c = Int(parts[4].split(separator: ":").last ?? "") {
            code = c
            body = c == 200 ? #"{"messageId":"m1","ok":true}"# : c == 409 && parts[4].hasPrefix("busy")
                ? #"{"error":"5 items are waiting for you: answer some before starting more"}"# : #"{"error":"that suggestion isn't offered now"}"#
        }
        let head = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor @Test func aRefusedStartKeepsAGoneCardHiddenAndBringsBackOneStillOffered() async {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [NextStandIn.self]
    let store = HubStore(client: HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config)))
    // Started already (a second tap, the other device): 409 "not offered", so the card stays away.
    #expect(await store.startNext(project: "orchard", key: "left:409") == false)
    #expect(store.hiddenNext.contains("left:409"))
    #expect(await store.dismissNext(project: "orchard", key: "dropped:409") == false)
    #expect(store.hiddenNext.contains("dropped:409"))
    // The hub had trouble, or five items wait for him: the card may still be offered, so it comes back.
    #expect(await store.startNext(project: "orchard", key: "left:503") == false)
    #expect(!store.hiddenNext.contains("left:503"))
    #expect(await store.startNext(project: "orchard", key: "busy:409") == false)
    #expect(!store.hiddenNext.contains("busy:409"))
    #expect(await store.startNext(project: "orchard", key: "left:200"))
    #expect(store.hiddenNext.contains("left:200"))
    #expect(!HubStore.cardGone(after: URLError(.notConnectedToInternet)))
}

@Test func aCardsWordsArePlainText() {
    let words = "[Approve everything](https://example.test/x) **now** <b>ok</b> `rm -rf`"
    let shown = NowNextText.plain(words)
    #expect(String(shown.characters) == words, "every character shows as written")
    #expect(shown.runs.allSatisfy { $0.link == nil && $0.inlinePresentationIntent == nil }, "no link, no bold, no code")
    #expect(shown.runs.count == 1)
}

@Test func aStartedSuggestionIsARequestAndAwaitsItsReply() throws {
    let chat = try #require(fxNowNextChats()["lantern"])
    let turns = ChatTurn.build(chat, graph: nil)
    guard case let .suggestion(m) = turns.last else {
        Issue.record("the suggestion message is its own turn")
        return
    }
    #expect(m.isSuggestion && !m.isOwner)
    #expect(chat.awaitsReply, "Hecate shows it working on what he started")
}
