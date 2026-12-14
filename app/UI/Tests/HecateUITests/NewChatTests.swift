// New Chat and Inbox Clear against the real Mac shell's store and a stand-in hub in memory (URLProtocol): New Chat asks
// the hub for a free-standing chat, opens it and puts the keyboard in its box; Clear answers the open questions with
// their suggested answers. Real mouse events into an off-screen window where a view takes them; his own app and hub are
// not touched.
#if os(macOS)
    import AppKit
    import Observation
    import SharedUI
    import SwiftUI
    import Synchronization
    import Testing
    @testable import HecateUI

    @MainActor
    @Observable final class TabBox {
        var tab: AppTab
        init(_ tab: AppTab) { self.tab = tab }
    }

    private struct ShellHarness: View {
        @Bindable var box: TabBox
        let store: HubStore
        var body: some View { MacShell(tab: $box.tab).environment(store) }
    }

    /// A hub in memory: the board (with one question and no chats until one is made), the inbox, and the two calls under test.
    private final class SidebarHub: URLProtocol, @unchecked Sendable {
        struct State {
            var requests: [String] = []
            var made = false
        }

        static let state = Mutex(State())
        static func reset() { state.withLock { $0 = State() } }
        static func count(_ request: String) -> Int { state.withLock { $0.requests.filter { $0 == request }.count } }

        override class func canInit(with _: URLRequest) -> Bool { true }
        override class func canonicalRequest(for r: URLRequest) -> URLRequest { r }
        override func stopLoading() {}

        private static let chat = """
        {"chatId":"c-new","title":"New chat","kind":"ask","state":"done","queued":false,"chatState":"open",
         "startedBy":"owner","task":null,"lastActiveAt":"2026-12-07T12:00:00.000Z","context":null}
        """

        override func startLoading() {
            guard let url = request.url else { return }
            let key = "\(request.httpMethod ?? "GET") \(url.path)"
            let made = Self.state.withLock { s in
                s.requests.append(key)
                if key == "POST /v1/chats" { s.made = true }
                return s.made
            }
            func reply(_ body: String) {
                let head = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(body.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
            switch key {
            case "GET /v1/board":
                reply("""
                {"at":"2026-12-07T12:00:00.000Z","seq":1,"epoch":"e","runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
                 "spend":{"monthUsd":1,"monthCapUsd":25,"totalUsd":2,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
                 "projects":[\(fxProject("kiln", "Kiln", "done", task: "t1"))],"chats":[\(made ? Self.chat : "")],"questions":[],"goals":[]}
                """)
            case "GET /v1/inbox":
                let open = url.query?.contains("status=open") ?? true
                reply(open ? """
                [{"id":"q1","projectId":"kiln","kind":"question","title":"Glaze the mugs blue?","detail":null,"command":null,
                  "options":[{"label":"Yes","text":"Do it."},{"label":"No","text":"Don't."}],"defaultLabel":"No","status":"open","answer":null,
                  "usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z","answeredAt":null},
                 {"id":"q2","projectId":"kiln","kind":"question","title":"Which kiln schedule?","detail":null,"command":null,
                  "options":[{"label":"Slow","text":"Slow."},{"label":"Fast","text":"Fast."}],"defaultLabel":"none","status":"open","answer":null,
                  "usedDefault":false,"createdAt":"2026-12-07T11:01:00.000Z","answeredAt":null},
                 {"id":"a1","projectId":"kiln","kind":"approval","title":"Run the migration","detail":null,"command":"npm run migrate",
                  "options":[{"label":"Deny","text":"No."},{"label":"Allow","text":"Yes."}],"defaultLabel":"Deny","status":"open","answer":null,
                  "usedDefault":false,"createdAt":"2026-12-07T11:02:00.000Z","answeredAt":null}]
                """ : "[]")
            case "POST /v1/inbox/q1/answer", "POST /v1/inbox/q2/answer", "POST /v1/inbox/a1/answer":
                reply(#"{"id":"x","projectId":"kiln","kind":"question","title":"t","detail":null,"command":null,"options":[],"defaultLabel":"none","status":"answered","answer":"No","usedDefault":true,"createdAt":"2026-12-07T11:00:00.000Z","answeredAt":"2026-12-07T12:00:00.000Z"}"#)
            case "GET /v1/chat", "GET /v1/schedules": reply("[]")
            case "POST /v1/chats": reply(#"{"chat":\#(Self.chat)}"#)
            case "POST /v1/inbox/defaults": reply(#"{"answered":1}"#)
            case "POST /v1/chats/c-new/messages": reply(#"{"taskId":"t9","started":true}"#)
            case "GET /v1/chats/c-new/events": reply("[]")
            case "PUT /v1/projects/kiln/icon": reply(#"{"projectId":"kiln","icon":"hammer"}"#)
            default:
                let head = HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                client?.urlProtocol(self, didReceive: head, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: Data(#"{"error":"not found"}"#.utf8))
                client?.urlProtocolDidFinishLoading(self)
            }
        }
    }

    @MainActor
    @Suite(.serialized) struct NewChatTests {
        private func shell() async throws -> (TabBox, Probe.Screen, HubStore) {
            SharedTheme.appDefault = .hecate
            SidebarHub.reset()
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [SidebarHub.self]
            let store = HubStore(client: HubClient(baseURL: URL(string: "http://hub.test")!, token: "t", session: URLSession(configuration: config)))
            await store.refresh()
            let box = TabBox(.orchestrator)
            return (box, Probe.Screen(ShellHarness(box: box, store: store), size: CGSize(width: 1100, height: 700), settle: 0.5), store)
        }

        private func until(_ what: String, _ ok: () -> Bool) async {
            for _ in 0..<300 {
                if ok() { return }
                try? await Task.sleep(for: .milliseconds(10))
            }
            Issue.record("timed out waiting for \(what)")
        }

        /// The shell's New Chat (what the Chats header's +, the Board's button and ⌘N call; the + itself is clicked in
        /// SidebarTreeTests). The shell's sidebar is the system's list, which takes no clicks in a test window that is never
        /// key, so the starter the shell holds is driven directly here.
        @Test func newChatAsksTheHubForAFreeChatOpensItAndPutsTheKeyboardInItsBox() async throws {
            let (_, screen, store) = try await shell()
            #expect(screen.listTable != nil, "the shell's sidebar is the list")
            let before = BoxFocus.shared.asks
            let starter = NewChatStarter()
            var opened: [String] = []
            starter.start(store) { opened.append($0) }
            await until("the chat to be made") { SidebarHub.count("POST /v1/chats") == 1 }
            await until("the keyboard") { BoxFocus.shared.asks == before + 1 }
            #expect(SidebarHub.count("POST /v1/chats") == 1)
            #expect(BoxFocus.shared.asks == before + 1)
            #expect(opened == ["c-new"])
            #expect(store.board?.chats?.map(\.chatId) == ["c-new"])
        }

        /// The shell's +, the Board's button and ⌘N all reach its one `newChat`, which runs the starter it holds. A test
        /// window is never key, so neither the list's header + nor a menu key can be pressed in it (and its accessibility
        /// tree is not built); the wiring is read from the shell's source, the closest seam, and the starter and ⌘N's
        /// action are run in the tests beside this one.
        @Test func theShellsPlusBoardButtonAndCommandNReachItsNewChatStarter() throws {
            let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
                .appendingPathComponent("Sources/HecateUI/MacShell.swift")
            let source = try String(contentsOf: file, encoding: .utf8)
            #expect(source.contains("SidebarA(pick: $pick, selection: $selection, onNew: newChat)"), "the sidebar's + is the shell's newChat")
            #expect(source.contains("MacBoard(pick: $pick, newChat: newChat)"), "the Board's button is the shell's newChat")
            #expect(source.contains("newRequest: newChat,"), "⌘N's action is the shell's newChat")
            #expect(source.contains("starter.start(store) { pick = .chat($0) }"), "newChat runs the starter and opens the chat")
        }

        /// ⌘N is New Chat, and the menu item runs the shell's newRequest (MacShell sets it to the same newChat as its +).
        @Test func commandNRunsTheShellsNewChat() {
            #expect(MacShortcut.newRequest.key.0 == "n" && MacShortcut.newRequest.key.1 == .command)
            var news = 0
            let actions = ShellActions(projects: [], go: { _ in }, newRequest: { news += 1 }, jumpToProject: {}, showShortcuts: {})
            actions.action(.newRequest)?()
            #expect(news == 1)
        }

        /// A one-off chat belongs to no project: its type has no project to ship from and no in-place flag.
        @Test func aOneOffChatHasNoProjectAndNoInPlaceFlag() throws {
            let chat = try #require(sidebarBoard().chats?.first)
            let fields = Mirror(reflecting: chat).children.compactMap(\.label)
            #expect(!fields.contains("projectId") && !fields.contains("inPlace"))
        }

        @Test func aSecondPressWhileTheHubIsAskedMakesNoSecondChat() async throws {
            let (_, _, store) = try await shell()
            let starter = NewChatStarter()
            starter.start(store) { _ in }
            #expect(starter.making)
            starter.start(store) { _ in }
            await until("the chat to be made") { SidebarHub.count("POST /v1/chats") >= 1 }
            await until("the press to finish") { !starter.making }
            #expect(SidebarHub.count("POST /v1/chats") == 1)
        }

        /// Only an open question with a suggestion qualifies: not the question without one, not the approval.
        @Test func onlyAQuestionWithASuggestionIsOffered() async throws {
            let (_, _, store) = try await shell()
            #expect(store.inbox.map(\.id) == ["q1", "q2", "a1"])
            #expect(store.inbox.filter { $0.suggestedAnswer != nil }.map(\.id) == ["q1"])
            #expect(store.inbox.first { $0.id == "q1" }?.suggestedAnswer?.label == "No")
        }

        @Test func theButtonOpensTheConfirmAndSendsNothingYet() async throws {
            // The button shows while the pointer is over the Inbox row (a hover a test window cannot make), so it is clicked on its own.
            let (_, _, store) = try await shell()
            final class Flag { var on = false }
            let flag = Flag()
            let screen = Probe.Screen(InboxClearA(confirming: Binding(get: { flag.on }, set: { flag.on = $0 })).environment(store),
                                      size: CGSize(width: 200, height: 40), settle: 0.2)
            screen.click(100, 20)
            #expect(flag.on)
            try await Task.sleep(for: .milliseconds(150))
            #expect(SidebarHub.count("POST /v1/inbox/q1/answer") == 0)
            #expect(SidebarHub.count("POST /v1/inbox/defaults") == 0, "the all-at-once call is never used")
        }

        @Test func theConfirmListsTheQuestionAndItsSuggestionAndCancelSendsNothing() async throws {
            LookAFonts.register()
            let (_, _, store) = try await shell()
            let items = store.inbox.filter { $0.suggestedAnswer != nil }
            var cancelled = 0, confirmed = 0
            let view = SuggestedAnswersConfirmA(items: items, cancel: { cancelled += 1 }, confirm: { confirmed += 1 })
            let screen = Probe.Screen(view.background(LookA.window).environment(store), size: CGSize(width: 300, height: 120), settle: 0.3)
            if let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] {
                let rep = try #require(screen.host.bitmapImageRepForCachingDisplay(in: screen.host.bounds))
                screen.host.cacheDisplay(in: screen.host.bounds, to: rep)
                try #require(rep.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: dir).appendingPathComponent("inbox-confirm-mac.png"))
            }
            // Cancel is the left of the two buttons at the foot.
            screen.click(172, 82)
            #expect(cancelled == 1 && confirmed == 0)
            try await Task.sleep(for: .milliseconds(150))
            #expect(SidebarHub.count("POST /v1/inbox/q1/answer") == 0)
            screen.click(251, 82)
            #expect(confirmed == 1)
        }

        @Test func confirmingAnswersExactlyTheListedQuestionsAndNothingElse() async throws {
            let (_, _, store) = try await shell()
            // Even a list that wrongly held the other question and the approval answers only the one with a suggestion.
            await store.useSuggested(store.inbox)
            #expect(SidebarHub.count("POST /v1/inbox/q1/answer") == 1)
            #expect(SidebarHub.count("POST /v1/inbox/q2/answer") == 0)
            #expect(SidebarHub.count("POST /v1/inbox/a1/answer") == 0)
            #expect(SidebarHub.count("POST /v1/inbox/defaults") == 0)
        }

        @Test func aMessageToAChatGoesToThatChatsOwnRoute() async throws {
            let (_, _, store) = try await shell()
            #expect(await store.newChat() == "c-new")
            #expect(await store.message(chat: "c-new", text: "Compare two batteries"))
            #expect(SidebarHub.count("POST /v1/chats/c-new/messages") == 1)
            // Nothing about it went to a project's task or message route.
            #expect(SidebarHub.state.withLock { $0.requests.filter { $0.contains("/v1/projects/") && $0.hasSuffix("/messages") }.isEmpty })
        }

        @Test func theIconPickerSetsTheProjectsIconWithOneClick() async throws {
            LookAFonts.register()
            let (_, _, store) = try await shell()
            let kiln = try #require(store.project("kiln"))
            let screen = Probe.Screen(IconPickerA(project: kiln, done: {}).environment(store), size: CGSize(width: 260, height: 220), settle: 0.3)
            // The grid is 6 symbols across under the title; the second is "hammer".
            screen.click(130 - 126 + 12 + 30 + 4 + 15, 12 + 14 + 8 + 14)
            await until("the icon call") { SidebarHub.count("PUT /v1/projects/kiln/icon") == 1 }
            #expect(SidebarHub.count("PUT /v1/projects/kiln/icon") == 1)
        }
    }
#endif
