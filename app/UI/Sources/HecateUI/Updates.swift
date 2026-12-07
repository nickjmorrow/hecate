import Foundation

/// A note about a new version: Hecate (the hub and runner) or the Mac app moved to it, went back from it, or can't
/// load it on its own. Written by the hub in plain words (src/hub/updates.ts).
public struct UpdateNote: Codable, Equatable, Identifiable, Sendable {
    public enum Outcome: String, Codable, Sendable {
        case updated
        case rolledBack = "rolled_back"
        case needsRestart = "needs_restart"
    }

    public var id: String
    public var part: String
    public var from: String?
    public var to: String
    public var outcome: Outcome
    public var title: String
    public var items: [String]
    public var more: Int
    public var at: Date
    public var seen: Bool

    /// Went back, or waits for him: shown in the waiting tone.
    public var isWarning: Bool { outcome != .updated }
    /// The short sha the hub writes into a rollback's line.
    public var shortTo: String { String(to.prefix(7)) }
}

struct UpdatesState: Decodable {
    let autoReload: Bool
    let notes: [UpdateNote]
}

public extension HubClient {
    internal func updates(limit: Int = 10) async throws -> UpdatesState {
        var r = request("GET", "/v1/updates")
        r.url = r.url?.appending(queryItems: [URLQueryItem(name: "limit", value: String(limit))])
        return try await send(r, as: UpdatesState.self)
    }

    func setAutoReload(_ on: Bool) async throws {
        struct Set: Decodable { let autoReload: Bool }
        _ = try await send(request("PUT", "/v1/updates/settings", body: ["autoReload": on]), as: Set.self)
    }

    func markUpdatesSeen(_ ids: [String]) async throws {
        struct Seen: Decodable { let seen: Int }
        _ = try await send(request("POST", "/v1/updates/seen", body: ["ids": ids]), as: Seen.self)
    }

    /// The Mac app's own move: to a new build, or back from one that didn't come up.
    func reportAppUpdate(from: String?, to: String, outcome: UpdateNote.Outcome, reason: String?) async throws {
        var body: [String: Any] = ["to": to, "outcome": outcome.rawValue]
        if let from { body["from"] = from }
        if let reason { body["reason"] = reason }
        _ = try await send(request("POST", "/v1/updates", body: body), as: UpdateNote.self)
    }
}

public extension HubStore {
    /// The notes he hasn't said "Got it" to, for the inbox.
    var unseenUpdates: [UpdateNote] { updates.filter { !$0.seen } }

    internal func refreshUpdates(_ client: HubClient) async {
        guard let u = try? await client.updates() else { return }
        if u.notes != updates { updates = u.notes }
        if u.autoReload != autoReload { autoReload = u.autoReload }
        #if os(macOS)
            AppUpdate.shared.autoReload = u.autoReload
            await AppUpdate.shared.sendNote(client)
        #endif
    }

    func setAutoReload(_ on: Bool) async {
        autoReload = on
        #if os(macOS)
            AppUpdate.shared.autoReload = on
        #endif
        _ = await send("autoReload") { try await $0.setAutoReload(on) }
    }

    func gotIt(_ note: UpdateNote) async {
        _ = await send("update-\(note.id)") { try await $0.markUpdatesSeen([note.id]) }
    }
}
