// The sidebar's data (src/hub/sidebar.ts): open questions on the board, a project's icon, its chats as agents,
// free-standing chats and context used. JSON is the hub's, with made-up names.
import Foundation
import Testing
@testable import HecateUI

private let boardWithQuestions = """
{"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
 "spend":{"monthUsd":1,"monthCapUsd":25,"totalUsd":2,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
 "projects":[{"id":"kiln","name":"Kiln","icon":"flame.fill","state":"waiting","stateAt":null,"doing":"Glaze","lastDone":null,"lastDoneAt":null,
   "verdict":null,"needsYou":true,"openItems":1,"costUsd":0.1,"monthCostUsd":0.1,"budgetUsd":null,"taskId":"t1","endReason":null}],
 "questions":[{"id":"q1","projectId":"kiln","project":"Kiln","title":"Glaze the mugs blue?","options":["Yes","No"],"defaultLabel":"No",
   "createdAt":"2026-12-07T11:00:00.000Z","stale":false},
  {"id":"q2","projectId":"chats","project":"Chats","title":"Which kiln?","options":["A","B"],"defaultLabel":"A","createdAt":"2026-12-04T11:00:00.000Z","stale":true}],
 "goals":[]}
"""

@Test func theBoardCarriesOpenQuestionsAndProjectIcons() throws {
    let board = try fxDecode(Board.self, boardWithQuestions)
    #expect(board.questions?.map(\.id) == ["q1", "q2"])
    #expect(board.questions?.first?.project == "Kiln")
    #expect(board.questions?.first?.options == ["Yes", "No"])
    #expect(board.questions?.last?.stale == true)
    #expect(board.projects.first?.icon == "flame.fill")
}

@Test func anOlderBoardWithoutQuestionsOrIconsStillDecodes() throws {
    let board = try fxDecode(Board.self, boardJSON)
    #expect(board.questions == nil)
    #expect(board.projects.first?.icon == nil)
}

@Test func aProjectsChatsDecodeAsAgentsWithTheirState() throws {
    let json = """
    {"projectId":"kiln","counts":{"working":1,"waiting":1,"done":1},"agents":[
     {"chatId":"c1","projectId":"kiln","title":"Fix the glaze","kind":"build","state":"working","queued":false,"chatState":"open","inPlace":false,
      "startedBy":"owner","task":{"id":"t1","brief":"Fix the glaze"},"lastActiveAt":"2026-12-07T11:00:00.000Z",
      "context":{"usedTokens":63000,"windowTokens":200000,"at":"2026-12-07T11:00:00.000Z"}},
     {"chatId":"c2","projectId":"kiln","title":"Why cracks?","kind":"ask","state":"waiting","queued":false,"chatState":"open","inPlace":false,
      "startedBy":"orchestrator","task":{"id":"t2","brief":"Why?"},"lastActiveAt":"2026-12-07T10:00:00.000Z","context":null},
     {"chatId":"c3","projectId":"kiln","title":"Main","kind":"build","state":"done","queued":false,"chatState":"open","inPlace":true,
      "startedBy":"owner","task":null,"lastActiveAt":"2026-12-06T10:00:00.000Z","context":null}]}
    """
    let list = try fxDecode(ProjectAgents.self, json)
    #expect(list.agents.map(\.state) == [.working, .waiting, .done])
    #expect(list.counts == AgentCounts(working: 1, waiting: 1, done: 1))
    #expect(list.agents[0].id == "c1")
    #expect(list.agents[0].task?.brief == "Fix the glaze")
    #expect(list.agents[0].context?.usedTokens == 63000)
    #expect(list.agents[2].task == nil)
}

@Test func anAgentStateThisBuildDoesNotKnowReadsAsDone() throws {
    let state = try JSONDecoder().decode([AgentState].self, from: Data(#"["working","parked"]"#.utf8))
    #expect(state == [.working, .done])
}

@Test func freeChatsDecodeBeforeAndAfterTheFirstIsMade() throws {
    let none = try fxDecode(FreeChats.self, #"{"chats":[],"counts":{"working":0,"waiting":0,"done":0}}"#)
    #expect(none.chats.isEmpty)
    // A one-off chat names no project and no folder: its fields are the chat's own.
    let one = try fxDecode(FreeChats.self, """
    {"counts":{"working":1,"waiting":0,"done":0},"chats":[{"chatId":"c9","title":"Research doc","kind":"artifact",
     "state":"working","queued":true,"chatState":"open","startedBy":"owner","task":{"id":"t9","brief":"Write it"},
     "lastActiveAt":"2026-12-07T11:00:00.000Z","context":null}]}
    """)
    #expect(one.chats.first?.kind == "artifact")
    #expect(one.chats.first?.queued == true)
}

@Test func aOneOffChatsQuestionDecodesWithAChatIdAndNoProject() throws {
    let q = try fxDecode(BoardQuestion.self, #"{"id":"q1","projectId":null,"chatId":"c9","project":"Chats","title":"Which?","options":["Yes","No"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false}"#)
    #expect(q.projectId == nil && q.chatId == "c9")
    let old = try fxDecode(BoardQuestion.self, #"{"id":"q1","projectId":"kiln","project":"Kiln","title":"Which?","options":["Yes","No"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false}"#)
    #expect(old.projectId == "kiln" && old.chatId == nil)
    let item = try fxDecode(InboxItem.self, """
    {"id":"i1","projectId":null,"chatId":"c9","kind":"question","title":"Which?","detail":null,"command":null,"options":[{"label":"Yes","text":"Do it."},{"label":"No","text":"Don't."}],
     "defaultLabel":"No","status":"open","answer":null,"usedDefault":false,"createdAt":"2026-12-07T11:00:00.000Z","answeredAt":null}
    """)
    #expect(item.chatId == "c9" && item.projectId == "c9" && item.fallbackName == "Chats")
}

@Test func contextUsedReadsAsAFractionAndWords() {
    let at = Date(timeIntervalSince1970: 0)
    let half = ChatContext(usedTokens: 100_000, windowTokens: 200_000, at: at)
    #expect(half.fraction == 0.5)
    #expect(half.summary == "100k of 200k")
    #expect(ChatContext(usedTokens: 63_500, windowTokens: nil, at: at).fraction == nil)
    #expect(ChatContext(usedTokens: 63_500, windowTokens: nil, at: at).summary == "64k used")
    #expect(ChatContext(usedTokens: 900, windowTokens: 1_000_000, at: at).summary == "900 of 1,000k")
    // Over the window (a stale figure) never draws past full.
    #expect(ChatContext(usedTokens: 250_000, windowTokens: 200_000, at: at).fraction == 1)
}

@Test func anIconNameChecksTheWayTheHubDoes() {
    for ok in ["folder", "folder.fill", "3.square", "rectangle.stack.badge.plus", "arrow.triangle.2.circlepath"] { #expect(IconName.isValid(ok), "\(ok)") }
    for bad in ["", "Folder", "folder fill", "folder..fill", ".folder", "folder.", "folder/fill", "folder_fill", "📁", String(repeating: "a", count: 65)] {
        #expect(!IconName.isValid(bad), "\(bad)")
    }
    #expect(IconName.isValid(String(repeating: "a", count: 64)))
}
