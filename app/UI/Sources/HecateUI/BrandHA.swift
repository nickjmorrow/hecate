import SwiftUI

/// Juice's brand mark: a plain "h" (a stem and one arch), drawn on its 24 by 28 grid.
struct BrandHA: Shape {
    func path(in rect: CGRect) -> Path {
        let k = min(rect.width / 24, rect.height / 28)
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * k, y: rect.minY + y * k) }
        var p = Path()
        p.move(to: pt(7, 4))
        p.addLine(to: pt(7, 22))
        p.move(to: pt(7, 15))
        p.addCurve(to: pt(12, 10), control1: pt(7, 11.8), control2: pt(9.4, 10))
        p.addCurve(to: pt(16.5, 15), control1: pt(14.6, 10), control2: pt(16.5, 11.8))
        p.addLine(to: pt(16.5, 20))
        p.addCurve(to: pt(19.5, 23.5), control1: pt(16.5, 22.2), control2: pt(17.7, 23.5))
        return p
    }
}
