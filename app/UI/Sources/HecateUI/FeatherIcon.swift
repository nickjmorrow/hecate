import Foundation
import SwiftUI

/// Juice's line icons (Feather, 24 by 24 grid), drawn from the SVG path strings the design uses, so they match 1:1
/// in shape and stroke instead of standing in with SF Symbols. A stroked shape in the current foreground style.
struct FeatherIcon: View {
    enum Name {
        case chat, clock, inbox, more, work, board, costs, how, chevron, paperclip, sendArrow, file, x, terminal, check, info, orchestrator, ideas

        /// The design's paths (circles written as two arcs), in the 24 grid.
        var paths: [String] {
            switch self {
            // Feather's share-2: one node that sends work out to two others.
            case .orchestrator: ["M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0", "M3 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0", "M15 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
                                 "M8.59 13.51l6.83 3.98", "M15.41 6.51l-6.82 3.98"]
            // A lightbulb (the Mac sidebar's SF Symbol "lightbulb"): a thought worth a look.
            case .ideas: ["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.3 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"]
            case .chat: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"]
            case .clock: ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M12 7v5l3 3"]
            case .inbox: ["M22 12h-6l-2 3h-4l-2-3H2",
                          "M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"]
            case .more: ["M3.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0", "M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0",
                         "M17.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0"]
            case .work: ["M9 11l3 3L22 4", "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"]
            case .board: ["M3 3h7v7H3z", "M14 3h7v7h-7z", "M14 14h7v7h-7z", "M3 14h7v7H3z"]
            case .costs: ["M12 1v22", "M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"]
            case .how: ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"]
            case .chevron: ["M9 18l6-6-6-6"]
            case .paperclip: ["M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"]
            case .sendArrow: ["M12 19L12 5", "M5 12l7-7 7 7"]
            case .file: ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M16 13H8", "M16 17H8"]
            case .x: ["M18 6L6 18", "M6 6l12 12"]
            case .terminal: ["M4 17l6-6-6-6", "M12 19h8"]
            case .check: ["M20 6L9 17l-5-5"]
            case .info: ["M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0", "M12 16v-4", "M12 8h.01"]
            }
        }
    }

    let name: Name
    /// The icon's box in points (the design's CSS pixels).
    let size: CGFloat
    /// The design's stroke width on the 24 grid.
    var stroke: CGFloat = 1.75

    var body: some View {
        SVGPathShape(paths: name.paths)
            .stroke(style: StrokeStyle(lineWidth: stroke * size / 24, lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

/// A shape from SVG path strings on a 24 grid (M L H V C A Z, absolute and relative; what the icons use). S, Q, T are not
/// supported: their numbers are skipped, and a command with too few numbers is dropped, so no string can crash or hang it.
struct SVGPathShape: Shape {
    let paths: [String]

    func path(in rect: CGRect) -> Path {
        var out = Path()
        let k = min(rect.width, rect.height) / 24
        for d in paths { SVGPathParser(d, scale: k, origin: rect.origin).draw(into: &out) }
        return out
    }
}

private struct SVGPathParser {
    let tokens: [String]
    let scale: CGFloat
    let origin: CGPoint

    init(_ d: String, scale: CGFloat, origin: CGPoint) {
        var t: [String] = []
        var number = ""
        // A number that is not a finite value (1e999, a lone "-") is dropped; the arity checks cope with the gap.
        func flush() {
            if let v = Double(number), v.isFinite { t.append(number) }
            number = ""
        }
        for ch in d {
            let last = number.last
            let afterExponent = last == "e" || last == "E"
            if ch == "e" || ch == "E", let last, last.isNumber || last == "." {
                number.append(ch) // 1e-5: the exponent belongs to the number
            } else if ch.isLetter {
                flush()
                t.append(String(ch))
            } else if ch == "-" || ch == "+" {
                if afterExponent { number.append(ch) } else { flush(); number = ch == "-" ? "-" : "" }
            } else if ch == " " || ch == "," || ch == "\n" || ch == "\t" {
                flush()
            } else if ch == ".", number.contains(".") || number.contains("e") || number.contains("E") {
                flush()
                number = "."
            } else {
                number.append(ch)
            }
        }
        flush()
        tokens = t
        self.scale = scale
        self.origin = origin
    }

    /// How many numbers a command takes (nil: not supported, so its numbers are skipped).
    private static func arity(_ cmd: String) -> Int? {
        switch cmd.uppercased() {
        case "M", "L": 2
        case "H", "V": 1
        case "C": 6
        case "A": 7
        case "Z": 0
        default: nil
        }
    }

    func draw(into path: inout Path) {
        var i = 0
        var cmd = "M"
        var cur = CGPoint.zero
        var start = CGPoint.zero
        // Clamped to a range far beyond the 24 grid, so sums and squares of them stay finite.
        func num() -> CGFloat { defer { i += 1 }; return CGFloat(min(max(Double(tokens[i]) ?? 0, -1e6), 1e6)) }
        func pt(_ p: CGPoint) -> CGPoint { CGPoint(x: origin.x + p.x * scale, y: origin.y + p.y * scale) }
        func isCommand(_ token: String) -> Bool { token.first?.isLetter ?? false }
        while i < tokens.count {
            if isCommand(tokens[i]) {
                cmd = tokens[i]
                i += 1
                // Z takes nothing: do it now, so a number after it can't make us loop.
                if cmd.uppercased() == "Z" {
                    path.closeSubpath()
                    cur = start
                    continue
                }
            }
            guard let arity = Self.arity(cmd), arity > 0 else {
                i += 1 // numbers with no command to use them, or one we don't support: skip them
                continue
            }
            // Stop at a command that has too few numbers left, rather than reading past the end.
            guard tokens.count - i >= arity, !tokens[i..<(i + arity)].contains(where: isCommand) else {
                i += 1
                continue
            }
            let rel = cmd.first!.isLowercase
            let ox = rel ? cur.x : 0, oy = rel ? cur.y : 0
            switch cmd.uppercased() {
            case "M":
                cur = CGPoint(x: num() + ox, y: num() + oy)
                start = cur
                path.move(to: pt(cur))
                cmd = rel ? "l" : "L"
            case "L":
                cur = CGPoint(x: num() + ox, y: num() + oy)
                path.addLine(to: pt(cur))
            case "H":
                cur = CGPoint(x: num() + ox, y: cur.y)
                path.addLine(to: pt(cur))
            case "V":
                cur = CGPoint(x: cur.x, y: num() + oy)
                path.addLine(to: pt(cur))
            case "C":
                let c1 = CGPoint(x: num() + ox, y: num() + oy), c2 = CGPoint(x: num() + ox, y: num() + oy)
                let e = CGPoint(x: num() + ox, y: num() + oy)
                path.addCurve(to: pt(e), control1: pt(c1), control2: pt(c2))
                cur = e
            default: // "A"
                let rx = num(), ry = num(), rot = num(), large = num() != 0, sweep = num() != 0
                let e = CGPoint(x: num() + ox, y: num() + oy)
                arc(&path, from: cur, rx: rx, ry: ry, rotation: rot, large: large, sweep: sweep, to: e)
                cur = e
            }
        }
    }

    /// An SVG elliptical arc as cubic curves (the standard endpoint to centre conversion).
    private func arc(_ path: inout Path, from p0: CGPoint, rx rx0: CGFloat, ry ry0: CGFloat, rotation: CGFloat, large: Bool, sweep: Bool, to p1: CGPoint) {
        func pt(_ p: CGPoint) -> CGPoint { CGPoint(x: origin.x + p.x * scale, y: origin.y + p.y * scale) }
        var rx = abs(rx0), ry = abs(ry0)
        guard rx.isFinite, ry.isFinite, rx > 1e-6, ry > 1e-6, p0 != p1 else { path.addLine(to: pt(p1)); return }
        let phi = rotation * .pi / 180
        let cp = cos(phi), sp = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy
        let lambda = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry)
        guard lambda.isFinite else { path.addLine(to: pt(p1)); return }
        if lambda > 1 { rx *= lambda.squareRoot(); ry *= lambda.squareRoot() }
        let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var coef = den == 0 ? 0 : max(0, num / den).squareRoot()
        if large == sweep { coef = -coef }
        let cxp = coef * rx * y1 / ry, cyp = -coef * ry * x1 / rx
        let cx = cp * cxp - sp * cyp + (p0.x + p1.x) / 2, cy = sp * cxp + cp * cyp + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            return atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        }
        let t1 = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
        var dt = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
        if !sweep, dt > 0 { dt -= 2 * .pi } else if sweep, dt < 0 { dt += 2 * .pi }
        guard dt.isFinite else { path.addLine(to: pt(p1)); return }
        let n = max(1, min(4, Int((abs(dt) / (.pi / 2)).rounded(.up))))
        let step = dt / CGFloat(n)
        let alpha = 4 / 3 * tan(step / 4)
        var t = t1
        for _ in 0..<n {
            let a0 = t, a1 = t + step
            func point(_ a: CGFloat) -> CGPoint {
                CGPoint(x: cx + rx * cos(a) * cp - ry * sin(a) * sp, y: cy + rx * cos(a) * sp + ry * sin(a) * cp)
            }
            func deriv(_ a: CGFloat) -> CGPoint {
                CGPoint(x: -rx * sin(a) * cp - ry * cos(a) * sp, y: -rx * sin(a) * sp + ry * cos(a) * cp)
            }
            let s = point(a0), e = point(a1), ds = deriv(a0), de = deriv(a1)
            path.addCurve(to: pt(e), control1: pt(CGPoint(x: s.x + alpha * ds.x, y: s.y + alpha * ds.y)),
                          control2: pt(CGPoint(x: e.x - alpha * de.x, y: e.y - alpha * de.y)))
            t = a1
        }
    }
}
