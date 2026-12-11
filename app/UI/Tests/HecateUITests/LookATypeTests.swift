import CoreText
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

/// Look A's bundled fonts register and resolve by PostScript name, and the line-height modifier's spacing is the
/// design's line height minus the font's own.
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
        #expect(LookAFonts.resolves(LookAFonts.interRegular))
    }

    @Test func weightsPickTheDesignsFaces() {
        #expect(LookA.face(.regular) == LookAFonts.interRegular)
        #expect(LookA.face(.light) == LookAFonts.interRegular)
        #expect(LookA.face(.medium) == LookAFonts.interMedium)
        #expect(LookA.face(.semibold) == LookAFonts.interSemiBold)
        #expect(LookA.face(.bold) == LookAFonts.interSemiBold)
    }

    @Test func lineSpacingMakesTheDesignsLineHeight() {
        for (face, size, line) in [(LookAFonts.interRegular, 12.0, 16.0), (LookAFonts.interRegular, 13.0, 19.0),
                                   (LookAFonts.interRegular, 15.0, 24.0), (LookAFonts.interMedium, 14.5, 21.0),
                                   (LookAFonts.mono, 12.0, 18.0), (LookAFonts.mono, 11.5, 18.0)] {
            let spacing = LookA.lineSpacing(face: face, size: size, lineHeight: line)
            #expect(abs(spacing + LookA.naturalLineHeight(face, size: size) - line) < 0.0001)
        }
        // Inter's own line height is 1.21 em: at 15 pt the 24 pt line adds about 5.8 pt between lines.
        let message = LookA.lineSpacing(face: LookAFonts.interRegular, size: 15, lineHeight: 24)
        #expect(message > 5.5 && message < 6.1)
    }

    @Test func dynamicTypeGrowsTheLineHeightWithTheText() {
        let base = LookA.lineSpacing(face: LookAFonts.interRegular, size: 13, lineHeight: 19)
        let scaled = LookA.lineSpacing(face: LookAFonts.interRegular, size: 13, lineHeight: 19, scale: 1.5)
        #expect(abs(scaled - base * 1.5) < 0.0001)
    }

    /// The mapping both platforms share: every weight and every text role lands on a registered Inter or JetBrains
    /// Mono face. (The iPhone's render tests draw the Mac path, so this is what pins the iPhone to Inter.)
    @Test func everyWeightAndRoleResolvesToABundledFace() {
        for (weight, name) in [(Font.Weight.regular, "Inter-Regular"), (.medium, "Inter-Medium"), (.semibold, "Inter-SemiBold"), (.bold, "Inter-SemiBold")] {
            #expect(LookA.textFace(weight)?.postScriptName == name)
        }
        for role in TextRole.allCases {
            let (size, line) = LookA.role(role)
            #expect(size >= 10 && size <= 26 && line > size)
        }
        #expect(LookA.line(12) == 16 && LookA.line(12.5) == 17 && LookA.line(13) == 18 && LookA.line(14) == 20 && LookA.line(15) == 22)
    }

    /// The Mac keeps SharedUI's Mac sizes for its roles; the iPhone takes the drawings' sizes.
    @Test func rolesKeepEachPlatformsSizes() {
        #if os(macOS)
            #expect(LookA.role(.callout).size == 12 && LookA.role(.secondary).size == 11)
            #expect(LookA.role(.footnote).size == 10 && LookA.role(.caption).size == 10 && LookA.role(.fine).size == 10)
        #else
            #expect(LookA.role(.callout).size == 14 && LookA.role(.footnote).size == 13 && LookA.role(.fine).size == 11)
        #endif
    }

    @Test func naturalLineHeightIsCachedAndStable() {
        let a = LookA.naturalLineHeight(LookAFonts.interRegular, size: 13)
        #expect(a == LookA.naturalLineHeight(LookAFonts.interRegular, size: 13))
        #expect(a > 13 && a < 17)
    }

    /// No look-A screen takes its type from SF: the SharedUI roles and system fonts are all behind LookAType.swift.
    /// Scans every Swift file of the UI package and both apps, comment lines aside.
    @Test func noSourceFileDrawsSystemFonts() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        let roots = ["UI/Sources/HecateUI", "App/Mac", "App/iOS"].map { app.appendingPathComponent($0) }
        let tokens = [".textRole(", ".font(.system(", "Font.system", ".font(.footnote", ".font(.caption", ".font(.caption2", ".font(.body",
                      ".font(.callout", ".font(.title", ".font(.headline", ".font(.subheadline", ".font(.largeTitle", ".fontWeight(", ".bold()",
                      ".monospaced()", ".fontDesign"]
        let exempt = ["LookAType.swift", "LookAFonts.swift"]
        var scanned = 0
        var offenders: [String] = []
        for root in roots {
            let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
            for case let file as URL in walker where file.pathExtension == "swift" && !exempt.contains(file.lastPathComponent) {
                scanned += 1
                let lines = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
                for (n, line) in lines.enumerated() where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                    for token in tokens where line.contains(token) { offenders.append("\(file.lastPathComponent):\(n + 1) \(token)") }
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
