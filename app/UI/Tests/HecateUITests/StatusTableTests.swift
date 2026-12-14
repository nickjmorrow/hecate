import Foundation
import SwiftUI
import Testing
@testable import HecateUI

/// The one status table: every project state has one word, one colour and one symbol, and stuck is told apart from waiting.
@Test func everyStateHasAWordASymbolAndAColour() {
    for state in ProjectState.allCases {
        let m = StatusTable.mark(state)
        #expect(!m.word.isEmpty && !m.symbol.isEmpty)
    }
    // No two states that need different handling share a symbol.
    let symbols = ProjectState.allCases.map { StatusTable.mark($0).symbol }
    #expect(Set(symbols).count == symbols.count)
}

@Test func stuckIsOrangeAndWaitingIsYellowAndTheyLookDifferent() {
    let stuck = StatusTable.mark(ProjectState.stuck), waiting = StatusTable.mark(ProjectState.waiting)
    #expect(stuck.word == "Stuck" && stuck.symbol == "exclamationmark" && stuck.color == LookA.Fixed.stuck)
    #expect(waiting.word == "Waiting on you" && waiting.symbol == "hand.raised" && waiting.color == LookA.Fixed.waiting)
    #expect(stuck.color != waiting.color && stuck.symbol != waiting.symbol)
    #expect(stuck.color != StatusTable.mark(ProjectState.working).color)
}

@Test func workingIsBlueFailedIsRedAndIdleAndDoneAreGreyNotGreen() {
    #expect(StatusTable.mark(ProjectState.working).color == LookA.Fixed.working)
    #expect(StatusTable.mark(ProjectState.checking).color == LookA.Fixed.working)
    #expect(StatusTable.mark(ProjectState.failed).color == LookA.Fixed.failed)
    for state in [ProjectState.idle, .done, .queued, .paused, .stopped] { #expect(StatusTable.mark(state).color == LookA.Fixed.muted) }
    #expect(StatusTable.mark(ProjectState.done).color != LookA.Fixed.done)
}

@Test func theSidebarTheBoardAndCostsReadTheSameTable() {
    for state in ProjectState.allCases {
        let m = StatusTable.mark(state)
        #expect(LookA.color(state) == m.color)
        // The Board's pill takes the table's colour family: neutral states are grey, stuck is its own orange.
        let tone = PageTone.of(state)
        #expect((tone == .neutral) == (m.color == LookA.Fixed.muted))
        #expect((tone == .stuck) == (m.color == LookA.Fixed.stuck))
    }
}

@Test func aStatusHeSetUsesTheSameColoursAsAState() {
    #expect(StatusTable.mark(ProjectStatus.working).color == StatusTable.mark(ProjectState.working).color)
    #expect(StatusTable.mark(ProjectStatus.waiting).symbol == StatusTable.mark(ProjectState.waiting).symbol)
    #expect(StatusTable.mark(ProjectStatus.done).color == StatusTable.mark(ProjectState.done).color)
}

/// Send is off while the hub can't be reached, and the field says so.
@Test func sendIsOffWhileTheHubCannotBeReached() {
    #if os(macOS)
        #expect(ComposerA.canSend(empty: false, busy: false, offline: false))
        #expect(!ComposerA.canSend(empty: false, busy: false, offline: true))
        #expect(!ComposerA.canSend(empty: true, busy: false, offline: false))
        #expect(!ComposerA.canSend(empty: false, busy: true, offline: false))
        #expect(ComposerA.prompt("Ask for anything", offline: false) == "Ask for anything")
        #expect(ComposerA.prompt("Ask for anything", offline: true).hasPrefix("Offline"))
    #endif
}

@MainActor @Test func theHubIsUnreachableOnlyAfterTheAppHasHeardFromIt() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    // Still loading: no board yet and no failure.
    #expect(!HubStore(board: nil, inbox: []).unreachable)
    // Heard from the hub, then the stream dropped.
    #expect(HubStore(board: board, inbox: [], live: false).unreachable)
    #expect(!HubStore(board: board, inbox: [], live: true).unreachable)
}
