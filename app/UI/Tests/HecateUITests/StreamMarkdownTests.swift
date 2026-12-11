import Foundation
import Testing
@testable import HecateUI

// The reply's Markdown as blocks, while it is written: only the open tail is parsed again, and everything open in it
// draws as its finished form would. Made-up replies only.

/// A reply with a list, a fence, a table, bold, code and a link (what a worker's summary looks like).
let markdownFixture = """
Kiln's parser tests are green. Here is what changed:

1. **Tokenizer**: escaped quotes now close the string.
2. **Lexer**: a stray `\\r` no longer ends the line.
   It was read as a newline before.
- Checked with the whole suite

```python
def read_string(src, i):
    while src[i] != '"':
        i += 1

    return i
```

| Suite | Before | After |
|:---|---:|:---:|
| parser | 41/48 | 48/48 |
| lexer | 22/22 | 22/22 |

> Nothing else changed.

See the [test report](https://example.com/kiln/report) for the run.
"""

@Test func aWholeReplyIsParsedIntoItsBlocks() {
    let blocks = StreamMarkdown.blocks(markdownFixture)
    #expect(blocks.count == 6)
    #expect(blocks[0] == .paragraph("Kiln's parser tests are green. Here is what changed:"))
    #expect(blocks[1] == .list([
        MarkdownListItem(depth: 0, marker: "1.", text: "**Tokenizer**: escaped quotes now close the string."),
        MarkdownListItem(depth: 0, marker: "2.", text: "**Lexer**: a stray `\\r` no longer ends the line.\nIt was read as a newline before."),
        MarkdownListItem(depth: 0, marker: "•", text: "Checked with the whole suite"),
    ]))
    #expect(blocks[2] == .code(language: "python", text: "def read_string(src, i):\n    while src[i] != '\"':\n        i += 1\n\n    return i"),
            "a blank line inside a fence stays in the code")
    #expect(blocks[3] == .table(MarkdownTable(header: ["Suite", "Before", "After"], align: [.leading, .trailing, .center],
                                              rows: [["parser", "41/48", "48/48"], ["lexer", "22/22", "22/22"]])))
    #expect(blocks[4] == .quote("Nothing else changed."))
    #expect(blocks[5] == .paragraph("See the [test report](https://example.com/kiln/report) for the run."))
}

@Test func anUnclosedFenceIsACodeBlockFromItsFirstLine() {
    #expect(StreamMarkdown.blocks("Run this:\n\n```sh\nnpm te") == [.paragraph("Run this:"), .code(language: "sh", text: "npm te")])
    // The newline that starts the next line adds no empty line yet, and the closing marks being written aren't code.
    #expect(StreamMarkdown.blocks("```sh\nnpm test\n") == [.code(language: "sh", text: "npm test")])
    #expect(StreamMarkdown.blocks("```sh\nnpm test\n``") == [.code(language: "sh", text: "npm test")])
    #expect(StreamMarkdown.blocks("```sh\nnpm test\n```") == [.code(language: "sh", text: "npm test")])
    // A fence's first marks alone draw nothing until it is a fence.
    #expect(StreamMarkdown.blocks("Done.\n\n``") == [.paragraph("Done.")])
    #expect(StreamMarkdown.blocks("```") == [.code(language: nil, text: "")])
}

@Test func aHalfWrittenTableIsATable() {
    let header = MarkdownTable(header: ["Suite", "Cost"], align: [.leading, .leading], rows: [])
    #expect(StreamMarkdown.blocks("| Suite | Cost |") == [.table(header)], "a header line alone is a table already")
    #expect(StreamMarkdown.blocks("| Suite | Cost |\n|") == [.table(header)])
    #expect(StreamMarkdown.blocks("| Suite | Cost |\n|--") == [.table(header)])
    #expect(StreamMarkdown.blocks("| Suite | Cost |\n|---|--:|\n| parser") ==
        [.table(MarkdownTable(header: ["Suite", "Cost"], align: [.leading, .trailing], rows: [["parser", ""]]))], "a short row is padded")
    // Two pipe lines whose second is no rule are not a table.
    #expect(StreamMarkdown.blocks("| a | b |\n| c | d |") == [.paragraph("| a | b |\n| c | d |")])
    #expect(StreamMarkdown.cells("| a \\| b | `c` |") == ["a | b", "`c`"])
}

@Test func listsAsTheyCome() {
    #expect(StreamMarkdown.blocks("- one\n- tw") == [.list([MarkdownListItem(depth: 0, marker: "•", text: "one"), MarkdownListItem(depth: 0, marker: "•", text: "tw")])])
    #expect(StreamMarkdown.blocks("1. first\n   - inner\n2) sec") == [.list([
        MarkdownListItem(depth: 0, marker: "1.", text: "first"),
        MarkdownListItem(depth: 1, marker: "•", text: "inner"),
        MarkdownListItem(depth: 0, marker: "2.", text: "sec"),
    ])])
    #expect(StreamMarkdown.blocks("- [x] done\n- [ ] not yet") == [.list([MarkdownListItem(depth: 0, marker: "☑", text: "done"), MarkdownListItem(depth: 0, marker: "☐", text: "not yet")])])
    // An item's bold still being written is closed.
    #expect(StreamMarkdown.blocks("- **Tokeni") == [.list([MarkdownListItem(depth: 0, marker: "•", text: "**Tokeni**")])])
    #expect(StreamMarkdown.blocks("Steps:\n- a\nThen this.") == [.paragraph("Steps:"), .list([MarkdownListItem(depth: 0, marker: "•", text: "a")]), .paragraph("Then this.")])
    #expect(StreamMarkdown.blocks("# Title\n---\n## Sub ##") == [.heading(level: 1, text: "Title"), .rule, .heading(level: 2, text: "Sub")])
}

@Test func whatAHalfWrittenLineLeftOpenIsClosed() {
    #expect(StreamMarkdown.closeInline("This is **bo") == "This is **bo**")
    #expect(StreamMarkdown.closeInline("This is *it") == "This is *it*")
    #expect(StreamMarkdown.closeInline("Run `npm te") == "Run `npm te`")
    #expect(StreamMarkdown.closeInline("Run `") == "Run ", "an opening mark with nothing after it isn't drawn yet")
    #expect(StreamMarkdown.closeInline("so **") == "so")
    #expect(StreamMarkdown.closeInline("**bold and `code") == "**bold and `code`**")
    #expect(StreamMarkdown.closeInline("See [the report](https://example.com/r") == "See [the report](https://example.com/r)")
    #expect(StreamMarkdown.closeInline("See [the report](") == "See [the report](#)")
    // Finished or plain text comes back as it was.
    for done in ["2 * 3 = 6", "snake_case_name and __init__", "**done** and *done*", "a `b` c", "See [x](https://e.com).", "price: $5 * 2"] {
        #expect(StreamMarkdown.closeInline(done) == done, "\(done)")
    }
    // Drawn as styled text: the closed bold is bold, not stars.
    let styled = Transcript.styled(StreamMarkdown.closeInline("Now **bol"))
    #expect(String(styled.characters) == "Now bol")
    #expect(styled.runs.contains { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true })
}

@Test func piecesBeforeTheLastCutNeverChangeAsTextComes() {
    let full = StreamMarkdown.split(markdownFixture[...]).pieces.flatMap { StreamMarkdown.parse($0) }
    var i = markdownFixture.startIndex
    while i < markdownFixture.endIndex {
        let prefix = markdownFixture[..<i]
        let kept = StreamMarkdown.split(prefix).pieces.flatMap { StreamMarkdown.parse($0) }
        #expect(Array(full.prefix(kept.count)) == kept, "at \(prefix.count): a finished block never changes")
        i = markdownFixture.index(after: i)
    }
}

@Test func theCacheParsesOnlyTheTailAndMatchesAWholeParse() {
    let cache = MarkdownCache()
    var i = markdownFixture.startIndex
    var last = 0
    var updates = 0
    while i < markdownFixture.endIndex {
        i = markdownFixture.index(i, offsetBy: 3, limitedBy: markdownFixture.endIndex) ?? markdownFixture.endIndex
        let text = String(markdownFixture[..<i])
        #expect(cache.blocks(text) == StreamMarkdown.blocks(text), "at \(text.count)")
        updates += 1
        // Each update parses its tail once, plus any piece it just finished.
        let parsed = cache.parses - last
        #expect(parsed >= 1 && parsed <= 3)
        last = cache.parses
    }
    let pieces = StreamMarkdown.split(markdownFixture[...]).pieces.count
    #expect(cache.parses == updates + pieces, "every finished piece was parsed exactly once")
    // The stored reply (the same text) draws the same blocks from the same cache.
    #expect(cache.blocks(markdownFixture) == StreamMarkdown.blocks(markdownFixture))
    // A different reply starts over.
    #expect(cache.blocks("Other reply.") == [.paragraph("Other reply.")])
}

@Test func aSingleNewlineInAParagraphIsASpaceAndAHardBreakStays() {
    #expect(StreamMarkdown.blocks("The parser is green\nand the lexer too.") == [.paragraph("The parser is green and the lexer too.")])
    #expect(StreamMarkdown.blocks("Line one  \nline two\\\nline three") == [.paragraph("Line one\nline two\nline three")])
    // A list item's own lines are left as they are.
    guard case let .list(items) = StreamMarkdown.blocks("1. First\n2. Second").first else { Issue.record("a list"); return }
    #expect(items.map(\.text) == ["First", "Second"])
}

@Test func aStoppedReplyEndsWithItsMark() {
    let blocks = StreamMarkdown.blocks("Half of the plan: **Kiln** fir\n\n(stopped)")
    #expect(blocks == [.paragraph("Half of the plan: **Kiln** fir"), .paragraph("(stopped)")])
}
