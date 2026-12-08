import CoreText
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

    @Test func noScaleOnTheMacAndAtTheDefaultSize() {
        #expect(LookA.scale(size: 13, dynamicType: .large) == 1)
    }
}
