// The iPhone shell (polish batch E): the system's tab bar with the same four tabs, Board's badge and the way picking an
// open tab pops it; one header on every screen, the system's navigation bar; and SF Symbols with one meaning each, the
// Mac's. The SwiftUI shell runs only on iOS, so its wiring is read from the source (the closest seam the Mac's test host
// has, as in NewChatTests), and its plain parts are run.
#if os(macOS)
    import AppKit
    import Foundation
    import Testing
    @testable import HecateUI

    /// Every Swift file of the app's UI, with its name.
    private func sources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }.sorted()
        return try names.map { ($0, try String(contentsOf: dir.appendingPathComponent($0), encoding: .utf8)) }
    }

    /// A file's lines that are code, not comments (a line starting with `//`).
    private func code(_ text: String) -> [Substring] {
        text.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
    }

    @MainActor
    struct PhoneShellTests {
        // MARK: The tab bar

        @Test func theTabsKeepTheirOrderAndTakeTheMacSidebarsSymbols() {
            #expect(PhoneTab.allCases == [.orchestrator, .board, .chats, .more])
            #expect(PhoneTab.allCases.map(\.symbol) == [AppSymbol.orchestrator, AppSymbol.board, AppSymbol.chats, AppSymbol.more])
            #expect(PhoneTab.orchestrator.symbol == "point.3.connected.trianglepath.dotted")
            #expect(Set(PhoneTab.allCases.map(\.symbol)).count == PhoneTab.allCases.count, "four tabs, four symbols")
        }

        @Test func pickingTheOpenTabAgainTakesItBackToItsFirstScreen() {
            for tab in PhoneTab.allCases {
                for current in PhoneTab.allCases {
                    let picked = PhoneTab.pick(tab, current: current)
                    #expect(picked.tab == tab)
                    #expect(picked.popsToRoot == (tab == current), "\(tab) from \(current)")
                }
            }
        }

        @Test func theShellIsTheSystemsTabViewWithItsFourTabsAndBoardsBadge() throws {
            let root = try #require(try sources().first { $0.name == "RootView.swift" }).text
            #expect(root.contains("TabView(selection: Binding(get: { phoneTab }, set: { pick($0) }))"), "the selection goes through pick, so a second tap pops")
            for tab in PhoneTab.allCases {
                let name = "PhoneTab.\(tab.rawValue)"
                #expect(root.contains("Tab(\(name).title, systemImage: \(name).symbol, value: \(name))"), "\(tab) is a system Tab")
            }
            #expect(root.contains(".badge(PhoneTab.board.badge(waiting: waiting))"))
            #expect(!root.contains("ZStack"), "no hand-kept tabs behind a drawn bar")
            #expect(root.contains("@SceneStorage(\"hecate.phoneTab\")"), "the tab is still kept per scene")
        }

        // MARK: One header

        @Test func noIPhoneScreenDrawsAHeaderUnderAnEmptySystemBar() throws {
            // What made the second header: a hidden or cleared navigation bar with the screen's own header inset under it.
            let banned = [".toolbarBackground(.hidden, for: .navigationBar)", ".toolbar(removing: .title)",
                          ".toolbar(.hidden, for: .navigationBar)", ".safeAreaInset(edge: .top"]
            for file in try sources() {
                for line in code(file.text) {
                    for b in banned { #expect(!line.contains(b), "\(file.name): \(line.trimmingCharacters(in: .whitespaces))") }
                }
            }
        }

        @Test func everyIPhoneScreenPutsItsTitleInTheNavigationBar() throws {
            let all = Dictionary(uniqueKeysWithValues: try sources().map { ($0.name, $0.text) })
            // The chats (orchestrator, project, worker, Project Settings), the pages (Board, Work, Costs, How it works),
            // the Result page, Inbox, Ideas, Schedules, More, Chats and the Ship recipe.
            let expected: [(String, String)] = [
                ("PhoneChatsA.swift", ".phoneChatTitle(title: \"Orchestrator\""),
                ("PhoneChatsA.swift", ".phoneChatTitle(title: p.name"),
                ("PhoneChatsA.swift", ".phoneBarA(title: \"Hecate\""),
                ("PhoneWorkersA.swift", ".phoneChatTitle(title: agent.title"),
                ("PhoneToolsA.swift", ".phoneChatTitle(title: \"Project Settings\""),
                ("Look.swift", ".phoneBarA(title: title, subtitle: fact)"),
                ("ResultA.swift", ".phoneBarA(title: info?.projectName ?? \"Result\""),
                ("InboxView.swift", ".phoneBarA(title: \"Inbox\")"),
                ("IdeasBoardA.swift", ".phoneBarA(title: \"Ideas\")"),
                ("SchedulesA.swift", ".phoneBarA(title: \"Schedules\")"),
                ("PhoneShellA.swift", ".phoneBarA(title: \"More\""),
                ("ShipA.swift", ".phoneBarA(title: \"Ship recipe\""),
            ]
            for (file, call) in expected { #expect(all[file]?.contains(call) == true, "\(file): \(call)") }
            // The chat header's marks and the ⋯ menu are the bar's: the principal title and a trailing item.
            #expect(all["PhoneBarA.swift"]?.contains("ToolbarItem(placement: .principal)") == true)
            #expect(all["PhoneChatsA.swift"]?.contains("Label(\"Ship recipe and tools for \\(p.name)\", systemImage: AppSymbol.more)") == true)
            #expect(PhoneChrome.drawsOwnHeader, "the phone layout drawn on the Mac (no bar there) keeps its header")
        }

        @Test func pushedChatsAndTheResultPageHideTheTabBarOverTheirBox() throws {
            let all = Dictionary(uniqueKeysWithValues: try sources().map { ($0.name, $0.text) })
            for call in ["PhoneOrchestratorChat().hidesTabBarA()", "PhoneProjectChat(projectID: id).hidesTabBarA()", "PhoneAgentChat(chatID: id).hidesTabBarA()"] {
                #expect(all["PhoneChatsA.swift"]?.contains(call) == true, "\(call)")
            }
            #expect(all["PhoneBoardA.swift"]?.contains("PhoneProjectChat(projectID: id).hidesTabBarA()") == true)
            #expect(all["ResultA.swift"]?.contains(".hidesTabBarA()") == true)
        }

        // MARK: Symbols

        @Test func everyAppSymbolExistsAndMeansOneThing() {
            let symbols = [AppSymbol.orchestrator, AppSymbol.board, AppSymbol.inbox, AppSymbol.ideas, AppSymbol.schedules, AppSymbol.work,
                           AppSymbol.costs, AppSymbol.how, AppSymbol.chat, AppSymbol.chats, AppSymbol.new, AppSymbol.filter, AppSymbol.back,
                           AppSymbol.more, AppSymbol.info]
            #expect(Set(symbols).count == symbols.count, "one meaning per symbol")
            for s in symbols { #expect(NSImage(systemSymbolName: s, accessibilityDescription: nil) != nil, "\(s) is an SF Symbol") }
            #expect(AppSymbol.more != "ellipsis", "the bare ellipsis is the conversation's Thinking line")
        }

        @Test func theIPhoneScreensDrawNoFeatherIconsAndNoTextArrows() throws {
            for file in try sources() where file.name != "FeatherIcon.swift" {
                for line in code(file.text) {
                    let shown = line.trimmingCharacters(in: .whitespaces)
                    #expect(!line.contains("FeatherIcon("), "\(file.name): \(shown)")
                    // A chevron or arrow drawn as text, or "+" as a button's icon: SF Symbols instead.
                    for drawn in ["\"▾", "▾\"", "⌄", "→", "\"+ "] { #expect(!line.contains(drawn), "\(file.name): \(shown)") }
                }
            }
        }
    }
#endif
