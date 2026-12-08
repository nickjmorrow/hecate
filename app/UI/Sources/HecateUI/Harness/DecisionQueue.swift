import Foundation

/// Signed decisions that haven't reached the hub yet. They are kept on disk in the order he made them, so a decision
/// made with no connection (or just before the app quit) still arrives, and arrives in order.
public actor DecisionQueue {
    public struct Entry: Codable, Equatable, Sendable {
        public let statement: Data
        public let signature: Data

        public init(statement: Data, signature: Data) {
            self.statement = statement
            self.signature = signature
        }
    }

    /// Sends one decision and returns the hub's HTTP status.
    public typealias Send = @Sendable (Entry) async throws -> Int

    /// An entry the service refused (400 malformed, 403 signature): see `refused`.
    public struct Refusal: Equatable, Sendable {
        public let entry: Entry
        public let status: Int
    }

    /// Answers after which an entry is finished: taken (200), the change moved on (409), a signature the service won't
    /// take (403) or a body it can't take (400). A 403 that is the hub's or the service's own guard must never reach
    /// here as 403: `HarnessClient.send` turns it into 502, which retries.
    static let settled: Set<Int> = [200, 409, 403, 400]

    private let file: URL
    private var entries: [Entry]
    private var flushing = false
    /// Entries the service answered with 400 (malformed) or 403 (a signature it won't take): taken off the queue so they
    /// can't block the rest, and kept here so the screen can say so. Never dropped silently.
    public private(set) var refused: [Refusal] = []

    public init(file: URL) {
        self.file = file
        entries = (try? JSONDecoder().decode([Entry].self, from: Data(contentsOf: file))) ?? []
    }

    public var waiting: [Entry] { entries }

    public func add(_ entry: Entry) throws {
        entries.append(entry)
        try save()
    }

    /// Sends from the front until the queue is empty or the hub can't be reached. Returns the statuses it got, in
    /// order; anything not settled (a network error, a 5xx) stops the run and keeps that entry at the front.
    @discardableResult
    public func flush(_ send: Send) async -> [Int] {
        // Another flush is already sending from the front: a second one would send the same entry and remove the next.
        guard !flushing else { return [] }
        flushing = true
        defer { flushing = false }
        var answers: [Int] = []
        while let next = entries.first {
            guard let status = try? await send(next) else { break }
            answers.append(status)
            guard Self.settled.contains(status) else { break }
            if status == 400 || status == 403 { refused.append(Refusal(entry: next, status: status)) }
            entries.removeAll { $0 == next }
            try? save()
        }
        return answers
    }

    private func save() throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(entries).write(to: file, options: [.atomic])
    }
}
