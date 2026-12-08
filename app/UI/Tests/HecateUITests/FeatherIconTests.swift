import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import HecateUI

/// The icon path parser must never trap or hang, whatever string it is given.
struct FeatherIconTests {
    private func bounds(_ d: String) -> CGRect {
        SVGPathShape(paths: [d]).path(in: CGRect(x: 0, y: 0, width: 24, height: 24)).boundingRect
    }

    @Test func shortCommandsDoNotTrap() {
        for d in ["M", "M1", "L", "L1", "H", "V", "A1 1 0", "C1 2 3", "A1 1 0 0 1 2", "M 1 1 L 2", "", "z", "5"] {
            _ = bounds(d)
        }
    }

    @Test func aNumberAfterZDoesNotLoop() {
        let r = bounds("M1 1L5 1L5 5z 5")
        #expect(r.maxX == 5)
        _ = bounds("M1 1z 5 6 7")
        _ = bounds("z z 1 z")
    }

    @Test func exponentsAreOneNumber() {
        let r = bounds("M1e-1 1L2e0 2")
        #expect(abs(r.minX - 0.1) < 1e-5)
        #expect(abs(r.maxX - 2) < 1e-5)
        let plus = bounds("M1E+1 1L2 2")
        #expect(plus.maxX == 10)
    }

    @Test func unsupportedCommandsAreSkippedNotRead() {
        let r = bounds("M1 1L3 3S9 9 8 8L4 4")
        #expect(r.maxX == 4)
    }

    @Test func aCommandWithTooFewNumbersIsDroppedButTheRestDraws() {
        let r = bounds("M1 1L5 5C1 2 3L2 2")
        #expect(r.maxX == 5)
    }

    @Test func everyDrawnIconHasASize() {
        for name in [FeatherIcon.Name.chat, .clock, .inbox, .more, .work, .board, .costs, .how, .chevron] {
            let r = SVGPathShape(paths: name.paths).path(in: CGRect(x: 0, y: 0, width: 24, height: 24)).boundingRect
            #expect(r.width > 2 && r.height > 2 && r.maxX <= 24.5 && r.maxY <= 24.5)
        }
    }
}

@MainActor
struct ChatDraftTests {
    @Test func aRefusedSendComesBackAheadOfWhatWasTypedSince() {
        let store = HubStore(board: nil, inbox: [])
        store.putBack("first try", chat: HubStore.orchestratorDraftKey)
        #expect(store.drafts[HubStore.orchestratorDraftKey] == "first try")
        store.drafts["kiln"] = "new text"
        store.putBack("refused", chat: "kiln")
        #expect(store.drafts["kiln"] == "refused\n\nnew text")
    }

    @Test func draftsAreKeptPerChat() {
        let store = HubStore(board: nil, inbox: [])
        store.drafts["kiln"] = "a"
        store.drafts[HubStore.orchestratorDraftKey] = "b"
        #expect(store.drafts["kiln"] == "a")
        #expect(store.drafts[HubStore.orchestratorDraftKey] == "b")
    }
}
