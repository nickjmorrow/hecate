import Foundation
import Testing
@testable import HecateUI

/// A task already sent back reads as sent after a reload, from the hub's own data: the comments it holds, and the new
/// task made in the same step.
@MainActor
struct ResultSentStateTests {
    private func result(sentAt: String?) throws -> TaskResult {
        let comments = sentAt.map { """
        ,"comments":[{"id":"n1","on":"task","text":"Use the system setting as the default","createdAt":"\($0)"},
                     {"id":"c1","on":"diff","file":"src/settings/theme.ts","line":14,"side":"new","text":"Name this constant","createdAt":"\($0)"}]
        """ } ?? ""
        let json = """
        {"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle","state":"passed",
          "finishedAt":"2026-12-07T08:00:00.000Z","commit":"3f9c2ab7d1e0","branch":null,"merged":null},
         "verdict":null,"checks":[],"files":[],"diff":null,"screenshots":[]\(comments)}
        """
        return try HubJSON.decoder.decode(TaskResult.self, from: Data(json.utf8))
    }

    private func graph() throws -> Graph {
        func task(_ id: String, _ project: String, _ at: String) -> String {
            """
            {"id":"\(id)","projectId":"\(project)","project":"\(project)","objective":"Add a dark mode toggle","origin":"you","createdAt":"\(at)",
             "ended":false,"round":1,"stages":[],"costUsd":0}
            """
        }
        let json = """
        {"requests":[],"unprompted":[\(task("t0", "kiln", "2026-12-06T10:00:00.000Z"))],
         "yours":[\(task("t1", "kiln", "2026-12-07T07:00:00.000Z")),\(task("t2", "kiln", "2026-12-07T09:00:01.500Z")),\(task("x9", "atlas", "2026-12-07T09:00:01.000Z"))]}
        """
        return try HubJSON.decoder.decode(Graph.self, from: Data(json.utf8))
    }

    @Test func aReloadedTaskWithSentCommentsReadsAsSentBackAndFindsItsNewTask() throws {
        let model = ResultModel(result: try result(sentAt: "2026-12-07T09:00:01.000Z"), ships: [], graph: try graph())
        #expect(model.sent == nil)
        #expect(model.wasSentBack)
        #expect(model.sentTaskId == "t2")
    }

    @Test func sentBackIsKnownEvenWhenTheNewTaskCannotBeFound() throws {
        let model = ResultModel(result: try result(sentAt: "2026-12-07T09:00:01.000Z"), ships: [])
        #expect(model.wasSentBack)
        #expect(model.sentTaskId == nil)
    }

    @Test func aTaskWithNoSentCommentsCanStillBeSentBack() throws {
        let model = ResultModel(result: try result(sentAt: nil), ships: [], graph: try graph())
        #expect(!model.wasSentBack)
        #expect(model.sentTaskId == nil)
    }

    @Test func resultAgesUseJuiceWording() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func ago(_ s: Double, compact: Bool = false) -> String { ResultAgo.text(now.addingTimeInterval(-s), now: now, compact: compact) }
        #expect(ago(10) == "Just now")
        #expect(ago(12 * 60) == "12 min ago")
        #expect(ago(12 * 60, compact: true) == "12m ago")
        #expect(ago(3 * 3600 + 60) == "3 h ago")
        #expect(ago(30 * 3600) == "Yesterday")
        #expect(ago(3 * 86400) == "3 days ago")
    }
}
