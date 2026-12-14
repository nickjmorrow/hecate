// The sidebar (design/juice/window-b.html): the system's sidebar list, what it lists from a made-up board, and what
// clicking each row does (real mouse events into an off-screen window, at the rows the list itself reports), and a render
// of it for the report. No sample name is in the app's code: every name is here.
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    extension Probe.Screen {
        /// The table behind a SwiftUI `List` in this window.
        var listTable: NSTableView? {
            func find(_ v: NSView) -> NSTableView? {
                if let t = v as? NSTableView { return t }
                for s in v.subviews { if let t = find(s) { return t } }
                return nil
            }
            return find(host)
        }

        /// Each row of the list (headers and rows alike), top to bottom, in the host's coordinates (top-left origin).
        func listRows() -> [CGRect] {
            guard let t = listTable else { return [] }
            return (0..<t.numberOfRows).map { i in
                let r = t.convert(t.rect(ofRow: i), to: host)
                return host.isFlipped ? r : CGRect(x: r.minX, y: host.bounds.height - r.maxY, width: r.width, height: r.height)
            }
        }

        /// Selects rows as a click (or ⌘-click, for several) does, through the list's own table. A test window is never key,
        /// and a table ignores clicks in a window that can't be, so the selection goes to the table the click would reach.
        func selectRows(_ rows: [Int]) {
            listTable?.selectRowIndexes(IndexSet(rows), byExtendingSelection: false)
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        }

        /// The rows that are section headers (the list draws them in a header view of its own), by index.
        func headerRows() -> [Int] {
            guard let t = listTable else { return [] }
            return (0..<t.numberOfRows).filter { i in
                t.rowView(atRow: i, makeIfNecessary: true)?.subviews.contains { String(describing: type(of: $0)).contains("Header") } ?? false
            }
        }
    }

    /// What the sidebar changed, for a test to read. Observed, as the shell's state is, so the list redraws its selection.
    @MainActor @Observable final class Chosen {
        var pick: MacPick = .tab(.orchestrator)
        var selection: Set<String> = []
        var news = 0
    }

    private func agent(_ id: String, _ title: String, state: String, project: String, used: Int? = nil, window: Int? = 200_000, kind: String = "build", inPlace: Bool = false) -> String {
        let ctx = used.map { #""context":{"usedTokens":\#($0),"windowTokens":\#(window.map(String.init) ?? "null"),"at":"2026-12-07T11:00:00.000Z"}"# } ?? #""context":null"#
        return """
        {"chatId":"\(id)","projectId":"\(project)","title":"\(title)","kind":"\(kind)","state":"\(state)","queued":false,"chatState":"open","inPlace":\(inPlace),
         "startedBy":"owner","task":null,"lastActiveAt":"2026-12-07T11:50:00.000Z",\(ctx)}
        """
    }

    /// A one-off chat as the hub sends it: no project, no in-place flag.
    private func free(_ id: String, _ title: String, state: String, used: Int? = nil) -> String {
        let ctx = used.map { #""context":{"usedTokens":\#($0),"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"}"# } ?? #""context":null"#
        return """
        {"chatId":"\(id)","title":"\(title)","kind":"ask","state":"\(state)","queued":false,"chatState":"open",
         "startedBy":"owner","task":null,"lastActiveAt":"2026-12-07T11:50:00.000Z",\(ctx)}
        """
    }

    /// A project row with the sidebar's extra fields: its icon, its Main's context and its other chats.
    private func tree(_ id: String, _ name: String, _ state: String, icon: String?, used: Int?, agents: [String] = [], status: String? = nil) -> String {
        let base = fxProject(id, name, state, doing: state == "working" ? "Working" : nil, last: state == "done" ? "Finished a task" : nil, task: "t-\(id)", status: status)
        let ctx = used.map { #""context":{"usedTokens":\#($0),"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"}"# } ?? #""context":null"#
        return "{" + #""icon":\#(icon.map { "\"\($0)\"" } ?? "null"),\#(ctx),"agents":[\#(agents.joined(separator: ","))],"# + base.dropFirst()
    }

    @MainActor func sidebarBoard(questions: Int = 2, withoutChats: Bool = false) throws -> Board {
        let qs = (1...questions).map { #"{"id":"q\#($0)","projectId":"kiln","project":"Kiln","title":"Question \#($0)","options":["Yes","No"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false}"# }
        let chats = withoutChats ? [] : [
            free("c-battery", "Compare home batteries", state: "working", used: 108_000),
            free("c-talk", "Draft the talk outline", state: "done", used: 44_000),
        ]
        let projects = [
            tree("kiln", "Kiln", "working", icon: "hammer", used: 40_000, agents: [
                agent("a-glaze", "Fix the glaze test", state: "working", project: "kiln", used: 124_000),
                agent("a-notes", "Write the firing notes", state: "waiting", project: "kiln", used: 68_000),
            ]),
            tree("orchard", "Orchard", "waiting", icon: "leaf", used: 96_000),
            tree("meadow", "Meadow Lane", "done", icon: nil, used: 58_000),
            tree("tide", "Tide", "done", icon: "water.waves", used: nil, status: "paused"),
            tree("demo", "Old Demo", "done", icon: nil, used: nil, status: "archived"),
        ]
        return try fxDecode(Board.self, """
        {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
         "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
         "projects":[\(projects.joined(separator: ","))],"chats":[\(chats.joined(separator: ","))],"questions":[\(qs.joined(separator: ","))],"goals":[]}
        """)
    }

    @MainActor
    @Suite(.serialized) struct SidebarTreeTests {
        private func screen(_ chosen: Chosen, inbox: [InboxItem] = [], questions: Int = 2, withoutChats: Bool = false, filterOpen: Bool = false) throws -> (Probe.Screen, HubStore) {
            SharedTheme.appDefault = .hecate
            // The faces first: until they register the text falls back to the system font, whose rows are another height.
            LookAFonts.register()
            UserDefaults.standard.set(false, forKey: "hecate.archivedOpen")
            let store = try fxStore(board: sidebarBoard(questions: questions, withoutChats: withoutChats), inbox: inbox)
            let view = SidebarA(pick: Binding(get: { chosen.pick }, set: { chosen.pick = $0 }),
                                selection: Binding(get: { chosen.selection }, set: { chosen.selection = $0 }),
                                onNew: { chosen.news += 1 }, filterOpen: filterOpen)
                .environment(store)
            return (Probe.Screen(HStack(spacing: 0) { view.frame(width: LookA.sidebarWidth); Spacer(minLength: 0) }, size: CGSize(width: 400, height: 900), settle: 0.5), store)
        }

        /// Every row chosen in turn, top to bottom: what each opened, in order (a header or a bar opens nothing). The page
        /// is set to one no row opens first, so every row that opens something counts.
        private func opened(_ s: Probe.Screen, _ c: Chosen) -> [MacPick] {
            var seen: [MacPick] = []
            for i in s.listRows().indices {
                c.pick = .chat("none")
                s.selectRows([i])
                if c.pick != .chat("none") { seen.append(c.pick) }
            }
            return seen
        }

        /// The row that opens `pick`, by choosing each in turn.
        private func row(opening pick: MacPick, _ s: Probe.Screen, _ c: Chosen) -> Int? {
            s.listRows().indices.first { i in
                c.pick = .chat("none")
                s.selectRows([i])
                return c.pick == pick
            }
        }

        /// The sidebar is the system's list (arrow keys, type-select and the focus ring come with it), and its rows are
        /// window-b.html's, in its order: the four places, the projects with their workers, the chats, then Workspace.
        @Test func theRowsAreASystemListInTheDesignsOrder() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            #expect(s.listTable != nil, "a List, not a hand-drawn column")
            #expect(opened(s, c) == [
                .tab(.orchestrator), .tab(.board), .tab(.inbox), .tab(.ideas),
                .project("kiln"), .chat("a-glaze"), .chat("a-notes"), .project("orchard"), .project("meadow"), .project("tide"),
                .chat("c-battery"), .chat("c-talk"),
                .tab(.schedules), .tab(.graph), .tab(.costs), .tab(.how),
            ])
        }

        /// The orchestrator is the front door: no New Chat button heads the sidebar. A one-off chat starts from the small +
        /// on the Chats header (⌘N does the same).
        @Test func thereIsNoNewChatButtonAtTheTopAndTheChatsHeadersPlusStartsOne() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            let tide = try #require(row(opening: .project("tide"), s, c))
            let battery = try #require(row(opening: .chat("c-battery"), s, c))
            // The headers: the first section's (empty), PROJECTS, CHATS and WORKSPACE. CHATS sits between the last project
            // and the first chat; nothing but the four places is above the projects.
            let headers = s.headerRows()
            #expect(headers.count == 4)
            #expect(headers.contains { $0 > tide && $0 < battery }, "the Chats header is under the projects")
            #expect(headers.dropFirst().first == 5, "only Orchestrator, Board, Inbox and Ideas come before PROJECTS")
            // The + itself, clicked (the header alone in a window: a list in a test window, never key, takes no clicks).
            let plus = Probe.Screen(ChatsHeaderA(sending: false) { c.news += 1 }.environment(\.colorScheme, .dark), size: CGSize(width: 240, height: 24))
            plus.click(240 - 10, 12)
            #expect(c.news == 1)
            let busy = Probe.Screen(ChatsHeaderA(sending: true) { c.news += 1 }, size: CGSize(width: 240, height: 24))
            busy.click(240 - 10, 12)
            #expect(c.news == 1, "off while one is being started")
        }

        /// No chats: the section is its header and its + alone (no "0", no empty line).
        @Test func anEmptyChatsSectionIsOnlyItsHeader() throws {
            let (with, _) = try screen(Chosen())
            let (without, _) = try screen(Chosen(), withoutChats: true)
            #expect(with.listRows().count - without.listRows().count == 2, "the two chats' rows, and nothing in their place")
            #expect(without.headerRows().count == 4, "the Chats header stays")
        }

        /// ⌘-click adds projects to the selection that changes them together; the page shown stays. A plain click opens one.
        @Test func commandClickSelectsSeveralProjectsAndAPlainClickOpensOne() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            let kiln = try #require(row(opening: .project("kiln"), s, c))
            let orchard = try #require(row(opening: .project("orchard"), s, c))
            s.selectRows([kiln])
            let rowsBefore = s.listRows().count
            #expect(c.pick == .project("kiln"))
            #expect(c.selection.isEmpty, "one row opens; nothing stays selected")
            s.selectRows([kiln, orchard])
            #expect(c.selection == ["kiln", "orchard"])
            #expect(c.pick == .project("kiln"), "the page shown stays")
            // A plain click on one of them afterwards opens it alone. (The bar that changes them together is a row under
            // the Projects header while they are selected, so Orchard is a row further down.)
            #expect(s.listRows().count == rowsBefore + 1)
            s.selectRows([orchard + 1])
            #expect(c.pick == .project("orchard") && c.selection.isEmpty)
        }

        /// The usage footer went; the month's spend is in the Board's subtitle, and the bar on Costs.
        @Test func theBoardSubtitleCarriesQuestionsWorkAndTheMonthsSpend() throws {
            let board = try sidebarBoard()
            #expect(BoardSubtitle.text(board) == "2 open questions · 1 working · API key $4.12 this month")
            let one = try sidebarBoard(questions: 1)
            #expect(BoardSubtitle.text(one).hasPrefix("1 open question · "))
            #expect(UsageFooter.fill(board.spend) == 4.12 / 25)
            let quiet = try fxBoard([fxProject("kiln", "Kiln", "done")])
            #expect(!BoardSubtitle.text(quiet).contains("open question"))
        }

        @Test func theSelectionRules() {
            let kiln = MacPick.project("kiln"), orchard = MacPick.project("orchard"), board = MacPick.tab(.board)
            #expect(SidebarSelection.shown(pick: board, selection: []) == [board])
            #expect(SidebarSelection.shown(pick: board, selection: ["kiln"]) == [kiln])
            // One row: it opens, and nothing stays selected.
            #expect(SidebarSelection.apply([orchard], old: [kiln], pick: kiln) == (orchard, []))
            // Two projects: selected together, the page stays.
            #expect(SidebarSelection.apply([kiln, orchard], old: [kiln], pick: kiln) == (kiln, ["kiln", "orchard"]))
            // ⌘-click on a screen beside a project: that screen opens alone.
            #expect(SidebarSelection.apply([kiln, board], old: [kiln], pick: kiln) == (board, []))
            // Nothing selected (empty space, or ⌘-click on the only row): the page stays.
            #expect(SidebarSelection.apply([], old: [kiln], pick: kiln) == (kiln, []))
        }

        /// The status filter narrows the projects to that status; the archived ones stay apart, under their fold, whatever
        /// the filter.
        @Test func theFilterNarrowsTheProjectsToOneStatus() throws {
            let projects = try sidebarBoard().projects
            let all = SidebarOrder.split(projects, filter: nil)
            #expect(Set(all.shown.map(\.id)) == ["kiln", "orchard", "meadow", "tide"])
            #expect(all.archived.map(\.id) == ["demo"])
            #expect(SidebarOrder.split(projects, filter: .working).shown.map(\.id) == ["kiln"])
            #expect(SidebarOrder.split(projects, filter: .waiting).shown.map(\.id) == ["orchard"])
            #expect(SidebarOrder.split(projects, filter: .paused).shown.map(\.id) == ["tide"])
            #expect(SidebarOrder.split(projects, filter: .inactive).shown.isEmpty)
            #expect(SidebarOrder.split(projects, filter: .working).archived.map(\.id) == ["demo"])
        }

        /// A ⇧-click range over the screen rows never opens a page at random (a Set has no order): the first added row in
        /// the list's order opens, and with no order known the page stays.
        @Test func aShiftClickRangeOverScreensOpensTheFirstInListOrder() {
            let orch = MacPick.tab(.orchestrator), board = MacPick.tab(.board), inbox = MacPick.tab(.inbox), ideas = MacPick.tab(.ideas)
            let order = [orch, board, inbox, ideas]
            #expect(SidebarSelection.apply([orch, board, inbox, ideas], old: [orch], pick: orch, order: order) == (board, []))
            #expect(SidebarSelection.apply([ideas, inbox, board], old: [ideas], pick: ideas, order: order) == (board, []))
            #expect(SidebarSelection.apply([orch, board, inbox], old: [orch], pick: orch) == (orch, []))
            // A project and screens: still one page, the first added screen.
            let kiln = MacPick.project("kiln")
            #expect(SidebarSelection.apply([kiln, inbox, ideas], old: [kiln], pick: kiln, order: order) == (inbox, []))
        }

        /// window-b.html's two-line rows: what it is on under the name, else its status in words.
        @Test func aProjectRowsSecondLineSaysWhatItIsOnElseItsStatus() throws {
            let board = try sidebarBoard()
            func line(_ id: String) throws -> String {
                try ProjectRowA(project: #require(board.projects.first { $0.id == id }), targets: [id]).secondLine
            }
            #expect(try line("orchard") == "Waiting on you")
            #expect(try line("tide") == "Paused")
            let kiln = try line("kiln")
            #expect(!kiln.isEmpty)
        }

        @Test func theSidebarBoardWithoutChatsStillDecodes() throws {
            let board = try sidebarBoard(withoutChats: true)
            #expect(board.chats?.isEmpty == true)
        }

        @Test func theWidthIsTheDesignsItResizesAndMacPicksKeepAcrossAReload() {
            #expect(LookA.sidebarWidth == 260)
            #expect(LookA.sidebarMinWidth < LookA.sidebarWidth && LookA.sidebarWidth < LookA.sidebarMaxWidth)
            #expect(MacPick(saved: MacPick.chat("c1").saved) == .chat("c1"))
            #expect(MacPick(saved: MacPick.project("kiln").saved) == .project("kiln"))
            #expect(MacPick(saved: MacPick.tab(.board).saved) == .tab(.board))
            #expect(MacPick(saved: "nonsense") == nil)
        }

        @Test func contextReadsAsAnExactPercentAndAPill() {
            let used = ChatContext(usedTokens: 124_000, windowTokens: 200_000, at: .now)
            #expect(used.percent == 62)
            #expect(used.pill == "62% · 124k / 200k")
            #expect(ChatContext(usedTokens: 1_500, windowTokens: nil, at: .now).percent == nil)
        }

        @Test func theBoardCarriesWhatTheTreeNeeds() throws {
            let board = try sidebarBoard()
            let kiln = try #require(board.projects.first { $0.id == "kiln" })
            #expect(kiln.icon == "hammer")
            #expect(kiln.context?.percent == 20, "its Main's own, not an agent's")
            #expect(kiln.agents?.map(\.title) == ["Fix the glaze test", "Write the firing notes"])
            #expect(kiln.agents?.map(\.state) == [.working, .waiting])
            #expect(board.chats?.count == 2)
            #expect(board.questions?.count == 2)
            // An older hub sends none of it, and the board still decodes.
            let old = try fxBoard([fxProject("kiln", "Kiln", "done")])
            #expect(old.projects[0].agents == nil && old.projects[0].context == nil && old.chats == nil)
        }

        /// The filter button on the Projects header opens the strip as a row of its own.
        @Test func theFilterButtonOpensItsStrip() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            // The button, clicked, opens the strip (the header alone in a window, as for the Chats +).
            var open = false
            let header = Probe.Screen(ProjectsHeaderA(filter: nil, filterOpen: Binding(get: { open }, set: { open = $0 }), canFilter: true),
                                      size: CGSize(width: 240, height: 24))
            header.click(240 - 10, 12)
            #expect(open)
            // Open, the strip is a row of its own under the header.
            let opened = try openFilterScreen()
            let rows = opened.listRows()
            #expect(rows.count == s.listRows().count + 1, "the strip is a row under the header")
            #expect(opened.headerRows().dropFirst().first == 5 && rows[6].height > rows[5].height, "the row under PROJECTS")
        }

        /// A sidebar that starts with its filter strip open.
        private func openFilterScreen() throws -> Probe.Screen {
            let c = Chosen()
            let (s, _) = try screen(c, filterOpen: true)
            return s
        }

        @Test func theFilterCoversChatsAndAgentsByTheirState() throws {
            let board = try sidebarBoard()
            let chats = try #require(board.chats)
            #expect(chats.filter { SidebarOrder.keeps($0, filter: .working) }.map(\.chatId) == ["c-battery"])
            #expect(chats.filter { SidebarOrder.keeps($0, filter: .done) }.map(\.chatId) == ["c-talk"])
            #expect(chats.allSatisfy { SidebarOrder.keeps($0, filter: nil) })
            #expect(chats.filter { SidebarOrder.keeps($0, filter: .paused) }.isEmpty)
            let kiln = try #require(board.projects.first { $0.id == "kiln" })
            #expect(kiln.agents?.filter { SidebarOrder.keeps($0, filter: .waiting) }.map(\.chatId) == ["a-notes"])
        }

        /// With projects selected, the bar that changes them together is a row of its own, and its Clear clears them.
        @Test func clearInTheBarClearsTheSelection() throws {
            let c = Chosen()
            c.selection = ["kiln", "orchard"]
            let (s, _) = try screen(c)
            // The bar is a row of its own under the Projects header.
            let (plain, _) = try screen(Chosen())
            #expect(s.listRows().count == plain.listRows().count + 1)
            // Its Clear, clicked (the bar alone in a window, as for the Chats +), clears them. Clear follows "2 selected".
            let store = try fxStore(board: sidebarBoard(), inbox: [])
            let bar = Probe.Screen(BulkBarA(ids: ["kiln", "orchard"]) { c.selection = [] }.environment(store), size: CGSize(width: 240, height: 60))
            for x in stride(from: CGFloat(60), through: 120, by: 6) where !c.selection.isEmpty {
                for y in stride(from: CGFloat(8), through: 52, by: 8) where !c.selection.isEmpty { bar.click(x, y) }
            }
            #expect(c.selection.isEmpty)
        }

        @Test func renderTheSidebar() throws {
            guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
            let c = Chosen()
            c.pick = .chat("a-glaze")
            let (s, _) = try screen(c, inbox: [fxApproval("i1", "kiln", "Run the migration", "npm run migrate")])
            try Self.snapshot(s.host, name: "sidebar-tree-mac.png", dir: dir)
        }

        /// The multi-select bar and the open filter strip, for the report.
        @Test func renderSelectionAndFilter() throws {
            guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
            let selecting = Chosen()
            selecting.selection = ["kiln", "orchard"]
            let (a, _) = try screen(selecting)
            try Self.snapshot(a.host, name: "sidebar-tree-selected-mac.png", dir: dir)
            let b = try openFilterScreen()
            try Self.snapshot(b.host, name: "sidebar-tree-filter-mac.png", dir: dir)
        }

        private static func snapshot(_ host: NSView, name: String, dir: String) throws {
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try #require(rep.representation(using: .png, properties: [:]))
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
        }
    }
#endif
