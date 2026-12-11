// Made-up data for the progress plans: the orchestrator's plan, two projects' plans (one re-planned, one finished), a
// worker's plan, and a project and a worker with none (their rows show no number). Shared by the Mac and iPhone renders.
import Foundation
@testable import HecateUI

/// A plan's JSON as the hub sends it: steps named, the first `done` of them ticked.
func fxPlanJSON(_ names: [String], done: Int, version: Int = 1, changedMinutesAgo: Double? = nil, dropped: [String]? = nil) -> String {
    let steps = names.enumerated().map { i, n in #"{"name":"\#(n)","done":\#(i < done)}"# }.joined(separator: ",")
    let changed = changedMinutesAgo.map { "\"\(fxAgo($0))\"" } ?? "null"
    // nil: an older hub that sends no `dropped` at all.
    let droppedField = dropped.map { #","dropped":[\#($0.map { "\"\($0)\"" }.joined(separator: ","))]"# } ?? ""
    return #"{"version":\#(version),"done":\#(done),"total":\#(names.count),"steps":[\#(steps)],"at":"\#(fxAgo(changedMinutesAgo ?? 90))","changedAt":\#(changed)\#(droppedField)}"#
}

private func fxPlanWorker(_ id: String, _ project: String, _ title: String, state: String = "working", chat: String = "open", note: String? = nil, plan: String? = nil) -> String {
    """
    {"chatId":"\(id)","projectId":"\(project)","title":"\(title)","kind":"build","state":"\(state)","queued":false,"chatState":"\(chat)","inPlace":false,
     "startedBy":"orchestrator","task":{"id":"t-\(id)","brief":"\(title)"},"lastActiveAt":"2026-12-07T11:50:00.000Z",
     "context":{"usedTokens":150000,"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"},
     "landNote":\(fxStr(note)),"owns":[],"plan":\(plan ?? "null")}
    """
}

private func fxPlanProject(_ id: String, _ name: String, _ state: String, doing: String? = nil, agents: [String] = [], plan: String? = nil, strain: String? = nil) -> String {
    """
    {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":\(fxStr(doing)),"lastDone":null,"lastDoneAt":null,"verdict":null,
     "needsYou":false,"openItems":0,"costUsd":1.25,"monthCostUsd":1.25,"budgetUsd":null,"taskId":null,"endReason":null,
     "context":{"usedTokens":180000,"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"},
     "agents":[\(agents.joined(separator: ","))],"plan":\(plan ?? "null"),"strain":\(fxStr(strain))}
    """
}

/// The orchestrator's plan 3 of 8 (his eight requests); Kiln's orchestrator re-planned 12 minutes ago, dropping a step
/// it hadn't done (the row's quiet "changed" mark), and keeps starting afresh; one Kiln worker has a plan of its own; Orchard's plan is finished; Demo has no plan (only the fresh-start hint).
func fxPlansBoard() throws -> Board {
    let orchestrator = fxPlanJSON(["Fix the login page", "Add dark mode to Settings", "Speed up the board", "Rename the Inbox tab",
                                   "Ship the iPhone build", "Tidy the README", "Add a progress number", "Check the spend cap"], done: 3)
    let kilnPlan = fxPlanJSON(["Fix the glaze recipe", "Mend the kiln door", "Add the cone chart", "Polish the readme"], done: 1, version: 2, changedMinutesAgo: 12,
                              dropped: ["Re-glaze the old mugs"])
    let workerPlan = fxPlanJSON(["Glaze recipe verified", "Glaze recipe landed"], done: 1)
    let kiln = [
        fxPlanWorker("w1", "kiln", "Fix the glaze recipe", plan: workerPlan),
        fxPlanWorker("w2", "kiln", "Mend the kiln door", state: "waiting", note: "Asks: Which hinge should the door use?"),
    ]
    let orchardPlan = fxPlanJSON(["Prune the apple data", "Chart the harvest"], done: 2)
    return try fxDecode(Board.self, """
    {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
     "orchestrator":{"running":false,"plan":\(orchestrator),"strain":null},
     "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
     "projects":[\(fxPlanProject("kiln", "Kiln", "working", doing: "Fix the glaze recipe", agents: kiln, plan: kilnPlan,
                                 strain: "Started afresh 3 times today: the work may be too big for one conversation")),
                 \(fxPlanProject("orchard", "Orchard", "done", plan: orchardPlan)),
                 \(fxPlanProject("demo", "Demo", "idle", strain: "Started afresh 4 times today: the work may be too big for one conversation"))],
     "chats":[{"chatId":"c1","title":"Research kiln glazes","kind":"ask","state":"done","queued":false,"chatState":"open","startedBy":"owner",
               "task":null,"lastActiveAt":"2026-12-07T11:00:00.000Z","context":{"usedTokens":190000,"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"}}],
     "goals":[]}
    """)
}
