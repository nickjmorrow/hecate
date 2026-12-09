// New Chat and Inbox Clear in the real Mac shell, against a stand-in hub in memory (URLProtocol): the sidebar's New Chat
// button asks the hub for a free-standing chat, opens it and puts the keyboard in its box; Clear answers the open
// questions with their suggested answers. Real mouse events into an off-screen window; his own app and hub are not touched.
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
        {"chatId":"c-new","projectId":"chats","title":"New chat","kind":"ask","state":"done","queued":false,"chatState":"open","inPlace":true,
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
                  "usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z","answeredAt":null}]
                """ : "[]")
            case "GET /v1/chat", "GET /v1/schedules": reply("[]")
            case "POST /v1/chats": reply(#"{"projectId":"chats","chat":\#(Self.chat)}"#)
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

        @Test func newChatAsksTheHubForAFreeChatOpensItAndPutsTheKeyboardInItsBox() async throws {
            let (_, screen, store) = try await shell()
            let before = BoxFocus.shared.asks
            screen.click(130, 63)
            await until("the chat to be made") { SidebarHub.count("POST /v1/chats") == 1 }
            await until("the keyboard") { BoxFocus.shared.asks == before + 1 }
            #expect(SidebarHub.count("POST /v1/chats") == 1)
            #expect(BoxFocus.shared.asks == before + 1)
            #expect(store.board?.chats?.map(\.chatId) == ["c-new"])
        }

        @Test func aSecondPressWhileTheHubIsAskedMakesNoSecondChat() async throws {
            let (_, screen, _) = try await shell()
            screen.click(130, 63)
            screen.click(130, 63)
            await until("the chat to be made") { SidebarHub.count("POST /v1/chats") >= 1 }
            try await Task.sleep(for: .milliseconds(200))
            #expect(SidebarHub.count("POST /v1/chats") == 1)
        }

        @Test func clearOnTheInboxAnswersTheOpenQuestionsWithTheirSuggestions() async throws {
            // The button shows while the pointer is over the Inbox row (a hover a test window cannot make), so it is clicked on its own.
            let (_, _, store) = try await shell()
            #expect(store.inbox.count == 1)
            let screen = Probe.Screen(InboxClearA().environment(store), size: CGSize(width: 100, height: 40), settle: 0.2)
            screen.click(50, 20)
            await until("the defaults call") { SidebarHub.count("POST /v1/inbox/defaults") == 1 }
            #expect(SidebarHub.count("POST /v1/inbox/defaults") == 1)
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
