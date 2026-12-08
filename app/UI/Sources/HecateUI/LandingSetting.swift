import Foundation

/// The words of the setting for files that run on their own (CI workflows, git hooks, package scripts and the like).
/// Chosen on 8 Dec 2026: they land like any other file, so the independent verifier is the only gate for them (and the
/// project's check, where it has one). Nothing waits by kind today; if a kind is ever put back, the hub lists it
/// (`alwaysWaits`, one list there) and the words follow it, so they never drift from what it holds.
public enum RiskyLandingText {
    public static let title = "Land files that run on their own"
    public static let on = "CI workflows, git hooks, package scripts and the like land like any other file once the independent verifier (and the project\u{2019}s check, if it has one) passes. The landing names each one and why, and Undo takes it back in one action."
    public static let off = "Off: a chat that changes such a file waits for your OK, and shows you the file first."
    public static let loading = "Reading the setting from Hecate…"
    public static let help = "On, the independent verifier is the only gate for these files; if the project has no check, nothing else looks at them."
    public static let label = "Land files that run on their own without waiting for my OK"
    public static let swiftMarkers = "a Swift project file added, removed or renamed"

    /// "Always waits for your OK, whatever this says: a; b; c; and d." from the hub's list; empty until the hub has answered.
    public static func alwaysWaits(_ list: [String]) -> String {
        list.isEmpty ? "" : "Always waits for your OK, whatever this says: \(list.joined(separator: "; ")); and \(swiftMarkers)."
    }
}

struct RiskyLandingSetting: Decodable {
    let riskyLanding: String
    let alwaysWaits: [String]
}

extension HubClient {
    func riskyLandingSetting() async throws -> RiskyLandingSetting {
        try await send(request("GET", "/v1/landing/settings"), as: RiskyLandingSetting.self)
    }

    func setRiskyLanding(auto: Bool) async throws {
        _ = try await send(request("PUT", "/v1/landing/settings", body: ["riskyLanding": auto ? "auto" : "wait"]), as: RiskyLandingSetting.self)
    }
}

public extension HubStore {
    /// The switch, read when Settings (or the iPhone's More tab) opens. Until the hub has answered it is unknown (nil), never "on".
    func loadRiskyLanding() async {
        guard let client, let s = try? await client.riskyLandingSetting() else { return }
        let on = s.riskyLanding == "auto"
        if riskyLandAuto != on { riskyLandAuto = on }
        if riskyAlwaysWaits != s.alwaysWaits { riskyAlwaysWaits = s.alwaysWaits }
    }

    func setRiskyLanding(auto: Bool) async {
        guard let was = riskyLandAuto else { return }
        riskyLandAuto = auto
        if await send("riskyLanding", { try await $0.setRiskyLanding(auto: auto) }) == false { riskyLandAuto = was }
    }
}
