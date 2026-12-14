import SharedUI
import SwiftUI

/// One file that landed on his setting "land files that run on their own", with why it is on that list.
struct LandingFile: Decodable, Equatable, Sendable {
    let file: String
    let why: String
}

/// A landing as the hub keeps it (`GET /v1/landings/:id`): the full list of files that landed without his OK.
struct LandingRecord: Decodable, Equatable, Sendable {
    let id: String
    let title: String
    let files: [String]
    let undoneBy: String?
    let undoChatId: String?
    let autoLanded: [LandingFile]
    let note: String?
}

/// What the landing detail says, apart from how it is drawn (so a test can read it).
struct LandingDetailModel: Equatable {
    let record: LandingRecord

    var heading: String { "Landed: \(Self.plain(record.title))" }

    /// The files that landed without his OK: each named (made safe to read) with why it is on the list.
    var lines: [(file: String, why: String)] {
        record.autoLanded.map { (Self.plain($0.file), Self.plain($0.why)) }
    }

    var summary: String {
        let n = record.autoLanded.count
        if n == 0 { return "Landed with your OK, or with nothing that runs on its own. Nothing landed on your setting." }
        return "\(n) file\(n == 1 ? "" : "s") landed without waiting for your OK, as your setting says."
    }

    /// Said plainly when only the verifier read the work (the hub's note carries it).
    var noCheckLine: String? {
        if record.note?.contains("No check ran on this work") == true { return "No check ran on this work; only the independent verifier read it." }
        if record.note?.contains("The check doesn't test what the ship recipe does with these files.") == true { return "The check doesn't test what the ship recipe does with these files. Only the independent verifier read them." }
        return nil
    }

    /// One Undo per landing: not when it has been undone, or an undo is already under way.
    var canUndo: Bool { record.undoneBy == nil && record.undoChatId == nil }

    var undoWords: String {
        if record.undoneBy != nil { return "Undone" }
        if record.undoChatId != nil { return "Undo is under way" }
        return "Undo this landing"
    }

    /// A name as shown: control, format and line-break characters written out, so a name can't hide what it says.
    static func plain(_ s: String) -> String {
        var out = ""
        // Also the blanks that look like nothing (Hangul fillers, the blank Braille cell, every space but " "), and a literal
        // backslash is doubled, so a name can't imitate an escape.
        let blanks: Set<UInt32> = [0x115F, 0x1160, 0x3164, 0xFFA0, 0x2800]
        for scalar in s.unicodeScalars {
            if scalar == "\\" { out += "\\\\"; continue }
            let hidden: Bool
            switch scalar.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: hidden = true
            case .spaceSeparator: hidden = scalar != " "
            default: hidden = scalar.properties.isDefaultIgnorableCodePoint || blanks.contains(scalar.value)
            }
            if hidden { out += "\\u{" + String(scalar.value, radix: 16) + "}" } else { out.unicodeScalars.append(scalar) }
        }
        return out
    }
}

/// A landed row that was tapped.
struct LandingRef: Identifiable, Equatable {
    let id: String
}

extension HubClient {
    func landing(_ id: String) async throws -> LandingRecord {
        try await send(request("GET", "/v1/landings/\(id)"), as: LandingRecord.self)
    }

    func undoLanding(_ id: String) async throws {
        struct Out: Decodable { let taskId: String? }
        _ = try await send(request("POST", "/v1/landings/\(id)/undo", body: [:]), as: Out.self)
    }
}

/// "See every file, and Undo" under a Landed row in the conversation, on the Mac and the iPhone: it sets the landing the
/// conversation shows. The sheet itself belongs to the conversation (a row in a lazy list can scroll away and take a
/// sheet of its own with it).
struct LandingLink: View {
    let landingId: String
    @Binding var selected: LandingRef?

    var body: some View {
        Button("See every file, and Undo") { selected = LandingRef(id: landingId) }
            .buttonStyle(.plain)
            .textRole(.caption, weight: .medium)
            .foregroundStyle(ThemeColor.accent)
            .accessibilityIdentifier("landing-link")
    }
}

/// The landing's detail, opened by tapping a Landed row on the Mac or the iPhone: every file that landed on his
/// setting and why, and Undo, which is the one action that takes the whole landing back.
struct LandingDetailSheetA: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(HubStore.self) private var store
    let landingId: String
    @State private var model: LandingDetailModel?
    @State private var failed: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(model?.heading ?? "Landing").textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text).lineLimit(2)
                Spacer(minLength: Space.s)
                Button("Close") { dismiss() }.buttonStyle(.plain).textRole(.callout).foregroundStyle(ThemeColor.dim)
            }
            .padding(Space.l)
            ScrollView {
                VStack(alignment: .leading, spacing: Space.m) {
                    if let model {
                        Text(model.summary).textRole(.fine).foregroundStyle(ThemeColor.dim)
                        if let line = model.noCheckLine { Text(line).textRole(.fine, weight: .medium).foregroundStyle(ThemeColor.warning) }
                        ForEach(Array(model.lines.enumerated()), id: \.offset) { _, l in
                            VStack(alignment: .leading, spacing: Space.xxs) {
                                Text(l.file).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                                Text(l.why).textRole(.fine).foregroundStyle(ThemeColor.dim)
                            }
                            .accessibilityElement(children: .combine)
                        }
                        Button(model.undoWords) {
                            Task {
                                if await store.send("undoLanding", { try await $0.undoLanding(landingId) }) { dismiss() }
                            }
                        }
                        .disabled(!model.canUndo)
                        .padding(.top, Space.s)
                    } else if let failed {
                        Text(failed).textRole(.fine).foregroundStyle(ThemeColor.danger)
                    } else {
                        Text("Reading the landing from Hecate…").textRole(.fine).foregroundStyle(ThemeColor.dim)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Space.l).padding(.bottom, Space.l)
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 320)
        #endif
        .background(RL.window)
        #if os(macOS)
        .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        #endif
        .task {
            guard let client = store.client else { return }
            do { model = LandingDetailModel(record: try await client.landing(landingId)) } catch { failed = error.localizedDescription }
        }
    }
}
