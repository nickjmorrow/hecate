// The app's live replies end to end against a stand-in hub (a real hub and runner with the paced stand-in model, never
// his own hub): the store asks for the orchestrator's live replies, he sends "STUB:orch long", and this notes when the
// first text shows in the live row, how it grows, and that the stored reply takes the live row's id. Runs only when
// HECATE_E2E_HUB and HECATE_E2E_TOKEN name a stand-in hub; HECATE_E2E_OUT, if set, gets the numbers.
import Foundation
import Testing
@testable import HecateUI

@MainActor @Test func liveRepliesEndToEndAgainstAStandInHub() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let hub = env["HECATE_E2E_HUB"].flatMap(URL.init(string:)), let token = env["HECATE_E2E_TOKEN"] else { return }
    let client = HubClient(baseURL: hub, token: token)
    let store = HubStore(client: client)
    store.watchLive(.orchestrator, true)
    store.start()
    defer { store.stop() }
    for _ in 0..<500 where !store.live { try await Task.sleep(for: .milliseconds(10)) }
    #expect(store.live)

    let t0 = ContinuousClock.now
    Task { _ = try? await client.chat(text: "STUB:orch long") }
    var first: Duration?
    var lengths: [Int] = []
    var sid: String?
    var lastLive = ""
    var storedAt: Duration?
    while ContinuousClock.now - t0 < .seconds(60) {
        if let row = store.liveRows(.orchestrator).first(where: { $0.kind == .text }) {
            sid = row.sid
            let text = row.box.text
            if !text.isEmpty, first == nil { first = ContinuousClock.now - t0 }
            if lengths.last != text.utf16.count, !text.isEmpty { lengths.append(text.utf16.count) }
            lastLive = text
        }
        if let sid, store.chat.contains(where: { $0.id == sid }) {
            storedAt = ContinuousClock.now - t0
            break
        }
        try await Task.sleep(for: .milliseconds(5))
    }
    let stored = store.chat.first { $0.id == sid }
    let ms = { (d: Duration?) in d.map { String(Int(($0 / .milliseconds(1)).rounded())) } ?? "none" }
    let report = """
    first visible text: \(ms(first)) ms after sending
    live text updates seen: \(lengths.count) (lengths \(lengths.prefix(5).map(String.init).joined(separator: ", ")) … \(lengths.last ?? 0))
    stored reply in place: \(ms(storedAt)) ms, id == live sid: \(stored != nil), live text a prefix of it: \(stored.map { $0.text.hasPrefix(lastLive) } ?? false)
    blocks in the stored reply: \(stored.map { StreamMarkdown.blocks($0.text).count } ?? 0)
    """
    print(report)
    if let out = env["HECATE_E2E_OUT"] { try report.write(toFile: out, atomically: true, encoding: .utf8) }
    #expect(first != nil)
    #expect(lengths.count >= 5, "the text came in pieces, not at once")
    #expect(stored != nil)
}
