import SharedUI
import SwiftUI

/// A reply's blocks as look A draws them: flat text in the reply's size, code in mono on the tool rows' colour, lists
/// with muted markers, tables with header and hairline rules, quotes behind a thin bar. Live and stored replies both
/// draw here, so a stored reply looks exactly as its live row did.
struct MarkdownBlocksView: View {
    let blocks: [MarkdownBlock]
    var phone = false
    @Environment(\.self) private var environment

    // chat-a.html `.msg-agent`: 15 on 1.5, the same on the Mac and the iPhone; code at 12 on 1.55.
    private var size: CGFloat { 15 }
    private var line: CGFloat { 22.5 }
    private var mono: CGFloat { 12 }
    private var monoLine: CGFloat { 18.5 }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            // By place: the block being written keeps its place (and its view) as it grows, and a finished one never moves.
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                view(block)
            }
        }
        .foregroundStyle(LookA.ink)
        // Links take the tint: the violet accent here too, where a pushed page or sheet doesn't get the root's.
        .tint(ThemeColor.accent)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func inline(_ text: String) -> AttributedString {
        ReplyBodyA.codeSpans(Transcript.styled(text), in: environment, phone: phone)
    }

    @ViewBuilder private func view(_ block: MarkdownBlock) -> some View {
        switch block {
        case let .paragraph(text):
            Text(inline(text)).lookAText(size, line: line)
                .frame(maxWidth: .infinity, alignment: .leading)
        case let .heading(level, text):
            Text(inline(text)).lookAText(level <= 2 ? size + 2 : size, .semibold, line: level <= 2 ? line + 2 : line)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
        case let .code(language, text):
            code(language, text)
        case let .list(items):
            // One marker column for the list, as wide as its numbers need, so every item's text starts in one place.
            let numbered = items.contains { $0.marker.hasSuffix(".") }
            VStack(alignment: .leading, spacing: Space.xs) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(item.marker).lookAText(size, line: line).foregroundStyle(LookA.secondary).monospacedDigit()
                            .frame(minWidth: numbered ? 18 : 10, alignment: .trailing)
                        Text(inline(item.text)).lookAText(size, line: line)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.leading, CGFloat(min(item.depth, 4)) * (phone ? 14 : 18))
                }
            }
        case let .table(table):
            self.table(table)
        case let .quote(text):
            HStack(alignment: .top, spacing: 12) {
                Rectangle().fill(LookA.rule).frame(width: 2)
                Text(inline(text)).lookAText(size, line: line).foregroundStyle(LookA.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .rule:
            Rectangle().fill(LookA.rule).frame(height: 1).padding(.vertical, 4)
        }
    }

    /// A fenced block (chat-a.html `.code-block`): an outlined 10-pt-rounded card, its language in a header row over
    /// a hairline, the code in mono under it; long lines scroll sideways.
    private func code(_ language: String?, _ text: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        return VStack(alignment: .leading, spacing: 0) {
            if let language {
                Text(language).lookAText(11, .semibold, line: LookA.line(11)).foregroundStyle(LookA.secondary)
                    .padding(.horizontal, Space.m).padding(.vertical, Space.s)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Rectangle().fill(LookA.cardBorder).frame(height: 1)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Text(text.isEmpty ? " " : text).lookACode(mono, line: monoLine).foregroundStyle(LookA.ink)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(Space.m)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: shape)
        .overlay(shape.strokeBorder(LookA.cardBorder))
        .accessibilityLabel(language.map { "Code, \($0): \(text)" } ?? "Code: \(text)")
    }

    /// A table: header in the secondary colour, hairlines under it and between rows; a wide one scrolls sideways.
    private func table(_ t: MarkdownTable) -> some View {
        let small = size - 1
        let smallLine = line - 3
        return ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(t.header.enumerated()), id: \.offset) { i, cell in
                        Text(inline(cell)).lookAText(small, .semibold, line: smallLine).foregroundStyle(LookA.secondary)
                            .gridColumnAlignment(Self.align(t.align[safe: i]))
                            .padding(.vertical, 6)
                    }
                }
                Rectangle().fill(LookA.rule).frame(height: 1).gridCellUnsizedAxes(.horizontal)
                ForEach(Array(t.rows.enumerated()), id: \.offset) { r, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(inline(cell)).lookAText(small, line: smallLine).padding(.vertical, 6)
                        }
                    }
                    if r < t.rows.count - 1 {
                        Rectangle().fill(LookA.headerRule).frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    }
                }
            }
            .fixedSize(horizontal: true, vertical: false)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static func align(_ a: MarkdownTable.Align?) -> HorizontalAlignment {
        switch a {
        case .center: .center
        case .trailing: .trailing
        default: .leading
        }
    }
}

private extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
