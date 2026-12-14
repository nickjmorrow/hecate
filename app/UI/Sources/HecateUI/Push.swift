import Foundation

/// Phone push, parked: off unless he turns "Phone notifications" on, and it only works once the hub has an APNs key
/// and the app is built with the push entitlement (README, "Phone push"). Local notifications with answer buttons
/// (Notifier.swift) work without any of this.
public enum PushEnvironment {
    public static let defaultsKey = "hecate.phonePush"
    public static let needsSetup = "Push needs setup on the Mac: see README"

    /// "sandbox" for a build signed with a development profile, "production" otherwise (App Store or TestFlight builds
    /// have no embedded profile or name production), read from the profile's `aps-environment`.
    public static func environment(profile: String?) -> String {
        guard let profile, let key = profile.range(of: "<key>aps-environment</key>") else { return "production" }
        let after = profile[key.upperBound...]
        guard let open = after.range(of: "<string>"), let close = after.range(of: "</string>"), open.upperBound <= close.lowerBound else { return "production" }
        return after[open.upperBound..<close.lowerBound] == "development" ? "sandbox" : "production"
    }

    /// The APNs token as the hex string the hub wants.
    public static func hex(_ token: Data) -> String { token.map { String(format: "%02x", $0) }.joined() }
}

#if os(iOS)
    import SharedUI
    import SwiftUI
    import UIKit
    import UserNotifications

    extension HubClient {
        fileprivate struct Ok: Decodable { let ok: Bool }

        func registerPush(token: String, env: String) async throws {
            _ = try await send(request("POST", "/v1/devices/push", body: ["token": token, "platform": "ios", "env": env]), as: Ok.self)
        }

        func removePush() async throws {
            _ = try await send(request("DELETE", "/v1/devices/push"), as: Ok.self)
        }
    }

    /// The switch's state and the registration with Apple and the hub.
    @MainActor @Observable
    public final class Push {
        public static let shared = Push()

        public private(set) var enabled = UserDefaults.standard.bool(forKey: PushEnvironment.defaultsKey)
        /// Why it isn't working, in words, when it isn't.
        public private(set) var note: String?

        private func store(_ on: Bool) {
            enabled = on
            UserDefaults.standard.set(on, forKey: PushEnvironment.defaultsKey)
        }

        /// On: ask to notify, then register with Apple; the token comes back to `registered`. Off: forget it at the hub.
        public func set(_ on: Bool) async {
            note = nil
            guard on else {
                store(false)
                UIApplication.shared.unregisterForRemoteNotifications()
                if let (url, token) = Credentials.load() { try? await HubClient(baseURL: url, token: token).removePush() }
                return
            }
            let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])) ?? false
            guard granted else {
                note = "Notifications are off for Hecate: turn them on in Settings."
                store(false)
                return
            }
            store(true)
            UIApplication.shared.registerForRemoteNotifications()
        }

        /// At launch, with the switch on: Apple may have given a new token.
        func registerIfOn() {
            if enabled { UIApplication.shared.registerForRemoteNotifications() }
        }

        func registered(_ token: Data) async {
            guard enabled, let (url, hubToken) = Credentials.load() else { return }
            let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
                .flatMap { try? Data(contentsOf: $0) }.map { String(decoding: $0, as: UTF8.self) }
            do {
                try await HubClient(baseURL: url, token: hubToken).registerPush(token: PushEnvironment.hex(token), env: PushEnvironment.environment(profile: profile))
            } catch {
                note = "The hub didn't take the phone's token: \(error.localizedDescription)"
            }
        }

        /// Registration fails when the build has no push entitlement.
        func failed() {
            note = PushEnvironment.needsSetup
            store(false)
        }
    }

    /// Hooks the system's registration callbacks to `Push`; the iPhone app adopts it with @UIApplicationDelegateAdaptor.
    public final class PushAppDelegate: NSObject, UIApplicationDelegate {
        public func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
            Notifier.setUp()
            Task { @MainActor in Push.shared.registerIfOn() }
            return true
        }

        public func application(_: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
            Task { @MainActor in await Push.shared.registered(deviceToken) }
        }

        public func application(_: UIApplication, didFailToRegisterForRemoteNotificationsWithError _: Error) {
            Task { @MainActor in Push.shared.failed() }
        }
    }

    /// The "Phone notifications" row for the iPhone's settings: off until he turns it on.
    public struct PhoneNotificationsRow: View {
        private var push = Push.shared

        public init() {}

        public var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                Toggle(isOn: Binding(get: { push.enabled }, set: { on in Task { await push.set(on) } })) {
                    Text("Phone notifications").textRole(.secondary, weight: .medium)
                }
                .tint(ThemeColor.accent)
                Text(push.note ?? "Questions and approvals reach this phone even when Hecate is closed. Needs an Apple push key on the Mac.")
                    .textRole(.footnote).foregroundStyle(ThemeColor.dim)
            }
        }
    }
#endif
