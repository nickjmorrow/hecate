#if os(macOS)
    import SwiftUI

    /// Look A's type, copied 1:1 from design/juice/orch-a.html: fixed point sizes, as the Mac draws them (it has no
    /// Dynamic Type). The one place look A calls the font API; listed as excluded in lint/suppressions.allow.
    extension LookA {
        /// 15 on 24 for messages, 14 on 20 for rows, 12 on 16 for meta (the CSS's font-size / line-height).
        static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
        static func mono(_ size: CGFloat) -> Font { .system(size: size, design: .monospaced) }
        /// A symbol at the drawing's icon size.
        static func icon(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
    }
#endif
