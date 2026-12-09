// Open questions on the board: the cards sit above the projects in the project cards' own style, and a tap on one
// opens the chat of the project that asked (a free-standing chat's question has no project card to open).
#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Suite(.serialized) struct BoardQuestionsViewTests {
        final class Picked { var id: String? }

        private func board(questions: String) throws -> Board {
            try fxDecode(Board.self, """
            {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
             "spend":{"monthUsd":1,"monthCapUsd":25,"totalUsd":2,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
             "projects":[\(fxProject("kiln", "Kiln", "waiting", doing: "Glaze", task: "t1", needsYou: true))],
             "questions":[\(questions)],"goals":[]}
            """)
        }

        private let kilnQuestion = #"{"id":"q1","projectId":"kiln","project":"Kiln","title":"Glaze the mugs blue?","options":["Yes","No"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false}"#
        private let homeQuestion = #"{"id":"q2","projectId":"chats","project":"Chats","title":"Which kiln?","options":["A","B"],"defaultLabel":"A","createdAt":"2026-12-04T11:00:00.000Z","stale":true}"#

        private func screen(_ board: Board, _ picked: Picked) -> Probe.Screen {
            SharedTheme.appDefault = .hecate
            let selection = Binding<String?>(get: { picked.id }, set: { picked.id = $0 })
            // Pinned to the top: the probe's window centres what it shows.
            let content = VStack(spacing: 0) {
                BoardSections(board: board, selection: selection, compact: false)
                Spacer(minLength: 0)
            }
            return Probe.Screen(content.environment(fxStore(board: board, inbox: [])), size: CGSize(width: 900, height: 700), settle: 0.3)
        }

        @Test func tappingAQuestionOpensTheProjectThatAskedIt() throws {
            let picked = Picked()
            let s = try screen(board(questions: kilnQuestion), picked)
            s.click(300, 90)
            #expect(picked.id == "kiln")
        }

        @Test func aFreeStandingChatsQuestionHasNoProjectToOpen() throws {
            let picked = Picked()
            let s = try screen(board(questions: homeQuestion), picked)
            s.click(300, 90)
            #expect(picked.id == nil)
        }

        @Test func noQuestionsLeavesTheBoardAsItWas() throws {
            // The project card is where the first card was: tapping the same place opens it, not a question.
            let picked = Picked()
            let s = try screen(board(questions: ""), picked)
            s.click(300, 90)
            #expect(picked.id == "kiln")
        }
    }
#endif
