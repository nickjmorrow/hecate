import Foundation

/// One card as the review service sends it, passed through by Hecate's hub unchanged.
public struct HarnessCard: Decodable, Sendable {
    public struct Origin: Decodable, Sendable {
        public let source: String
        public let quote: String
        public let untrusted: Bool
    }

    public let id: String
    public let item: String
    public let kind: String
    public let lane: String
    public let path: String
    public let title: String
    public let before: String?
    public let after: String?
    public let patch: String
    public let changeHash: String
    public let origin: Origin
    public let group: String?
    public let reviewable: Bool

    enum CodingKeys: String, CodingKey {
        case id, item, kind, lane, path, title, before, after, patch, origin, group, reviewable
        case changeHash = "change_hash"
    }

    /// The change as the screens show it. `jobSources` are the origin sources (by prefix) that are scheduled jobs
    /// rather than a chat with the owner; they come from the owner's own setup at run time, never from this repo.
    public func change(jobSources: [String] = []) -> HarnessChange {
        let section: HarnessChange.Section = switch kind {
        case "rule": .rules
        case "memory": .memory
        case "skill": .skills
        case "manual": .manuals
        default: lane == "full" ? .guards : .code
        }
        let tone: HarnessChange.Tone = if section == .guards { .guarded }
        else if before == nil { .added }
        else if after == nil { .removed }
        else { .changed }
        let from: HarnessChange.Origin = if !origin.quote.isEmpty { .you(quote: origin.quote) }
        else if jobSources.contains(where: { origin.source.hasPrefix($0) }) { .job(reason: "") }
        else { .chat(note: origin.source == "unknown" ? "" : "From: \(origin.source)") }
        let verb = before == nil ? "added" : after == nil ? "removed" : "changed"
        return HarnessChange(id: id, section: section, kind: "\(section.noun) \(verb)", tone: tone,
                             location: title == path ? path : "\(title) · \(path)", title: title, before: before, after: after,
                             summary: reviewable ? nil : "This file isn't text, so it can't be shown or kept here.",
                             origin: from, readOutsideText: origin.untrusted, group: group,
                             lane: HarnessChange.Lane(rawValue: lane) ?? .full, item: item, changeHash: changeHash)
    }
}

public struct HarnessChanges: Decodable, Sendable {
    public let base: String
    public let cards: [HarnessCard]
    /// Card id to "keep", "drop" or "reword".
    public let decided: [String: String]
}

/// A scheduled job that needs a look (the `jobs` list in the review service's status).
public struct HarnessJob: Decodable, Sendable, Identifiable, Equatable {
    /// `failed`, `late`, `missing` or `unreadable`.
    public let job: String
    public let reason: String
    /// ISO 8601 with zone; nil when it never ran.
    public let ranAt: String?
    public let note: String

    public var id: String { job }

    public init(job: String, reason: String, ranAt: String?, note: String) {
        self.job = job
        self.reason = reason
        self.ranAt = ranAt
        self.note = note
    }

    enum CodingKeys: String, CodingKey {
        case job, reason, note
        case ranAt = "ran_at"
    }

    /// "job-kiln-nightly" reads "kiln nightly".
    public var displayName: String {
        let bare = job.hasPrefix("job-") ? String(job.dropFirst(4)) : job
        return bare.replacingOccurrences(of: "-", with: " ")
    }

    /// What's wrong, in plain words.
    public var problem: String {
        switch reason {
        case "failed": "failed its last run"
        case "late": "is late"
        case "missing": "has never run"
        case "unreadable": "can't be read"
        default: "needs a look"
        }
    }

    public var ranDate: Date? {
        guard let ranAt else { return nil }
        let plain = ISO8601DateFormatter()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return plain.date(from: ranAt) ?? fractional.date(from: ranAt)
    }
}

public struct HarnessStatus: Decodable, Sendable {
    public let keptWaiting: Int
    /// When the next batch goes out; nil when no time is set.
    public let nextBatch: String?
    public let sending: Bool
    /// Scheduled jobs that need a look; empty when all is well or the service is older than this field.
    public let jobs: [HarnessJob]
    /// The origin sources (by prefix) that are scheduled jobs: from the owner's config.json on the hub, for `HarnessCard.change(jobSources:)`.
    public let jobSources: [String]

    enum CodingKeys: String, CodingKey {
        case keptWaiting = "kept_waiting"
        case nextBatch = "next_batch"
        case sending, jobs
        case jobSources = "hecateJobSources"
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        keptWaiting = try values.decode(Int.self, forKey: .keptWaiting)
        let batch = try values.decodeIfPresent(String.self, forKey: .nextBatch)
        nextBatch = batch?.isEmpty == true ? nil : batch // the service says "" when no time is set
        sending = try values.decode(Bool.self, forKey: .sending)
        jobs = try values.decodeIfPresent([HarnessJob].self, forKey: .jobs) ?? []
        jobSources = try values.decodeIfPresent([String].self, forKey: .jobSources) ?? []
    }
}

/// Reads the owner's agent-setup review through Hecate's hub (`/v1/harness/...`, app token). The hub only relays:
/// it never signs a decision, and it keeps no card text.
public struct HarnessClient: Sendable {
    /// Answers the hub passes through: 200 taken, 409 the change moved on, 403 not his, 404 the feature is off.
    public struct BadAnswer: Error, Equatable { public let status: Int }

    private let hub: HubClient

    public init(hub: HubClient) {
        self.hub = hub
    }

    public func changes() async throws -> HarnessChanges { try await get("/v1/harness/changes") }
    public func log() async throws -> [HarnessCard] {
        struct Log: Decodable { let cards: [HarnessCard] }
        return try await get("/v1/harness/log", as: Log.self).cards
    }

    public func status() async throws -> HarnessStatus { try await get("/v1/harness/status") }

    /// Hands the hub one signed decision to relay. Returns the HTTP status: 200 taken, 409 the change moved on, 403 the
    /// service won't take the signature, 400 the decision is malformed or too long. A 403 that is only a guard saying
    /// "forbidden" (the hub's own role check, or the service's host check) comes back as 502, so it is retried and never settles.
    public func send(statement: Data, signature: Data) async throws -> Int {
        let body = ["statement": statement.base64EncodedString(), "signature": signature.base64EncodedString()]
        let (status, data) = try await post("/v1/harness/decisions", body: body)
        return Self.settledStatus(status, body: data)
    }

    static func settledStatus(_ status: Int, body: Data) -> Int {
        guard status == 403 else { return status }
        let said = (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["error"] as? String
        return said == "forbidden" ? 502 : status
    }

    /// Asks the review service to send the kept changes now. 202 started, 409 one is already going.
    public func sendKept() async throws -> Int { try await post("/v1/harness/send", body: [:]).0 }

    private func get<T: Decodable>(_ path: String, as _: T.Type = T.self) async throws -> T {
        let (data, answer) = try await hub.session.data(for: hub.request("GET", path))
        let status = (answer as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw BadAnswer(status: status) }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func post(_ path: String, body: [String: Any]) async throws -> (Int, Data) {
        let (data, answer) = try await hub.session.data(for: hub.request("POST", path, body: body))
        return ((answer as? HTTPURLResponse)?.statusCode ?? 0, data)
    }
}
