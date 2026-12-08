import CryptoKit
import Foundation
import Testing
@testable import HecateUI

/// Everything here is made up: fixture projects (Kiln, Atlas, Orchard), fixture keys, fixture hashes.
@Suite struct HarnessTests {
    private let card = """
    {"id": "0123456789abcdef", "item": "K1", "kind": "rule", "lane": "full", "path": "RULES.md", "title": "K1",
     "before": "- [K1] Kiln jobs run at night.\\n", "after": "- [K1] Kiln jobs run after midnight.\\n", "patch": "--- a\\n+++ b\\n",
     "change_hash": "\(String(repeating: "ab", count: 32))",
     "origin": {"source": "kiln-digest", "quote": "needs a date", "untrusted": true},
     "group": null, "reviewable": true, "whole": false, "anchors": []}
    """

    private func change() throws -> HarnessChange {
        try JSONDecoder().decode(HarnessCard.self, from: Data(card.utf8)).change()
    }

    @Test func cardDecodesFromServiceJSON() throws {
        let change = try change()
        #expect(change.id == "0123456789abcdef" && change.item == "K1" && change.lane == .full)
        #expect(change.section == .rules && change.kind == "Rule changed" && change.location == "K1 · RULES.md")
        #expect(change.before == "- [K1] Kiln jobs run at night.\n" && change.after == "- [K1] Kiln jobs run after midnight.\n")
        #expect(change.origin == .you(quote: "needs a date") && change.readOutsideText)
        #expect(change.changeHash == String(repeating: "ab", count: 32))
    }

    @Test func jobSourcesComeFromTheCaller() throws {
        let decoded = try JSONDecoder().decode(HarnessCard.self, from: Data(card.replacingOccurrences(of: "\"quote\": \"needs a date\"", with: "\"quote\": \"\"").utf8))
        #expect(decoded.change().origin == .chat(note: "From: kiln-digest"))
        #expect(decoded.change(jobSources: ["kiln"]).origin == .job(reason: ""))
    }

    @Test func changesAnswerDecodes() throws {
        let json = "{\"base\": \"abc\", \"cards\": [\(card)], \"decided\": {\"0123456789abcdef\": \"keep\"}}"
        let answer = try JSONDecoder().decode(HarnessChanges.self, from: Data(json.utf8))
        #expect(answer.cards.count == 1 && answer.decided == ["0123456789abcdef": "keep"])
    }

    @Test func statusDecodesWithAndWithoutJobs() throws {
        let old = try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 2, "next_batch": "Thursday", "sending": false}"#.utf8))
        #expect(old.keptWaiting == 2 && old.jobs.isEmpty)
        let json = #"""
        {"kept_waiting": 0, "next_batch": "Thursday", "sending": false, "jobs": [
          {"job": "job-kiln-nightly", "reason": "failed", "ran_at": "2026-12-04T06:30:00-06:00", "note": "exit 1"},
          {"job": "atlas-tidy", "reason": "missing", "ran_at": null, "note": ""}]}
        """#
        let status = try JSONDecoder().decode(HarnessStatus.self, from: Data(json.utf8))
        #expect(status.jobs.count == 2 && status.jobs[0].reason == "failed" && status.jobs[0].ranDate != nil)
        #expect(status.jobs[0].displayName == "kiln nightly" && status.jobs[1].displayName == "atlas tidy")
        #expect(status.jobs[1].ranAt == nil && status.jobs[1].ranDate == nil && status.jobs[1].problem == "has never run")
    }

    @Test func statementHasTheFieldsTheVerifierReads() throws {
        let builder = StatementBuilder(keyID: "feedfacefeedface", now: { Date(timeIntervalSince1970: 1_795_000_000) })
        let raw = try builder.statement(.drop(reason: "no firing date"), for: change())
        let fields = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
        #expect(fields["v"] as? Int == 1 && fields["decision"] as? String == "drop")
        #expect(fields["patch"] as? String == String(repeating: "ab", count: 32))
        #expect(fields["item"] as? String == "K1" && fields["lane"] as? String == "full")
        #expect(fields["device"] as? String == "feedfacefeedface" && fields["note"] as? String == "no firing date")
        #expect((fields["at"] as? String)?.hasSuffix("Z") == true)
        #expect(Set(fields.keys) == ["v", "decision", "patch", "item", "lane", "device", "at", "note"])
        let keep = try builder.statement(.keep, for: change())
        #expect(try #require(JSONSerialization.jsonObject(with: keep) as? [String: Any])["note"] == nil)
    }

    @Test func statementIsCompactJSONWithSortedKeysAndUnescapedSlashes() throws {
        let builder = StatementBuilder(keyID: "feedfacefeedface", now: { Date(timeIntervalSince1970: 0) })
        let moved = HarnessChange(id: "x", section: .manuals, kind: "", tone: .changed, location: "", title: "", origin: .chat(note: ""),
                                  lane: .light, item: "docs/kiln/GUIDE.md#Firing", changeHash: "cd")
        let raw = try builder.statement(.reword(note: "add the \"why\", briefly"), for: moved)
        #expect(String(decoding: raw, as: UTF8.self) ==
            #"{"at":"1970-01-01T00:00:00Z","decision":"reword","device":"feedfacefeedface","item":"docs/kiln/GUIDE.md#Firing","lane":"light","note":"add the \"why\", briefly","patch":"cd","v":1}"#)
    }

    @Test func aStatementWithAnEmptyFieldIsNeverBuilt() throws {
        let bare = HarnessChange(id: "x", section: .rules, kind: "", tone: .changed, location: "", title: "", origin: .chat(note: ""))
        let builder = StatementBuilder(keyID: "feedfacefeedface")
        #expect(throws: StatementBuilder.Failure.missing("patch")) { try builder.statement(.keep, for: bare) }
        #expect(throws: StatementBuilder.Failure.missing("device")) { try StatementBuilder(keyID: "").statement(.keep, for: change()) }
    }

    @Test func oneStatementPerCardEachWithItsOwnSignature() async throws {
        let signer = MemorySigner()
        let builder = StatementBuilder(keyID: signer.keyID)
        let first = try change()
        let second = HarnessChange(id: "x", section: .skills, kind: "", tone: .changed, location: "", title: "", origin: .job(reason: ""),
                                   lane: .light, item: "skills/glaze/SKILL.md#Cones", changeHash: String(repeating: "cd", count: 32))
        var signed: [(Data, Data)] = []
        for change in [first, second] {
            let raw = try builder.statement(.keep, for: change)
            try signed.append((raw, await signer.sign(raw)))
        }
        #expect(signed[0].0 != signed[1].0)
        let key = try P256.Signing.PublicKey(derRepresentation: signer.publicKeyDER)
        for (raw, signature) in signed {
            try #expect(key.isValidSignature(P256.Signing.ECDSASignature(derRepresentation: signature), for: raw))
        }
    }

    @Test func keyIDIsTheStartOfTheDERHash() {
        let signer = MemorySigner()
        let whole = SHA256.hash(data: signer.publicKeyDER).map { String(format: "%02x", $0) }.joined()
        #expect(signer.keyID.count == 16 && whole.hasPrefix(signer.keyID))
        #expect(signer.publicKeyPEM.contains("BEGIN PUBLIC KEY"))
    }

    @Test func memorySignerHasNothingToConfirm() async throws {
        try await MemorySigner().authorizeSend(reason: "Send the kept changes")
    }

    // MARK: the verifier's algorithm

    #if os(macOS)
    /// Runs `/usr/bin/openssl` (what the verifier runs) in `folder` and returns what it printed.
    @discardableResult
    private func openssl(_ arguments: [String], in folder: URL, input: Data? = nil) throws -> Data {
        let run = Process()
        run.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
        run.arguments = arguments
        run.currentDirectoryURL = folder
        let stdin = Pipe(), stdout = Pipe()
        run.standardInput = stdin
        run.standardOutput = stdout
        run.standardError = Pipe()
        try run.run()
        if let input { stdin.fileHandleForWriting.write(input) }
        try stdin.fileHandleForWriting.close()
        let out = stdout.fileHandleForReading.readDataToEndOfFile()
        run.waitUntilExit()
        struct Failed: Error { let arguments: [String] }
        guard run.terminationStatus == 0 else { throw Failed(arguments: arguments) }
        return out
    }

    private func scratchFolder() throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "hecate-harness-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// `openssl dgst -sha256 -verify KEY -signature SIG` over the statement: exactly how the verifier checks it.
    private func opensslVerifies(statement: Data, signature: Data, publicKeyPEM: String) throws -> Bool {
        let folder = try scratchFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        try publicKeyPEM.write(to: folder.appending(path: "key.pem"), atomically: true, encoding: .utf8)
        try signature.write(to: folder.appending(path: "sig.der"))
        return (try? openssl(["dgst", "-sha256", "-verify", "key.pem", "-signature", "sig.der"], in: folder, input: statement)) != nil
    }

    /// A key made and used by the openssl command itself (a fresh one each run, so the repo holds no key and no
    /// signature): its public key as PEM and DER, a statement naming it, and the command's signature over the statement.
    private func opensslVector() throws -> (pem: String, der: Data, statement: Data, signature: Data) {
        let folder = try scratchFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        try openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "k.pem"], in: folder)
        try openssl(["ec", "-in", "k.pem", "-pubout", "-out", "pub.pem"], in: folder)
        let der = try openssl(["ec", "-pubin", "-in", "pub.pem", "-outform", "DER"], in: folder)
        let pem = try String(contentsOf: folder.appending(path: "pub.pem"), encoding: .utf8)
        let statement = try StatementBuilder(keyID: KeyID.of(der: der), now: { Date(timeIntervalSince1970: 1_795_000_000) }).statement(.keep, for: change())
        try statement.write(to: folder.appending(path: "st.json"))
        let signature = try openssl(["dgst", "-sha256", "-sign", "k.pem", "st.json"], in: folder)
        return (pem, der, statement, signature)
    }

    @Test(.enabled(if: FileManager.default.isExecutableFile(atPath: "/usr/bin/openssl"))) func keyIDOfOpensslsDERIsTheOneWeName() throws {
        let vector = try opensslVector()
        let key = try P256.Signing.PublicKey(pemRepresentation: vector.pem)
        #expect(key.derRepresentation == vector.der)
        #expect(KeyID.of(der: vector.der) == KeyID.of(der: key.derRepresentation) && KeyID.of(der: vector.der).count == 16)
    }

    @Test(.enabled(if: FileManager.default.isExecutableFile(atPath: "/usr/bin/openssl"))) func aSignatureFromTheOpensslCommandVerifiesHereAndThere() throws {
        let vector = try opensslVector()
        let key = try P256.Signing.PublicKey(pemRepresentation: vector.pem)
        let signature = try P256.Signing.ECDSASignature(derRepresentation: vector.signature)
        #expect(key.isValidSignature(signature, for: vector.statement))
        #expect(!key.isValidSignature(signature, for: vector.statement + Data(" ".utf8)))
        #expect(try opensslVerifies(statement: vector.statement, signature: vector.signature, publicKeyPEM: vector.pem))
        #expect(try !opensslVerifies(statement: vector.statement + Data(" ".utf8), signature: vector.signature, publicKeyPEM: vector.pem))
    }

    @Test(.enabled(if: FileManager.default.isExecutableFile(atPath: "/usr/bin/openssl"))) func opensslAcceptsAStatementSignedInSwift() async throws {
        let signer = MemorySigner()
        let raw = try StatementBuilder(keyID: signer.keyID).statement(.reword(note: "glaze first, then fire to cone 6"), for: change())
        let signature = try await signer.sign(raw)
        #expect(try opensslVerifies(statement: raw, signature: signature, publicKeyPEM: signer.publicKeyPEM))
        // A different byte string under the same signature must fail, as it does for the verifier.
        #expect(try !opensslVerifies(statement: raw + Data(" ".utf8), signature: signature, publicKeyPEM: signer.publicKeyPEM))
    }
    #endif

    // MARK: the unlock window

    private final class Clock: @unchecked Sendable {
        var now = Date(timeIntervalSince1970: 1_000_000)
    }

    @Test func oneUnlockLastsFiveMinutesFromTheUnlock() {
        let clock = Clock()
        nonisolated(unsafe) var made = 0
        let window = UnlockWindow<Int>(window: SecureEnclaveSigner.unlockSeconds, now: { clock.now }) { made += 1; return made }
        #expect(window.context() == 1)
        // He takes his time at the prompt: the five minutes don't start until he has unlocked.
        clock.now.addTimeInterval(120)
        #expect(window.context() == 1 && made == 1)
        window.unlocked()
        clock.now.addTimeInterval(299)
        #expect(window.context() == 1 && made == 1)
        window.unlocked() // a later signature doesn't stretch the window
        clock.now.addTimeInterval(2) // 301 s after the unlock
        #expect(window.context() == 2 && made == 2)
        window.reset()
        #expect(window.context() == 3)
        #expect(SecureEnclaveSigner.unlockSeconds == 300)
    }

    @Test func aCancelledPromptGetsAFreshContextNextTime() {
        let clock = Clock()
        nonisolated(unsafe) var made = 0
        let window = UnlockWindow<Int>(window: SecureEnclaveSigner.unlockSeconds, now: { clock.now }) { made += 1; return made }
        #expect(window.context() == 1)
        window.failed() // he cancelled: that context never unlocked
        #expect(window.context() == 2)
        window.unlocked()
        window.failed() // a later failure doesn't throw away a context he did unlock
        #expect(window.context() == 2 && made == 2)
    }
}

@Suite struct HarnessDecisionQueueTests {
    private func file() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "hecate-harness-tests-\(UUID().uuidString)/queue.json")
    }

    private func entry(_ text: String) -> DecisionQueue.Entry {
        .init(statement: Data(text.utf8), signature: Data("sig".utf8))
    }

    private actor Sent {
        var statements: [String] = []
        func add(_ entry: DecisionQueue.Entry) { statements.append(String(decoding: entry.statement, as: UTF8.self)) }
    }

    @Test func sendsInOrderAndSurvivesRelaunch() async throws {
        let file = file()
        let before = DecisionQueue(file: file)
        try await before.add(entry("one"))
        try await before.add(entry("two"))
        let after = DecisionQueue(file: file) // the app was quit and opened again
        let sent = Sent()
        let answers = await after.flush { entry in await sent.add(entry); return 200 }
        #expect(answers == [200, 200])
        #expect(await sent.statements == ["one", "two"])
        #expect(await DecisionQueue(file: file).waiting.isEmpty)
    }

    @Test func entryIsDroppedWhenTheChangeMovedOn() async throws {
        let queue = DecisionQueue(file: file())
        try await queue.add(entry("stale"))
        try await queue.add(entry("fine"))
        #expect(await queue.flush { $0.statement == Data("stale".utf8) ? 409 : 200 } == [409, 200])
        #expect(await queue.waiting.isEmpty)
    }

    @Test func aRefusalSettlesTheEntryToo() async throws {
        let queue = DecisionQueue(file: file())
        try await queue.add(entry("not his"))
        #expect(await queue.flush { _ in 403 } == [403])
        #expect(await queue.waiting.isEmpty)
    }

    @Test func unreachableServiceKeepsEverythingInOrder() async throws {
        let file = file()
        let queue = DecisionQueue(file: file)
        try await queue.add(entry("one"))
        try await queue.add(entry("two"))
        #expect(await queue.flush { _ in throw URLError(.notConnectedToInternet) } == [])
        #expect(await queue.flush { _ in 502 } == [502])
        #expect(await DecisionQueue(file: file).waiting == [entry("one"), entry("two")])
    }
}

@Suite struct HarnessWordDiffTests {
    private func joined(_ segments: [WordDiff.Segment], keeping kinds: Set<WordDiff.Kind>) -> String {
        segments.filter { kinds.contains($0.kind) }.map(\.text).joined()
    }

    @Test func identicalTextIsOneUnchangedSegment() {
        let segments = WordDiff.segments(from: "knead the dough twice", to: "knead the dough twice")
        #expect(segments == [WordDiff.Segment(text: "knead the dough twice", kind: .same)])
    }

    @Test func addedWordsAreMarkedAdded() {
        let segments = WordDiff.segments(from: "proof the dough", to: "proof the dough overnight")
        #expect(segments.last == WordDiff.Segment(text: " overnight", kind: .added))
    }

    @Test func removedWordsAreMarkedRemoved() {
        let segments = WordDiff.segments(from: "bake until golden brown", to: "bake until golden")
        #expect(segments.contains(WordDiff.Segment(text: " brown", kind: .removed)))
    }

    @Test func rewrittenPhraseReadsAsOneRemovedThenOneAdded() {
        let segments = WordDiff.segments(from: "Water the tomatoes every morning, then mulch", to: "Water the tomatoes twice a week, then mulch")
        #expect(segments.map(\.kind) == [.same, .removed, .added, .same])
    }

    @Test func diffRebuildsBothSides() {
        let before = "Sow the beans after the last frost, water them lightly each evening and thin the seedlings early."
        let after = "Sow the beans once the soil is warm, water them deeply on Sundays and stake the tallest vines."
        let segments = WordDiff.segments(from: before, to: after)
        #expect(joined(segments, keeping: [.same, .removed]) == before)
        #expect(joined(segments, keeping: [.same, .added]) == after)
    }
}

@Suite struct HarnessRound2Tests {
    private func item(_ kind: String) -> String {
        """
        {"id": "i-\(kind)", "projectId": "", "kind": "\(kind)", "title": "Fire at cone 6?", "options": [{"label": "Yes", "text": ""}, {"label": "No", "text": ""}],
         "defaultLabel": "Yes", "status": "open", "usedDefault": false, "createdAt": "2026-12-08T09:00:00.000Z"}
        """
    }

    @Test func anInboxKindThisBuildDoesNotKnowDecodesAndIsLeftOutOfLists() throws {
        let json = "[\(item("question")), \(item("harness")), \(item("approval").replacingOccurrences(of: "\"title\"", with: "\"command\": \"ls\", \"title\""))]"
        let all = try HubJSON.decoder.decode([InboxItem].self, from: Data(json.utf8))
        #expect(all.map(\.kind) == [.question, .other, .approval])
        #expect(InboxItem.shown(all).map(\.id) == ["i-question", "i-approval"])
    }

    @Test func aStatementTooLongForTheServiceIsNeverBuilt() throws {
        let long = HarnessDecision.reword(note: String(repeating: "x", count: StatementBuilder.maxStatementBytes))
        let change = HarnessChange(id: "x", section: .rules, kind: "", tone: .changed, location: "", title: "", origin: .chat(note: ""), item: "K1", changeHash: "ab")
        #expect(throws: StatementBuilder.Failure.tooLong) { try StatementBuilder(keyID: "feedfacefeedface").statement(long, for: change) }
        // What is allowed stays under the service's 64 KB once it is base64 and wrapped.
        let allowed = Data(repeating: 0x41, count: StatementBuilder.maxStatementBytes).base64EncodedString().utf8.count + 400
        #expect(allowed < 65536)
    }

    @Test func aGuardsForbiddenIsNeverAnAnswerToADecision() {
        let guardBody = Data(#"{"error": "forbidden"}"#.utf8)
        let signatureBody = Data(#"{"error": "bad signature: these bytes weren't signed by the device they name"}"#.utf8)
        #expect(HarnessClient.settledStatus(403, body: guardBody) == 502)
        #expect(HarnessClient.settledStatus(403, body: signatureBody) == 403)
        #expect(HarnessClient.settledStatus(403, body: Data()) == 403)
        #expect(HarnessClient.settledStatus(409, body: guardBody) == 409)
        #expect(DecisionQueue.settled.contains(502) == false)
    }

    @Test func aMalformedEntryIsTakenOffTheQueueAndKeptToShow() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "hecate-harness-tests-\(UUID().uuidString)/queue.json")
        let queue = DecisionQueue(file: file)
        let big = DecisionQueue.Entry(statement: Data("big".utf8), signature: Data("sig".utf8))
        let fine = DecisionQueue.Entry(statement: Data("fine".utf8), signature: Data("sig".utf8))
        try await queue.add(big)
        try await queue.add(fine)
        #expect(await queue.flush { $0 == big ? 400 : 200 } == [400, 200])
        #expect(await queue.waiting.isEmpty)
        #expect(await queue.refused == [DecisionQueue.Refusal(entry: big, status: 400)])
    }

    @Test func aHubGuardNeverSettlesTheQueue() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "hecate-harness-tests-\(UUID().uuidString)/queue.json")
        let queue = DecisionQueue(file: file)
        try await queue.add(.init(statement: Data("s".utf8), signature: Data("g".utf8)))
        // The client has already turned the guard's 403 into 502.
        #expect(await queue.flush { _ in HarnessClient.settledStatus(403, body: Data(#"{"error": "forbidden"}"#.utf8)) } == [502])
        #expect(await queue.waiting.count == 1)
    }

    @Test func jobSourcesComeFromTheHubStatus() throws {
        let json = #"{"kept_waiting": 0, "next_batch": "Thursday", "sending": false, "hecateJobSources": ["kiln-nightly"]}"#
        #expect(try JSONDecoder().decode(HarnessStatus.self, from: Data(json.utf8)).jobSources == ["kiln-nightly"])
        #expect(try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 0, "next_batch": "x", "sending": false}"#.utf8)).jobSources == [])
    }
}

@Suite struct HarnessKeyExportTests {
    /// What sign.py's key_id does with a PEM: the SHA-256 of the base64-decoded body between the markers, first 16 hex characters.
    private func signPyKeyID(_ pem: String) throws -> String {
        let body = pem.replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "").replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
        let der = try #require(Data(base64Encoded: body.filter { !$0.isWhitespace }))
        return KeyID.of(der: der)
    }

    @Test func thePEMToRegisterIsTheSPKIFormAndNamesTheSameKeyAsSignPy() throws {
        let signer = MemorySigner()
        let pem = signer.publicKeyPEM
        #expect(pem.hasPrefix("-----BEGIN PUBLIC KEY-----\n") && pem.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix("-----END PUBLIC KEY-----"))
        #expect(try signPyKeyID(pem) == signer.keyID)
        // SubjectPublicKeyInfo for P-256: a 91-byte DER sequence, not a bare point or a private key.
        let der = signer.publicKeyDER
        #expect(der.count == 91 && der.first == 0x30)
        #expect(try P256.Signing.PublicKey(pemRepresentation: pem).derRepresentation == der)
    }
}

@Suite struct HarnessStatusNullTests {
    @Test func aNullMissingOrEmptyNextBatchDecodes() throws {
        let none = try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 1, "next_batch": null, "sending": false}"#.utf8))
        #expect(none.nextBatch == nil && none.keptWaiting == 1)
        #expect(try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 1, "sending": true}"#.utf8)).nextBatch == nil)
        #expect(try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 1, "next_batch": "", "sending": true}"#.utf8)).nextBatch == nil)
        #expect(try JSONDecoder().decode(HarnessStatus.self, from: Data(#"{"kept_waiting": 1, "next_batch": "Thursday", "sending": true}"#.utf8)).nextBatch == "Thursday")
    }
}

@Suite struct HarnessQueueRound3Tests {
    private func queue() -> DecisionQueue {
        DecisionQueue(file: FileManager.default.temporaryDirectory.appending(path: "hecate-harness-tests-\(UUID().uuidString)/queue.json"))
    }

    private func entry(_ text: String) -> DecisionQueue.Entry { .init(statement: Data(text.utf8), signature: Data("sig".utf8)) }

    private actor Gate {
        var open = false
        var sent: [String] = []
        var entered = false
        func waitUntilEntered() async { while !entered { try? await Task.sleep(for: .milliseconds(2)) } }
        func wait() async { while !open { try? await Task.sleep(for: .milliseconds(5)) } }
        func release() { open = true }
        func note(_ e: DecisionQueue.Entry) { sent.append(String(decoding: e.statement, as: UTF8.self)); entered = true }
    }

    @Test func overlappingFlushesNeitherResendNorDropAnEntry() async throws {
        let q = queue()
        for name in ["one", "two", "three"] { try await q.add(entry(name)) }
        let gate = Gate()
        async let first = q.flush { e in await gate.note(e); await gate.wait(); return 200 }
        await gate.waitUntilEntered() // the first flush is now inside its send, waiting on the service
        // A second flush while the first is waiting on the service does nothing.
        #expect(await q.flush { _ in 200 } == [])
        await gate.release()
        #expect(await first == [200, 200, 200])
        #expect(await gate.sent == ["one", "two", "three"])
        #expect(await q.waiting.isEmpty)
    }

    @Test func aSignatureRefusalIsKeptToShowNotDropped() async throws {
        let q = queue()
        let refused = entry("not his")
        try await q.add(refused)
        try await q.add(entry("fine"))
        #expect(await q.flush { $0 == refused ? 403 : 200 } == [403, 200])
        #expect(await q.waiting.isEmpty)
        #expect(await q.refused == [DecisionQueue.Refusal(entry: refused, status: 403)])
    }
}
