import Foundation
import Testing
@testable import HecateUI

// A task stopped at one of its limits ("capped") and the problems agents report, as the app reads and words them.

@Test func cappedIsItsOwnOutcomeNotAFailure() throws {
    let json = """
    {"at":"2026-12-08T10:00:00.000Z","seq":4,"runner":{"online":true,"lastSeen":null},"spend":{"monthUsd":0,"monthCapUsd":25,"totalUsd":0},"goals":[],
     "projects":[{"id":"kiln","name":"Kiln","state":"capped","endReason":"It used all 200 of its turns without finishing.",
                  "needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0}],
     "problems":[{"seq":3,"at":"2026-12-08T09:58:00.000Z","projectId":"kiln","project":"Kiln","taskId":"t1","role":"verifier",
                  "kind":"environment","text":"The test runner has no network for the registry."}]}
    """
    let board = try HubJSON.decoder.decode(Board.self, from: Data(json.utf8))
    let kiln = board.projects[0]
    #expect(kiln.state == .capped)
    #expect(ProjectState.capped.label == "Hit a limit" && ProjectState.capped.tone == .warning)
    #expect(ProjectState.capped.canRetry && !ProjectState.capped.isLive)
    #expect(ProjectStatus.from(.capped) == .waiting, "the hub's rule: retry it or leave it")
    #expect(PhoneChatLine.preview(kiln, asking: nil) == "Hit a limit: It used all 200 of its turns without finishing.")
    let problem = try #require(board.problems?.first)
    #expect(problem.heading == "Kiln · environment · reviewer")
    #expect(problem.text == "The test runner has no network for the registry.")

    // A problem from a project that is gone has no name: the board still decodes, and the heading names its id.
    let gone = try HubJSON.decoder.decode(Board.self, from: Data(json.replacingOccurrences(of: #""project":"Kiln""#, with: #""project":null"#).utf8))
    #expect(gone.projects.count == 1)
    #expect(gone.problems?.first?.project == nil)
    #expect(gone.problems?.first?.heading == "kiln · environment · reviewer")

    // An older hub sends no problems.
    let older = try HubJSON.decoder.decode(Board.self, from: Data(json.replacingOccurrences(of: #""problems""#, with: #""other""#).utf8))
    #expect(older.problems == nil)
}

@Test func cappedAndProblemEventsReadPlainly() throws {
    let capped = try fxEvent(1, "task_capped", #"{"reason":"It went 20 minutes without any output, so it was stopped as stuck.","cap":"silence"}"#)
    #expect(EventText.line(capped).title == "Hit a limit")
    #expect(EventText.line(capped).detail == "It went 20 minutes without any output, so it was stopped as stuck.")
    #expect(EventText.tone(capped) == .warning)
    let problem = try fxEvent(2, "agent_problem", #"{"kind":"tool","text":"The linter crashes on this file.","role":"worker"}"#)
    #expect(EventText.line(problem).title == "Reported a problem")
    #expect(EventText.line(problem).detail == "tool: The linter crashes on this file.")
    let warned = try fxEvent(3, "agent_nudged", #"{"cap":"turns","text":"You have used 160 of your 200 turns."}"#)
    #expect(EventText.line(warned).title == "Warned about a limit")
    let record = try fxEvent(4, "agent_nudged", #"{"record":true,"text":"Its conversation was summarised; Hecate gave it the task's record again."}"#)
    #expect(EventText.line(record).title == "Given the record")
}
