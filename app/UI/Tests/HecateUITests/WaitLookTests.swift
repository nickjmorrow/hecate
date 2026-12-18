// One look for every wait: the waiting row (a few words and the three dots) and the dots alone where there is no room
// for words. The screens' source is read for any other spinner or pulse, so a second style can't come back unnoticed;
// the store's words for a chat's wait are tested beside it.
import Foundation
import Testing
@testable import HecateUI

@MainActor
struct WaitLookTests {
    private func sources() throws -> [(String, String)] {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/HecateUI")
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
        return try names.map { ($0, try String(contentsOf: dir.appending(path: $0), encoding: .utf8)) }
    }

    @Test func noScreenDrawsASpinnerOrAPulseOfItsOwn() throws {
        for (name, text) in try sources() {
            #expect(!text.contains("ProgressView("), "\(name) draws the system spinner: use WaitRowA or WaitDotsA")
            #expect(!text.contains("pulse: true"), "\(name) pulses a mark: a wait is WaitRowA or WaitDotsA, a state a still mark")
            #expect(!text.contains("systemImage: \"ellipsis\""), "\(name) draws a still ellipsis as a wait")
        }
    }

    @Test func aChatsWaitSaysSendingUntilTheHubHasHisMessageThenThinking() async {
        let store = HubStore(board: nil, inbox: [])
        #expect(store.waitWord(HubStore.orchestratorDraftKey) == "Thinking…")
        // With no hub the send is refused: a refused message is not on its way, and nothing waits on a reply.
        _ = await store.post("Hello", chat: HubStore.orchestratorDraftKey)
        #expect(store.waitWord(HubStore.orchestratorDraftKey) == "Thinking…")
        #expect(!store.awaitsReply(HubStore.orchestratorDraftKey))
    }
}
