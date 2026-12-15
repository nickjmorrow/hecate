// The iPhone shell (polish batch E): the system's tab bar with the same four tabs, Board's badge and the way picking an
// open tab pops it; one header on every screen, the system's navigation bar; and SF Symbols with one meaning each, the
// Mac's. The SwiftUI shell runs only on iOS, so its wiring is read from the source (the closest seam the Mac's test host
// has, as in NewChatTests), and its plain parts are run.
#if os(macOS)
    import AppKit
    import Foundation
    import SwiftUI
    import Testing
    @testable import HecateUI

    /// Every Swift file of the app's UI, with its name.
    private func sources() throws -> [(name: String, text: String)] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }.sorted()
        return try names.map { ($0, try String(contentsOf: dir.appendingPathComponent($0), encoding: .utf8)) }
    }

    /// The files only the iPhone draws: its shell (RootView's iPhone part lives beside the Mac's, so it is in) and the
    /// Phone* screens.
    private func iPhoneSources() throws -> [(name: String, text: String)] {
        try sources().filter { $0.name.hasPrefix("Phone") || $0.name == "RootView.swift" }
    }

    /// A file's code, without comments: lines that are only a comment are dropped, and a trailing `// …` is cut.
    private func code(_ text: String) -> [String] {
        text.split(separator: "\n").compactMap { line in
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("//") { return nil }
            guard let cut = line.range(of: #"\s//\s"#, options: .regularExpression) else { return String(line) }
            return String(line[..<cut.lowerBound])
        }
    }

    /// How many times `token` occurs in `text`.
    private func count(_ token: String, in text: String) -> Int { text.components(separatedBy: token).count - 1 }

    @MainActor
    struct PhoneShellTests {
        // MARK: The tab bar

        @Test func theTabsKeepTheirOrderAndTakeTheMacSidebarsSymbols() {
            #expect(PhoneTab.allCases == [.orchestrator, .board, .chats, .more])
            #expect(PhoneTab.allCases.map(\.symbol) == [AppSymbol.orchestrator, AppSymbol.board, AppSymbol.chats, AppSymbol.more])
            #expect(PhoneTab.orchestrator.symbol == "point.3.connected.trianglepath.dotted")
            #expect(Set(PhoneTab.allCases.map(\.symbol)).count == PhoneTab.allCases.count, "four tabs, four symbols")
        }

        private func pushed(_ tab: PhoneTab) -> PhoneStacks<String> {
            var s = PhoneStacks<String>(tab: tab)
            s.board = ["kiln"]
            s.chats = ["atlas", "worker"]
            s.more = NavigationPath([AppTab.graph])
            return s
        }

        @Test func pickingTheOpenTabAgainPopsOnlyItsOwnStack() {
            var s = pushed(.chats)
            s.pick(.chats)
            #expect(s.tab == .chats && s.chats.isEmpty, "Chats back to its list")
            #expect(s.board == ["kiln"] && s.more.count == 1, "the other tabs keep their screens")
            s = pushed(.board)
            s.pick(.board)
            #expect(s.board.isEmpty && s.chats.count == 2 && s.more.count == 1)
            s = pushed(.more)
            s.pick(.more)
            #expect(s.more.isEmpty && s.board.count == 1 && s.chats.count == 2)
            s = pushed(.orchestrator)
            s.pick(.orchestrator)
            #expect(s == pushed(.orchestrator), "the orchestrator has no stack: nothing moves")
        }

        @Test func pickingAnotherTabSwitchesAndKeepsEveryStack() {
            for from in PhoneTab.allCases {
                for to in PhoneTab.allCases where to != from {
                    var s = pushed(from)
                    s.pick(to)
                    var expected = pushed(to)
                    expected.tab = to
                    #expect(s == expected, "\(from) to \(to)")
                }
            }
        }

        @Test func aLinkOpensItsTabAndSetsMoresStack() {
            var s = pushed(.chats)
            s.open(.costs)
            #expect(s.tab == .more && s.more == NavigationPath([AppTab.costs]), "Costs pushed inside More")
            #expect(s.chats.count == 2, "the Chats stack is kept")
            s.open(.board)
            #expect(s.tab == .board && s.more.isEmpty && s.board == ["kiln"])
        }

        @Test func theShellIsTheSystemsTabViewWithItsFourTabsAndBoardsBadge() throws {
            let root = try #require(try sources().first { $0.name == "RootView.swift" }).text
            let shell = try #require(root.range(of: "private var tabs: some View").map { String(root[$0.lowerBound...]) })
            #expect(shell.contains("TabView(selection:"))
            #expect(shell.contains("update { $0.pick(tab) }"), "the selection goes through PhoneStacks.pick, so a second tap pops")
            #expect(count("Tab(PhoneTab.", in: shell) == PhoneTab.allCases.count, "one system Tab per PhoneTab")
            #expect(shell.contains(".badge(PhoneTab.board.badge("))
            #expect(!shell.contains("ZStack"), "no hand-kept tabs behind a drawn bar")
            #expect(root.contains("@SceneStorage(\"hecate.phoneTab\")"), "the tab is still kept per scene")
        }

        // MARK: One header

        @Test func noIPhoneScreenDrawsAHeaderUnderAnEmptySystemBar() throws {
            // What made the second header: a cleared navigation bar (anywhere), or on an iPhone screen a hidden one with
            // the screen's own header inset under it.
            for file in try sources() {
                for line in code(file.text) {
                    for b in [".toolbarBackground(.hidden, for: .navigationBar)", ".toolbar(removing: .title)"] {
                        #expect(!line.contains(b), "\(file.name): \(line.trimmingCharacters(in: .whitespaces))")
                    }
                }
            }
            for file in try iPhoneSources() {
                for line in code(file.text) {
                    for b in [".toolbar(.hidden, for: .navigationBar)", ".safeAreaInset(edge: .top"] {
                        #expect(!line.contains(b), "\(file.name): \(line.trimmingCharacters(in: .whitespaces))")
                    }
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
                ("PhoneChatsA.swift", ".phoneBarA(title: \"Chats\""),
                ("PhoneWorkersA.swift", ".phoneChatTitle(title: agent.title"),
                ("PhoneToolsA.swift", ".phoneChatTitle(title: \"Project Settings\""),
                ("Look.swift", ".phoneBarA(title: title, subtitle:"),
                ("ResultA.swift", ".phoneBarA(title: info?.projectName ?? \"Result\""),
                ("InboxView.swift", ".phoneBarA(title: \"Inbox\")"),
                ("IdeasBoardA.swift", ".phoneBarA(title: \"Ideas\")"),
                ("SchedulesA.swift", ".phoneBarA(title: \"Schedules\")"),
                ("PhoneShellA.swift", ".phoneBarA(title: \"More\""),
                ("ShipA.swift", ".phoneBarA(title: \"Ship recipe\""),
            ]
            for (file, call) in expected { #expect(all[file]?.contains(call) == true, "\(file): \(call)") }
            // The chat header's marks and the ⋯ menu are the bar's: the principal title and a trailing item.
            let bar = try #require(all["PhoneBarA.swift"])
            #expect(bar.contains("ToolbarItem(placement: .principal)"))
            #expect(bar.contains(".toolbarBackgroundVisibility(.visible, for: .navigationBar)"))
            #expect(bar.contains(".dynamicTypeSize(...DynamicTypeSize.xxxLarge)") && bar.contains(".accessibilityShowsLargeContentViewer()"),
                    "the bar's title stops growing where the bar does, and shows in the large content viewer past it")
            #expect(all["PhoneChatsA.swift"]?.contains("Label(\"Ship recipe and tools for \\(p.name)\", systemImage: AppSymbol.more)") == true)
            #expect(PhoneChrome.drawsOwnHeader, "the phone layout drawn on the Mac (no bar there) keeps its header")
        }

        @Test func theBarsSubtitlesSayWhatTheyAreAndKeepTheirFigures() {
            let usage = PhoneSubtitleA.usage("Plan · 5h 23%")
            #expect(usage?.figures == true && usage?.spokenText == "Usage: Plan · 5h 23%")
            #expect(PhoneSubtitleA.usage(nil) == nil)
            let result = PhoneSubtitleA.result(finished: "2h", commit: "3f9c2ab")
            #expect(result?.text == "2h" && result?.code == "3f9c2ab" && result?.figures == true, "the commit is drawn apart, in mono")
            #expect(result?.spokenText == "2h, commit 3f9c2ab")
            #expect(PhoneSubtitleA.result(finished: nil, commit: "3f9c2ab")?.spokenText == "commit 3f9c2ab")
            #expect(PhoneSubtitleA.result(finished: nil, commit: nil) == nil)
            #expect(UseAllSuggestions.barTitle == "Use all" && UseAllSuggestions.title == "Use all suggestions")
        }

        @Test func everyPushedChatOrPageWithABoxHidesTheTabBarAndTheOrchestratorTabKeepsIt() throws {
            // Every place an iPhone screen pushes one of these, the push hides the tab bar.
            let pushes = ["PhoneOrchestratorChat()", "PhoneProjectChat(projectID: id)", "PhoneAgentChat(chatID: id)",
                          "ShipRecipePage(projectId: p.id)", "PhoneConnectedTools(projectID: p.id)"]
            var found: [String: Int] = [:]
            for file in try iPhoneSources() {
                for line in code(file.text) {
                    for p in pushes where line.contains(p) {
                        if file.name == "PhoneBoardA.swift", p == "PhoneOrchestratorChat()" {
                            // The Orchestrator tab's first screen: its tab bar stays.
                            #expect(!line.contains(".hidesTabBarA()"), "the Orchestrator tab keeps its bar")
                            continue
                        }
                        #expect(line.contains("\(p).hidesTabBarA()"), "\(file.name): \(line.trimmingCharacters(in: .whitespaces))")
                        found["\(file.name) \(p)", default: 0] += 1
                    }
                }
            }
            let chats = try #require(try sources().first { $0.name == "PhoneChatsA.swift" }).text
            // The Chats tab's three routes, More's project chat (from its Board page), and the project chat's menu.
            #expect(chats.contains("case .orchestrator: PhoneOrchestratorChat().hidesTabBarA()"))
            #expect(chats.contains("case let .project(id): PhoneProjectChat(projectID: id).hidesTabBarA()"), "the Chats tab's")
            #expect(chats.contains("if case let .project(id) = route { PhoneProjectChat(projectID: id).hidesTabBarA() }"), "the More tab's")
            #expect(chats.contains("case let .chat(id): PhoneAgentChat(chatID: id).hidesTabBarA()"))
            #expect(found["PhoneChatsA.swift PhoneProjectChat(projectID: id)"] == 2, "Chats and More")
            #expect(found["PhoneBoardA.swift PhoneProjectChat(projectID: id)"] == 1, "Board")
            #expect(found["PhoneChatsA.swift ShipRecipePage(projectId: p.id)"] == 1 && found["PhoneChatsA.swift PhoneConnectedTools(projectID: p.id)"] == 1)
            #expect(found.values.reduce(0, +) == 7, "\(found)")
            #expect(try sources().first { $0.name == "ResultA.swift" }?.text.contains(".hidesTabBarA()") == true)
        }

        // MARK: Symbols

        @Test func everyAppSymbolExistsAndMeansOneThing() {
            let symbols = [AppSymbol.orchestrator, AppSymbol.board, AppSymbol.inbox, AppSymbol.ideas, AppSymbol.schedules, AppSymbol.work,
                           AppSymbol.costs, AppSymbol.how, AppSymbol.chat, AppSymbol.chats, AppSymbol.new, AppSymbol.filter, AppSymbol.back,
                           AppSymbol.more, AppSymbol.info, AppSymbol.project]
            #expect(Set(symbols).count == symbols.count, "one meaning per symbol")
            for s in symbols { #expect(NSImage(systemSymbolName: s, accessibilityDescription: nil) != nil, "\(s) is an SF Symbol") }
            #expect(AppSymbol.more != "ellipsis", "the bare ellipsis is the conversation's Thinking line")
        }

        @Test func theInfoSymbolIsAlwaysAppSymbolInfo() throws {
            for file in try sources() where file.name != "Presentation.swift" {
                for line in code(file.text) { #expect(!line.contains("\"info.circle\""), "\(file.name): \(line.trimmingCharacters(in: .whitespaces))") }
            }
        }

        @Test func theScreensDrawNoFeatherIconsAndNoTextArrows() throws {
            for file in try sources() where file.name != "FeatherIcon.swift" {
                for line in code(file.text) {
                    let shown = line.trimmingCharacters(in: .whitespaces)
                    #expect(!line.contains("FeatherIcon("), "\(file.name): \(shown)")
                    // A chevron or arrow drawn as text, or "+" as a button's icon: SF Symbols instead. A menu path in
                    // words ("Settings › Privacy & Security") is not an arrow, so only a › at a string's edge counts.
                    for drawn in ["\"▾", "▾\"", "⌄", "→", "\"+ ", "\"›", "›\""] { #expect(!line.contains(drawn), "\(file.name): \(shown)") }
                }
            }
        }

        @Test func theCommentCutterKeepsCodeAndDropsComments() {
            #expect(code("a\n  // b\nc // d\n\"hecate://open\"") == ["a", "c", "\"hecate://open\""])
        }
    }
#endif
