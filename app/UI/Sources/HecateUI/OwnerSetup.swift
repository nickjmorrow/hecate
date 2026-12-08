import Foundation

/// What his Claude Code setup would give workers, from a dry run on the hub (GET /v1/setup/preview): paths and reasons
/// only, never contents. Shown in Settings so he can see it before turning "Workers know your setup" on.
public struct OwnerSetupPreview: Codable, Equatable, Sendable {
    public var files: [String]
    public var skipped: [Skipped]
    public var skills: [String]
    public var rules: Int
    public var claudeMd: Bool

    public struct Skipped: Codable, Equatable, Sendable {
        public var path: String
        public var reason: String
    }
}

/// The words of the switch's card. The filter is said to be a heuristic, in plain words, next to the switch.
public enum OwnerSetupText {
    public static let title = "Workers know your setup"
    public static let what = "Off by default. When on, each worker and reviewer session gets a copy of your CLAUDE.md, rules and skills, and every worker can read the copies."
    public static let filter = "A filter leaves out files that look like they hold a password or key. It is a heuristic: it can miss a secret and can leave out harmless files. Read the list below before you turn this on."

    /// The Mac's warning for the iPhone's switch: the list it refers to is on the Mac.
    public static let phoneWarning = "A filter leaves out files that look like they hold a password or key. It is a heuristic: it can miss a secret and can leave out harmless files. Check the list of what is copied in Settings on your Mac before you turn this on."

    /// "12 files would be copied" / "12 files are copied": the list's heading.
    public static func copiedHeading(_ preview: OwnerSetupPreview, on: Bool) -> String {
        let n = preview.files.count
        return "\(n) \(n == 1 ? "file" : "files") \(on ? "are copied" : "would be copied")"
    }

    public static func leftOutHeading(_ preview: OwnerSetupPreview) -> String {
        "\(preview.skipped.count) left out"
    }
}

struct OwnerSetupSwitch: Decodable {
    let ownerSetup: Bool
}

extension HubClient {
    func ownerSetupSwitch() async throws -> OwnerSetupSwitch { try await send(request("GET", "/v1/setup"), as: OwnerSetupSwitch.self) }

    func ownerSetupPreview() async throws -> OwnerSetupPreview { try await send(request("GET", "/v1/setup/preview"), as: OwnerSetupPreview.self) }

    func setOwnerSetup(_ on: Bool) async throws {
        _ = try await send(request("PUT", "/v1/setup", body: ["ownerSetup": on]), as: OwnerSetupSwitch.self)
    }
}

public extension HubStore {
    /// The switch and the dry-run list, read when Settings opens.
    func loadOwnerSetup() async {
        guard let client else { return }
        if let s = try? await client.ownerSetupSwitch(), s.ownerSetup != ownerSetupOn { ownerSetupOn = s.ownerSetup }
        if let p = try? await client.ownerSetupPreview(), p != ownerSetupPreview { ownerSetupPreview = p }
    }

    func setOwnerSetup(_ on: Bool) async {
        let was = ownerSetupOn
        ownerSetupOn = on
        if await send("ownerSetup", { try await $0.setOwnerSetup(on) }) == false { ownerSetupOn = was }
    }
}
