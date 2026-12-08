import Foundation
import Testing
@testable import HecateUI

/// A task that ended, failed before its check or not, leads to its result page from its row on the phone; a running one does
/// not (it has nothing to open yet), and the Mac's row keeps its buttons.
struct GraphRowTests {
    private func task(ended: Bool, stages: [String]) throws -> GraphTask {
        let keys = ["brief", "work", "check", "done"]
        let list = zip(keys, stages).map { #"{"key":"\#($0)","status":"\#($1)","note":null}"# }.joined(separator: ",")
        return try HubJSON.decoder.decode(GraphTask.self, from: Data("""
        {"id":"t4","projectId":"abacus","project":"Abacus","objective":"Missing local signing secret","origin":"orchestrator",
         "createdAt":"2026-12-07T12:00:00.000Z","ended":\(ended),"round":1,"stages":[\(list)],"costUsd":0.5,"model":null,"modelUsed":null}
        """.utf8))
    }

    @Test func aFailedTaskRowOpensItsResult() throws {
        let failed = try task(ended: true, stages: ["done", "done", "failed", "pending"])
        #expect(failed.rowOpensResult(compact: true))
        let early = try task(ended: true, stages: ["done", "failed", "pending", "pending"]) // failed before its check
        #expect(early.rowOpensResult(compact: true))
        #expect(try task(ended: false, stages: ["done", "active", "pending", "pending"]).rowOpensResult(compact: true) == false)
        #expect(failed.rowOpensResult(compact: false) == false)
    }
}
