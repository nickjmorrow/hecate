import CryptoKit
import Foundation

/// Something that can sign a decision as one of the owner's devices. The real one keeps its key in the Secure Enclave
/// and asks for Face ID or Touch ID (`SecureEnclaveSigner`); tests use a key in memory.
public protocol DecisionSigner: Sendable {
    /// The public key, as the PEM text that goes into the review service's key list.
    var publicKeyPEM: String { get }
    /// The public key in DER form; the key's id is taken from these bytes.
    var publicKeyDER: Data { get }
    /// An ECDSA P-256 signature over the SHA-256 of `statement`, in DER form.
    func sign(_ statement: Data) async throws -> Data
    /// Asks the owner to confirm sending the kept changes. It always asks, whatever he unlocked a moment ago.
    func authorizeSend(reason: String) async throws
}

public extension DecisionSigner {
    /// How the review service and GitHub name this key: the first 16 hex characters of the SHA-256 of its DER bytes.
    var keyID: String { KeyID.of(der: publicKeyDER) }

    /// A signer with nobody to ask (a key in memory) has nothing to confirm.
    func authorizeSend(reason _: String) async throws {}
}

public enum KeyID {
    public static let length = 16

    public static func of(der: Data) -> String {
        String(SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined().prefix(length))
    }
}

/// A key held in memory: for tests and previews only. It asks for nothing and is gone when the app quits.
public struct MemorySigner: DecisionSigner {
    private let key: P256.Signing.PrivateKey

    public init(key: P256.Signing.PrivateKey = P256.Signing.PrivateKey()) {
        self.key = key
    }

    public var publicKeyPEM: String { key.publicKey.pemRepresentation }
    public var publicKeyDER: Data { key.publicKey.derRepresentation }

    public func sign(_ statement: Data) async throws -> Data {
        try key.signature(for: statement).derRepresentation
    }
}

/// The exact bytes a device signs for one decision: a compact JSON object with sorted keys and unescaped slashes,
/// in the format the review service's verifier reads. It verifies these bytes first and only then reads them, so the
/// only rule is that they are that object.
///
/// Fields: `v` (1), `decision` (keep, drop or reword), `patch` (the change's hash), `item`, `lane`, `device` (the
/// signing key's id), `at` (UTC, ISO 8601) and, when there is one, `note`. All but `v` are text and none but `note`
/// may be empty.
public struct StatementBuilder: Sendable {
    public static let version = 1

    public enum Failure: Error, Equatable { case missing(String), tooLong }

    /// The review service takes 64 KB a decision, base64 and signature included; a statement over this would be refused.
    public static let maxStatementBytes = 40000

    public let keyID: String
    public let now: @Sendable () -> Date

    public init(keyID: String, now: @escaping @Sendable () -> Date = { Date() }) {
        self.keyID = keyID
        self.now = now
    }

    public func statement(_ decision: HarnessDecision, for change: HarnessChange) throws -> Data {
        // A statement with an empty field would be refused by the verifier; refuse it here, before anyone is asked to unlock.
        for (name, value) in [("patch", change.changeHash), ("item", change.item), ("device", keyID)] where value.isEmpty {
            throw Failure.missing(name)
        }
        var fields: [String: Any] = [
            "v": Self.version,
            "decision": decision.word,
            "patch": change.changeHash,
            "item": change.item,
            "lane": change.lane.rawValue,
            "device": keyID,
            "at": ISO8601DateFormatter().string(from: now()),
        ]
        if let note = decision.note { fields["note"] = note }
        let raw = try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys, .withoutEscapingSlashes])
        if raw.count > Self.maxStatementBytes { throw Failure.tooLong }
        return raw
    }
}
