// Made-up data for the several-workers screens, shared by the Mac and iPhone renders (no name here is in the app's code).
import Foundation
@testable import HecateUI

private func fxWorkerJSON(_ id: String, _ project: String, _ title: String, state: String = "working", chat: String = "open", queued: Bool = false,
                          note: String? = nil, owns: [String] = [], used: Int? = nil) -> String {
    let ctx = used.map { #""context":{"usedTokens":\#($0),"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"}"# } ?? #""context":null"#
    return """
    {"chatId":"\(id)","projectId":"\(project)","title":"\(title)","kind":"build","state":"\(state)","queued":\(queued),"chatState":"\(chat)","inPlace":false,
     "startedBy":"orchestrator","task":{"id":"t-\(id)","brief":"\(title)"},"lastActiveAt":"2026-12-07T11:50:00.000Z",\(ctx),
     "landNote":\(fxStr(note)),"owns":[\(owns.map { "\"\($0)\"" }.joined(separator: ","))]}
    """
}

private func fxProjectWithWorkers(_ id: String, _ name: String, _ state: String, doing: String? = nil, agents: [String] = [], needsYou: Bool = false) -> String {
    """
    {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":\(fxStr(doing)),"lastDone":null,"lastDoneAt":null,"verdict":null,
     "needsYou":\(needsYou),"openItems":\(needsYou ? 1 : 0),"costUsd":1.25,"monthCostUsd":1.25,"budgetUsd":null,"taskId":null,"endReason":null,
     "agents":[\(agents.joined(separator: ","))]}
    """
}

/// Kiln: several workers, one waiting on another, one merging after a conflict, one asking him. Orchard: two working or ready,
/// nothing waiting (its workers stay folded). Demo: no other chat.
func fxWorkersBoard() throws -> Board {
    let kiln = [
        fxWorkerJSON("w1", "kiln", "Fix the glaze recipe", owns: ["src/glaze.ts"], used: 63000),
        fxWorkerJSON("w2", "kiln", "Mend the kiln door", owns: ["src/door.ts", "docs/"], used: 21000),
        fxWorkerJSON("w3", "kiln", "Tidy the firing log", queued: true, note: "Waiting for Mend the kiln door · both change docs/log.md", owns: ["docs/log.md"]),
        fxWorkerJSON("w4", "kiln", "Add the cone chart", chat: "catching_up", note: "Merging with Fix the glaze recipe: both changed cones.ts", owns: ["src/cones.ts"], used: 97000),
        fxWorkerJSON("w5", "kiln", "Rename the shelf labels", state: "waiting", note: "Rename the shelf labels and Add the cone chart both changed labels.ts", owns: ["src/labels.ts"]),
        fxWorkerJSON("w6", "kiln", "Polish the readme", chat: "ready", note: "Ready to land · waiting for your folder (your Claude Code chat is active there)", owns: ["README.md"]),
        fxWorkerJSON("w7", "kiln", "Bump the kiln firmware", chat: "landing", owns: ["firmware/"]),
    ]
    let orchard = [
        fxWorkerJSON("o1", "orchard", "Prune the apple data", owns: ["data/apples.csv"]),
        fxWorkerJSON("o2", "orchard", "Chart the harvest", chat: "ready", owns: ["charts/"]),
    ]
    return try fxDecode(Board.self, """
    {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
     "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
     "projects":[\(fxProjectWithWorkers("kiln", "Kiln", "waiting", doing: "Fix the glaze recipe", agents: kiln, needsYou: true)),
                 \(fxProjectWithWorkers("orchard", "Orchard", "working", doing: "Prune the apple data", agents: orchard)),
                 \(fxProjectWithWorkers("demo", "Demo", "done"))],
     "goals":[]}
    """)
}

/// Two information items (one from a project, one from the hub itself) and a conflict question, for the Inbox renders.
func fxInformationItems() throws -> (hub: InboxItem, wait: InboxItem, conflict: InboxItem) {
    let wait = try fxDecode(InboxItem.self, """
    {"id":"n1","projectId":"kiln","kind":"information","title":"Tidy the firing log has waited more than 30 minutes to land",
     "detail":"Ready to land · waiting for your folder (your Claude Code chat is active there).\\n\\nNothing to answer: it lands on its own once that clears.",
     "options":[],"defaultLabel":"OK","status":"open","usedDefault":false,"createdAt":"\(fxAgo(35))"}
    """)
    let hub = try fxDecode(InboxItem.self, """
    {"id":"n2","projectId":null,"kind":"information","title":"Hecate is failing at handing out the next task",
     "detail":"The hub has failed 5 times in a row while the runner asked it for work. The runner still shows as online, but tasks may sit until this clears.",
     "options":[],"defaultLabel":"OK","status":"open","usedDefault":false,"createdAt":"\(fxAgo(4))"}
    """)
    let conflict = try fxDecode(InboxItem.self, """
    {"id":"q1","projectId":"kiln","kind":"question","title":"Rename the shelf labels and Add the cone chart both changed labels.ts",
     "detail":"Redo it on top, or try the merge again.",
     "options":[{"label":"Redo Rename the shelf labels on top of Add the cone chart","text":"A new turn"},{"label":"Let an agent try the merge again","text":"One more try"},{"label":"Close Rename the shelf labels","text":"Close it"}],
     "defaultLabel":"none","risky":true,"taskId":"t-w5","status":"open","usedDefault":false,"createdAt":"\(fxAgo(2))"}
    """)
    return (hub, wait, conflict)
}
