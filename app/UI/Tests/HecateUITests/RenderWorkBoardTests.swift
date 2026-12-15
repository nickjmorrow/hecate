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
          "byDay":[{"day":"2026-12-01","usd":0.62},{"day":"2026-12-03","usd":1.4},{"day":"2026-12-07","usd":0.9},
                   {"day":"2026-12-10","usd":0.75},{"day":"2026-12-14","usd":0.45}],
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

    /// The hub's own /v1/setup (HECATE_SETUP_JSON, from setupView in src/hub/setup.ts) drawn too, to see the real rule list.
    @MainActor
    private func realSetupViews(mac: CGFloat, phone: CGFloat) -> [(String, AnyView, CGFloat)] {
        guard let path = ProcessInfo.processInfo.environment["HECATE_SETUP_JSON"],
              let data = FileManager.default.contents(atPath: path),
              let real = try? JSONDecoder().decode(Setup.self, from: data) else { return [] }
        return [("how-real-mac", AnyView(HowItWorksBody(setup: real, compact: false)), mac),
                ("how-real-iphone", AnyView(HowItWorksBody(setup: real, compact: true)), phone)]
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
        let december = Date(timeIntervalSince1970: 1_797_249_600) // 14 Dec 2026, the fixture's month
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
            ("costs-mac", page("Costs", "Monthly spend, cap, and breakdown", "All time $30.50", CostsContent(board: board, compact: false, now: december)), mac),
            ("costs-iphone", AnyView(CostsContent(board: board, compact: true, now: december)), phone),
            ("how-mac", page("How it works", "The loop every task goes round, your current settings, models, and harness rules", "",
                             HowItWorksBody(setup: setup, compact: false)), mac),
            ("how-iphone", AnyView(HowItWorksBody(setup: setup, compact: true)), phone),
        ] + realSetupViews(mac: mac, phone: phone)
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

    /// The hub's seven steps (src/hub/setup.ts) land on the design's four cards, each footer labelled for what it is: a
    /// limit is a limit, never a mode.
    @Test func theLoopFootersFollowTheHubsSteps() throws {
        let loop = try setup().loop
        #expect(loop.count == 7)
        let cards = LoopCardA.cards(from: loop)
        #expect(cards.map(\.title) == ["Brief", "Work", "Check", "Done"])
        #expect(cards.map(\.number) == [1, 2, 3, 4])
        // Brief = You ask + Brief: the open-task limit from You ask.
        #expect(cards[0].footers == [.init(label: "Open", value: "3 of its tasks at once")])
        // Work = Work.
        #expect(cards[1].footers == [.init(label: "Limit", value: "45 min of work, 10 min silent at most")])
        // Check = Independent check + Check at the finish + Send back: the reviewer, the retries, then the rounds.
        #expect(cards[2].footers == [.init(label: "Reviewer", value: "the worker's model, Sonnet at the least"), .init(label: "Retries", value: "turned back up to 3 times"),
                                     .init(label: "Rounds", value: "3 rounds in all")])
        // Done = Commit and report, which has no setting.
        #expect(cards[3].footers.isEmpty)
        // The iPhone row shows a labelled footer: Check's is its rounds, never a bare reviewer.
        #expect(LoopCardA.phoneFooter(cards[2]) == .init(label: "Rounds", value: "3 rounds in all"))
        #expect(LoopCardA.phoneFooter(cards[3]) == nil)
        #expect(!LoopCardA.labels.values.contains("Mode"))
        // Every hub step is held by exactly one card.
        #expect(LoopCardA.stages.flatMap(\.steps).count == 7)
        #expect(Set(LoopCardA.stages.flatMap(\.steps)) == Set(loop.map(\.title)))
    }

    /// The drawing's board, graph and setup, for the other render tests (RenderScreensTests).
    func fixtureBoard() throws -> Board { try board() }
    func fixtureGraph() throws -> Graph { try graph() }

    /// An item wider than the line is cut to the line, not laid out past its edge.
    @MainActor
    @Test func aVeryLongProjectNameStaysInsideItsLine() throws {
        SharedTheme.appDefault = .hecate
        let name = String(repeating: "VeryLongProjectName", count: 12)
        var g = try graph()
        let t = g.requests[0].tasks[0]
        g.requests[0].tasks[0] = GraphTask(id: t.id, projectId: t.projectId, project: name, objective: t.objective, origin: t.origin, createdAt: t.createdAt,
                                           ended: false, round: 1, stages: t.stages, costUsd: t.costUsd, model: t.model, modelUsed: nil)
        let store = try HubStore(board: board(), inbox: [])
        let view = WorkBody(graph: g, compact: true).environment(store)
        let r = ImageRenderer(content: view.frame(width: 358).fixedSize(horizontal: false, vertical: true).environment(\.colorScheme, .dark))
        #expect(try #require(r.nsImage).size.width == 358)
        // The line itself: offered 200 pt, a long name wraps onto its second line, so the flow is taller than with a short name.
        // Laid out at the name's own width (the old behaviour) it would be one line, as tall as the short one.
        func flow(_ text: String) -> some View { FlowLine(spacing: 8) { Text(text).font(LookA.text(13)).lineLimit(2) } }
        let short = try height(flow("Kiln"), width: 200)
        let long = try height(flow(name), width: 200)
        #expect(long > short)
    }
#endif
