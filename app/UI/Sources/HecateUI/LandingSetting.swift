import Foundation

/// The words of the setting for files that run on their own (CI workflows, git hooks, package scripts and the like).
/// Chosen on 8 Dec 2026: they land like any other file, so the independent verifier is the only gate for them.
public enum RiskyLandingText {
    public static let title = "Land files that run on their own"
    public static let on = "CI workflows, git hooks, package scripts and the like land like any other file once the check and the independent verifier pass. The landing names each one and why."
    public static let off = "Off: a chat that changes such a file waits for your OK, and shows you the file first."
    public static let help = "On, the verifier is the only gate for these files. A chat whose check can't run here, or that adds or removes a Swift project file, still waits for you."
    public static let label = "Land files that run on their own without waiting for my OK"
}

private struct RiskyLandingSetting: Decodable {
    let riskyLanding: String
}

extension HubClient {
    func riskyLandingSetting() async throws -> Bool {
        try await send(request("GET", "/v1/landing/settings"), as: RiskyLandingSetting.self).riskyLanding == "auto"
    }

    func setRiskyLanding(auto: Bool) async throws {
        _ = try await send(request("PUT", "/v1/landing/settings", body: ["riskyLanding": auto ? "auto" : "wait"]), as: RiskyLandingSetting.self)
    }
}

public extension HubStore {
    /// The switch, read when Settings (or the iPhone's More tab) opens.
    func loadRiskyLanding() async {
        guard let client else { return }
        if let on = try? await client.riskyLandingSetting(), on != riskyLandAuto { riskyLandAuto = on }
    }

    func setRiskyLanding(auto: Bool) async {
        let was = riskyLandAuto
        riskyLandAuto = auto
        if await send("riskyLanding", { try await $0.setRiskyLanding(auto: auto) }) == false { riskyLandAuto = was }
    }
}
