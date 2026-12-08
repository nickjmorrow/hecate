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

    @Test func nonFiniteAndHugeNumbersDoNotTrap() {
        for d in ["a1e999 1e999 0 0 1 5 5", "M0 0A1e-200 1e-200 0 0 1 1 1", "h91e308", "M0 0h9e307h9e307A1 1 0 0 1 9e307 9e307",
                  "M0 0A1e-7 1e-7 0 1 1 1e6 -1e6", "M0 0A1 1 1e308 0 1 2 2", "M-1e999 0L1e999 1e999", "M 0 0 A 1e-300 1e300 0 0 0 5 5"] {
            _ = bounds(d) // reaching the next line is the check: no trap
        }
        #expect(bounds("M1 1L2e999 5").maxX == 1) // the non-finite number is dropped, so L has too few numbers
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
        for name in [FeatherIcon.Name.chat, .clock, .inbox, .more, .work, .board, .costs, .how, .chevron, .paperclip, .sendArrow] {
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

    @Test func aRefusedOrchestratorSendGivesBackTheTextAndTheFilesToTheStoresDraft() async {
        let store = HubStore(board: nil, inbox: []) // no hub: every send is refused
        let file = HubClient.OutgoingFile(name: "notes.txt", type: "text/plain", data: Data("kiln".utf8))
        let sent = await store.sendOrchestratorBox("Look at this", files: [file])
        #expect(!sent)
        #expect(store.drafts[HubStore.orchestratorDraftKey] == "Look at this")
        #expect(store.draftFiles[HubStore.orchestratorDraftKey] == [file])
    }

    @Test func aRefusedProjectSendGivesBackTheTextAndTheFilesAheadOfWhatWasAddedSince() async {
        let store = HubStore(board: nil, inbox: [])
        let first = HubClient.OutgoingFile(name: "a.txt", type: "text/plain", data: Data("a".utf8))
        let later = HubClient.OutgoingFile(name: "b.txt", type: "text/plain", data: Data("b".utf8))
        store.drafts["kiln"] = "typed since"
        store.draftFiles["kiln"] = [later]
        #expect(await !store.sendProjectBox("kiln", text: "refused", files: [first]))
        #expect(store.drafts["kiln"] == "refused\n\ntyped since")
        #expect(store.draftFiles["kiln"] == [first, later])
    }

    @Test func draftsAreKeptPerChat() {
        let store = HubStore(board: nil, inbox: [])
        store.drafts["kiln"] = "a"
        store.drafts[HubStore.orchestratorDraftKey] = "b"
        #expect(store.drafts["kiln"] == "a")
        #expect(store.drafts[HubStore.orchestratorDraftKey] == "b")
    }
}
