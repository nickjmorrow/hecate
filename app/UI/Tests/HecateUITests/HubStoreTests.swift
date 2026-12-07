import Foundation
import Observation
import Synchronization
import Testing
@testable import HecateUI

@Test func hubDatesParseWithAndWithoutFractionalSeconds() {
    let a = HubJSON.parse("2026-12-06T04:26:40.123Z")
    let b = HubJSON.parse("2026-12-06T04:26:40Z")
    #expect(a != nil && b != nil)
    #expect(abs(a!.timeIntervalSince(b!) - 0.123) < 0.001)
    #expect(HubJSON.parse("2026-12-06T05:26:40+01:00") == b)
    #expect(HubJSON.parse("2026-12-06T05:26:40.123+01:00") == a)
    #expect(HubJSON.parse("yesterday") == nil)
}

@Test func aBoardReadAgainIsTheSameUnlessSomethingShownChanged() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    var later = board
    later.at = board.at.addingTimeInterval(1)
    later.runner.lastSeen = board.runner.lastSeen?.addingTimeInterval(1)
    #expect(later != board)
    #expect(later.sameShown(as: board))
    var moved = later
    moved.seq += 1
    #expect(!moved.sameShown(as: board))
    var offline = later
    offline.runner.online = false
    #expect(!offline.sameShown(as: board))
    #expect(!board.sameShown(as: nil))
}

@MainActor @Test func theMinuteRefreshPutsTheBoardInEvenWhenNothingShownChanged() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    var later = board
    later.at = board.at.addingTimeInterval(60)
    #expect(later.sameShown(as: board))
    let store = HubStore(board: board, inbox: [])
    let redrawn = Mutex(false)
    withObservationTracking { _ = store.board } onChange: { redrawn.withLock { $0 = true } }
    store.adopt(later, force: false)
    #expect(!redrawn.withLock { $0 }, "an ordinary refresh leaves an unchanged board alone")
    store.adopt(later, force: true)
    #expect(redrawn.withLock { $0 }, "the minute refresh redraws the views reading it")
    #expect(store.board?.at == later.at)
}
