// Renders Work, Board, Costs and How it works from made-up data (the drawing's: Kiln, Atlas, Orchard, Demo, Abacus) to
// PNGs, to compare with design/juice/work-board-costs.html (01-04 on the Mac, 07-10 on iPhone) by eye.
// Runs only when HECATE_RENDER_DIR names a folder; otherwise it does nothing. The phone is drawn here with the Mac's
// fixed type at the phone's width: the iPhone build uses Dynamic Type.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    private let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try HubJSON.decoder.decode(type, from: Data(json.utf8))
    }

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
        try decode(Board.self, """
        {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
         "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},
          "byModel":[{"model":"claude-sonnet-5-5","paidBy":null,"usd":2.84,"inputTokens":120000,"outputTokens":34000,"sessions":12},
                     {"model":"claude-opus-4-5","paidBy":null,"usd":1.08,"inputTokens":40000,"outputTokens":9000,"sessions":3},
                     {"model":"claude-haiku-4-5","paidBy":null,"usd":0.2,"inputTokens":9000,"outputTokens":2000,"sessions":5}],
          "recent":[]},
         "projects":[\(project("kiln", "Kiln", "working", doing: "Fix failing parser tests", task: "t1", cost: 0.31)),
                     \(project("atlas", "Atlas", "queued", doing: "Update README test count", task: "t2", cost: 0)),
                     \(project("orchard", "Orchard", "waiting", doing: "Run database migration", cost: 0.2, needsYou: true)),
                     \(project("demo", "Demo", "done", last: "Wrote GREETING.md", pass: true, task: "t3", cost: 0.02)),
                     \(project("abacus", "Abacus", "failed", reason: "Missing local signing secret", task: "t4", cost: 0.5))],
         "goals":[{"id":"g1","title":"Both apps on the new look","budgetUsd":5,"costUsd":0.5,
                   "projects":[{"projectId":"kiln","done":false},{"projectId":"demo","done":true}],"progress":0.5}]}
        """)
    }

    private func graph() throws -> Graph {
        let at = Date.now.addingTimeInterval(-13 * 3600).formatted(iso)
        func stages(_ s: [String]) -> String {
            zip(["brief", "work", "check", "done"], s).map { #"{"key":"\#($0)","status":"\#($1)","note":null}"# }.joined(separator: ",")
        }
        func task(_ id: String, _ pid: String, _ project: String, _ objective: String, ended: Bool, _ s: [String], cost: Double, model: String?) -> String {
            """
            {"id":"\(id)","projectId":"\(pid)","project":"\(project)","objective":"\(objective)","origin":"orchestrator","createdAt":"\(at)",
             "ended":\(ended),"round":1,"stages":[\(stages(s))],"costUsd":\(cost),"model":\(model.map { "\"\($0)\"" } ?? "null"),"modelUsed":null}
            """
        }
        return try decode(Graph.self, """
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
        return try decode(Setup.self, """
        {"loop":[{"title":"Brief","what":"Scopes the files, reads project rules, and plans the steps before editing.","value":"12 skills on"},
                 {"title":"Work","what":"Edits code and runs commands in the project's working tree.","value":"Automatic"},
                 {"title":"Check","what":"Runs tests, captures screenshots, flags out-of-scope edits, writes a verdict.","value":"Hecate verdict"},
                 {"title":"Done","what":"Waits for you to inspect the result and ship, or send it back with notes.","value":"Manual Ship"}],
         "models":{"orchestrator":"claude-sonnet-5-5","worker":"claude-sonnet-5-5","verifier":"claude-opus-4-5"},
         "harness":[\(harness)]}
        """)
    }

    @MainActor
    @Test func renderWorkBoardCostsHow() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try board()
        let store = HubStore(board: board, inbox: [])
        let graph = try graph()
        let setup = try setup()
        let mac: CGFloat = 1006
        let phone: CGFloat = 358
        func page(_ title: String, _ sub: String, _ fact: String, _ body: some View) -> AnyView {
            AnyView(VStack(spacing: 0) {
                PageHeaderA(title: title, subtitle: sub) { Text(fact) }
                body
            })
        }
        let pick = Binding<String?>(get: { nil }, set: { _ in })
        let views: [(String, AnyView, CGFloat)] = [
            ("work-mac", page("Work", "What you asked for, and the tasks the orchestrator started", "2 running · 1 finished · 1 failed",
                              WorkBody(graph: graph, compact: false)), mac),
            ("work-iphone", AnyView(WorkBody(graph: graph, compact: true)), phone),
            ("board-mac", page("Board", "Goals and live status across your projects", "Pick a project to open its chat",
                               BoardSections(board: board, selection: pick, compact: false)), mac),
            ("board-iphone", AnyView(BoardSections(board: board, selection: pick, compact: true)), phone),
            ("costs-mac", page("Costs", "Monthly spend, cap, and breakdown", "All time $30.50", CostsContent(board: board, compact: false)), mac),
            ("costs-iphone", AnyView(CostsContent(board: board, compact: true)), phone),
            ("how-mac", page("How it works", "The loop every task goes round, your current settings, models, and harness rules", "",
                             HowItWorksBody(setup: setup, compact: false)), mac),
            ("how-iphone", AnyView(HowItWorksBody(setup: setup, compact: true)), phone),
        ]
        for (name, view, width) in views {
            let content = view.frame(width: width).fixedSize(horizontal: false, vertical: true)
                .background(LookA.window).environment(store).environment(\.colorScheme, .dark)
            let r = ImageRenderer(content: content)
            r.scale = 2
            guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:])
            else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    @MainActor
    @Test func stagesLookLikeTheDrawing() throws {
        let g = try graph()
        let kiln = try #require(g.requests.first?.tasks.first)
        #expect(kiln.current?.key == .work)
        #expect(!kiln.passed && !kiln.failedOrStopped)
        let demo = try #require(g.unprompted.first)
        #expect(demo.passed)
        let abacus = try #require(g.unprompted.last)
        #expect(abacus.failedOrStopped)
        #expect(g.allTasks.count == 4)
    }

    /// Image height of a view drawn at a width, for the wrapping tests.
    @MainActor private func height(_ view: some View, width: CGFloat) throws -> Int {
        let r = ImageRenderer(content: view.frame(width: width).fixedSize(horizontal: false, vertical: true).environment(\.colorScheme, .dark))
        r.scale = 1
        return try #require(r.nsImage?.representations.first?.pixelsHigh)
    }

    /// At the large Dynamic Type sizes a row is as narrow as a small width: the stepper and a task's first line wrap
    /// onto more lines instead of running off or crushing the project name.
    @MainActor
    @Test func theStepperAndTaskLineWrapWhenNarrow() throws {
        SharedTheme.appDefault = .hecate
        let tasks = try graph().requests[0].tasks
        let wide = try height(LoopStepperA(stages: tasks[0].stages, compact: true), width: 400)
        let narrow = try height(LoopStepperA(stages: tasks[0].stages, compact: true), width: 110)
        #expect(narrow > wide)
        let store = try HubStore(board: board(), inbox: [])
        let line = try WorkBody(graph: graph(), compact: true).environment(store)
        #expect(try height(line, width: 160) > height(line, width: 358))
        if let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] {
            let r = ImageRenderer(content: line.frame(width: 200).fixedSize(horizontal: false, vertical: true).background(LookA.window).environment(\.colorScheme, .dark))
            r.scale = 2
            if let tiff = r.nsImage?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("work-iphone-narrow.png"))
            }
        }
    }

    @Test func theLoopShowsItsLabels() {
        #expect(LoopCardA.labels["Work"] == "Mode")
        #expect(LoopCardA.labels["Brief"] == "Rules & skills")
    }
#endif
