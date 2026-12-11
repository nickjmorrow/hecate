import CoreText
import Foundation
import SharedUI
import SwiftUI

/// Look A's type, copied 1:1 from design/juice/orch-a.html: Inter and JetBrains Mono (bundled, see LookAFonts.swift)
/// at the CSS's font-size and line-height. The Mac draws the design's fixed point sizes (it has no Dynamic Type); the
/// iPhone keeps each size but scales it with the nearest text style, so it follows Dynamic Type. If a face did not
/// register, the text is SF at the same size. The one place look A calls the font API; listed as excluded in
/// lint/suppressions.allow.
extension LookA {
    /// The face a weight draws in: the designs use 400, 500 and 600; anything lighter is 400, anything heavier 600.
    static func face(_ weight: Font.Weight) -> LookAFonts.Face {
        switch weight {
        case .medium: LookAFonts.interMedium
        case .semibold, .bold, .heavy, .black: LookAFonts.interSemiBold
        default: LookAFonts.interRegular
        }
    }

    /// The Inter face for a weight, or nil when it did not register (the caller then draws SF).
    static func textFace(_ weight: Font.Weight) -> LookAFonts.Face? {
        let face = face(weight)
        return LookAFonts.resolves(face) ? face : nil
    }

    /// Inter at a drawn size (the CSS's font-size).
    static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        guard let face = textFace(weight) else { return fallback(size, weight, .default) }
        return custom(face, size)
    }

    /// The JetBrains Mono face for a weight: the designs use 400 and 500, so anything medium or heavier is Medium.
    static func monoFace(_ weight: Font.Weight = .regular) -> LookAFonts.Face {
        switch weight {
        case .medium, .semibold, .bold, .heavy, .black: LookAFonts.monoMedium
        default: LookAFonts.mono
        }
    }

    /// JetBrains Mono at a drawn size.
    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        let face = monoFace(weight)
        guard LookAFonts.resolves(face) else { return fallback(size, weight, .monospaced) }
        return custom(face, size)
    }

    /// JetBrains Mono with its programming ligatures off, for code: `!=`, `->` and `<=` stay the characters typed
    /// instead of drawing as `≠` or an arrow. Sized as `mono` is; on iPhone grown by the Dynamic Type setting given.
    static func code(_ size: CGFloat, _ weight: Font.Weight = .regular, dynamicType: DynamicTypeSize = .large) -> Font {
        let face = monoFace(weight)
        guard LookAFonts.resolves(face) else { return fallback(size, weight, .monospaced) }
        return Font(codeFont(face, size: size * scale(size: size, dynamicType: dynamicType)))
    }

    /// The face with its ligature features (`calt`, where JetBrains Mono keeps them, `liga` and `dlig`) turned off.
    static func codeFont(_ face: LookAFonts.Face, size: CGFloat) -> CTFont {
        let off: [[CFString: Any]] = ["calt", "liga", "dlig"].map { [kCTFontOpenTypeFeatureTag: $0, kCTFontOpenTypeFeatureValue: 0] }
        let attributes: [CFString: Any] = [kCTFontNameAttribute: face.postScriptName, kCTFontFeatureSettingsAttribute: off]
        return CTFontCreateWithFontDescriptor(CTFontDescriptorCreateWithAttributes(attributes as CFDictionary), size, nil)
    }

    /// A large symbol (an empty state's picture), SF at a fixed size.
    static func glyph(_ size: CGFloat) -> Font { .system(size: size, weight: .light) }

    /// SF when a face is missing: fixed on the Mac, the nearest text style on iPhone so it still follows Dynamic Type.
    private static func fallback(_ size: CGFloat, _ weight: Font.Weight, _ design: Font.Design) -> Font {
        #if os(macOS)
            .system(size: size, weight: weight, design: design)
        #else
            .system(style(size), design: design, weight: weight)
        #endif
    }

    private static func custom(_ face: LookAFonts.Face, _ size: CGFloat) -> Font {
        #if os(macOS)
            .custom(face.postScriptName, fixedSize: size)
        #else
            .custom(face.postScriptName, size: size, relativeTo: style(size))
        #endif
    }

    /// A symbol at the drawing's icon size (SF Symbols, so SF whatever the text face is).
    static func icon(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        #if os(macOS)
            .system(size: size, weight: weight)
        #else
            .system(style(size), weight: weight)
        #endif
    }

    #if !os(macOS)
        /// The text style nearest a drawn size on iPhone.
        static func style(_ size: CGFloat) -> Font.TextStyle {
            switch size {
            case 16...: .callout
            case 14...: .subheadline
            case 13...: .footnote
            case 12...: .caption
            default: .caption2
            }
        }
    #endif

    // MARK: Line height

    private struct MetricKey: Hashable {
        let face: LookAFonts.Face
        let size: CGFloat
    }

    private static let metricLock = NSLock()
    private static var metrics: [MetricKey: CGFloat] = [:]

    /// The line height CoreText gives a face at a size, which is what SwiftUI lays a line out in before lineSpacing.
    /// Cached per face and size: the modifier asks on every layout.
    static func naturalLineHeight(_ face: LookAFonts.Face, size: CGFloat) -> CGFloat {
        let key = MetricKey(face: face, size: size)
        metricLock.lock()
        defer { metricLock.unlock() }
        if let known = metrics[key] { return known }
        let font: CTFont = LookAFonts.resolves(face)
            ? CTFontCreateWithName(face.postScriptName as CFString, size, nil)
            : CTFontCreateUIFontForLanguage(.system, size, nil) ?? CTFontCreateWithName("Helvetica" as CFString, size, nil)
        let height = CTFontGetAscent(font) + CTFontGetDescent(font) + CTFontGetLeading(font)
        metrics[key] = height
        return height
    }

    /// The line height the designs most often give a drawn size on a single-line element (the CSS pairs: 11-12 on 16,
    /// 12.5 on 17, 13 on 18, 13.5-14 on 20, 14.5 on 21, 15-16 on 22). Where a design differs (13 on 19 in running
    /// text, 12 on 18 in help text) the call site gives its own line.
    static func line(_ size: CGFloat) -> CGFloat {
        switch size {
        case ..<12.5: 16
        case ..<13: 17
        case ..<13.5: 18
        case ..<14.5: 20
        case ..<15: 21
        case ..<17: 22
        default: (size * 1.4).rounded()
        }
    }

    /// The size and line height look A draws a SharedUI text role at, so a screen written in roles (the iPhone's chat
    /// list, the B1 pages) shows Inter. On iPhone the drawings' sizes: 14/20 rows, 13/18 notes, 12/16 meta, 11/16 fine
    /// print; on the Mac SharedUI's own (callout 12, secondary 11, the small roles 10).
    static func role(_ role: TextRole) -> (size: CGFloat, line: CGFloat) {
        #if os(macOS)
            // SharedUI's Mac sizes, in Inter: the Mac screens keep the size they had.
            switch role.style {
            case .largeTitle: (26, 32)
            case .title: (22, 28)
            case .title2: (17, 24)
            case .title3: (15, 20)
            case .callout: (12, 16)
            case .subheadline: (11, 16)
            case .footnote, .caption, .caption2: (10, 14)
            default: (13, 18)
            }
        #else
            switch role {
            case .footnote, .figureFootnote: (13, 18)
            case .caption, .columnHeader, .figureSmall: (12, 16)
            case .fine, .label: (11, 16)
            default: (14, 20)
            }
        #endif
    }

    /// The `lineSpacing` that makes lines the design's `lineHeight` apart: lineHeight - the font's own line height.
    /// `scale` is how far Dynamic Type has grown the text (1 on the Mac), which grows the CSS line height with it.
    static func lineSpacing(face: LookAFonts.Face, size: CGFloat, lineHeight: CGFloat, scale: CGFloat = 1) -> CGFloat {
        scale * (lineHeight - naturalLineHeight(face, size: size))
    }

    /// How much the current Dynamic Type setting scales a drawn size (1 on the Mac).
    static func scale(size: CGFloat, dynamicType: DynamicTypeSize) -> CGFloat {
        #if os(macOS)
            1
        #else
            UIFontMetrics(forTextStyle: uiStyle(size))
                .scaledValue(for: size, compatibleWith: UITraitCollection(preferredContentSizeCategory: dynamicType.contentSizeCategory)) / size
        #endif
    }

    #if !os(macOS)
        private static func uiStyle(_ size: CGFloat) -> UIFont.TextStyle {
            switch style(size) {
            case .callout: .callout
            case .subheadline: .subheadline
            case .footnote: .footnote
            case .caption: .caption1
            default: .caption2
            }
        }
    #endif
}

#if !os(macOS)
    import UIKit

    private extension DynamicTypeSize {
        var contentSizeCategory: UIContentSizeCategory {
            switch self {
            case .xSmall: .extraSmall
            case .small: .small
            case .medium: .medium
            case .large: .large
            case .xLarge: .extraLarge
            case .xxLarge: .extraExtraLarge
            case .xxxLarge: .extraExtraExtraLarge
            case .accessibility1: .accessibilityMedium
            case .accessibility2: .accessibilityLarge
            case .accessibility3: .accessibilityExtraLarge
            case .accessibility4: .accessibilityExtraExtraLarge
            case .accessibility5: .accessibilityExtraExtraExtraLarge
            @unknown default: .large
            }
        }
    }
#endif

/// Sets a look A text style's line height: lineSpacing is lineHeight minus the font's own, and the first and last
/// line get half of that as padding, because CSS puts half the leading above the first line and below the last
/// (SwiftUI only puts spacing between lines). With the font as well when `font` is given.
private struct LookALine: ViewModifier {
    var face: LookAFonts.Face
    var size: CGFloat
    var lineHeight: CGFloat
    var font: Font?
    /// Code's weight: the font is then `LookA.code`, made here so a Dynamic Type change redraws it.
    var codeWeight: Font.Weight?
    @Environment(\.dynamicTypeSize) private var dynamicType

    func body(content: Content) -> some View {
        let gap = LookA.lineSpacing(face: face, size: size, lineHeight: lineHeight, scale: LookA.scale(size: size, dynamicType: dynamicType))
        if let codeWeight {
            content.font(LookA.code(size, codeWeight, dynamicType: dynamicType)).lineSpacing(gap).padding(.vertical, gap / 2)
        } else if let font {
            content.font(font).lineSpacing(gap).padding(.vertical, gap / 2)
        } else {
            content.lineSpacing(gap).padding(.vertical, gap / 2)
        }
    }
}

extension View {
    /// Inter at a drawn size on the design's line height (CSS `font-size` and `line-height`).
    func lookAText(_ size: CGFloat, _ weight: Font.Weight = .regular, line: CGFloat) -> some View {
        modifier(LookALine(face: LookA.face(weight), size: size, lineHeight: line, font: LookA.text(size, weight)))
    }

    /// JetBrains Mono at a drawn size on the design's line height.
    func lookAMono(_ size: CGFloat, _ weight: Font.Weight = .regular, line: CGFloat) -> some View {
        modifier(LookALine(face: LookA.monoFace(weight), size: size, lineHeight: line, font: LookA.mono(size, weight)))
    }

    /// Code (a reply's fenced block): JetBrains Mono with its ligatures off, on the design's line height.
    func lookACode(_ size: CGFloat, _ weight: Font.Weight = .regular, line: CGFloat) -> some View {
        modifier(LookALine(face: LookA.monoFace(weight), size: size, lineHeight: line, codeWeight: weight))
    }

    /// Inter at the size and line height look A draws a text role in (see `LookA.role`), at the role's own weight
    /// unless one is given.
    @ViewBuilder
    func lookARole(_ role: TextRole, _ weight: Font.Weight? = nil) -> some View {
        let (size, line) = LookA.role(role)
        if role.isFigure {
            lookAText(size, weight ?? role.weight, line: line).monospacedDigit()
        } else {
            lookAText(size, weight ?? role.weight, line: line)
        }
    }

    /// JetBrains Mono at a text role's drawn size.
    func lookARoleMono(_ role: TextRole) -> some View {
        let (size, line) = LookA.role(role)
        return lookAMono(size, line: line)
    }

    /// Only the line height, for text whose runs set their own fonts (Text pieces joined with +).
    func lookALine(_ size: CGFloat, _ weight: Font.Weight = .regular, line: CGFloat) -> some View {
        modifier(LookALine(face: LookA.face(weight), size: size, lineHeight: line, font: nil))
    }
}
