// The tree sidebar (Juice direction B): what it lists from a made-up board, what clicking each part does (real mouse events
// into an off-screen window), and a render of it for the report. No sample name is in the app's code: every name is here.
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    extension Probe.Screen {
        /// The sidebar's small + on the Chats header sits at the right edge, `x`, and at a height that depends on what the sidebar
        /// lists. Walks down that edge in steps a little wider than the 22 pt button (so at most one click lands on it; a second
        /// pass is offset by half a step) and returns the height of the click that made `started` true, or nil. A window has no
        /// accessibility tree to ask, and each other click on that edge only picks a row.
        func clickChatsPlus(x: CGFloat = 239, from: CGFloat = 60, to: CGFloat = 700, wait: TimeInterval = 0.12, started: () -> Bool) -> CGFloat? {
            for offset in [CGFloat(0), 11] {
                var y = from + offset
                while y < to {
                    click(x, y)
                    RunLoop.current.run(until: Date().addingTimeInterval(wait))
                    if started() { return y }
                    y += 23
                }
            }
            return nil
        }
    }

    /// What the sidebar changed, for a test to read.
    @MainActor final class Chosen {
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
        private func screen(_ chosen: Chosen, inbox: [InboxItem] = [], questions: Int = 2) throws -> (Probe.Screen, HubStore) {
            SharedTheme.appDefault = .hecate
            // The faces first: until they register the text falls back to the system font, whose rows are another height.
            LookAFonts.register()
            UserDefaults.standard.set(false, forKey: "hecate.archivedOpen")
            let store = try fxStore(board: sidebarBoard(questions: questions), inbox: inbox)
            let view = SidebarA(pick: Binding(get: { chosen.pick }, set: { chosen.pick = $0 }),
                                selection: Binding(get: { chosen.selection }, set: { chosen.selection = $0 }),
                                onNew: { chosen.news += 1 })
                .environment(store)
            return (Probe.Screen(HStack(spacing: 0) { view; Spacer(minLength: 0) }, size: CGSize(width: 400, height: 760), settle: 0.4), store)
        }

        /// A click, then time for the sidebar to redraw before the next one (a click that follows too soon lands on the old layout).
        private func tap(_ s: Probe.Screen, _ x: CGFloat, _ y: CGFloat) {
            s.click(x, y)
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }

        /// Where each part sits in the 260-wide sidebar (y from the top of the window).
        private enum At {
            static let orchestrator = CGPoint(x: 100, y: 68)
            static let board = CGPoint(x: 100, y: 95)
            static let inbox = CGPoint(x: 100, y: 122)
        }

        /// The orchestrator is the front door: no New Chat button heads the sidebar. A one-off chat starts from the small +
        /// on the Chats header (⌘N does the same).
        @Test func thereIsNoNewChatButtonAtTheTopAndTheChatsHeadersPlusStartsOne() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            // Where the button was (the top, over the whole width): nothing starts a chat.
            for y in stride(from: CGFloat(44), through: 70, by: 6) { s.click(130, y) }
            #expect(c.news == 0, "nothing is at the top where the button was")
            let plusAt = try #require(s.clickChatsPlus { c.news == 1 }, "the Chats header has its +")
            #expect(plusAt > At.inbox.y + 200, "it is down at the Chats header, not above the orchestrator")
            #expect(c.news == 1)
        }

        @Test func theOrchestratorBoardAndInboxOpenTheirScreens() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            s.click(At.board.x, At.board.y)
            #expect(c.pick == .tab(.board))
            s.click(At.inbox.x, At.inbox.y)
            #expect(c.pick == .tab(.inbox))
            s.click(At.orchestrator.x, At.orchestrator.y)
            #expect(c.pick == .tab(.orchestrator))
        }

        /// CHATS, shown alone at 244 wide: the header is the first row, so the + sits at its right end.
        private func chatsScreen(_ chats: [FreeChat], _ log: Chosen) -> Probe.Screen {
            SharedTheme.appDefault = .hecate
            LookAFonts.register()
            let section = ChatsSectionA(chats: chats, filter: nil, picked: nil, creating: false, onNew: { log.news += 1 }, open: { log.pick = .chat($0) })
            return Probe.Screen(section.frame(width: 244, height: 140, alignment: .top).background(LookA.sidebar), size: CGSize(width: 244, height: 140), settle: 0.3)
        }

        @Test func chatsHasItsOwnEmptyStateAndAPlusOnItsHeader() {
            let c = Chosen()
            let s = chatsScreen([], c)
            s.click(227, 11)
            #expect(c.news == 1, "the + on the CHATS header starts a chat")
            // Not the header's title, not the empty-state line.
            s.click(30, 11)
            s.click(60, 33)
            #expect(c.news == 1 && c.pick == .tab(.orchestrator))
        }

        @Test func aOneOffChatRowOpensItsChatAndOffersNothingToShip() throws {
            let c = Chosen()
            let board = try sidebarBoard()
            let s = chatsScreen(try #require(board.chats), c)
            // The first row sits under the header: its tap opens the chat; there is no second control on it.
            s.click(80, 35)
            #expect(c.pick == .chat("c-battery"))
            // The type has no project to ship from.
            let fields = Mirror(reflecting: try #require(board.chats?.first)).children.compactMap(\.label)
            #expect(!fields.contains("projectId") && !fields.contains("inPlace"))
        }

        @Test func theSidebarBoardWithoutChatsStillDecodes() throws {
            let board = try sidebarBoard(withoutChats: true)
            #expect(board.chats?.isEmpty == true)
        }

        @Test func theWidthIsTheDesignsAndMacPicksKeepAcrossAReload() {
            #expect(LookA.sidebarWidth == 260)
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

        @Test func aProjectItsAgentsAndAFreeChatEachOpenTheirOwn() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            // (The Ideas row under Inbox is 27 pt, and sits above all of these.)
            tap(s, 130, 216)
            #expect(c.pick == .project("kiln"))
            tap(s, 130, 241)
            #expect(c.pick == .chat("a-glaze"))
            tap(s, 130, 265)
            #expect(c.pick == .chat("a-notes"))
            // (A waiting agent now has its reason, two lines, under its title: the rows below sit lower.)
            tap(s, 130, 470)
            #expect(c.pick == .chat("c-battery"))
            tap(s, 130, 497)
            #expect(c.pick == .chat("c-talk"))
        }

        @Test func filterOpensAStripAndOnePillNarrowsTheProjects() throws {
            let c = Chosen()
            let (s, _) = try screen(c)
            tap(s, 215, 191)
            // The strip pushes the projects down. Pick "Waiting": only Orchard is waiting, so it is now the first row (y 275).
            tap(s, 155, 217)
            tap(s, 130, 275)
            #expect(c.pick == .project("orchard"), "Kiln is filtered out, so the first row is Orchard")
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

        /// A selected row (the blue fill and its outline) and the open row (the quiet grey) are not drawn alike.
        @Test func aSelectedRowDoesNotLookLikeTheOpenOne() throws {
            func rowPixels(open: Bool, selected: Bool) throws -> [UInt8] {
                SharedTheme.appDefault = .hecate
                LookAFonts.register()
                let store = try fxStore(board: sidebarBoard(), inbox: [])
                let kiln = try #require(try sidebarBoard().projects.first { $0.id == "kiln" })
                let row = ProjectRowA(project: kiln, picked: open, selected: selected, targets: ["kiln"], open: {}, select: { _ in })
                    .environment(store).frame(width: 244).padding(8).background(LookA.sidebar)
                let s = Probe.Screen(row, size: CGSize(width: 260, height: 60), settle: 0.2)
                let rep = try #require(s.host.bitmapImageRepForCachingDisplay(in: s.host.bounds))
                s.host.cacheDisplay(in: s.host.bounds, to: rep)
                return Array(UnsafeBufferPointer(start: rep.bitmapData, count: rep.bytesPerRow * rep.pixelsHigh))
            }
            let open = try rowPixels(open: true, selected: false)
            let selected = try rowPixels(open: false, selected: true)
            let plain = try rowPixels(open: false, selected: false)
            #expect(open != selected, "open and selected are drawn differently")
            #expect(open != plain, "the open row is marked")
            #expect(selected != plain)
        }

        @Test func clearInTheBarClearsTheSelection() throws {
            let c = Chosen()
            c.selection = ["kiln", "orchard"]
            let (s, _) = try screen(c)
            tap(s, 96, 226)
            #expect(c.selection.isEmpty)
        }

        @Test func renderTheSidebar() throws {
            guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
            let c = Chosen()
            c.pick = .chat("a-glaze")
            let store = try fxStore(board: sidebarBoard(), inbox: [fxApproval("i1", "kiln", "Run the migration", "npm run migrate")])
            let view = SidebarA(pick: Binding(get: { c.pick }, set: { c.pick = $0 }), selection: .constant([]), onNew: {})
                .environment(store).background(LookA.sidebar)
            try Self.write(view, size: CGSize(width: 262, height: 760), name: "sidebar-tree-mac.png", dir: dir)
            // With the chat open beside it, the header's context pill.
            let both = HStack(spacing: 0) {
                SidebarA(pick: Binding(get: { c.pick }, set: { c.pick = $0 }), selection: .constant([]), onNew: {})
                ChatPane(chatID: "a-glaze")
            }
            .environment(store).background(LookA.window)
            try Self.write(both, size: CGSize(width: 1100, height: 760), name: "sidebar-tree-with-chat-mac.png", dir: dir)
            // The board with its open questions, beside the sidebar.
            let boardData = try sidebarBoard()
            let boardPage = HStack(spacing: 0) {
                SidebarA(pick: .constant(.tab(.board)), selection: .constant([]), onNew: {})
                VStack(spacing: 0) {
                    PageHeaderA(title: "Board", subtitle: "Goals and live status across your projects") { Text("Pick a project to open its chat") }
                    BoardSections(board: boardData, selection: .constant(nil), compact: false)
                    Spacer(minLength: 0)
                }
            }
            .environment(store).background(LookA.window)
            try Self.write(boardPage, size: CGSize(width: 1100, height: 760), name: "board-questions-mac.png", dir: dir)
        }

        /// The multi-select bar and the open filter strip, for the report.
        @Test func renderSelectionAndFilter() throws {
            guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
            let selecting = Chosen()
            selecting.selection = ["kiln", "orchard"]
            let (a, _) = try screen(selecting)
            try Self.snapshot(a.host, name: "sidebar-tree-selected-mac.png", dir: dir)
            let (b, _) = try screen(Chosen())
            b.click(215, 194)
            try Self.snapshot(b.host, name: "sidebar-tree-filter-mac.png", dir: dir)
        }

        private static func snapshot(_ host: NSView, name: String, dir: String) throws {
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try #require(rep.representation(using: .png, properties: [:]))
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
        }

        private static func write(_ view: some View, size: CGSize, name: String, dir: String, dark: Bool = true) throws {
            SharedTheme.appDefault = .hecate
            let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height).environment(\.colorScheme, dark ? .dark : .light))
            host.frame = CGRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.6))
            host.layoutSubtreeIfNeeded()
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try #require(rep.representation(using: .png, properties: [:]))
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
        }
    }
#endif
