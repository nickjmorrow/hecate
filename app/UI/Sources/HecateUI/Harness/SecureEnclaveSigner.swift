import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Hands out one unlock for a while: the same context until `window` seconds have passed, then a new one (which asks
/// again). Kept apart from the Secure Enclave so the timing can be tested with a clock.
final class UnlockWindow<Context>: @unchecked Sendable {
    private let window: TimeInterval
    private let now: @Sendable () -> Date
    private let make: @Sendable () -> Context
    private let lock = NSLock()
    private var current: (context: Context, unlockedAt: Date?)?

    init(window: TimeInterval, now: @escaping @Sendable () -> Date = { Date() }, make: @escaping @Sendable () -> Context) {
        self.window = window
        self.now = now
        self.make = make
    }

    func context() -> Context {
        lock.lock()
        defer { lock.unlock() }
        // A context that hasn't been used to unlock anything yet has no clock running.
        if let current, current.unlockedAt.map({ now().timeIntervalSince($0) < window }) ?? true { return current.context }
        let fresh = make()
        current = (fresh, nil)
        return fresh
    }

    /// The prompt came to nothing (cancelled, failed): the context that never unlocked is dropped, so the next try gets a fresh one.
    func failed() {
        lock.lock()
        if let current, current.unlockedAt == nil { self.current = nil }
        lock.unlock()
    }

    /// Starts the window: the owner has just unlocked with the context last handed out. Later calls don't extend it.
    func unlocked() {
        lock.lock()
        if let current, current.unlockedAt == nil { self.current = (current.context, now()) }
        lock.unlock()
    }

    func reset() {
        lock.lock()
        current = nil
        lock.unlock()
    }
}

/// Signs with a P-256 key that never leaves the Secure Enclave. Each device makes its own key the first time; only the
/// opaque blob that names it is kept in the Keychain, on this device only. Using the key needs Face ID or Touch ID: one
/// unlock covers five minutes of signing (one LocalAuthentication context is reused that long), and
/// `authorizeSend` always asks afresh.
public final class SecureEnclaveSigner: DecisionSigner, @unchecked Sendable {
    public enum Failure: Error, Equatable {
        case unavailable
        case keychain(OSStatus)
        case notConfirmed
    }

    /// How long one unlock lasts. LocalAuthentication allows 5 minutes at most.
    public static let unlockSeconds: TimeInterval = 300

    public static var isAvailable: Bool { SecureEnclave.isAvailable }

    private let blob: Data
    private let publicKey: P256.Signing.PublicKey
    private let unlock: UnlockWindow<LAContext>

    /// Opens this device's key, making it on first use. `service` and `account` name its Keychain entry.
    public init(service: String = "Hecate harness decisions", account: String = "device key") throws {
        guard SecureEnclave.isAvailable else { throw Failure.unavailable }
        let blob = try Self.storedBlob(service: service, account: account) ?? Self.makeKey(service: service, account: account)
        self.blob = blob
        // Reading the public half asks for nothing.
        publicKey = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob).publicKey
        unlock = UnlockWindow(window: Self.unlockSeconds) {
            LAContext() // reused by UnlockWindow for five minutes: that, not a LocalAuthentication setting, is the window
        }
    }

    public var publicKeyPEM: String { publicKey.pemRepresentation }
    public var publicKeyDER: Data { publicKey.derRepresentation }

    public func sign(_ statement: Data) async throws -> Data {
        let context = unlock.context()
        let blob = blob
        // The prompt blocks until he answers: keep it off the caller's thread.
        let signature: Data
        do {
            signature = try await Task.detached {
                let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
                return try key.signature(for: statement).derRepresentation
            }.value
        } catch {
            unlock.failed()
            throw error
        }
        unlock.unlocked() // signed, so he unlocked: the five minutes run from now
        return signature
    }

    /// Forgets the unlock: the next signature asks again (for when the app goes to the background, say).
    public func lock() { unlock.reset() }

    public func authorizeSend(reason: String) async throws {
        let fresh = LAContext() // never reused: sending always asks
        guard try await fresh.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { throw Failure.notConfirmed }
    }

    private static func query(service: String, account: String) -> [String: Any] {
        var found: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        #if os(macOS)
        found[kSecUseDataProtectionKeychain as String] = true // the same keychain as on iPhone, not the file-based login one
        #endif
        return found
    }

    private static func storedBlob(service: String, account: String) throws -> Data? {
        var found: AnyObject?
        let status = SecItemCopyMatching(query(service: service, account: account).merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else { throw Failure.keychain(status) }
        return data
    }

    private static func makeKey(service: String, account: String) throws -> Data {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error) else {
            throw error?.takeRetainedValue() ?? Failure.unavailable
        }
        let blob = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access).dataRepresentation
        let attributes = query(service: service, account: account).merging([
            kSecValueData as String: blob,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]) { $1 }
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure.keychain(status) }
        return blob
    }
}
