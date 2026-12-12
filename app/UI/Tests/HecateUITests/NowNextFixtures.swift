// Made-up projects for Now and Next, shared by its tests and the Mac and iPhone renders: Kiln working on step 2 of 4 with
// its only worker waiting on him, Orchard done with three Next cards, Lantern whose check failed, Demo with no work yet.
import Foundation
@testable import HecateUI

func fxISO(minutesAgo: Double) -> String { fxAgo(minutesAgo) }

/// One project as the hub sends it, with `now` and `next` (pass nil for both to get an older hub's row).
func fxNowNextProject(_ id: String, _ name: String, _ state: String, now: String?, next: String? = "[]", agents: String = "[]", stateAt: String? = nil,
                      status: String? = nil) -> String {
    let kept = status.map { #"{"status":"\#($0)","by":"owner","rule":null,"why":null,"at":"2026-12-01T10:00:00.000Z"}"# } ?? "null"
    let extra = [now.map { #""now":\#($0)"# }, next.map { #""next":\#($0)"# }].compactMap { $0 }.map { "," + $0 }.joined()
    return """
    {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":\(fxStr(stateAt)),"doing":"the raw brief, never shown","lastDone":null,"lastDoneAt":null,
     "verdict":null,"needsYou":false,"openItems":0,"costUsd":1.25,"monthCostUsd":1.25,"budgetUsd":null,"taskId":"t-\(id)","endReason":null,
     "status":\(kept),"suggestion":null,"agents":\(agents)\(extra)}
    """
}

func fxNow(_ kind: String, _ text: String, from: String = "plan", at: String? = nil, step: (Int, Int)? = nil, waitingOn: String? = nil,
           note: String? = nil, repeats: Bool = false) -> String {
    let s = step.map { #"{"n":\#($0.0),"of":\#($0.1)}"# } ?? "null"
    return """
    {"kind":"\(kind)","text":\(fxStr(text)),"from":"\(from)","at":\(fxStr(at)),"step":\(s),"waitingOn":\(fxStr(waitingOn)),
     "taskId":null,"chatId":null,"note":\(fxStr(note)),"repeatsOnlyWorker":\(repeats)}
    """
}

func fxNext(_ key: String, _ kind: String, _ text: String, _ source: String, detail: String? = nil, at: String) -> String {
    #"{"key":"\#(key)","kind":"\#(kind)","text":\#(fxStr(text)),"source":"\#(source)","detail":\#(fxStr(detail)),"at":"\#(at)"}"#
}

/// Orchard's three cards: a step a re-plan dropped, a follow-up the verifier named, a question Hecate took the default for.
func fxOrchardNext() -> String {
    "[" + [
        fxNext("dropped:taskVerified:t-prune", "dropped", "Prune the 2019 apple data", "Dropped from the plan, not done", at: "2026-12-09T15:00:00.000Z"),
        fxNext("followUp:t-chart:0", "followUp", "Add a legend to the harvest chart", "Named by the verifier", at: fxAgo(120)),
        fxNext("defaulted:q-file", "defaulted", "Which harvest file should the chart read?", "Hecate took your default answer",
               detail: "harvest-2026.csv, not the 2025 file", at: "2026-12-10T15:00:00.000Z"),
    ].joined(separator: ",") + "]"
}

func fxNowNextBoard() throws -> Board {
    let door = """
    [{"chatId":"w-door","projectId":"kiln","title":"Mend the kiln door","kind":"build","state":"waiting","queued":false,"chatState":"open","inPlace":false,
      "startedBy":"orchestrator","task":{"id":"t-door","brief":"Mend the kiln door"},"lastActiveAt":"\(fxAgo(4))","context":null,"landNote":null,"owns":[]}]
    """
    var board = try fxBoard([
        fxNowNextProject("kiln", "Kiln", "working",
                         now: fxNow("now", "Mend the kiln door", at: fxAgo(4), step: (2, 4), waitingOn: "Which hinge should the door use?", repeats: true),
                         agents: door, stateAt: fxAgo(4)),
        fxNowNextProject("orchard", "Orchard", "done", now: fxNow("last", "Chart the harvest by month", at: fxAgo(125)), next: fxOrchardNext(), stateAt: fxAgo(125)),
        fxNowNextProject("lantern", "Lantern", "failed", now: fxNow("last", "Fix the night mode toggle", from: "request", at: fxAgo(300), note: "check failed"),
                         next: "[" + fxNext("retry:t-lantern", "retry", "Fix the night mode toggle", "The check failed", detail: "The toggle doesn't persist after a restart.", at: fxAgo(300)) + "]",
                         stateAt: fxAgo(300)),
        fxNowNextProject("demo", "Demo", "idle", now: fxNow("none", "No work yet", from: "none"), stateAt: fxAgo(2880)),
    ])
    board.projects[0].plan = PlanProgress(steps: [.init(name: "Fix the glaze recipe", done: true), .init(name: "Mend the kiln door", done: false),
                                                  .init(name: "Tidy the firing log", done: false), .init(name: "Add the cone chart", done: false)])
    board.projects[1].plan = PlanProgress(steps: [.init(name: "Read the harvest data", done: true), .init(name: "Chart the harvest by month", done: true)])
    return board
}

func fxKilnQuestion() throws -> InboxItem {
    try fxDecode(InboxItem.self, """
    {"id":"q-hinge","projectId":"kiln","kind":"question","title":"Which hinge should the door use?","detail":"The old one is cracked.","command":null,
     "options":[{"label":"Brass","text":"Brass hinge."},{"label":"Steel","text":"Steel hinge."}],
     "defaultLabel":"Steel","status":"open","answer":null,"usedDefault":false,"createdAt":"\(fxAgo(3))","answeredAt":null}
    """)
}

func fxNowNextChats() throws -> [String: [ChatMessage]] {
    try [
        "orchard": [
            fxChatMessage("o1", "owner", "Chart the harvest by month, and drop the 2019 data if it gets in the way.", 130),
            fxChatMessage("o2", "orchestrator", "Done: the monthly harvest chart is in and its check passed. I left the 2019 data alone for now.", 125),
        ],
        "kiln": [
            fxChatMessage("k1", "owner", "Fix the glaze recipe, then mend the kiln door.", 30),
            fxChatMessage("k2", "orchestrator", "The glaze recipe is fixed and landed. A worker is on the door; it needs you to pick a hinge.", 5),
        ],
        "lantern": [
            fxChatMessage("l1", "owner", "Fix the night mode toggle.", 320),
            fxChatMessage("l2", "orchestrator", "The fix landed but its check failed: the toggle resets after a restart.", 300),
            fxChatMessage("l3", "suggestion", #"Pick up \"Fix the night mode toggle\" (a task that ended without finishing)"#, 1),
        ],
    ]
}
