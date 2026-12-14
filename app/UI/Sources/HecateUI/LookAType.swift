import CoreText
import Foundation
import SharedUI
import SwiftUI

/// Look A's type at the design's font-size and line-height (design/juice/orch-a.html): the system font (SF Pro) for
/// text, JetBrains Mono (bundled, see LookAFonts.swift) only for code, paths and hashes. Money and counts are text with
/// `.monospacedDigit()`. The Mac draws the design's fixed point sizes (it has no Dynamic Type); the iPhone draws text in
/// the nearest text style and mono at its size scaled with that style, so both follow Dynamic Type. If the mono face
/// did not register, it is SF Mono at the same size. The one place look A calls the font API; listed as excluded in
/// lint/suppressions.allow.
extension LookA {
    /// The system font at a drawn size (the CSS's font-size).
    static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        _ = renderingSet
        return fallback(size, weight, .default)
    }

    /// The design's text rendering, set once: registering defaults on every call posts a defaults change each time,
    /// which redraws what reads them, which asks for a font again.
    private static let renderingSet: Void = DesignTextRendering.apply()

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

    /// The size code, paths and hashes are drawn at for a text role: the role's Mac size, never under the theme's
    /// 11 pt floor, the same on both platforms (the iPhone's own role sizes made code 30-40% too big). On iPhone the
    /// mono font still grows with Dynamic Type from this size. The one place code is sized.
    static func codeSize(_ role: TextRole) -> CGFloat { max(11, role.size(in: .compact)) }

    /// JetBrains Mono at a text role's code size (`codeSize`).
    static func mono(_ role: TextRole, _ weight: Font.Weight = .regular) -> Font { mono(codeSize(role), weight) }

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

    /// SF (text, or SF Mono when the mono face is missing): fixed on the Mac, the nearest text style on iPhone so it
    /// follows Dynamic Type.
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
        let face: LookAFonts.Face?
        let size: CGFloat
    }

    private static let metricLock = NSLock()
    private static var metrics: [MetricKey: CGFloat] = [:]

    /// The line height CoreText gives a face at a size (nil: the system font), which is what SwiftUI lays a line out
    /// in before lineSpacing. Cached per face and size: the modifier asks on every layout.
    static func naturalLineHeight(_ face: LookAFonts.Face?, size: CGFloat) -> CGFloat {
        let key = MetricKey(face: face, size: size)
        metricLock.lock()
        defer { metricLock.unlock() }
        if let known = metrics[key] { return known }
        let font: CTFont = if let face, LookAFonts.resolves(face) {
            CTFontCreateWithName(face.postScriptName as CFString, size, nil)
        } else {
            CTFontCreateUIFontForLanguage(.system, size, nil) ?? CTFontCreateWithName("Helvetica" as CFString, size, nil)
        }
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

    /// The `lineSpacing` that makes lines the design's `lineHeight` apart: lineHeight - the font's own line height.
    /// `scale` is how far Dynamic Type has grown the text (1 on the Mac), which grows the CSS line height with it.
    static func lineSpacing(face: LookAFonts.Face?, size: CGFloat, lineHeight: CGFloat, scale: CGFloat = 1) -> CGFloat {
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

/// Sets code's font and line height: lineSpacing is lineHeight minus the font's own, and the first and last line get
/// half of that as padding, because CSS puts half the leading above the first line and below the last (SwiftUI only
/// puts spacing between lines). The font is `LookA.code`, made here so a Dynamic Type change redraws it.
private struct LookACodeLine: ViewModifier {
    var weight: Font.Weight
    var size: CGFloat
    var lineHeight: CGFloat
    @Environment(\.dynamicTypeSize) private var dynamicType

    func body(content: Content) -> some View {
        let scale = LookA.scale(size: size, dynamicType: dynamicType)
        let gap = LookA.lineSpacing(face: LookA.monoFace(weight), size: size, lineHeight: lineHeight, scale: scale)
        content.font(LookA.code(size, weight, dynamicType: dynamicType)).lineSpacing(gap).padding(.vertical, gap / 2)
    }
}

extension View {
    /// Code (a reply's fenced block): JetBrains Mono with its ligatures off, on the design's line height.
    func lookACode(_ size: CGFloat, _ weight: Font.Weight = .regular, line: CGFloat) -> some View {
        modifier(LookACodeLine(weight: weight, size: size, lineHeight: line))
    }
}
