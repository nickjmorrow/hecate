import CoreText
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

/// Look A's bundled mono faces register and resolve by PostScript name, text is the system font, and the line-height
/// modifier's spacing is the design's line height minus the font's own.
struct LookATypeTests {
    @Test func bundledFontsRegisterAndResolve() {
        LookAFonts.register()
        for face in LookAFonts.all {
            #expect(LookAFonts.resolves(face), "\(face.postScriptName) did not resolve")
            let font = CTFontCreateWithName(face.postScriptName as CFString, 13, nil)
            #expect(CTFontCopyPostScriptName(font) as String == face.postScriptName)
        }
    }

    @Test func registeringTwiceIsHarmless() {
        LookAFonts.register()
        LookAFonts.register()
        #expect(LookAFonts.resolves(LookAFonts.mono))
    }

    /// Text is the system font: no bundled text face is left to register.
    @Test func textIsTheSystemFont() {
        #expect(LookAFonts.all == [LookAFonts.mono, LookAFonts.monoMedium])
        #if os(macOS)
            #expect(LookA.text(13, .semibold) == Font.system(size: 13, weight: .semibold, design: .default))
        #else
            #expect(LookA.text(13, .semibold) == Font.system(.footnote, design: .default, weight: .semibold))
        #endif
    }

    @Test func lineSpacingMakesTheDesignsLineHeight() {
        for (face, size, line) in [(nil, 12.0, 16.0), (nil, 13.0, 19.0), (nil, 15.0, 24.0), (nil, 14.5, 21.0),
                                   (LookAFonts.mono, 12.0, 18.0), (LookAFonts.mono, 11.5, 18.0)] as [(LookAFonts.Face?, CGFloat, CGFloat)] {
            let spacing = LookA.lineSpacing(face: face, size: size, lineHeight: line)
            #expect(abs(spacing + LookA.naturalLineHeight(face, size: size) - line) < 0.0001)
        }
        // SF's own line height is about 1.19 em: at 15 pt the 24 pt line adds about 6 pt between lines.
        let message = LookA.lineSpacing(face: nil, size: 15, lineHeight: 24)
        #expect(message > 5 && message < 7)
    }

    @Test func dynamicTypeGrowsTheLineHeightWithTheText() {
        let base = LookA.lineSpacing(face: nil, size: 13, lineHeight: 19)
        let scaled = LookA.lineSpacing(face: nil, size: 13, lineHeight: 19, scale: 1.5)
        #expect(abs(scaled - base * 1.5) < 0.0001)
    }

    @Test func designLineHeights() {
        #expect(LookA.line(12) == 16 && LookA.line(12.5) == 17 && LookA.line(13) == 18 && LookA.line(14) == 20 && LookA.line(15) == 22)
    }

    /// Code is sized once: the role's Mac size, never under 11 pt, the same on the Mac and the iPhone (the iPhone's own
    /// role sizes drew code 30-40% too big).
    @Test func codeSizeIsTheMacSizeOnBothPlatformsAndNeverUnderEleven() {
        for role in TextRole.allCases { #expect(LookA.codeSize(role) >= 11, "\(role)") }
        #expect(LookA.codeSize(.body) == 13 && LookA.codeSize(.callout) == 12)
        #expect(LookA.codeSize(.secondary) == 11 && LookA.codeSize(.caption) == 11 && LookA.codeSize(.fine) == 11)
        #expect(LookA.mono(.callout) == LookA.mono(12))
    }

    @Test func naturalLineHeightIsCachedAndStable() {
        let a = LookA.naturalLineHeight(nil, size: 13)
        #expect(a == LookA.naturalLineHeight(nil, size: 13))
        #expect(a > 13 && a < 17)
    }

    /// No look-A screen sets a system font or a hand-picked size of its own: type is a SharedUI text role (`.textRole`),
    /// code is `LookA.mono(role)`, and the font API is called only in LookAType.swift. Scans every Swift file of the UI
    /// package and both apps, comment lines aside.
    @Test func noSourceFileDrawsSystemFonts() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let roots = ["UI/Sources/HecateUI", "App/Mac", "App/iOS"].map { app.appendingPathComponent($0) }
        let tokens = [".font(.system(", "Font.system", ".font(.footnote", ".font(.caption", ".font(.caption2", ".font(.body",
                      ".font(.callout", ".font(.title", ".font(.headline", ".font(.subheadline", ".font(.largeTitle", ".bold()",
                      ".monospaced()", ".fontDesign", ".fontWeight(", "LookA.text(", "lookAText("]
        let exempt = ["LookAType.swift", "LookAFonts.swift"]
        // Where a banned token is the right call, by file, with how many lines may use it and why.
        // `.fontWeight(` only on one run of Text pieces joined with +, whose whole line takes its role from `.textRole`.
        let allowed: [String: [String: Int]] = [
            ".fontWeight(": ["BoardView.swift": 2, "NowNextA.swift": 1, "OrchestratorView.swift": 1],
            // A project's letter tile: the letter is drawn at the tile's scale (9 pt on a 16 pt tile), not a text size.
            "LookA.text(": ["ProjectIcon.swift": 1],
        ]
        var scanned = 0
        var offenders: [String] = []
        var used: [String: [String: Int]] = [:]
        for root in roots {
            let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
            for case let file as URL in walker where file.pathExtension == "swift" && !exempt.contains(file.lastPathComponent) {
                scanned += 1
                let name = file.lastPathComponent
                let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
                for (n, line) in lines.enumerated() where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                    for token in tokens where line.contains(token) {
                        let joinedRun = token != ".fontWeight(" || line.contains("Text(")
                        if let limit = allowed[token]?[name], joinedRun, used[token, default: [:]][name, default: 0] < limit {
                            used[token, default: [:]][name, default: 0] += 1
                        } else {
                            offenders.append("\(name):\(n + 1) \(token)")
                        }
                    }
                }
            }
        }
        #expect(scanned >= 40, "only \(scanned) files scanned")
        #expect(offenders.isEmpty, "\(offenders)")
    }

    @Test func monoWeightsPickTheirFaces() {
        #expect(LookA.monoFace(.regular) == LookAFonts.mono)
        #expect(LookA.monoFace(.medium) == LookAFonts.monoMedium)
        #expect(LookAFonts.resolves(LookAFonts.monoMedium))
    }

    #if os(iOS)
        /// The iPhone path: Font.custom(_:size:relativeTo:) needs the face to exist as a UIFont, and its size follows
        /// the nearest text style's Dynamic Type curve.
        @Test func iPhoneFacesExistAsUIFontsAndScale() {
            LookAFonts.register()
            for face in LookAFonts.all { #expect(UIFont(name: face.postScriptName, size: 13) != nil) }
            let large = UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13, compatibleWith: UITraitCollection(preferredContentSizeCategory: .large))
            let big = UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 13, compatibleWith: UITraitCollection(preferredContentSizeCategory: .accessibilityLarge))
            #expect(large == 13 && big > 13)
            #expect(LookA.scale(size: 13, dynamicType: .accessibility2) > 1)
        }
    #endif

    @Test func noScaleOnTheMacAndAtTheDefaultSize() {
        #expect(LookA.scale(size: 13, dynamicType: .large) == 1)
    }

    /// The glyphs a line of text draws in a font, in order.
    private func glyphs(_ text: String, _ font: CTFont) -> [CGGlyph] {
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [kCTFontAttributeName as NSAttributedString.Key: font]))
        var out: [CGGlyph] = []
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            var g = [CGGlyph](repeating: 0, count: CTRunGetGlyphCount(run))
            CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &g)
            out += g
        }
        return out
    }

    /// Code draws `!=`, `->`, `<=` and `===` as the characters typed: each glyph is the one its character draws alone.
    /// Plain JetBrains Mono joins them (`!=` as `≠`), which is what the check shows it is testing.
    @Test func codeDrawsNoLigatures() {
        LookAFonts.register()
        let plain = CTFontCreateWithName(LookAFonts.mono.postScriptName as CFString, 13, nil)
        let code = LookA.codeFont(LookAFonts.mono, size: 13)
        #expect(CTFontCopyPostScriptName(code) as String == LookAFonts.mono.postScriptName)
        for pair in ["!=", "->", "<=", "==="] {
            let alone = pair.flatMap { glyphs(String($0), code) }
            #expect(glyphs(pair, code) == alone, "\(pair) drew joined")
        }
        #expect(glyphs("!=", plain) != "!=".flatMap { glyphs(String($0), plain) }, "the plain face joins !=")
    }
}
