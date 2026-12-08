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

private func task(_ stages: [(GraphTask.Stage.Key, GraphTask.Stage.Status)], ended: Bool = true) throws -> GraphTask {
    let s = stages.map { #"{"key":"\#($0.0.rawValue)","status":"\#($0.1.rawValue)","note":null}"# }.joined(separator: ",")
    let json = #"{"id":"t","projectId":"p","project":"Abacus","objective":"o","origin":"you","createdAt":"2026-12-07T10:00:00Z","ended":\#(ended),"round":1,"stages":[\#(s)],"costUsd":0}"#
    return try HubJSON.decoder.decode(GraphTask.self, from: Data(json.utf8))
}

@Test func aTaskWhoseCheckFailedReadsFailedEvenWhenTheEndMarkedStagesHalted() throws {
    // The hub halts a stage that was still open when the task failed; the end stage says why it ended.
    let t = try task([(.brief, .done), (.work, .done), (.check, .halted), (.done, .failed)])
    #expect(t.verdict?.label == "Failed")
    #expect(t.verdict?.spoken == "Check failed")
    #expect(t.verdict?.tone == .failed)
    let plain = try task([(.brief, .done), (.work, .done), (.check, .failed), (.done, .failed)])
    #expect(plain.verdict?.label == "Failed")
}

@Test func aTaskTheOwnerOrTheLimitsStoppedReadsStopped() throws {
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

@Test func verdictReasonsReadAsSentences() {
    let v = TaskResult.Verdict(pass: false, reasons: ["The path uses a backslash", "New tests cover it."], checked: [])
    #expect(v.summary == "The path uses a backslash. New tests cover it.")
    #expect(TaskResult.Verdict(pass: true, reasons: [], checked: []).summary == "")
    #expect(TaskResult.Verdict(pass: true, reasons: ["  One  "], checked: []).summary == "One")
}
