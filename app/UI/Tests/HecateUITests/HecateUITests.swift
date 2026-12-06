import Foundation
import Testing
@testable import HecateUI

/// A board as the hub sends it (shape copied from the hub's GET /v1/board).
let boardJSON = """
{"at":"2026-12-06T04:26:40.123Z","seq":21,"runner":{"online":true,"lastSeen":"2026-12-06T04:26:35.001Z"},
 "spend":{"monthUsd":0.0234,"monthCapUsd":25,"totalUsd":0.0234},
 "projects":[{"id":"demo","name":"Demo","state":"done","stateAt":"2026-12-06T04:26:38.977Z","doing":null,
   "lastDone":"Wrote GREETING.md.","lastDoneAt":"2026-12-06T04:26:38.977Z",
   "verdict":{"result":"pass","text":"the file matches the brief.","at":"2026-12-06T04:26:38.977Z"},
   "needsYou":false,"openItems":0,"costUsd":0.0234,"monthCostUsd":0.0234,"budgetUsd":null}],
 "goals":[{"id":"g","title":"Both apps on the new look","budgetUsd":5,"costUsd":0.5,
   "projects":[{"projectId":"a","done":true},{"projectId":"b","done":false}],"progress":0.5}]}
"""

let inboxJSON = """
[{"id":"i1","projectId":"demo","taskId":"t","sessionId":"s","group":"g","kind":"approval","title":"Remove the old draft",
  "detail":"This command deletes files.","command":"rm -f DRAFT.md",
  "options":[{"label":"Allow","text":"Let this one call run."},{"label":"Deny","text":"Refuse it."}],
  "defaultLabel":"Deny","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z","answeredAt":null}]
"""

@Test func decodesTheHubBoard() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    #expect(board.projects.first?.state == .done)
    #expect(board.projects.first?.verdict?.passed == true)
    #expect(board.goals.first?.progress == 0.5)
    #expect(board.runner.online)
    #expect(board.spend.monthCapUsd == 25)
}

@Test func decodesInboxItems() throws {
    let items = try HubJSON.decoder.decode([InboxItem].self, from: Data(inboxJSON.utf8))
    #expect(items.first?.kind == .approval)
    #expect(items.first?.command == "rm -f DRAFT.md")
    #expect(items.first?.defaultLabel == "Deny")
}

@Test func everyStateHasAWordAndASymbol() {
    for s in ProjectState.allCases {
        #expect(!s.label.isEmpty)
        #expect(!s.symbol.isEmpty)
    }
    #expect(ProjectState.waiting.isLive)
    #expect(!ProjectState.done.isLive)
}

@Test func moneyNeverLooksFree() {
    #expect(Money.usd(0) == "$0.00")
    #expect(Money.usd(0.0039) == "<$0.01")
    #expect(Money.usd(0.0234) == "$0.02")
    #expect(Money.of(0.5, cap: 5) == "$0.50 of $5.00")
    #expect(Money.of(1, cap: nil) == "$1.00")
}

@Test func pairingLinks() throws {
    let p = try #require(Pairing(url: URL(string: "hecate://pair?hub=http%3A%2F%2F127.0.0.1%3A8803&token=abc&device=sim")!))
    #expect(p.hub.absoluteString == "http://127.0.0.1:8803")
    #expect(p.token == "abc")
    #expect(p.device == "sim")
    #expect(Pairing(url: URL(string: "hecate://pair?hub=http%3A%2F%2Fx")!) == nil)
    #expect(Pairing(url: URL(string: "https://pair?hub=http%3A%2F%2Fx&token=a")!) == nil)
    #expect(Pairing(url: URL(string: "hecate://pair?hub=file%3A%2F%2F%2Fetc&token=a")!) == nil)
}

@Test func eventLines() throws {
    let e = try HubJSON.decoder.decode(HubEvent.self, from: Data(#"{"seq":1,"at":"2026-12-06T04:25:09.603Z","kind":"inbox_answered","data":{"answer":"Howdy","usedDefault":false}}"#.utf8))
    #expect(EventText.line(e).title == "You answered")
    #expect(EventText.line(e).detail == "Howdy")
}

@Test func tabLinks() {
    #expect(AppTab(url: URL(string: "hecate://open?tab=inbox")!) == .inbox)
    #expect(AppTab(url: URL(string: "hecate://open?tab=nope")!) == nil)
}

@Test func modelNamesAndTokens() throws {
    #expect(ModelName.display("claude-sonnet-5-5") == "Sonnet 5.5")
    #expect(ModelName.display("claude-haiku-5-5-20261001") == "Haiku 5.5")
    #expect(ModelName.display(nil) == "Unknown model")
    #expect(Tokens.short(950) == "950")
    #expect(Tokens.short(1200) == "1.2k")
    #expect(Tokens.short(34000) == "34k")
    let json = #"{"monthUsd":0.5,"monthCapUsd":25,"totalUsd":0.5,"byModel":[{"model":"claude-sonnet-5-5","usd":0.3,"inputTokens":1200,"outputTokens":300,"sessions":1}],"recent":[{"projectId":"demo","role":"worker","model":"claude-sonnet-5-5","usd":0.3,"inputTokens":1200,"outputTokens":300,"startedAt":"2026-12-06T04:25:09.603Z","at":"2026-12-06T04:29:09.603Z"}]}"#
    let spend = try HubJSON.decoder.decode(Board.Spend.self, from: Data(json.utf8))
    #expect(spend.byModel.first?.sessions == 1)
    #expect(CostsContent.sessionLine(spend.recent[0]).hasPrefix("Sonnet 5.5 · 4"))
}
