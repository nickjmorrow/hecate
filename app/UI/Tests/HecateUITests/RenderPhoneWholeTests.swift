// Renders the iPhone's screens whole, as the app lays them out on a real iPhone 17: the screen's own header (or the
// system's back button and its header), the page, and the tab bar under it, from the drawings' made-up data. Runs only
// when HECATE_RENDER_DIR names a folder (design/proof/make.ts runs it in a headless iOS Simulator); otherwise it does
// nothing. The files are named whole-<screen>.
#if os(iOS)
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    import UIKit
    @testable import HecateUI

    @MainActor
    @Suite struct RenderPhoneWholeTests {
        private func ago(_ minutes: Double) -> String {
            Date.now.addingTimeInterval(-minutes * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        }

        private func dec<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try HubJSON.decoder.decode(type, from: Data(json.utf8)) }

        private func project(_ id: String, _ name: String, _ state: String, doing: String? = nil, last: String? = nil, pass: Bool = false,
                             reason: String? = nil, task: String? = nil, cost: Double, needsYou: Bool = false) -> String {
            func str(_ s: String?) -> String { s.map { "\"\($0)\"" } ?? "null" }
            return """
            {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":\(str(doing)),"lastDone":\(str(last)),"lastDoneAt":null,
             "verdict":\(pass ? #"{"result":"pass","text":"ok","at":"2026-12-07T10:00:00.000Z"}"# : "null"),
             "needsYou":\(needsYou),"openItems":\(needsYou ? 1 : 0),"costUsd":\(cost),"monthCostUsd":\(cost),"budgetUsd":null,
             "taskId":\(str(task)),"endReason":\(str(reason))}
            """
        }

        /// The drawing's board: Kiln working, Atlas queued, Orchard waiting on him, Demo done, Abacus failed.
        private func board() throws -> Board {
            try dec(Board.self, """
            {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
             "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},
              "byModel":[{"model":"claude-sonnet-5-5","paidBy":null,"usd":2.84,"inputTokens":120000,"outputTokens":34000,"sessions":12},
                         {"model":"claude-opus-4-5","paidBy":null,"usd":1.08,"inputTokens":40000,"outputTokens":9000,"sessions":3},
                         {"model":"claude-haiku-4-5","paidBy":null,"usd":0.2,"inputTokens":9000,"outputTokens":2000,"sessions":5}],
              "recent":[]},
             "projects":[\(project("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1", cost: 0.31)),
                         \(project("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0)),
                         \(project("orchard", "Orchard", "waiting", doing: "Run database migration", task: "t5", cost: 0.2, needsYou: true)),
                         \(project("demo", "Demo", "done", last: "Wrote GREETING.md", pass: true, task: "t3", cost: 0.02)),
                         \(project("abacus", "Abacus", "failed", reason: "Missing local signing secret", task: "t4", cost: 0.5))],
             "goals":[{"id":"g1","title":"Both apps on the new look","budgetUsd":5,"costUsd":0.5,
                       "projects":[{"projectId":"kiln","done":false},{"projectId":"demo","done":true}],"progress":0.5}]}
            """)
        }

        private func graph() throws -> Graph {
            let at = ago(13 * 60)
            func stages(_ s: [String]) -> String {
                zip(["brief", "work", "check", "done"], s).map { #"{"key":"\#($0)","status":"\#($1)","note":null}"# }.joined(separator: ",")
            }
            func task(_ id: String, _ pid: String, _ project: String, _ objective: String, ended: Bool, _ s: [String], cost: Double, model: String?) -> String {
                """
                {"id":"\(id)","projectId":"\(pid)","project":"\(project)","objective":"\(objective)","origin":"orchestrator","createdAt":"\(at)",
                 "ended":\(ended),"round":1,"stages":[\(stages(s))],"costUsd":\(cost),"model":\(model.map { "\"\($0)\"" } ?? "null"),"modelUsed":null}
                """
            }
            return try dec(Graph.self, """
            {"requests":[{"id":"r1","at":"\(at)","text":"Get the parser tests green in Kiln, then update Atlas's README with the new test count",
              "tasks":[\(task("t1", "kiln", "Kiln", "Fix failing parser tests", ended: false, ["done", "active", "pending", "pending"], cost: 0.31, model: "auto")),
                       \(task("t2", "atlas", "Atlas", "Update README test count", ended: false, ["active", "pending", "pending", "pending"], cost: 0, model: nil))]}],
             "unprompted":[\(task("t3", "demo", "Demo", "Wrote GREETING.md", ended: true, ["done", "done", "done", "done"], cost: 0.02, model: nil)),
                           \(task("t4", "abacus", "Abacus", "Missing local signing secret", ended: true, ["done", "done", "failed", "pending"], cost: 0.5, model: nil))],
             "yours":[]}
            """)
        }

        private func setup() throws -> Setup {
            let rules: [(String, Bool)] = [
                ("Privacy check runs before any push to a public repo and refuses on a hit.", true),
                ("Runner stops new turns if monthly API spend reaches the $25.00 cap.", true),
                ("Connected tools and shell approvals pause for your answer in Inbox.", true),
                ("Files edited outside the task's brief are flagged on the Result page.", true),
                ("Keep diffs minimal and follow the project's existing conventions.", false),
                ("Summarize what was checked in plain language when writing a verdict.", false),
            ]
            let harness = rules.map { #"{"rule":"\#($0.0)","enforced":\#($0.1),"how":""}"# }.joined(separator: ",")
            return try dec(Setup.self, """
            {"loop":[{"title":"You ask","what":"You tell the orchestrator what you want, or give a project a task yourself.","value":"3 of its tasks at once"},
                     {"title":"Brief","what":"A brief says what to do, the command that proves it is done, and the files the agent may change.","value":null},
                     {"title":"Work","what":"A fresh agent session works in the project's folder, inside the Mac's sandbox.","value":"45 min of work, 10 min silent at most"},
                     {"title":"Check at the finish","what":"When the agent says it's done, the project's check and the brief's command run.","value":"turned back up to 3 times"},
                     {"title":"Independent check","what":"A separate read-only reviewer judges the files against the brief.","value":"the worker's model, Sonnet at the least"},
                     {"title":"Send back","what":"A failed check sends the work back with the reasons.","value":"3 rounds in all"},
                     {"title":"Commit and report","what":"Work that passes is committed in your name, and never pushed.","value":null}],
             "models":{"orchestrator":"claude-sonnet-5-5","worker":"claude-sonnet-5-5","verifier":"claude-opus-4-5"},
             "harness":[\(harness)]}
            """)
        }

        private func item(_ id: String, _ project: String, _ kind: String, _ title: String, command: String? = nil, detail: String? = nil,
                          options: [(String, String)], suggested: String, minutes: Double, answer: String? = nil, answeredMinutes: Double? = nil) throws -> InboxItem {
            let opts = options.map { #"{"label":"\#($0.0)","text":"\#($0.1)"}"# }.joined(separator: ",")
            return try dec(InboxItem.self, """
            {"id":"\(id)","projectId":"\(project)","kind":"\(kind)","title":"\(title)","detail":\(fxStr(detail)),"command":\(fxStr(command)),
             "options":[\(opts)],"defaultLabel":"\(suggested)","status":"\(answer == nil ? "open" : "answered")","answer":\(fxStr(answer)),"usedDefault":false,"createdAt":"\(ago(minutes))",
             "answeredAt":\(fxStr(answeredMinutes.map { ago($0) }))}
            """)
        }

        /// A small mock of Kiln's window, as the design's screenshot thumbnails draw them.
        private func mockScreenshot(_ title: String, light: Bool, accent: Bool = false) -> Data {
            let size = CGSize(width: 240, height: 180)
            let image = UIGraphicsImageRenderer(size: size).image { ctx in
                (light ? UIColor.white : UIColor(white: 0.07, alpha: 1)).setFill()
                ctx.fill(CGRect(origin: .zero, size: size))
                let ink = light ? UIColor(white: 0.1, alpha: 1) : UIColor(white: 0.9, alpha: 1)
                (title as NSString).draw(at: CGPoint(x: 14, y: 12), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 14), .foregroundColor: ink])
                (light ? UIColor(white: 0.93, alpha: 1) : UIColor(white: 0.16, alpha: 1)).setFill()
                UIBezierPath(roundedRect: CGRect(x: 14, y: 44, width: 212, height: 32), cornerRadius: 8).fill()
                ("Dark" as NSString).draw(at: CGPoint(x: 24, y: 52), withAttributes: [.font: UIFont.systemFont(ofSize: 12), .foregroundColor: ink])
                (accent ? UIColor.systemBlue : UIColor.systemGray3).setFill()
                UIBezierPath(roundedRect: CGRect(x: 180, y: 52, width: 36, height: 16), cornerRadius: 8).fill()
            }
            return image.pngData() ?? Data()
        }

        /// The Result page in the state the design draws: fresh (three files, four checks, screenshots) or sent back (the
        /// task's note and a comment on line 14, one check, no files list).
        private func result(sent: Bool) throws -> TaskResult {
            let comments = sent ? """
            ,"comments":[{"id":"n1","on":"task","text":"Use the system setting as the default","createdAt":"\(ago(181))"},
              {"id":"c1","on":"diff","file":"src/settings/theme.ts","line":14,"side":"new","text":"Name this constant","createdAt":"\(ago(181))"}],
              "sentBackTo":"t2"
            """ : ""
            let checked = sent ? "[]" : #"["Switches theme immediately","Persists after relaunch","Home & Settings contrast OK","Unit tests pass"]"#
            let checks = sent ? #"{"name":"project check","command":"npm test","passed":true,"ms":4200,"tail":"ok"}"#
                : #"{"name":"project check","command":"npm test","passed":true,"ms":4200,"tail":"ok"},{"name":"acceptance","command":"Toggle persists after relaunch","passed":true,"ms":11800,"tail":"ok"}"#
            let files = sent ? "[]" : """
            [{"path":"src/settings/theme.ts","added":46,"removed":6,"outsideOwned":false},
             {"path":"src/settings/SettingsView.tsx","added":38,"removed":9,"outsideOwned":false},
             {"path":"README.md","added":3,"removed":2,"outsideOwned":true}]
            """
            let shots = sent ? "[]" : #"[{"picture":"p1","name":"Settings light"},{"picture":"p2","name":"Settings dark"},{"picture":"p3","name":"Home dark"}]"#
            return try dec(TaskResult.self, """
            {"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle to Kiln's settings",
              "state":"passed","finishedAt":"\(ago(sent ? 181 : 12))","commit":"3f9c2ab7d1e0","branch":null,"merged":null},
             "verdict":{"pass":true,"reasons":["Dark mode toggle updates tokens immediately and persists across relaunch without a light flash."],
               "checked":\(checked)},
             "checks":[\(checks)],
             "files":\(files),
             "diff":{"base":"0a1b2c3","truncated":false,"text":"diff --git a/src/settings/theme.ts b/src/settings/theme.ts\\n--- a/src/settings/theme.ts\\n+++ b/src/settings/theme.ts\\n@@ -12,5 +12,9 @@\\n const STORAGE_KEY = 'kiln.theme';\\n-export function loadTheme() { return 'light'; }\\n+export function loadTheme(): ThemeMode {\\n+  const saved = window.localStorage.getItem(STORAGE_KEY);\\n+  return saved === 'dark' ? 'dark' : 'light';\\n"},
             "screenshots":\(shots)\(comments)}
            """)
        }

        @Test func renderWholeScreens() throws {
            let env = ProcessInfo.processInfo.environment
            guard let dir = env["HECATE_RENDER_DIR"], env["HECATE_RENDER_DEVICE"] == "iphone17" else { return }
            SharedTheme.appDefault = .hecate
            let size = UIScreen.main.bounds.size
            let now = HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now
            let board = try board()
            let store = fxStore(board: board, inbox: [], chat: [], graph: try graph())
            store.setup = try setup()
            func shell(_ tab: PhoneTab, inbox: Int = 3, barHidden: Bool = false, _ content: some View, _ s: HubStore) -> some View {
                PhoneShellLayout(selection: tab, boardCount: inbox, barHidden: barHidden, select: { _ in }) { content }
                    .background(LookA.window).environment(s)
            }
            // Inbox: open questions and approvals, then the answered ones.
            let q = try item("q1", "kiln", "question", "Which parser should the importer use?",
                             options: [("Keep hand-rolled", "Stay on the lexer."), ("Use tree-sitter", "Switch to tree-sitter.")], suggested: "Use tree-sitter", minutes: 2)
            let a1 = try item("a1", "orchard", "approval", "Run database migration", command: "npm run migrate",
                              options: [("Allow", "Let this one call run."), ("Deny", "Refuse it.")], suggested: "Deny", minutes: 8)
            let done1 = try item("q0", "kiln", "question", "Use the system setting as default?", options: [("Yes", ""), ("No", "")], suggested: "Yes",
                                 minutes: 30, answer: "Yes", answeredMinutes: 14)
            let done2 = try item("a0", "demo", "approval", "Write GREETING.md in repo root", options: [("Allow", ""), ("Deny", "")], suggested: "Deny",
                                 minutes: 180, answer: "Allowed", answeredMinutes: 120)
            let inboxStore = HubStore(board: board, inbox: [q, a1], answered: [done1, done2])
            try snapshot(shell(.more, InboxScreen(compact: true, now: .now), inboxStore), size, "whole-inbox", dir)
            // Schedules.
            struct Out: Decodable { let schedules: [Schedule] }
            let list = try HubJSON.decoder.decode(Out.self, from: Data(wholeSchedules.utf8)).schedules
            let schedStore = HubStore(board: board, inbox: [], schedules: list)
            try snapshot(shell(.more, SchedulesScreen(compact: true, now: now), schedStore), size, "whole-schedules", dir)
            // More, and the pages it opens (each pushed, so the system's back button is over the page's header).
            try snapshot(shell(.more, PhoneMoreTab(path: .constant(NavigationPath())), store), size, "whole-more", dir)
            try snapshot(shell(.more, PushedForRender { GraphView() }, store), size, "whole-work", dir)
            // Board: one ordinary question (a usual answer, first and primary) and one risky one (no usual answer, neutral buttons).
            var risky = try item("q2", "orchard", "question", "Delete the old build folder?", options: [("Delete it", ""), ("Keep it", "")],
                                 suggested: "Keep it", minutes: 5)
            risky.risky = true
            let boardStore = HubStore(board: board, inbox: [q, risky], live: true)
            try snapshot(shell(.board, PhoneBoardTab(path: .constant([])), boardStore), size, "whole-board", dir)
            try snapshot(shell(.more, PushedForRender { CostsView() }, store), size, "whole-costs", dir)
            try snapshot(shell(.more, PushedForRender { HowItWorksView() }, store), size, "whole-how", dir)
            // Result and Sent back, under the tab bar.
            let fresh = ResultModel(result: try result(sent: false), ships: [], holdKey: "render")
            // Reached from a project chat's "Open result": pushed, so the system's back button, and no tab bar.
            let shotStore = HubStore(board: board, inbox: [], pictures: ["p1": mockScreenshot("Kiln · Settings", light: true),
                                                                      "p2": mockScreenshot("Kiln · Settings", light: false, accent: true),
                                                                      "p3": mockScreenshot("Kiln · Home", light: false)])
            try snapshot(shell(.chats, barHidden: true, PushedForRender { TaskResultPage(taskId: "t1", compact: true, model: fresh) }, shotStore), size, "whole-result", dir)
            let sent = ResultModel(result: try result(sent: true), ships: [], holdKey: "render")
            try snapshot(shell(.chats, barHidden: true, PushedForRender { TaskResultPage(taskId: "t1", compact: true, model: sent) }, shotStore), size, "whole-sent", dir)
            // Connected tools, pushed from the project chat's menu (Kiln's dot is green: its task is done).
            let toolsStore = fxStore(board: try fxBoard([fxProject("kiln", "Kiln", "done", last: "Fixed the parser tests", task: "t1")]), inbox: [])
            let tools = [ConnectedTool(name: "Linear", type: "http"), ConnectedTool(name: "Notebook", type: "stdio"),
                         ConnectedTool(name: "GitHub", type: "http"), ConnectedTool(name: "Calendar", type: "stdio")]
            let picked = [ToolChoice(name: "Linear", mode: ToolChoice.ask), ToolChoice(name: "Notebook", mode: ToolChoice.ask), ToolChoice(name: "GitHub", mode: ToolChoice.ask)]
            try snapshot(shell(.chats, barHidden: true, PushedForRender { PhoneConnectedTools(projectID: "kiln", preloaded: (tools, picked)) }, toolsStore), size, "whole-tools", dir)
        }
    }

    private let wholeSchedules = """
    {"schedules":[
     {"id":"s1","projectId":"kiln","projectName":"Kiln","brief":"Weekly dependency update","spec":null,"model":"auto","repeat":"weekly",
      "at":"09:00","weekday":1,"everyHours":null,"onceAt":null,"enabled":true,"nextRunAt":"2026-12-09T12:00:00.000Z",
      "lastRunAt":"2026-12-02T15:00:00.000Z","lastTaskId":"t1","lastNote":null,
      "lastRun":{"taskId":"t1","state":"done","finishedAt":"2026-12-02T15:20:00.000Z"},
      "createdAt":"2026-11-01T12:00:00.000Z","updatedAt":"2026-12-02T15:20:00.000Z"},
     {"id":"s2","projectId":"atlas","projectName":"Atlas","brief":"Nightly test run","spec":null,"model":"auto","repeat":"daily",
      "at":"02:00","weekday":null,"everyHours":null,"onceAt":null,"enabled":true,"nextRunAt":"2026-12-08T08:00:00.000Z",
      "lastRunAt":"2026-12-07T08:00:00.000Z","lastTaskId":"t2","lastNote":null,
      "lastRun":{"taskId":"t2","state":"done","finishedAt":"2026-12-07T08:04:00.000Z"},
      "createdAt":"2026-11-01T12:00:00.000Z","updatedAt":"2026-12-07T08:04:00.000Z"},
     {"id":"s3","projectId":"orchard","projectName":"Orchard","brief":"Release notes draft","spec":null,"model":"auto","repeat":"once",
      "at":null,"weekday":null,"everyHours":null,"onceAt":"2026-12-12T16:00:00.000Z","enabled":true,"nextRunAt":"2026-12-12T16:00:00.000Z",
      "lastRunAt":null,"lastTaskId":null,"lastNote":null,"lastRun":null,
      "createdAt":"2026-12-06T12:00:00.000Z","updatedAt":"2026-12-06T12:00:00.000Z"}]}
    """
#endif
