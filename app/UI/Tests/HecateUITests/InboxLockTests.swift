import Foundation
import Testing
@testable import HecateUI

private func card(_ id: String) throws -> InboxItem {
    let json = """
    {"id":"\(id)","projectId":"kiln","kind":"question","title":"Which parser?","detail":null,"command":null,
     "options":[{"label":"A","text":""},{"label":"B","text":""}],"defaultLabel":"A","status":"open","answer":null,
     "usedDefault":false,"createdAt":"2026-12-07T11:58:00.000Z","answeredAt":null}
    """
    return try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
}

@MainActor
@Test func anAnswerLocksTheCardsAndFreezesTheList() async throws {
    let lock = InboxLock()
    #expect(!lock.locked)
    #expect(lock.frozen == nil)

    let list = [try card("a"), try card("b")]
    lock.engage(snapshot: list, hold: .milliseconds(80))
    #expect(lock.locked)
    #expect(lock.frozen?.map(\.id) == ["a", "b"])

    // A second answer inside the window keeps the first snapshot and restarts the wait.
    try await Task.sleep(for: .milliseconds(50))
    lock.engage(snapshot: [try card("b")], hold: .milliseconds(80))
    #expect(lock.frozen?.map(\.id) == ["a", "b"])
    try await Task.sleep(for: .milliseconds(50))
    #expect(lock.locked) // 100 ms after the first, but only 50 after the second

    try await Task.sleep(for: .milliseconds(120))
    #expect(!lock.locked)
    #expect(lock.frozen == nil)
}

@Test func theLockWaitsAboutSixHundredMilliseconds() {
    #expect(InboxLock.window == .milliseconds(600))
}
