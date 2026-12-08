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
            #expect(size >= 11 && size <= 14 && line > size)
        }
        #expect(LookA.line(12) == 16 && LookA.line(13) == 18 && LookA.line(14) == 20 && LookA.line(15) == 22)
    }

    @Test func naturalLineHeightIsCachedAndStable() {
        let a = LookA.naturalLineHeight(LookAFonts.interRegular, size: 13)
        #expect(a == LookA.naturalLineHeight(LookAFonts.interRegular, size: 13))
        #expect(a > 13 && a < 17)
    }

    /// No look-A screen takes its type from SF: the SharedUI roles and system fonts are all behind LookAType.swift.
    @Test func noSourceFileDrawsSystemFonts() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/HecateUI")
        var offenders: [String] = []
        for file in try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil) where file.pathExtension == "swift" {
            guard !["LookAType.swift", "LookAFonts.swift"].contains(file.lastPathComponent) else { continue }
            let text = try String(contentsOf: file, encoding: .utf8)
            for token in [".textRole(", ".font(.system(", ".font(.footnote", ".font(.caption", ".font(.body", ".font(.callout", ".fontWeight("]
                where text.contains(token) {
                offenders.append("\(file.lastPathComponent): \(token)")
            }
        }
        #expect(offenders.isEmpty, "\(offenders)")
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
}
