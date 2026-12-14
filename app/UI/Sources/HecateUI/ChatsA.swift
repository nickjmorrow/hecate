import Foundation

/// One of his Claude Code chats in a project, as the hub lists it (src/hub/chats.ts).
public struct ClaudeChat: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var lastActivity: Date
    public var branch: String?
    /// Someone else has it open or is writing it: why. Nil when it can be continued here.
    public var busy: String?
    /// It changed outside Hecate since Hecate last saw it.
    public var changedOutside: Bool
    /// A turn of it is queued or running in Hecate now.
    public var hecate: Bool
    /// The way back: the command that opens it in Claude Code in a terminal.
    public var command: String
}

/// One chat's words: his and Claude's, tool calls left out.
public struct ClaudeChatDetail: Codable, Equatable, Sendable {
    public struct Line: Codable, Equatable, Sendable {
        public var role: String
        public var text: String
        public var fromHim: Bool { role == "you" }
    }

    public var id: String
    public var title: String
    public var lines: [Line]
    /// Where what was added outside Hecate since it last looked begins, in `lines`; nil when nothing was.
    public var newFrom: Int?
    public var busy: String?
    public var hecate: Bool
    public var command: String

    /// What the chat sheet says about continuing it: nil when he can type to it here.
    public var blocked: String? {
        if hecate { return nil }
        return busy
    }
}

extension HubClient {
    public func chats(project: String) async throws -> [ClaudeChat] {
        struct List: Decodable { let chats: [ClaudeChat] }
        return try await send(request("GET", "/v1/projects/\(project)/chats"), as: List.self).chats
    }

    public func chat(project: String, id: String) async throws -> ClaudeChatDetail {
        try await send(request("GET", "/v1/projects/\(project)/chats/\(id)"), as: ClaudeChatDetail.self)
    }

    /// His message to one of his chats: Hecate resumes that chat with it (or hands it to the turn already running).
    public func continueChat(project: String, id: String, text: String) async throws -> MessageResult {
        try await send(request("POST", "/v1/projects/\(project)/chats/\(id)/messages", body: ["text": text]), as: MessageResult.self)
    }
}

#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI

    /// The header's "Chats" button: his Claude Code chats in this project, newest first. Picking one opens it.
    struct ChatsButtonA: View {
        @Environment(HubStore.self) private var store
        let projectID: String
        @Binding var open: ClaudeChat?
        @State private var shown = false
        @State private var chats: [ClaudeChat] = []
        @State private var problem: String?

        var body: some View {
            Button {
                shown.toggle()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "text.bubble").font(LookA.icon(10, .bold))
                    Text("Chats")
                }
            }
            .buttonStyle(SchedButtonStyle(kind: .secondary))
            .help("Your Claude Code chats in this project: read one, continue it here, or go back to it in Claude Code")
            .popover(isPresented: $shown, arrowEdge: .bottom) { list.frame(width: 420).task { await load() } }
        }

        private var list: some View {
            ChatListA(chats: chats, problem: problem) { c in
                shown = false
                open = c
            }
        }

        private func load() async {
            guard let client = store.client else { return }
            do {
                chats = try await client.chats(project: projectID)
                problem = nil
            } catch {
                problem = "Couldn't read the chats: \(error.localizedDescription)"
            }
        }
    }

    /// The popover's list of chats (the render test draws it too).
    struct ChatListA: View {
        let chats: [ClaudeChat]
        let problem: String?
        let pick: (ClaudeChat) -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                Text("Claude Code chats").lookAText(13, .medium, line: LookA.line(13)).foregroundStyle(LookA.ink)
                    .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 8)
                if let problem {
                    Text(problem).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.failed).padding(14)
                } else if chats.isEmpty {
                    Text("No Claude Code chats in this folder yet.").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.muted).padding(14)
                } else {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(chats) { c in
                                Button { pick(c) } label: { ChatRowA(chat: c) }
                                    .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 6).padding(.bottom, 8)
                    }
                    .frame(maxHeight: 420)
                }
            }
            .background(LookA.window)
        }
    }

    /// A chat in the list: its title, when, and whether it can be continued here.
    struct ChatRowA: View {
        let chat: ClaudeChat
        @State private var hovered = false

        var body: some View {
            VStack(alignment: .leading, spacing: 3) {
                Text(chat.title).lookAText(13, line: LookA.line(13)).foregroundStyle(LookA.ink).lineLimit(1).truncationMode(.tail)
                HStack(spacing: 6) {
                    Text(AgoA.text(chat.lastActivity))
                    if let status = ChatText.status(chat) {
                        Text("·")
                        Text(status).foregroundStyle(chat.busy != nil ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(LookA.secondary))
                    }
                }
                .font(LookA.text(11)).foregroundStyle(LookA.muted)
            }
            .padding(.horizontal, 8).padding(.vertical, 7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(hovered ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous))
            .contentShape(Rectangle())
            .onHover { hovered = $0 }
            .accessibilityElement(children: .combine)
        }
    }

    /// One chat: its words, what was added outside since Hecate last looked, a box to continue it here, and the way
    /// back into Claude Code.
    struct ChatSheetA: View {
        @Environment(HubStore.self) private var store
        @Environment(\.dismiss) private var dismiss
        let projectID: String
        let chat: ClaudeChat
        @State private var detail: ClaudeChatDetail?
        @State private var problem: String?
        @State private var draft = ""
        @State private var sending = false
        @State private var copied = false

        /// `detail` is for the render test: a chat already read.
        init(projectID: String, chat: ClaudeChat, detail: ClaudeChatDetail? = nil) {
            self.projectID = projectID
            self.chat = chat
            _detail = State(initialValue: detail)
        }

        var body: some View {
            VStack(spacing: 0) {
                HeaderA(title: detail?.title ?? chat.title, subtitle: "Claude Code chat") {
                    Button("Close") { dismiss() }.font(LookA.text(13, .medium)).keyboardShortcut(.cancelAction)
                }
                transcript
                back
                composer
            }
            .frame(minWidth: 640, idealWidth: 720, minHeight: 560, idealHeight: 720)
            .background(LookA.window)
            .task { await load() }
        }

        private var transcript: some View {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 18) {
                        if let problem { Text(problem).lookAText(13, line: LookA.line(13)).foregroundStyle(LookA.failed) }
                        if let d = detail {
                            ForEach(Array(d.lines.enumerated()), id: \.offset) { i, line in
                                if i == d.newFrom { NewOutsideRuleA() }
                                if line.fromHim { UserBubbleA(text: line.text) } else { ReplyBodyA(source: .fixed(line.text)) }
                            }
                        }
                        Color.clear.frame(height: 0).id("end")
                    }
                    .frame(maxWidth: LookA.column)
                    .padding(.horizontal, 28).padding(.vertical, 22)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: detail?.lines.count) { proxy.scrollTo("end", anchor: .bottom) }
            }
        }

        /// The exact way back into Claude Code, copied with one click.
        private var back: some View {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    Text("Continue in Claude Code").lookAText(12, .medium, line: LookA.line(12)).foregroundStyle(LookA.ink)
                    Spacer()
                    Button(copied ? "Copied" : "Copy command") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(chat.command, forType: .string)
                        copied = true
                    }
                    .buttonStyle(SchedButtonStyle(kind: .secondary))
                }
                Text(chat.command).font(LookA.mono(12)).foregroundStyle(LookA.secondary).textSelection(.enabled).lineLimit(2)
                Text(ChatText.backNote).lookAText(11, line: LookA.line(11)).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 28).padding(.vertical, 12)
            .overlay(alignment: .top) { Rectangle().fill(LookA.headerRule).frame(height: 1) }
        }

        private var composer: some View {
            let blocked = detail?.blocked ?? chat.busy
            return ComposerA(draft: $draft,
                             placeholder: blocked == nil ? "Continue this chat here…" : "Can't continue here now",
                             fieldName: "Message to this chat",
                             model: nil,
                             busy: sending,
                             hints: blocked ?? "Hecate resumes this same chat · you'll see the reply in \(store.project(projectID)?.name ?? "the project")",
                             send: send,
                             warning: nil)
                .disabled(blocked != nil)
        }

        private func load() async {
            guard let client = store.client else { return }
            do {
                detail = try await client.chat(project: projectID, id: chat.id)
                problem = nil
            } catch {
                problem = "Couldn't read this chat: \(error.localizedDescription)"
            }
        }

        private func send() {
            let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, let client = store.client else { return }
            sending = true
            Task {
                defer { sending = false }
                do {
                    _ = try await client.continueChat(project: projectID, id: chat.id, text: text)
                    draft = ""
                    await store.refresh()
                    dismiss()
                } catch {
                    // Refused (someone else has it, or a task is running here): said, and the text stays.
                    problem = error.localizedDescription
                    await load()
                }
            }
        }
    }

    /// Where what he added outside Hecate begins.
    private struct NewOutsideRuleA: View {
        var body: some View {
            HStack(spacing: 10) {
                Rectangle().fill(LookA.waiting).frame(height: 1)
                Text("Added outside Hecate since it last looked").lookAText(11, .medium, line: LookA.line(11)).foregroundStyle(LookA.waiting).fixedSize()
                Rectangle().fill(LookA.waiting).frame(height: 1)
            }
        }
    }
#endif

/// The words the chat views use, kept apart so tests can read them.
public enum ChatText {
    /// What a chat's row says after its time: someone else has it, Hecate has it, or it changed outside.
    public static func status(_ c: ClaudeChat) -> String? {
        if c.hecate { return "Hecate is replying" }
        if let busy = c.busy { return busy.components(separatedBy: ":").first }
        if c.changedOutside { return "new outside Hecate" }
        return nil
    }

    public static let backNote =
        "Paste it in Terminal. Hecate and Claude Code never write to a chat at the same time: close it in one before continuing it in the other. Whether the Claude app's Code tab can open it hasn't been checked."
}
