import SwiftUI

/// Look A's type, copied 1:1 from design/juice/orch-a.html. The Mac draws the design's fixed point sizes (it has no
/// Dynamic Type); the iPhone maps each size to the nearest text style so it follows Dynamic Type. The one place look A
/// calls the font API; listed as excluded in lint/suppressions.allow.
extension LookA {
    /// 15 on 24 for messages, 14 on 20 for rows, 12 on 16 for meta (the CSS's font-size / line-height).
    static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        #if os(macOS)
            .system(size: size, weight: weight)
        #else
            .system(style(size), weight: weight)
        #endif
    }

    static func mono(_ size: CGFloat) -> Font {
        #if os(macOS)
            .system(size: size, design: .monospaced)
        #else
            .system(style(size), design: .monospaced)
        #endif
    }

    /// A symbol at the drawing's icon size.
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
}
