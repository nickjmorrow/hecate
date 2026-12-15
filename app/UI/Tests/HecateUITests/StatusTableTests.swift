import Foundation
import SharedUI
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
    #expect(stuck.word == "Stuck" && stuck.symbol == "exclamationmark" && stuck.tone == .stuck)
    #expect(waiting.word == "Waiting on you" && waiting.symbol == "hand.raised" && waiting.tone == .waiting)
    #expect(stuck.tone != waiting.tone && stuck.symbol != waiting.symbol)
    #expect(stuck.tone != StatusTable.mark(ProjectState.working).tone)
}

/// A task that hit a limit is orange, stuck's family (the owner's call), not waiting's yellow; its gauge tells it from stuck.
@Test func cappedIsOrangeLikeStuckWithItsOwnSymbol() {
    let capped = StatusTable.mark(ProjectState.capped), stuck = StatusTable.mark(ProjectState.stuck)
    #expect(capped.word == "Hit a limit" && capped.symbol == "gauge.with.needle")
    #expect(capped.tone == .stuck && capped.tone != StatusTable.mark(ProjectState.waiting).tone)
    #expect(capped.symbol != stuck.symbol)
    #expect(PageTone.of(.capped) == .stuck, "the Board's pill reads the same orange")
}

@Test func workingIsBlueFailedIsRedAndIdleAndDoneAreGreyNotGreen() {
    #expect(StatusTable.mark(ProjectState.working).tone == .working)
    #expect(StatusTable.mark(ProjectState.checking).tone == .working)
    #expect(StatusTable.mark(ProjectState.failed).tone == .failed)
    for state in [ProjectState.idle, .done, .queued, .paused, .stopped] { #expect(StatusTable.mark(state).tone == .neutral) }
}

/// The table's colours are the .hecate theme's: working and waiting extras, stuck orange (warning), failed red
/// (danger), and the neutral grey (faint), not the done green.
@Test func theTableColoursAreTheThemes() {
    var env = EnvironmentValues()
    env.sharedTheme = .hecate
    #expect(StatusTable.Tone.working.resolve(in: env) == ThemeExtra.working.resolve(in: env))
    #expect(StatusTable.Tone.waiting.resolve(in: env) == ThemeExtra.waiting.resolve(in: env))
    #expect(StatusTable.Tone.stuck.resolve(in: env) == ThemeColor.warning.resolve(in: env))
    #expect(StatusTable.Tone.failed.resolve(in: env) == ThemeColor.danger.resolve(in: env))
    #expect(StatusTable.Tone.neutral.resolve(in: env) == ThemeColor.faint.resolve(in: env))
    #expect(StatusTable.Tone.neutral.resolve(in: env) != ThemeColor.done.resolve(in: env))
    #expect(StatusTable.Tone.stuck.resolve(in: env) != StatusTable.Tone.waiting.resolve(in: env))
}

@Test func theSidebarTheBoardAndCostsReadTheSameTable() {
    for state in ProjectState.allCases {
        let m = StatusTable.mark(state)
        // The Board's pill takes the table's colour family: neutral states are grey, stuck is its own orange.
        let tone = PageTone.of(state)
        #expect((tone == .neutral) == (m.tone == .neutral))
        #expect((tone == .stuck) == (m.tone == .stuck))
    }
}

@Test func aStatusHeSetUsesTheSameColoursAsAState() {
    #expect(StatusTable.mark(ProjectStatus.working).tone == StatusTable.mark(ProjectState.working).tone)
    #expect(StatusTable.mark(ProjectStatus.waiting).symbol == StatusTable.mark(ProjectState.waiting).symbol)
    #expect(StatusTable.mark(ProjectStatus.done).tone == StatusTable.mark(ProjectState.done).tone)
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

/// A refused action (a 409) is not an outage: only a failed read or a dropped stream makes the hub unreachable.
@MainActor @Test func aRefusedActionDoesNotMakeTheHubUnreachable() throws {
    let board = try HubJSON.decoder.decode(Board.self, from: Data(boardJSON.utf8))
    let store = HubStore(board: board, inbox: [], live: true)
    #expect(!store.unreachable)
    store.readError = "Could not connect"
    #expect(store.unreachable)
    store.readError = nil
    #expect(!store.unreachable)
}

/// The iPhone's box and the Mac's share one rule for Send and for what the empty field says.
@Test func bothMessageBoxesShareTheOfflineRule() {
    #expect(MessageBox.canSend(empty: false, busy: false, offline: false))
    #expect(!MessageBox.canSend(empty: false, busy: false, offline: true))
    #expect(!MessageBox.canSend(empty: true, busy: false, offline: false))
    #expect(!MessageBox.canSend(empty: false, busy: true, offline: false))
    #expect(MessageBox.prompt("Ask for anything", offline: false) == "Ask for anything")
    #expect(MessageBox.prompt("Ask for anything", offline: true).hasPrefix("Offline"))
}

/// Enter in the Mac's box never does nothing: whenever it can't send what is written, it says why beside the box.
@Test func enterThatCantSendSaysWhy() {
    for empty in [false, true] {
        for busy in [false, true] {
            for offline in [false, true] {
                let note = MessageBox.notSent(empty: empty, busy: busy, offline: offline)
                let sends = MessageBox.canSend(empty: empty, busy: busy, offline: offline)
                #expect((note != nil) == (!empty && !sends), "empty \(empty), busy \(busy), offline \(offline)")
            }
        }
    }
    #expect(MessageBox.notSent(empty: false, busy: true, offline: true)?.contains("hub") == true, "offline is the reason that matters")
    #expect(MessageBox.notSent(empty: false, busy: true, offline: false)?.contains("still on its way") == true)
}

/// A page that shows the hub error itself keeps the shell's notice away, so the error is said once.
@Test func theShellNoticeStaysAwayFromAPageThatShowsTheError() {
    #expect(OfflineShellA.showsNotice(offline: true, pageShowsError: false))
    #expect(!OfflineShellA.showsNotice(offline: true, pageShowsError: true))
    #expect(!OfflineShellA.showsNotice(offline: false, pageShowsError: false))
}

@MainActor @Test func ownErrorPagesAreCountedUntilEachLeaves() {
    let pages = OwnErrorPages(), a = UUID(), b = UUID()
    pages.set(a, shown: true); pages.set(b, shown: true)
    pages.set(a, shown: false)
    #expect(!pages.shown.isEmpty)
    pages.set(b, shown: false)
    #expect(pages.shown.isEmpty)
}

/// A worker chat reads the table too: working blue, waiting yellow, done neutral grey (not green).
@Test func workerStatesReadTheSameTable() {
    #expect(StatusTable.mark(AgentState.working).tone == .working)
    #expect(StatusTable.mark(AgentState.waiting).symbol == "hand.raised")
    #expect(StatusTable.mark(AgentState.done).tone == .neutral)
}

#if os(macOS)
    /// The word after the header pill is only what the pill does not already say.
    @Test func theHeaderDoesNotRepeatTheStateTheRowsPillSays() throws {
        func row(_ state: String, kept: String?) throws -> ProjectRow {
            let keptJSON = kept.map { #","status":{"status":"\#($0)","by":"owner","at":"2026-12-06T04:26:38.977Z"}"# } ?? ""
            let json = """
            {"id":"p","name":"Sample","state":"\(state)","stateAt":"2026-12-06T04:26:38.977Z","doing":null,"lastDone":null,
             "endReason":null,"needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0,"budgetUsd":null\(keptJSON)}
            """
            return try HubJSON.decoder.decode(ProjectRow.self, from: Data(json.utf8))
        }
        // Following its tasks: the pill says "Stuck", so nothing is added.
        #expect(try ConversationPane.extraWord(row("stuck", kept: nil)) == nil)
        #expect(try ConversationPane.extraWord(row("capped", kept: nil)) == nil)
        // A kept status the pill shows instead of the task's state: the task's word still has to be said.
        #expect(try ConversationPane.extraWord(row("stuck", kept: "archived")) == "stuck")
        // A state that is never repeated has nothing to add.
        #expect(try ConversationPane.extraWord(row("working", kept: nil)) == nil)
    }
#endif
