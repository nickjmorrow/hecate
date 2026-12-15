// The Ideas page: decoding the hub's ideas (a shape this build can't read never hides the rest), the words on a card, the
// empty-body requests, a stand-in hub for Approve, Dismiss, a 409 and Run now, and an approved idea as a Next card.
// Made-up data only (Kiln, Orchard, Lantern).
import Foundation
import SwiftUI
import Testing
@testable import HecateUI

/// Six ideas as GET /v1/ideas sends them: three waiting, two approved, one dismissed.
func fxIdeasJSON() -> String {
    /// `name` is the project's name (its id is that in lower case); `tag` is the size and the state.
    func idea(_ id: String, _ role: String, _ name: String, _ title: String, _ why: String, _ evidence: String, _ tag: (size: String, state: String),
              days: Double) -> String {
        """
        {"id":"\(id)","role":"\(role)","projectId":"\(name.lowercased())","project":"\(name)","runId":"run-1","title":\(fxStr(title)),"why":\(fxStr(why)),
         "evidence":[\(evidence)],"size":"\(tag.size)","state":"\(tag.state)","createdAt":"\(fxAgo(days * 1440))","decidedAt":null}
        """
    }
    return """
    {"paused":false,"ideas":[
     \(idea("i-curve", "pm", "Kiln", "Show the firing schedule as a curve, not a table",
            "Fourteen ramp steps are listed as rows; the peak temperature sits below the fold on the firing screen.",
            #"{"kind":"code","file":"Firing/ScheduleList.swift","line":88}"#, ("S", "new"), days: 1)),
     \(idea("i-rows", "pm", "Orchard", "Group trees into rows for faster harvest entry",
            "Each pick is entered tree by tree. Three similar orchard apps enter a whole row at once.",
            #"{"kind":"web","url":"https://example.com/orchard-apps/rows"},{"kind":"code","file":"Harvest/EntryView.swift","line":52}"#, ("M", "new"), days: 3)),
     \(idea("i-glaze", "engineer", "Kiln", "Show a failed glaze save instead of dropping it",
            "A save error is swallowed, so an edit can vanish without a trace.",
            #"{"kind":"code","file":"Glaze/GlazeStore.swift","line":41},{"kind":"history","seq":212,"eventKind":"task_failed"}"#, ("S", "new"), days: 0)),
     \(idea("i-night", "pm", "Lantern", "Night mode follows sunset", "The toggle is manual, and he forgets it.",
            #"{"kind":"code","file":"Settings/Appearance.swift","line":19}"#, ("S", "approved"), days: 5)),
     \(idea("i-backup", "engineer", "Orchard", "Back up the harvest database nightly", "One file holds every season, with no copy.",
            #"{"kind":"code","file":"Store/HarvestDB.swift","line":12}"#, ("M", "approved"), days: 6)),
     \(idea("i-sync", "engineer", "Lantern", "Log failed scene syncs", "A failed sync leaves no trace.",
            #"{"kind":"history","seq":77,"eventKind":"task_failed"}"#, ("S", "dismissed"), days: 9))
    ]}
    """
}

func fxIdeas() throws -> [Idea] { try fxDecode(IdeasFeed.self, fxIdeasJSON()).ideas }

@Test func theIdeasFeedDecodesAndSkipsWhatItCannotRead() throws {
    let ideas = try fxIdeas()
    #expect(ideas.map(\.id) == ["i-curve", "i-rows", "i-glaze", "i-night", "i-backup", "i-sync"])
    #expect(ideas[0].evidence == [.code(file: "Firing/ScheduleList.swift", line: 88)])
    #expect(ideas[2].evidence.last == .history(seq: 212, eventKind: "task_failed"))
    #expect(ideas[3].nextKey == "idea:i-night")
    // A newer hub: an evidence kind this build doesn't know, one idea with no title, and no `paused`.
    let odd = """
    {"ideas":[{"id":"a","role":"pm","projectId":"kiln","project":"Kiln","title":"Keep","why":"w","evidence":[{"kind":"ui","hash":"x"},{"kind":"code","file":"A.swift","line":1}],
               "size":"S","state":"new","createdAt":"2026-12-09T10:00:00.000Z","decidedAt":null},
              {"id":"b","role":"pm","projectId":"kiln","project":"Kiln","why":"no title","evidence":[],"size":"S","state":"new","createdAt":"2026-12-09T10:00:00.000Z"}]}
    """
    let feed = try fxDecode(IdeasFeed.self, odd)
    #expect(feed.ideas.map(\.id) == ["a"])
    #expect(feed.ideas[0].evidence == [.other, .code(file: "A.swift", line: 1)])
    #expect(!feed.paused)
    #expect(IdeasText.evidence(.other) == nil, "an evidence kind it doesn't know is left out of the card")
}

@Test func aCardsWordsAreWhatTheHubHolds() throws {
    let ideas = try fxIdeas()
    let now = Date.now
    #expect(IdeasText.evidence(ideas[0].evidence[0])?.tag == "code")
    #expect(IdeasText.evidence(ideas[0].evidence[0])?.text == "Firing/ScheduleList.swift:88")
    #expect(IdeasText.evidence(ideas[2].evidence[1])?.text == "Event 212, task_failed")
    // A web address shows its host only; a markdown link in it is never a link.
    #expect(IdeasText.evidence(ideas[1].evidence[0])?.text == "example.com")
    #expect(IdeasText.evidence(.web(url: "[x](https://evil.test)"))?.text == "[x](https://evil.test)")
    #expect(IdeasText.age(now.addingTimeInterval(-3 * 86400 - 60), now: now) == "3 days ago")
    #expect(IdeasText.age(now.addingTimeInterval(-90000), now: now) == "1 day ago")
    #expect(IdeasText.age(now, now: now) == "today")
    #expect(IdeasText.role(ideas[0]) == "Product" && IdeasText.role(ideas[2]) == "Engineer")
    let spoken = IdeasText.spoken(ideas[2], now: now)
    for part in ["Kiln", "Engineer", "size S", "Show a failed glaze save", "swallowed", "code: Glaze/GlazeStore.swift:41", "today"] {
        #expect(spoken.contains(part), "\(part)")
    }
}

@Test func filtersKeepNewestFirstAndOnlyWhatIsAsked() throws {
    let waiting = try fxIdeas().filter { $0.state == "new" }
    #expect(IdeasText.filter(waiting, role: nil, project: nil).map(\.id) == ["i-glaze", "i-curve", "i-rows"])
    #expect(IdeasText.filter(waiting, role: .pm, project: nil).map(\.id) == ["i-curve", "i-rows"])
    #expect(IdeasText.filter(waiting, role: nil, project: "kiln").map(\.id) == ["i-glaze", "i-curve"])
    #expect(IdeasText.filter(waiting, role: .engineer, project: "orchard").isEmpty)
}

@Test func aRoleRunsOnlyOnProjectsNotSetAside() throws {
    let board = try fxBoard([
        fxNowNextProject("kiln", "Kiln", "working", now: nil),
        fxNowNextProject("orchard", "Orchard", "done", now: nil, status: "paused"),
        fxNowNextProject("lantern", "Lantern", "done", now: nil, status: "archived"),
        fxNowNextProject("demo", "Demo", "done", now: nil, status: "working"),
    ])
    #expect(IdeasText.runnable(board.projects).map(\.name) == ["Kiln", "Demo"])
}

@Test func theIdeasPageIsAScreenOfItsOwn() {
    #expect(AppTab(url: URL(string: "hecate://open?tab=ideas")!) == .ideas)
    #if os(macOS)
        #expect(MacPick(saved: MacPick.tab(.ideas).saved) == .tab(.ideas))
    #endif
    #expect(PhoneTab.opening(.ideas).0 == .more && PhoneTab.opening(.ideas).1 == .ideas, "on the iPhone it opens inside More")
}

@Test func approveDismissAndRunNowSendAnEmptyBody() throws {
    let client = HubClient(baseURL: URL(string: "http://hub.test")!, token: "t")
    let approve = try #require(client.ideaRequest("i-curve", approve: true))
    #expect(approve.httpMethod == "POST" && approve.url?.path == "/v1/ideas/i-curve/approve" && approve.httpBody == Data("{}".utf8))
    let dismiss = try #require(client.ideaRequest("i-curve", approve: false))
    #expect(dismiss.url?.path == "/v1/ideas/i-curve/dismiss" && dismiss.httpBody == Data("{}".utf8))
    let run = try #require(client.runNowRequest(project: "kiln", role: .pm))
    #expect(run.httpMethod == "POST" && run.url?.path == "/v1/projects/kiln/roles/pm/run-now" && run.httpBody == Data("{}".utf8))
    #expect(client.runNowRequest(project: "kiln", role: .engineer)?.url?.path == "/v1/projects/kiln/roles/engineer/run-now")
    for bad in ["", "../inbox", "a/b", "a?x=1", "a%2Fb"] {
        #expect(client.ideaRequest(bad, approve: true) == nil, "\(bad)")
        #expect(client.runNowRequest(project: bad, role: .pm) == nil, "\(bad)")
    }
}

/// A hub for the Ideas calls: an idea id ending in 409 is already answered, 503 is the hub in trouble, anything else is fine;
/// a project named busy is refused with the hub's words. GET /v1/ideas gives the made-up ideas.
private final class IdeasStandIn: URLProtocol, @unchecked Sendable {
    override class func canInit(with _: URLRequest) -> Bool { true }
    override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        let parts = url.path.split(separator: "/").map(String.init)
        var code = 404
        var body = #"{"error":"not found"}"#
        if request.httpMethod == "GET", url.path == "/v1/ideas" {
            code = 200
            body = fxIdeasJSON()
        } else if parts.count == 4, parts[1] == "ideas" {
            let id = parts[2]
            code = id.hasSuffix("409") ? 409 : id.hasSuffix("503") ? 503 : 200
            body = code == 200 ? #"{"ok":true}"# : code == 409 ? #"{"error":"that idea isn't waiting for an answer"}"# : #"{"error":"busy"}"#
        } else if parts.count == 6, parts[1] == "projects", parts[3] == "roles", parts[5] == "run-now" {
            code = parts[2] == "busy" ? 409 : 200
            body = code == 200 ? #"{"runId":"r1","status":"queued"}"# : #"{"error":"not now: the engineer's week is used up"}"#
        }
        let head = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor private func ideasStore() -> HubStore {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [IdeasStandIn.self]
    return HubStore(client: HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config)))
}

private func sample(_ id: String, project: String = "Kiln") -> Idea {
    Idea(id: id, role: "pm", projectId: "kiln", project: project, title: "T", why: "W", evidence: [], size: "S", state: "new", createdAt: .now)
}

@MainActor @Test func theIdeasPageReadsTheBoard() async {
    let store = ideasStore()
    #expect(!store.ideasLoaded)
    await store.loadIdeas()
    #expect(store.ideasLoaded)
    #expect(store.ideas.count == 6)
    #expect(!store.ideasPaused)
}

@MainActor @Test func approveSaysWhereItWentAndDismissSaysItIsFinal() async {
    let store = ideasStore()
    #expect(await store.approveIdea(sample("i200")))
    #expect(store.ideaNote == HubStore.IdeaNote(text: "Approved. It is on Kiln's Next list.", failed: false))
    #expect(await store.dismissIdea(sample("j200")))
    #expect(store.ideaNote == HubStore.IdeaNote(text: "Dismissed. It will not be suggested again.", failed: false))
    #expect(store.hiddenIdeas.isEmpty)
}

@MainActor @Test func aRefusedAnswerThatSaysItIsGoneHidesTheCardAndRefreshes() async {
    let store = ideasStore()
    await store.loadIdeas()
    let gone = sample("i-curve409")
    #expect(await store.approveIdea(gone) == false)
    #expect(store.hiddenIdeas.contains("i-curve409"), "a 409 hides the card at once")
    #expect(store.ideaNote?.failed == true)
    #expect(store.ideaNote?.text == "That idea was already answered, so it is gone from the board.")
    #expect(store.ideas.count == 6, "and the board was read again")
    #expect(await store.dismissIdea(sample("j409")) == false)
    #expect(store.hiddenIdeas.contains("j409"))
    // The hub in trouble: the card stays, and the hub's words say so.
    #expect(await store.approveIdea(sample("k503")) == false)
    #expect(!store.hiddenIdeas.contains("k503"))
    #expect(store.ideaNote == HubStore.IdeaNote(text: "Busy.", failed: true))
}

@MainActor @Test func runNowQueuesAndTheHubsRefusalIsShownInItsOwnWords() async throws {
    let store = ideasStore()
    let board = try fxBoard([fxNowNextProject("kiln", "Kiln", "working", now: nil), fxNowNextProject("busy", "Busy", "done", now: nil)])
    #expect(await store.runRole(project: board.projects[0], role: .engineer))
    #expect(store.ideaNote == HubStore.IdeaNote(text: "Queued: the engineer will look at Kiln. Any ideas it files appear here.", failed: false))
    #expect(await store.runRole(project: board.projects[1], role: .pm) == false)
    #expect(store.ideaNote == HubStore.IdeaNote(text: "Not now: the engineer's week is used up.", failed: true))
}

// MARK: Where an approved idea's work stands

@Test func anApprovedIdeaSaysInWorkOrDoneFromTheHubAndHidesStart() throws {
    func approved(_ work: String?) throws -> Idea {
        let w = work.map { #","work":"\#($0)""# } ?? ""
        return try fxDecode(Idea.self, #"{"id":"i-1","role":"pm","projectId":"kiln","project":"Kiln","runId":"r","title":"T","why":"W","evidence":[],"size":"S","state":"approved","createdAt":"\#(fxAgo(60))","decidedAt":null\#(w)}"#)
    }
    #expect(try approved(nil).work == "none", "a hub that says nothing: not started")
    #expect(IdeasText.progress(try approved("none")) == nil, "the card says it is on the Next list and offers Start")
    #expect(IdeasText.progress(try approved("in_work"))?.hasPrefix("In work") == true)
    #expect(IdeasText.progress(try approved("done")) == "Done")
    #expect(IdeasText.progress(try approved("none"), started: true)?.hasPrefix("In work") == true, "a start tapped just now shows at once")
}

@Test func theIdeasIconIsALightbulbOnBothPlatforms() {
    // Both draw the SF Symbol "lightbulb" now (the phone's More row since polish batch E); the Feather drawing the phone
    // used before, still in the app, is the same picture, not a bolt.
    #expect(AppSymbol.ideas == "lightbulb")
    let paths = FeatherIcon.Name.ideas.paths
    #expect(paths.count == 3 && !paths.contains { $0.contains("M13 2L3 14") })
    let r = SVGPathShape(paths: paths).path(in: CGRect(x: 0, y: 0, width: 24, height: 24)).boundingRect
    #expect(r.width > 6 && r.height > 12 && r.maxY <= 24.5)
}

// MARK: Approved ideas as Next cards

private func ideaNextBoard() throws -> Board {
    try fxBoard([fxNowNextProject("kiln", "Kiln", "done", now: fxNow("last", "Mend the kiln door", at: fxAgo(125)),
                                  next: "[" + fxNext("idea:i-curve", "idea", "Show the firing schedule as a curve, not a table", "Approved idea · Product",
                                                     detail: "Fourteen ramp steps are listed as rows.", at: fxAgo(30)) + "]",
                                  stateAt: fxAgo(125))])
}

@Test func anApprovedIdeaIsANextCardWithItsSourceLabel() throws {
    let kiln = try ideaNextBoard().projects[0]
    let card = try #require(NowNextText.cards(kiln).first)
    #expect(card.kind == "idea" && card.key == "idea:i-curve")
    #expect(NowNextText.source(card).hasPrefix("Approved idea · Product · "), "the hub's source label leads, then the day")
    #expect(NowNextText.symbol("idea") == "lightbulb")
    #expect(NowNextText.spoken(card).contains("Approved idea · Product"))
}

#if os(macOS)
    @MainActor @Test func theIdeaCardDrawsInTheMacNextList() throws {
        let board = try ideaNextBoard()
        let store = fxStore(board: board, inbox: [])
        let host = NSHostingView(rootView: NowNextStripA(project: board.projects[0]).environment(store).frame(width: 800))
        #expect(host.fittingSize.height > 60, "Last line plus the idea's Next card")
    }

    @MainActor @Test func theIdeasPageDrawsItsBoardAndItsEmptyState() throws {
        let board = try fxNowNextBoard()
        let full = HubStore(board: board, inbox: [], ideas: try fxIdeas())
        let host = NSHostingView(rootView: IdeasScreen(scrolls: false).environment(full).frame(width: 1000))
        #expect(host.fittingSize.height > 400)
        let empty = HubStore(board: board, inbox: [], ideas: [])
        let blank = NSHostingView(rootView: IdeasScreen(scrolls: false).environment(empty).frame(width: 1000))
        #expect(blank.fittingSize.height > 100)
        #expect(IdeasText.emptyBody.contains("Nothing runs on its own"))
        #expect(IdeasText.emptyBody.contains("Run now"))
        #expect(IdeasText.emptyBody.contains("code") && IdeasText.emptyBody.contains("what a project is for"), "it says what each role does")
    }
#endif
