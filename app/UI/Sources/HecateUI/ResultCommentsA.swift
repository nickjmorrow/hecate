import SharedUI
import SwiftUI

// The diff with its line comments, the comment card, the note under Send back and the large screenshot with its
// comment box (design/juice/result-ship.html), split from ResultA.swift.

/// One file of the diff: its bar (path, counts) and its hunks with old and new line numbers. Hovering a line (Mac) or
/// tapping it (iPhone) offers a comment; the comments written, and those already sent, sit under their line.
struct DiffFileCard: View {
    let file: DiffFile
    let compact: Bool
    let model: ResultModel
    /// On when the page scrolls: the card then decides fits-or-scrolls once from its own width, not by building the rows twice.
    var scrolls = false
    @State private var width: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(file.path).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if !compact { Text("+\(file.added) -\(file.removed)").monospacedDigit() }
            }
            .font(RL.mono(compact ? 11 : 12)).foregroundStyle(RL.row)
            .padding(.horizontal, compact ? 10 : 14).padding(.vertical, compact ? 6 : 8)
            .background(RL.fileBar)
            .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
            // Measured always: comments under a line stay within the visible card even when the lines scroll sideways.
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { if $0 != width { width = $0 } }
            // Fits: full width. Wider than the card: the lines scroll sideways, each row as wide as the longest.
            if scrolls {
                // One set of rows: at least the card's width, as wide as the longest line when that is more.
                ScrollView(.horizontal) { rows.frame(minWidth: width, alignment: .leading) }.scrollBounceBehavior(.basedOnSize)
            } else {
                ViewThatFits(in: .horizontal) {
                    rows
                    ScrollView(.horizontal) { rows }.scrollBounceBehavior(.basedOnSize)
                }
            }
        }
        .resultCard()
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(file.hunks.enumerated()), id: \.offset) { _, hunk in
                Text(hunk.header).font(RL.mono(compact ? 11 : 11.5)).foregroundStyle(RL.muted).lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RL.hunk)
                    .overlay(alignment: .top) { Rectangle().fill(RL.border).frame(height: 1) }
                    .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
                ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                    let key = LineKey(file: file.path, line)
                    // Plain values, so a change to one line's comments leaves the other lines' bodies alone.
                    DiffLineView(path: file.path, line: line, compact: compact,
                                 sent: key.flatMap { model.sentByLine[$0] } ?? [], drafts: key.flatMap { model.draftsByLine[$0] } ?? [],
                                 composing: key != nil && model.composing == key, visibleWidth: width, model: model)
                        .equatable()
                }
            }
        }
    }
}

/// A line of the diff, with the comments under it.
private struct DiffLineView: View, Equatable {
    let path: String
    let line: DiffLine
    let compact: Bool
    let sent: [SentComment]
    let drafts: [CommentDraft]
    let composing: Bool
    /// The card's visible width (0 before it is measured).
    let visibleWidth: CGFloat
    let model: ResultModel
    @State private var hover = false

    static func == (a: Self, b: Self) -> Bool {
        a.path == b.path && a.line == b.line && a.compact == b.compact && a.sent == b.sent && a.drafts == b.drafts && a.composing == b.composing
            && a.visibleWidth == b.visibleWidth
    }

    var body: some View {
        let number: CGFloat = compact ? 28 : 42
        let key = LineKey(file: path, line)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                gutter(line.old, number)
                gutter(line.new, number)
                Text(line.text).font(RL.mono(compact ? 11 : 12)).foregroundStyle(ink).lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false).padding(.horizontal, 12)
            }
            .frame(maxWidth: .infinity, minHeight: compact ? 18 : 20, alignment: .leading)
            .background(fill)
            .background(hover ? AnyShapeStyle(LookA.hoverRow) : LookA.none)
            .overlay(alignment: .trailing) {
                if let key, hover || composing {
                    Button("Comment") { model.toggleComposer(key) }
                        .buttonStyle(.plain).font(RL.text(11)).foregroundStyle(RL.ink)
                        .padding(.horizontal, 8).padding(.vertical, 1)
                        .background(RL.buttonFill, in: RoundedRectangle(cornerRadius: RL.r4, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: RL.r4, style: .continuous).strokeBorder(LookA.denyBorder))
                        .padding(.trailing, 10)
                }
            }
            .contentShape(.rect)
            .onHover { hover = $0 }
            .onTapGesture { if compact, let key { model.toggleComposer(key) } }
            if let key {
                if !sent.isEmpty || !drafts.isEmpty || composing {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(sent) { c in
                            CommentCard(author: "You · line \(key.line)", detail: "Sent", sentAt: c.createdAt, text: c.text)
                        }
                        ForEach(drafts) { d in
                            CommentCard(author: "You · line \(key.line)", detail: "Not sent yet", text: d.text) { model.removeDraft(d.id) }
                        }
                        if composing { LineComposer(model: model) }
                    }
                    // No wider than the visible card, so a long line can't push the comment box off screen.
                    .frame(maxWidth: visibleWidth > 0 ? max(visibleWidth - number * 2 - 26, 120) : .infinity, alignment: .leading)
                    .padding(.leading, number * 2 + 12).padding(.trailing, 14).padding(.top, 8).padding(.bottom, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(ThemeColor.background)
                    .overlay(alignment: .top) { Rectangle().fill(RL.border).frame(height: 1) }
                    .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
                }
            }
        }
    }

    private func gutter(_ n: Int?, _ width: CGFloat) -> some View {
        // One line always: in the phone's 28 pt column, 8 pt of padding left room for one digit and 10 broke onto two lines.
        Text(n.map(String.init) ?? "").font(RL.mono(11)).foregroundStyle(RL.muted)
            .lineLimit(1).minimumScaleFactor(0.7)
            .padding(.horizontal, compact ? 4 : 8)
            .frame(width: width, alignment: .trailing)
            .overlay(alignment: .trailing) { Rectangle().fill(ThemeExtra.rule).frame(width: 1) }
            .accessibilityHidden(true)
    }

    private var fill: AnyShapeStyle {
        switch line.kind {
        case .add: AnyShapeStyle(RL.done.soft(.chip))
        case .del: AnyShapeStyle(RL.failed.soft(.chip))
        case .context: LookA.none
        }
    }

    private var ink: AnyShapeStyle {
        switch line.kind {
        case .add: AnyShapeStyle(RL.addInk)
        case .del: AnyShapeStyle(RL.delInk)
        case .context: AnyShapeStyle(RL.row)
        }
    }
}

/// The box a line comment is written in; it exists only while the composer is open on that line.
private struct LineComposer: View {
    @Bindable var model: ResultModel
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 8) {
            TextField("Comment on this line…", text: $model.composerText)
                .textFieldStyle(.plain).font(RL.text(13)).foregroundStyle(RL.ink)
                .focused($focused)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(ThemeExtra.well, in: RoundedRectangle(cornerRadius: RL.r6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: RL.r6, style: .continuous).strokeBorder(ThemeColor.line))
                .onSubmit { model.commitComposer() }
                .onAppear {
                    guard model.composerWantsFocus else { return }
                    model.composerWantsFocus = false
                    focused = true
                }
            Button("Add") { model.commitComposer() }
                .buttonStyle(ResultButtonStyle(kind: .secondary, small: true))
                .disabled(model.composerText.trimmingCharacters(in: .whitespaces).isEmpty)
                .tapTarget(enabled: !model.composerText.trimmingCharacters(in: .whitespaces).isEmpty) { model.commitComposer() }
        }
        .frame(maxWidth: 520)
    }
}

/// A comment as the design draws it: a dark box with an amber edge (grey once sent), who and when above, the words below.
/// Not sent yet: "Not sent yet" in amber and a remove x. Sent: "Sent · 3 h ago" in grey.
struct CommentCard: View {
    let author: String
    let detail: String
    /// When a sent comment went: its detail then reads "Sent · 2 min ago", worked out again each minute on its own, so the
    /// line holding it (which skips redraws when nothing it shows changed) need not be redrawn for the age to move.
    var sentAt: Date?
    let text: String
    var remove: (() -> Void)?

    /// A card for a comment already sent, its age ticking.
    static func sent(author: String, _ c: SentComment) -> CommentCard {
        CommentCard(author: author, detail: "Sent", sentAt: c.createdAt, text: c.text)
    }

    /// "Sent · 2 min ago", or just "Sent" for a comment with no time.
    static func sentDetail(_ createdAt: Date?, now: Date) -> String {
        "Sent" + (createdAt.map { " · \(ResultAgo.text($0, now: now))" } ?? "")
    }

    private var isSent: Bool { sentAt != nil || detail.hasPrefix("Sent") }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: RL.r6, style: .continuous)
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(author).font(RL.text(11, .medium)).foregroundStyle(RL.row)
                Spacer(minLength: 8)
                Group {
                    if sentAt != nil {
                        TimelineView(.everyMinute) { context in Text(Self.sentDetail(sentAt, now: context.date)) }
                    } else {
                        Text(detail)
                    }
                }
                .font(RL.text(11, isSent ? .regular : .medium)).foregroundStyle(isSent ? AnyShapeStyle(RL.muted) : AnyShapeStyle(RL.waiting))
                if let remove {
                    Button(action: remove) {
                        Image(systemName: "xmark").font(LookA.icon(10, .semibold)).frame(width: 18, height: 18).contentShape(.rect)
                    }
                    .buttonStyle(.plain).accessibilityLabel("Remove this comment")
                    .tapTarget(action: remove)
                }
            }
            .font(RL.text(11)).foregroundStyle(RL.muted)
            Text(text).lookAText(13, line: 19).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: 520, alignment: .leading)
        .background(ThemeExtra.well, in: shape)
        .overlay(shape.strokeBorder(ThemeColor.line))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: RL.r6, bottomLeadingRadius: RL.r6).fill(isSent ? RL.sentEdge : RL.waiting).frame(width: 2)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The reason a send failed (or Ship was refused), in red with a small alert mark, near the button.
struct SendErrorNote: View {
    let text: String
    var centered = false
    var leading = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.circle").font(LookA.icon(11, .medium)).accessibilityHidden(true)
            Text(text).multilineTextAlignment(leading ? .leading : centered ? .center : .trailing).fixedSize(horizontal: false, vertical: true)
        }
        .font(RL.text(12)).foregroundStyle(RL.badInk)
        .accessibilityElement(children: .combine)
    }
}

/// The "Sent back" section at the top of the page: one card with an amber edge holding the overall note ("You · Sent ·
/// 3 h ago: ...") and, under a rule, each comment that went with it and where it sits.
struct SentBackSection: View {
    let comments: [SentComment]
    let compact: Bool

    var body: some View {
        let notes = comments.filter { $0.on == "task" }
        let attached = comments.filter { $0.on != "task" }
        let latest = comments.compactMap(\.createdAt).max()
        let shape = RoundedRectangle(cornerRadius: RL.r10, style: .continuous)
        ResultSection(title: "Sent back", subView: latest.map { at in
            TimelineView(.everyMinute) { c in Text((compact ? "" : "Sent · ") + ResultAgo.text(at, now: c.date, compact: compact)) }
        }) {
            VStack(alignment: .leading, spacing: compact ? 8 : 10) {
                ForEach(notes) { n in entry(n) }
                if !attached.isEmpty {
                    VStack(alignment: .leading, spacing: compact ? 4 : 6) {
                        if !notes.isEmpty { Rectangle().fill(RL.subtleRule).frame(height: 1).padding(.bottom, compact ? 3 : 4) }
                        ForEach(attached) { c in
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(c.text).font(RL.text(compact ? 11.5 : 12.5)).foregroundStyle(RL.row).fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 0)
                                if let loc = location(c) {
                                    Text(loc).font(RL.mono(compact ? 10.5 : 11.5)).foregroundStyle(RL.muted).lineLimit(1).truncationMode(.head)
                                }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, compact ? 12 : 16).padding(.vertical, compact ? 11 : 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RL.card, in: shape)
            .overlay(shape.strokeBorder(RL.inputBorder))
            .overlay(alignment: .leading) { UnevenRoundedRectangle(topLeadingRadius: RL.r10, bottomLeadingRadius: RL.r10).fill(RL.waiting).frame(width: 2) }
        }
    }

    private func entry(_ n: SentComment) -> some View {
        TimelineView(.everyMinute) { c in
            let when = n.createdAt.map { " · \(ResultAgo.text($0, now: c.date, compact: compact))" } ?? ""
            let prefix = Text("You").font(RL.text(compact ? 11.5 : 12.5, .medium)).foregroundStyle(RL.row) + Text(" · Sent\(when):  ").foregroundStyle(RL.secondary)
            (prefix.font(RL.text(compact ? 11.5 : 12.5)) + Text(n.text).font(RL.text(compact ? 12.5 : 13.5)).foregroundStyle(RL.ink))
                .lookALine(compact ? 12.5 : 13.5, line: compact ? 17 : 20).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func location(_ c: SentComment) -> String? {
        switch c.on {
        case "diff":
            guard let file = c.file else { return nil }
            let name = compact ? String(file.split(separator: "/").last ?? Substring(file)) : file
            return c.line.map { "\(name):\($0)" } ?? name
        case "screenshot": return "screenshot"
        default: return nil
        }
    }
}

/// The note box under Send back: with comments written, an optional overall note; with none, a note is needed.
struct SendBackNote: View {
    @Environment(HubStore.self) private var store
    @Bindable var model: ResultModel
    let taskId: String
    let project: String
    /// Closes the box (Cancel, and after a send): the page shows it inline, so there is no popover to dismiss.
    var close: () -> Void = {}

    var body: some View {
        let count = model.drafts.count
        let empty = model.overallNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Send back\(project.isEmpty ? "" : " to \(project)")").font(RL.text(14, .semibold)).foregroundStyle(RL.ink)
                Text(count == 0 ? "No comments yet. Say what should change." : "Your \(count) \(count == 1 ? "comment goes" : "comments go") with it. Add an overall note if you like.")
                    .font(RL.text(12.5)).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
            }
            TextField(count == 0 ? "What should change?" : "Add an overall note…", text: $model.overallNote, axis: .vertical)
                .textFieldStyle(.plain).font(RL.text(13)).lineLimit(3...6).foregroundStyle(RL.ink)
                .padding(.horizontal, 11).padding(.vertical, 9)
                .frame(maxWidth: .infinity, minHeight: 76, alignment: .topLeading)
                .background(RL.window, in: RoundedRectangle(cornerRadius: RL.r8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: RL.r8, style: .continuous).strokeBorder(RL.inputBorder))
            HStack(alignment: .center, spacing: 10) {
                if let error = model.sendError { SendErrorNote(text: error, leading: true) }
                Spacer(minLength: 0)
                Button("Cancel") { close() }.buttonStyle(ResultButtonStyle(kind: .ghost)).tapTarget { close() }
                let sendBack = {
                    Task {
                        await model.sendBack(store.client, task: taskId)
                        if model.sent != nil { close() }
                    }
                }
                Button("Send back") { sendBack() }
                    .buttonStyle(ResultButtonStyle(kind: .primary))
                    .disabled(model.sending || (count == 0 && empty))
                    .tapTarget(enabled: !(model.sending || (count == 0 && empty))) { sendBack() }
            }
        }
        .padding(16)
        .tapTargets()
        .frame(maxWidth: .infinity, alignment: .leading)
        // The design's dialog: the column's width, a 12-pt corner and a hairline edge; no shadow, because the offscreen renders draw a blur as magenta and on this dark page it would barely show.
        .background(RL.sendBox, in: RoundedRectangle(cornerRadius: RL.r12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: RL.r12, style: .continuous).strokeBorder(ThemeColor.line))
    }
}

// MARK: Screenshots

struct ShotTarget: Identifiable {
    let id: String
    let title: String
}

/// A thumbnail: the picture filling its box, or a quiet stand-in while it loads or when the hub can't give it.
struct ShotImage: View {
    @Environment(HubStore.self) private var store
    let id: String
    @State private var image: Image?
    @State private var failed = false

    var body: some View {
        ZStack {
            RL.output.view
            if let image {
                image.resizable().scaledToFill()
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark").foregroundStyle(RL.muted)
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .task(id: id) {
            guard let data = await store.picture(id), let loaded = PictureView.image(data) else {
                failed = true
                return
            }
            image = loaded
        }
    }
}

/// A screenshot large, in the design's modal, with its box to comment: the comment goes with Send back.
struct ShotSheet: View {
    @Environment(\.dismiss) private var dismiss
    let target: ShotTarget
    @Bindable var model: ResultModel
    @State private var text = ""
    @State private var status = ""

    var body: some View {
        let mine = model.drafts(onPicture: target.id)
        let sent = (model.result?.comments ?? []).filter { $0.on == "screenshot" && $0.picture == target.id }
        VStack(spacing: 0) {
            HStack {
                Text(target.title).font(RL.text(13, .medium)).foregroundStyle(RL.ink)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(LookA.icon(12, .medium)).foregroundStyle(RL.muted).frame(width: 24, height: 24).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityLabel("Close").keyboardShortcut(.cancelAction)
                .tapTarget { dismiss() }
            }
            .padding(.horizontal, 18).padding(.vertical, 13)
            .tapTargets()
            .background(ThemeColor.bar)
            .overlay(alignment: .bottom) { Rectangle().fill(ThemeColor.line).frame(height: 1) }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    PictureView(id: target.id, maxHeight: 520, radius: 10, label: target.title)
                    ForEach(sent) { c in CommentCard.sent(author: "You", c) }
                    ForEach(mine) { d in CommentCard(author: "You", detail: "Not sent yet", text: d.text) { model.removeDraft(d.id) } }
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("Comment to send it back…", text: $text, axis: .vertical)
                            .textFieldStyle(.plain).font(RL.text(13)).lineLimit(3...8).foregroundStyle(RL.ink)
                            .padding(.horizontal, 12).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, minHeight: 68, alignment: .topLeading)
                            .background(ThemeColor.field, in: RoundedRectangle(cornerRadius: RL.r8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: RL.r8, style: .continuous).strokeBorder(RL.inputBorder))
                        HStack(spacing: 10) {
                            Text(status).font(RL.text(12)).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Button("Add comment") { add() }.buttonStyle(ResultButtonStyle(kind: .secondary)).tapTarget { add() }
                        }
                    }
                }
                .padding(18)
                .tapTargets()
            }
        }
        #if os(macOS)
        .frame(width: 680)
        .frame(maxHeight: 760)
        #endif
        .background(RL.window)
        #if os(macOS)
        .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        #endif
    }

    private func add() {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            status = "Add a comment first."
            return
        }
        model.addDraft(.screenshot(target.id), text)
        text = ""
        status = "Added. It goes back with Send back."
    }
}
