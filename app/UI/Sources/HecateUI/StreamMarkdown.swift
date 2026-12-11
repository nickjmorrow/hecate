import Foundation

/// A reply's Markdown as blocks: paragraphs, headings, fenced code, lists, tables, quotes and rules. Inline Markdown
/// (`code`, **bold**, links) stays in each block's text, drawn by `Transcript.styled`.
public enum MarkdownBlock: Equatable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    case code(language: String?, text: String)
    case list([MarkdownListItem])
    case table(MarkdownTable)
    case quote(String)
    case rule
}

public struct MarkdownListItem: Equatable, Sendable {
    /// How far in it sits: 0 at the margin, 1 under an item, and so on.
    public var depth: Int
    /// "•" for a bullet, else its number as written ("3.").
    public var marker: String
    public var text: String
}

public struct MarkdownTable: Equatable, Sendable {
    public enum Align: Equatable, Sendable { case leading, center, trailing }
    public var header: [String]
    public var align: [Align]
    /// Each row padded with empty cells to the header's width.
    public var rows: [[String]]
}

/// Splits a reply into blocks while it is still being written. The text is cut at every blank line outside a fence; a
/// piece before the last cut never changes again, so it is parsed once and kept (`MarkdownCache`), and only the open
/// tail is parsed on each update. Everything still open in the tail is drawn as its finished form would be: a fence
/// with no closing line is a code block, a table's header with half its rule is a table, an unclosed `**`, `*`, `` ` ``
/// or link is closed. The same function draws a stored reply, so the stored row looks exactly like the live one did.
public enum StreamMarkdown {
    /// Every block of a whole text.
    public static func blocks(_ text: String) -> [MarkdownBlock] {
        let (pieces, tail) = split(text[...])
        return pieces.flatMap { parse($0) } + parse(tail)
    }

    /// The pieces before the last cut, and the tail after it. A cut is a whole blank line (ended by its newline)
    /// outside a fence; the last unended line is never one, so a cut never moves as more text comes.
    static func split(_ text: Substring) -> (pieces: [Substring], tail: Substring) {
        var pieces: [Substring] = []
        var fence: String?
        var start = text.startIndex
        var lineStart = text.startIndex
        var i = text.startIndex
        while i < text.endIndex {
            if text[i] == "\n" {
                let line = text[lineStart..<i]
                if let open = fence {
                    if closes(line, open) { fence = nil }
                } else if let open = opensFence(line) {
                    fence = open.marker
                } else if line.allSatisfy(\.isWhitespace) {
                    pieces.append(text[start..<lineStart])
                    start = text.index(after: i)
                }
                lineStart = text.index(after: i)
            }
            i = text.index(after: i)
        }
        return (pieces, text[start...])
    }

    // MARK: Lines

    private static func indent(_ line: Substring) -> Int { line.prefix { $0 == " " }.count + line.prefix { $0 == " " || $0 == "\t" }.filter { $0 == "\t" }.count * 3 }

    /// A fence's opening line: its marker (``` or ~~~, three or more) and language.
    static func opensFence(_ line: Substring) -> (marker: String, language: String?)? {
        let t = line.drop { $0 == " " }
        guard line.count - t.count <= 3, let c = t.first, c == "`" || c == "~" else { return nil }
        let run = t.prefix { $0 == c }
        guard run.count >= 3 else { return nil }
        let rest = t.dropFirst(run.count).trimmingCharacters(in: .whitespaces)
        if c == "`", rest.contains("`") { return nil }
        return (String(run), rest.isEmpty ? nil : String(rest.split(separator: " ").first ?? ""))
    }

    static func closes(_ line: Substring, _ marker: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard let c = marker.first, t.count >= marker.count else { return false }
        return t.allSatisfy { $0 == c }
    }

    private static func heading(_ line: Substring) -> (Int, String)? {
        let t = line.drop { $0 == " " }
        guard line.count - t.count <= 3 else { return nil }
        let hashes = t.prefix { $0 == "#" }
        guard (1...6).contains(hashes.count) else { return nil }
        let rest = t.dropFirst(hashes.count)
        guard rest.isEmpty || rest.first == " " else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        while text.hasSuffix("#") { text.removeLast() }
        return (hashes.count, text.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ line: Substring) -> Bool {
        let t = line.filter { $0 != " " }
        guard t.count >= 3, let c = t.first, c == "-" || c == "*" || c == "_" else { return false }
        return t.allSatisfy { $0 == c }
    }

    /// A list item: its depth, marker and text ("- a", "* a", "+ a", "3. a", "3) a").
    private static func listItem(_ line: Substring) -> MarkdownListItem? {
        let spaces = indent(line)
        let t = line.drop { $0 == " " || $0 == "\t" }
        var marker: String
        var rest: Substring
        if let c = t.first, c == "-" || c == "*" || c == "+" {
            marker = "•"
            rest = t.dropFirst()
        } else {
            let digits = t.prefix { $0.isASCII && $0.isNumber }
            guard (1...9).contains(digits.count), let dot = t.dropFirst(digits.count).first, dot == "." || dot == ")" else { return nil }
            marker = "\(digits)."
            rest = t.dropFirst(digits.count + 1)
        }
        guard rest.first == " " else { return nil }
        var text = rest.drop { $0 == " " }
        // A task list's box, drawn as a mark.
        if text.hasPrefix("[ ] ") {
            marker = "☐"
            text = text.dropFirst(4)
        } else if text.hasPrefix("[x] ") || text.hasPrefix("[X] ") {
            marker = "☑"
            text = text.dropFirst(4)
        }
        return MarkdownListItem(depth: spaces / 2, marker: marker, text: closeInline(String(text)))
    }

    private static func isTableLine(_ line: Substring) -> Bool { line.drop { $0 == " " }.first == "|" }

    /// A table's rule ("|---|:--:|"), or one still being written ("|--", or just "|" as the last line).
    private static func isTableRule(_ line: Substring, last: Bool) -> Bool {
        let t = line.filter { $0 != " " }
        guard t.first == "|", t.allSatisfy({ "|:-".contains($0) }) else { return false }
        return t.contains("-") || last
    }

    static func cells(_ line: Substring) -> [String] {
        var t = line.trimmingCharacters(in: .whitespaces)[...]
        if t.hasPrefix("|") { t = t.dropFirst() }
        if t.hasSuffix("|"), !t.hasSuffix("\\|") { t = t.dropLast() }
        var out: [String] = []
        var cell = ""
        var escaped = false
        for c in t {
            if escaped {
                cell.append(c == "|" ? "|" : "\\\(c)")
                escaped = false
            } else if c == "\\" {
                escaped = true
            } else if c == "|" {
                out.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(c)
            }
        }
        if escaped { cell.append("\\") }
        out.append(cell.trimmingCharacters(in: .whitespaces))
        return out
    }

    private static func table(_ lines: [Substring]) -> MarkdownBlock? {
        guard let first = lines.first else { return nil }
        let header = cells(first).map(closeInline)
        if lines.count == 1 { return .table(MarkdownTable(header: header, align: header.map { _ in .leading }, rows: [])) }
        guard isTableRule(lines[1], last: lines.count == 2) else { return nil }
        let rule = cells(lines[1])
        let align: [MarkdownTable.Align] = header.indices.map { i in
            guard i < rule.count else { return .leading }
            let r = rule[i]
            if r.hasPrefix(":"), r.hasSuffix(":"), r.count > 1 { return .center }
            return r.hasSuffix(":") ? .trailing : .leading
        }
        let rows = lines.dropFirst(2).map { line -> [String] in
            let c = cells(line).map(closeInline)
            return Array((c + Array(repeating: "", count: max(0, header.count - c.count))).prefix(header.count))
        }
        return .table(MarkdownTable(header: header, align: align, rows: rows))
    }

    // MARK: Parse

    /// A paragraph's lines as CommonMark joins them: a single newline is a soft break (a space); a line ending in two
    /// spaces or a backslash is a hard break (a newline). List items keep their own lines as they are.
    static func joinLines(_ lines: [Substring]) -> String {
        var out = ""
        for (i, line) in lines.enumerated() {
            var text = String(line)
            guard i < lines.count - 1 else { out += text; break }
            if text.hasSuffix("\\") {
                text.removeLast()
                out += text + "\n"
            } else {
                let hard = text.hasSuffix("  ")
                while text.hasSuffix(" ") { text.removeLast() }
                out += text + (hard ? "\n" : " ")
            }
        }
        return out
    }

    /// The blocks of one piece (no blank line in it outside a fence). A fence left open at its end is a code block.
    static func parse(_ piece: Substring) -> [MarkdownBlock] {
        var out: [MarkdownBlock] = []
        var para: [Substring] = []
        var items: [MarkdownListItem] = []
        var rows: [Substring] = []
        var quote: [Substring] = []
        var fence: (marker: String, language: String?, indent: Int, lines: [Substring])?

        func flush() {
            if !para.isEmpty { out.append(.paragraph(closeInline(joinLines(para)))) }
            if !items.isEmpty { out.append(.list(items)) }
            if !rows.isEmpty { out.append(table(rows) ?? .paragraph(closeInline(rows.joined(separator: "\n")))) }
            if !quote.isEmpty { out.append(.quote(closeInline(quote.joined(separator: "\n")))) }
            para = []
            items = []
            rows = []
            quote = []
        }

        let lines = piece.split(separator: "\n", omittingEmptySubsequences: false)
        for (n, line) in lines.enumerated() {
            if var f = fence {
                if closes(line, f.marker) {
                    out.append(.code(language: f.language, text: f.lines.joined(separator: "\n")))
                    fence = nil
                } else {
                    f.lines.append(line.dropFirst(min(f.indent, indent(line))))
                    fence = f
                }
                continue
            }
            if line.allSatisfy(\.isWhitespace) {
                // Only the empty end of a piece, or of the text (blank lines are cuts).
                continue
            }
            if let open = opensFence(line) {
                flush()
                fence = (open.marker, open.language, indent(line), [])
                continue
            }
            // A fence's first one or two marks with nothing after them yet: drawn once it is a fence.
            let bare = line.trimmingCharacters(in: .whitespaces)
            if n == lines.count - 1, !bare.isEmpty, bare.count < 3, bare.allSatisfy({ $0 == "`" || $0 == "~" }) { continue }
            if isTableLine(line) {
                if rows.isEmpty { flush() }
                rows.append(line)
                continue
            }
            if !rows.isEmpty { flush() }
            if let (level, text) = heading(line) {
                flush()
                out.append(.heading(level: level, text: closeInline(text)))
                continue
            }
            if isRule(line), items.isEmpty || indent(line) == 0 {
                flush()
                out.append(.rule)
                continue
            }
            if let item = listItem(line) {
                if items.isEmpty { flush() }
                items.append(item)
                continue
            }
            if !items.isEmpty, indent(line) >= 2 {
                // An item's next line.
                let last = items.count - 1
                items[last].text = closeInline(items[last].text + "\n" + line.drop { $0 == " " })
                continue
            }
            let t = line.drop { $0 == " " }
            if t.first == ">" {
                if quote.isEmpty { flush() }
                quote.append(t.dropFirst().drop { $0 == " " })
                continue
            }
            if !items.isEmpty || !quote.isEmpty { flush() }
            para.append(line)
        }
        if let f = fence {
            // Still open: drawn as the finished block would be, without the empty line the newline just started, or the
            // first marks of its closing line.
            var lines = f.lines
            if let last = lines.last, last.allSatisfy(\.isWhitespace) || (last.count < 3 && last.allSatisfy { $0 == f.marker.first }) { lines.removeLast() }
            out.append(.code(language: f.language, text: lines.joined(separator: "\n")))
        }
        flush()
        return out
    }

    // MARK: Inline

    /// Closes what a half-written line left open, so it draws as its finished form would: a code span, `**` or `*`
    /// (or `_`) emphasis, and a link whose address is still coming. Text with nothing open comes back as it was.
    public static func closeInline(_ s: String) -> String {
        let chars = Array(s)
        var code: Int?
        var codeAt = 0
        var stack: [(c: Character, len: Int, at: Int)] = []
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if c == "\\", code == nil {
                i += 2
                continue
            }
            if c == "`" {
                var r = 0
                while i + r < chars.count, chars[i + r] == "`" { r += 1 }
                if code == nil {
                    code = r
                    codeAt = i
                } else if code == r { code = nil }
                i += r
                continue
            }
            if code != nil {
                i += 1
                continue
            }
            if c == "*" || c == "_" {
                var r = 0
                while i + r < chars.count, chars[i + r] == c { r += 1 }
                let prev: Character = i > 0 ? chars[i - 1] : " "
                let next: Character = i + r < chars.count ? chars[i + r] : " "
                // Marks at the very end after a space: an opening whose text hasn't come yet.
                let atEnd = i + r == chars.count
                var opens = atEnd ? prev.isWhitespace : !next.isWhitespace
                var shuts = !prev.isWhitespace
                if c == "_" {
                    opens = opens && !(prev.isLetter || prev.isNumber)
                    shuts = shuts && !(next.isLetter || next.isNumber)
                }
                if shuts, let k = stack.lastIndex(where: { $0.c == c && $0.len == r }) {
                    stack.removeSubrange(k...)
                } else if opens {
                    stack.append((c, min(r, 3), i))
                }
                i += r
                continue
            }
            i += 1
        }
        var out = chars
        if let code {
            // An open code span: closed, or left out while nothing follows its opening marks.
            if codeAt + code >= out.count { out.removeLast(out.count - codeAt) } else { out += Array(repeating: "`", count: code) }
        }
        if !stack.isEmpty {
            while out.last?.isWhitespace == true { out.removeLast() }
            for open in stack.reversed() {
                if open.at + open.len >= out.count {
                    // Nothing after it yet: not drawn until something is.
                    out.removeLast(max(0, out.count - open.at))
                    while out.last?.isWhitespace == true { out.removeLast() }
                } else {
                    out += Array(repeating: open.c, count: open.len)
                }
            }
        }
        var text = String(out)
        // A link whose address is still coming: drawn as a link now.
        if code == nil, let open = text.range(of: "](", options: .backwards), !text[open.upperBound...].contains(")"),
           !text[open.upperBound...].contains(" "), text[..<open.lowerBound].contains("[") {
            text += text[open.upperBound...].isEmpty ? "#)" : ")"
        }
        return text
    }
}

/// One reply's blocks, kept between updates: the pieces before the last cut are parsed once, and only the tail is
/// parsed again as text comes. A text that doesn't start with what was kept (a different reply) starts over.
final class MarkdownCache {
    private var keptText = ""
    private var keptBlocks: [MarkdownBlock] = []
    private var lastText: String?
    private var lastBlocks: [MarkdownBlock] = []
    /// How many times a piece or tail was parsed, for the test that only the tail is parsed again.
    private(set) var parses = 0

    func blocks(_ text: String) -> [MarkdownBlock] {
        if text == lastText { return lastBlocks }
        if !text.hasPrefix(keptText) {
            keptText = ""
            keptBlocks = []
        }
        let rest = text[text.index(text.startIndex, offsetBy: keptText.count)...]
        let (pieces, tail) = StreamMarkdown.split(rest)
        for piece in pieces {
            keptBlocks += StreamMarkdown.parse(piece)
            parses += 1
        }
        keptText = String(text[..<tail.startIndex])
        let blocks = keptBlocks + StreamMarkdown.parse(tail)
        parses += 1
        lastText = text
        lastBlocks = blocks
        return blocks
    }
}
