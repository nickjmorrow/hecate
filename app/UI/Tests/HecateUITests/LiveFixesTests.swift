import Foundation
import Security
import Testing
@testable import HecateUI

// MARK: Keychain save result

/// The error a save ended with, nil when it worked (Result<Void, _> is not Equatable).
private func failure(_ r: Result<Void, CredentialsError>) -> CredentialsError? {
    if case let .failure(e) = r { e } else { nil }
}

/// A keychain that answers as scripted and records what it was asked.
private final class FakeKeychain: @unchecked Sendable {
    var addStatus: OSStatus = errSecSuccess
    var updateStatus: OSStatus = errSecSuccess
    var adds = 0
    var updates = 0
    var updatedData: Data?

    var api: KeychainAPI {
        KeychainAPI(
            add: { _ in self.adds += 1; return self.addStatus },
            update: { _, attrs in self.updates += 1; self.updatedData = attrs[kSecValueData as String] as? Data; return self.updateStatus },
            copy: { _ in (errSecItemNotFound, nil) }
        )
    }
}

@Test func aSavedTokenReportsSuccess() {
    let k = FakeKeychain()
    #expect(failure(Credentials.storeToken("tok", in: k.api)) == nil)
    #expect(k.adds == 1 && k.updates == 0)
}

@Test func aDuplicateItemIsUpdatedInPlace() {
    let k = FakeKeychain()
    k.addStatus = errSecDuplicateItem
    #expect(failure(Credentials.storeToken("new", in: k.api)) == nil)
    #expect(k.updates == 1)
    #expect(k.updatedData == Data("new".utf8))
}

@Test func aFailedUpdateAfterADuplicateIsReported() {
    let k = FakeKeychain()
    k.addStatus = errSecDuplicateItem
    k.updateStatus = errSecInteractionNotAllowed
    #expect(failure(Credentials.storeToken("t", in: k.api)) == .keychain(errSecInteractionNotAllowed))
}

@Test func anyOtherAddFailureIsReportedNotIgnored() {
    let k = FakeKeychain()
    k.addStatus = errSecMissingEntitlement
    let r = Credentials.storeToken("t", in: k.api)
    #expect(failure(r) == .keychain(errSecMissingEntitlement))
    #expect(k.updates == 0)
    if case let .failure(e) = r { #expect(e.message.contains("save")) }
}

@MainActor @Test func pairingDoesNotClaimSuccessWhenTheTokenCouldNotBeSaved() throws {
    let store = HubStore(board: nil, inbox: [])
    store.saveCredentials = { _ in .failure(.keychain(errSecMissingEntitlement)) }
    let p = try #require(Pairing(url: URL(string: "hecate://pair?hub=http://127.0.0.1:1&token=abc")!))
    store.pair(p)
    #expect(!store.isPaired)
    #expect(store.pairError?.contains("couldn't save") == true)
}

@MainActor @Test func pairingThatSavedClearsTheError() throws {
    let store = HubStore(board: nil, inbox: [])
    store.saveCredentials = { _ in .failure(.keychain(-1)) }
    let p = try #require(Pairing(url: URL(string: "hecate://pair?hub=http://127.0.0.1:1&token=abc")!))
    store.pair(p)
    #expect(store.pairError != nil)
    store.saveCredentials = { _ in .success(()) }
    store.pair(p)
    #expect(store.pairError == nil && store.isPaired)
    store.stop()
}

// MARK: Verdict pill

private func task(_ stages: [(GraphTask.Stage.Key, GraphTask.Stage.Status)], doneNote: String? = nil, ended: Bool = true) throws -> GraphTask {
    let s = stages.map { stage -> String in
        let note = stage.0 == .done ? doneNote.map { #""\#($0)""# } ?? "null" : "null"
        return #"{"key":"\#(stage.0.rawValue)","status":"\#(stage.1.rawValue)","note":\#(note)}"#
    }.joined(separator: ",")
    let json = #"{"id":"t","projectId":"p","project":"Abacus","objective":"o","origin":"you","createdAt":"2026-12-07T10:00:00Z","ended":\#(ended),"round":1,"stages":[\#(s)],"costUsd":0}"#
    return try HubJSON.decoder.decode(GraphTask.self, from: Data(json.utf8))
}

@Test func aTaskWhoseCheckFailedReadsFailedAndIsSpokenAsACheckFailure() throws {
    let plain = try task([(.brief, .done), (.work, .done), (.check, .failed), (.done, .failed)])
    #expect(plain.verdict?.label == "Failed")
    #expect(plain.verdict?.spoken == "Check failed")
    #expect(plain.verdict?.tone == .failed)
}

@Test func aFailureThatIsNotTheChecksIsSpokenAsFailedWithItsReason() throws {
    // The hub halts a stage still open when the task failed, so the pill reads Failed from the end stage; but the check
    // did not fail: a session error, the plan limit or a crash.
    let t = try task([(.brief, .done), (.work, .halted), (.check, .pending), (.done, .failed)], doneNote: "It used up its time limit.")
    #expect(t.verdict?.label == "Failed")
    #expect(t.verdict?.spoken == "Failed. It used up its time limit.")
    let bare = try task([(.brief, .done), (.work, .halted), (.check, .pending), (.done, .failed)])
    #expect(bare.verdict?.spoken == "Failed")
    let halted = try task([(.brief, .done), (.work, .done), (.check, .halted), (.done, .failed)], doneNote: "Failed")
    #expect(halted.verdict?.spoken == "Failed")
}

@Test func aTaskTheOwnerOrASpendCapStoppedReadsStopped() throws {
    let t = try task([(.brief, .done), (.work, .halted), (.check, .pending), (.done, .halted)])
    #expect(t.verdict?.label == "Stopped")
    #expect(t.verdict?.spoken == "Stopped")
    #expect(t.verdict?.tone == .neutral)
}

@Test func passedAndStillRunningTasks() throws {
    let ok = try task([(.brief, .done), (.work, .done), (.check, .done), (.done, .done)])
    #expect(ok.verdict?.label == "Passed")
    #expect(ok.verdict?.spoken == "Check passed")
    #expect(try task([(.brief, .done), (.work, .active), (.check, .pending), (.done, .pending)], ended: false).verdict == nil)
}

// MARK: Verdict reasons read as sentences

/// The same cases as test/sentences.test.ts (joinReasons); keep the two lists identical.
@Test(arguments: [
    (["The path uses a backslash", "New tests cover it"], "The path uses a backslash. New tests cover it"),
    (["It works.", "Really?", "Yes!"], "It works. Really? Yes!"),
    (["  ", "Only one  "], "Only one"),
    ([String](), ""),
    (["It said \"done.\"", "Next"], "It said \"done.\" Next"),
    (["It ran:", "ok"], "It ran: ok"),
    (["One,", "two"], "One, two"),
    (["One;", "two"], "One; two"),
    (["Ran `npm test`", "next"], "Ran `npm test` next"),
    (["It failed\nwith exit 1", "Next"], "It failed\nwith exit 1. Next"),
    (["Output:\nline", "Next"], "Output:\nline. Next"),
])
func verdictReasonsReadAsSentences(reasons: [String], expected: String) {
    #expect(TaskResult.Verdict(pass: false, reasons: reasons, checked: []).summary == expected)
}

// MARK: Hidden tabs do not poll

@MainActor @Test func aScreenCountsAsWatchingOnlyWhileItsTabIsShown() {
    let store = HubStore(board: nil, inbox: [])
    var watch = GraphWatch()
    watch.update(wanted: false, store: store)
    #expect(store.graphWatchers == 0)
    watch.update(wanted: true, store: store)
    watch.update(wanted: true, store: store)
    #expect(store.graphWatchers == 1)
    watch.update(wanted: false, store: store) // its tab hides
    #expect(store.graphWatchers == 0)
    watch.update(wanted: false, store: store)
    #expect(store.graphWatchers == 0)
    watch.update(wanted: true, store: store) // and shows again
    #expect(store.graphWatchers == 1)
    var other = GraphWatch()
    other.update(wanted: true, store: store)
    #expect(store.graphWatchers == 2)
}

// MARK: A failed pairing while already paired

@MainActor @Test func aFailedRePairWhileAlreadyPairedKeepsTheOldPairingAndSaysSo() throws {
    let store = HubStore(board: nil, inbox: [])
    store.saveCredentials = { _ in .success(()) }
    let first = try #require(Pairing(url: URL(string: "hecate://pair?hub=http://127.0.0.1:1&token=one")!))
    store.pair(first)
    #expect(store.isPaired && store.pairError == nil)
    store.saveCredentials = { _ in .failure(.keychain(errSecInteractionNotAllowed)) }
    let second = try #require(Pairing(url: URL(string: "hecate://pair?hub=http://127.0.0.1:2&token=two")!))
    store.pair(second)
    #expect(store.isPaired) // the old pairing still works, and RootView shows pairError over it
    #expect(store.pairError?.contains("couldn't save") == true)
    store.dismissPairError()
    #expect(store.pairError == nil)
    store.stop()
}

// MARK: The private token file

@Test func theTokenFileIsPrivateFromTheStartAndAnEmptyOneIsNoToken() throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "hecate-token-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = PrivateTokenFile(url: dir.appending(path: "sub/token"))
    #expect(file.load() == nil)
    #expect(failure(file.save("  abc123\n")) == nil)
    let mode = try #require(FileManager.default.attributesOfItem(atPath: file.url.path)[.posixPermissions] as? Int)
    #expect(mode == 0o600)
    let dirMode = try #require(FileManager.default.attributesOfItem(atPath: file.url.deletingLastPathComponent().path)[.posixPermissions] as? Int)
    #expect(dirMode == 0o700)
    #expect(file.load() == "abc123") // trimmed
    // A looser file left by an older version is tightened on the next save.
    try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.url.path)
    #expect(failure(file.save("again")) == nil)
    #expect(try #require(FileManager.default.attributesOfItem(atPath: file.url.path)[.posixPermissions] as? Int) == 0o600)
    #expect(file.load() == "again")
    #expect(failure(file.save(" \n")) == nil)
    #expect(file.load() == nil) // empty is missing
}
