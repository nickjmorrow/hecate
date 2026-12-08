// Files attached to a message: read from a picker's URLs with the hub's limits, and shown with the hub's message.
import Foundation
import Testing
@testable import HecateUI

struct OutgoingFileTests {
    private func folder() throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hecate-attach-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @Test func pickedFilesAreReadAndTheOnesTheHubWouldRefuseAreNamed() throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let notes = dir.appendingPathComponent("notes.md")
        try Data("# Kiln\n".utf8).write(to: notes)
        let empty = dir.appendingPathComponent("empty.txt")
        try Data().write(to: empty)
        let big = dir.appendingPathComponent("big.log")
        try Data(count: HubClient.OutgoingFile.maxBytes + 1).write(to: big)
        let (files, problems) = HubClient.OutgoingFile.load(urls: [notes, empty, big, dir.appendingPathComponent("gone.txt")])
        #expect(files.map(\.name) == ["notes.md"])
        #expect(files[0].data == Data("# Kiln\n".utf8))
        #expect(problems == ["empty.txt couldn't be read", "big.log is over 5 MB", "gone.txt couldn't be read"])
    }

    @Test func atMostSixFilesCountingTheOnesAlreadyAttached() throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let urls = try (0..<4).map { i -> URL in
            let u = dir.appendingPathComponent("f\(i).txt")
            try Data("x".utf8).write(to: u)
            return u
        }
        let (files, problems) = HubClient.OutgoingFile.load(urls: urls, alreadyAttached: 3)
        #expect(files.count == 3)
        #expect(problems == ["At most 6 files"])
    }

    @Test func theFilesOfOneMessageStayUnder15MBInAll() throws {
        let dir = try folder()
        defer { try? FileManager.default.removeItem(at: dir) }
        let urls = try (0..<4).map { i -> URL in
            let u = dir.appendingPathComponent("part\(i).log")
            try Data(count: 4 * 1024 * 1024).write(to: u)
            return u
        }
        let (files, problems) = HubClient.OutgoingFile.load(urls: urls)
        #expect(files.count == 3)
        #expect(problems == ["part3.log would take the files over 15 MB in all"])
        let (more, none) = HubClient.OutgoingFile.load(urls: [urls[0]], alreadyBytes: 12 * 1024 * 1024)
        #expect(more.isEmpty && none.count == 1)
    }

    @Test func aMessageToTheOrchestratorShowsItsFiles() throws {
        let json = #"{"id":"m1","at":"2026-12-07T12:00:00.000Z","from":"owner","text":"Use these","attachments":[{"id":"a1","name":"spec.md","type":"text/markdown","size":7}]}"#
        let m = try HubJSON.decoder.decode(ChatMessage.self, from: Data(json.utf8))
        #expect(m.attachments?.map(\.name) == ["spec.md"])
        let plain = try HubJSON.decoder.decode(ChatMessage.self, from: Data(#"{"id":"m2","at":"2026-12-07T12:00:00.000Z","from":"owner","text":"hi"}"#.utf8))
        #expect(plain.attachments == nil)
    }
}
