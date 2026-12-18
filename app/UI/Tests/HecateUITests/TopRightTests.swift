// The window's top right, calmer: a project page's toolbar keeps its status, chats, Retry and one More menu; the model
// its latest task ran on is said in the subtitle, under the title, instead of a second label beside the box's picker.
#if os(macOS)
    import Foundation
    import Testing
    @testable import HecateUI

    struct TopRightTests {
        private func project(_ json: String) throws -> ProjectRow { try fxDecode(ProjectRow.self, json) }

        @Test func theSubtitleSaysTheLatestTasksModel() throws {
            let base = fxProject("kiln", "Kiln", "done", task: "t1", cost: 0.42)
            let ran = base.replacingOccurrences(of: #""taskId":"t1""#, with: #""taskId":"t1","taskModel":"auto","taskModelUsed":"claude-sonnet-4-6""#)
            let subtitle = ConversationPane.subtitle(try project(ran))
            #expect(subtitle.hasPrefix("$0.42 · "), "cost first, then the model: \(subtitle)")
            #expect(subtitle.contains("Sonnet"), "the model it ran on: \(subtitle)")
        }

        @Test func noTaskMeansNoModelInTheSubtitle() throws {
            #expect(ConversationPane.subtitle(try project(fxProject("atlas", "Atlas", "idle", cost: 0))) == "$0.00")
        }

        @Test func theToolbarNoLongerCarriesTheModelOrTheShipRecipeButton() throws {
            // A source check: the model is said once in the subtitle and once in the box's picker; Ship recipe is in More.
            let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            let pane = try String(contentsOf: here.appending(path: "Sources/HecateUI/ConversationPane.swift"), encoding: .utf8)
            let orch = try String(contentsOf: here.appending(path: "Sources/HecateUI/OrchestratorA.swift"), encoding: .utf8)
            #expect(!pane.contains(#"help("The latest task's model")"#))
            #expect(!orch.contains(#""The model of its last turn")"#))
            #expect(pane.contains(#"Label("More", systemImage: "ellipsis.circle")"#))
        }
    }
#endif
