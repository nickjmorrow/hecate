#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI
    import UniformTypeIdentifiers

    /// A file he has picked for the next message, held until Send. The hub (src/hub/attachments.ts) takes at most
    /// 6 files of 5 MB (15 MB in all): images, PDFs and plain text, told apart by their bytes.
    struct PendingFile: Identifiable, Equatable {
        let id = UUID()
        var name: String
        var type: String
        var data: Data

        static let maxFiles = 6
        static let maxBytes = 5 * 1024 * 1024
        static let maxTotal = 15 * 1024 * 1024

        /// What the open panel offers: the kinds the hub accepts.
        static let kinds: [UTType] = [.png, .jpeg, .gif, .webP, .pdf, .plainText, .json, .commaSeparatedText, UTType(filenameExtension: "md") ?? .plainText]

        /// "184 KB", as the design writes it.
        var size: String { ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file) }
        var isImage: Bool { type.hasPrefix("image/") }

        /// The files at these places, added to `current` while they fit; the reason for each one left out.
        static func read(_ urls: [URL], into current: [PendingFile]) -> (files: [PendingFile], problems: [String]) {
            var files = current
            var problems: [String] = []
            for url in urls {
                let name = url.lastPathComponent
                guard files.count < maxFiles else { problems.append("At most \(maxFiles) files go with a message."); break }
                guard let data = try? Data(contentsOf: url), !data.isEmpty else { problems.append("\(name) could not be read."); continue }
                guard data.count <= maxBytes else { problems.append("\(name) is larger than 5 MB."); continue }
                guard files.reduce(0, { $0 + $1.data.count }) + data.count <= maxTotal else { problems.append("Files come to more than 15 MB in all."); break }
                let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "text/plain"
                guard kinds.contains(where: { $0.preferredMIMEType == type }) else {
                    problems.append("\(name) is not a PNG, JPEG, GIF, WebP, PDF or text file.")
                    continue
                }
                files.append(PendingFile(name: name, type: type, data: data))
            }
            return (files, problems)
        }
    }

    /// What the message box does about files.
    enum ComposerAttach {
        /// No button (a box whose messages cannot carry files).
        case hidden
        /// The button, with the files held for the next message.
        case files(Binding<[PendingFile]>)
        /// The button, dimmed, with why it can't be used here.
        case unavailable(String)
    }

    /// The "+" at the left of the message box, as Claude Code's own, small and quiet (conversation-1.html `.btn-attach`:
    /// 28 pt, dim, a fill on hover): he rarely attaches files.
    struct AttachButtonA: View {
        let attach: ComposerAttach
        let pick: () -> Void
        @State private var hovering = false

        private var note: String? { if case let .unavailable(why) = attach { why } else { nil } }

        var body: some View {
            Button(action: pick) {
                Image(systemName: "plus").font(LookA.icon(13, .medium))
                    .foregroundStyle(hovering && note == nil ? LookA.ink : LookA.secondary)
                    .frame(width: ComposerMetrics.small, height: ComposerMetrics.small)
                    .background(hovering && note == nil ? AnyShapeStyle(LookA.pressed) : LookA.none, in: RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous))
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(note != nil)
            .opacity(note == nil ? 1 : 0.5)
            .onHover { hovering = $0 }
            .help(note ?? "Attach a file")
            .accessibilityLabel("Attach file")
            .accessibilityHint(note ?? "Adds a picture, PDF or text file to this message")
        }
    }

    /// The files held for the message: a chip each (a thumbnail for a picture), with a remove button.
    struct AttachmentStripA: View {
        @Binding var files: [PendingFile]

        var body: some View {
            FlowLayout(spacing: Space.s, itemSpacing: Space.s) {
                ForEach(files) { f in
                    if f.isImage, let image = NSImage(data: f.data) {
                        // A picture keeps its thumbnail, in the chip's colours.
                        HStack(spacing: Space.s) {
                            Image(nsImage: image).resizable().scaledToFill().frame(width: 44, height: 32)
                                .clipShape(RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                            Text(f.name).textRole(.callout).foregroundStyle(LookA.ink).lineLimit(1).truncationMode(.middle)
                            Button { files.removeAll { $0.id == f.id } } label: {
                                Image(systemName: "xmark").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
                                    .frame(width: Space.l, height: Space.l).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove \(f.name)")
                        }
                        .padding(.leading, Space.xs).padding(.trailing, Space.s).padding(.vertical, Space.xs)
                        .background(ThemeColor.field, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(ThemeColor.line))
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("\(f.name), \(f.size)")
                    } else {
                        FileChipA(name: f.name) { files.removeAll { $0.id == f.id } }
                            .help(f.size)
                    }
                }
            }
        }
    }

    /// The system's open panel for the kinds the hub takes.
    @MainActor enum AttachPanel {
        static func choose() -> [URL] {
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = true
            panel.canChooseDirectories = false
            panel.allowedContentTypes = PendingFile.kinds
            panel.message = "Pick up to \(PendingFile.maxFiles) files to send with the message"
            return panel.runModal() == .OK ? panel.urls : []
        }
    }
#endif
