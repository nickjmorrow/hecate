import SharedUI
import SwiftUI

/// Two large practitioner's diagrams drawn faintly behind a conversation: a great circle low on the left, mostly past
/// the window's edge, and a smaller moon circle high on the right. Decorative only: nothing in it follows a task's state.
///
/// Its rings draw themselves in when the page appears, outer frame first; then the inner rings turn slowly, the next
/// ring the other way and slower, while the outer isolating ring never turns; the four element runes breathe, one
/// bright glint travels the rim, and two banks of mist drift. Under Reduce Motion it is the finished still.
///
/// Cost: it redraws at most 12 times a second while the app is in front, and not at all while the app is in the
/// background or Reduce Motion is on (the TimelineView pauses); its paths are built once at unit size.
struct DiagramBackdropA: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(macOS)
        @Environment(\.controlActiveState) private var activeState
        private var inFront: Bool { activeState != .inactive }
    #else
        @Environment(\.scenePhase) private var scenePhase
        private var inFront: Bool { scenePhase == .active }
    #endif
    @Environment(\.diagramsStill) private var held
    @State private var start = Date.now

    var body: some View {
        let still = reduceMotion || held
        TimelineView(AnimationTimelineSchedule(minimumInterval: DiagramPose.frame, paused: still || !inFront)) { timeline in
            let pose = still ? DiagramPose.still : DiagramPose(at: timeline.date.timeIntervalSince(start))
            Canvas(rendersAsynchronously: true) { ctx, size in DiagramArt.draw(&ctx, size: size, pose: pose) }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct DiagramsStillKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// Holds the diagrams at their finished still, as Reduce Motion does (pixel-comparing tests set it).
    var diagramsStill: Bool {
        get { self[DiagramsStillKey.self] }
        set { self[DiagramsStillKey.self] = newValue }
    }
}

extension View {
    /// The conversation's ground with the diagrams behind its content (they draw under everything, faint).
    func diagramBackdrop() -> some View {
        background {
            DiagramBackdropA()
                .background(LookA.window)
                .ignoresSafeArea()
        }
    }
}

/// Where every moving part is at a moment: how far each ring has drawn in (0 to 1), each group's turn in degrees,
/// the runes' and the centre's brightness, the glint's place on the rim and the mist's drift.
struct DiagramPose: Equatable {
    /// The longest a frame waits: 12 a second, smooth for turns this slow.
    static let frame: TimeInterval = 1.0 / 12
    /// Each ring draws in over this long, the next starting `drawStagger` later (frame, then signs, then detail).
    static let drawEach: TimeInterval = 1.8
    static let drawStagger: TimeInterval = 0.9
    static let rings = 6
    /// When the last ring has finished drawing.
    static var drawn: TimeInterval { drawStagger * Double(rings - 1) + drawEach }

    var drawIn: [Double]
    var ticksTurn: Double
    var scriptTurn: Double
    var pillarsTurn: Double
    var moonTurn: Double
    var moonBlocksTurn: Double
    var runes: [Double]
    var centre: Double
    var glint: Double?
    var halo: Double
    var mist: Double

    /// The finished diagram at rest: everything drawn, nothing turned, resting brightness, no glint.
    static let still = DiagramPose(drawIn: Array(repeating: 1, count: rings), ticksTurn: 0, scriptTurn: 0, pillarsTurn: 0, moonTurn: 0,
                                   moonBlocksTurn: 0, runes: [0.8, 0.8, 0.8, 0.8], centre: 0.85, glint: nil, halo: 0.55, mist: 0)

    init(drawIn: [Double], ticksTurn: Double, scriptTurn: Double, pillarsTurn: Double, moonTurn: Double, moonBlocksTurn: Double, runes: [Double],
         centre: Double, glint: Double?, halo: Double, mist: Double) {
        self.drawIn = drawIn
        self.ticksTurn = ticksTurn
        self.scriptTurn = scriptTurn
        self.pillarsTurn = pillarsTurn
        self.moonTurn = moonTurn
        self.moonBlocksTurn = moonBlocksTurn
        self.runes = runes
        self.centre = centre
        self.glint = glint
        self.halo = halo
        self.mist = mist
    }

    /// `t` seconds after the page appeared.
    init(at t: TimeInterval) {
        let t = max(0, t)
        func eased(_ x: Double) -> Double { let c = min(1, max(0, x)); return c * c * (3 - 2 * c) }
        func wave(_ period: Double, _ offset: Double = 0) -> Double { 0.5 - 0.5 * cos(2 * .pi * (t + offset) / period) }
        func turn(_ period: Double) -> Double { (t / period).truncatingRemainder(dividingBy: 1) * 360 }
        let settled = t >= Self.drawn
        self.init(drawIn: (0..<Self.rings).map { eased((t - Double($0) * Self.drawStagger) / Self.drawEach) },
                  // Gear idle: the inner mechanics turn once in 260 s, the next ring back the other way, slower.
                  ticksTurn: turn(260), scriptTurn: -turn(190), pillarsTurn: turn(300),
                  moonTurn: -turn(150), moonBlocksTurn: turn(220),
                  // Runes breathe in turn, 7 s each, a quarter apart.
                  runes: (0..<4).map { 0.55 + 0.45 * wave(7, Double($0) * 1.75) },
                  centre: 0.7 + 0.3 * wave(11),
                  // One glint laps the rim every 50 s once the frame is drawn.
                  glint: settled ? turn(50) : nil,
                  halo: 0.4 + 0.35 * wave(9),
                  mist: sin(2 * .pi * t / 140))
    }
}

/// The drawing itself, in a unit circle (radius 1), placed and scaled per frame.
enum DiagramArt {
    /// How strong the lines are against the ground: faint, so text over them reads as on the plain ground.
    static let ink = 0.11
    static let mistStrength = 0.07

    // MARK: Paths, built once

    private static func circle(_ r: Double) -> Path { Path(ellipseIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)) }

    private static func polar(_ r: Double, _ deg: Double) -> CGPoint {
        let a = deg * .pi / 180
        return CGPoint(x: r * sin(a), y: -r * cos(a))
    }

    private static func ticks(_ r1: Double, _ r2: Double, count: Int, every: Int = 0, long: Double = 0) -> Path {
        var p = Path()
        for i in 0..<count {
            let deg = Double(i) / Double(count) * 360
            p.move(to: polar(r1, deg))
            p.addLine(to: polar(every > 0 && i % every == 0 ? long : r2, deg))
        }
        return p
    }

    /// One unbroken looping line of "script" round a circle, its end meeting its start.
    private static func script(r: Double, amp: Double, loops: Int) -> Path {
        var p = Path()
        let steps = loops * 9
        for i in 0...steps {
            let t = Double(i) / Double(steps)
            let phi = t * Double(loops) * 2 * .pi
            let env = 0.55 + 0.3 * sin(t * 2 * .pi * 7 + 1.3) + 0.25 * sin(t * 2 * .pi * 17 + 4.1)
            let b = amp * max(0.25, env)
            let deg = t * 360 + (b * 1.25 * sin(phi) / r) * 180 / .pi
            let pt = polar(r + b * cos(phi), deg)
            if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
        }
        p.closeSubpath()
        return p
    }

    /// Support pillars: a short stalk out from a ring to a small open circle, evenly round it.
    private static func pillars(r: Double, count: Int, stalk: Double, node: Double, offset: Double = 0) -> Path {
        var p = Path()
        for i in 0..<count {
            let deg = offset + Double(i) / Double(count) * 360
            p.move(to: polar(r, deg))
            p.addLine(to: polar(r + stalk, deg))
            let c = polar(r + stalk + node, deg)
            p.addEllipse(in: CGRect(x: c.x - node, y: c.y - node, width: 2 * node, height: 2 * node))
        }
        return p
    }

    /// A broken element rune: a triangle with one side stopped short, a dot in the gap, a line beneath; air and
    /// earth carry a bar across. Fire and air point up, water and earth down.
    private static func rune(_ kind: Int, size s: Double) -> (lines: Path, dot: CGPoint) {
        let up = kind == 0 || kind == 1
        let k: Double = up ? 1 : -1
        let top = CGPoint(x: 0, y: -s * k), bl = CGPoint(x: -0.87 * s, y: 0.5 * s * k), br = CGPoint(x: 0.87 * s, y: 0.5 * s * k)
        func at(_ t: Double) -> CGPoint { CGPoint(x: br.x + (top.x - br.x) * t, y: br.y + (top.y - br.y) * t) }
        var p = Path()
        p.move(to: top)
        p.addLine(to: bl)
        p.addLine(to: br)
        p.addLine(to: at(0.62))
        let base = up ? 0.85 * s : 1.3 * s
        p.move(to: CGPoint(x: -0.6 * s, y: base))
        p.addLine(to: CGPoint(x: 0.6 * s, y: base))
        if kind == 1 || kind == 3 {
            p.move(to: CGPoint(x: -0.75 * s, y: 0.05 * s * k))
            p.addLine(to: CGPoint(x: 0.75 * s, y: 0.05 * s * k))
        }
        return (p, at(0.8))
    }

    // The great circle, radius 1: a closed double frame, a tick wheel, a ring of script, six pillars, the inner
    // ring with the four runes, and a counterchanged centre.
    private static let frame = circle(1)
    private static let frameInner = circle(0.92)
    private static let wheel = ticks(0.92, 0.895, count: 96, every: 8, long: 0.865)
    private static let scriptRing = script(r: 0.79, amp: 0.022, loops: 64)
    private static let scriptBounds = circle(0.84).union(circle(0.74))
    private static let pillarRing = circle(0.58).union(pillars(r: 0.58, count: 6, stalk: 0.05, node: 0.024))
    private static let innerRing = circle(0.36).union(circle(0.335)).union(ticks(0.36, 0.40, count: 16))
    private static let runes = (0..<4).map { rune($0, size: 0.052) }
    private static let centreRing = circle(0.13)

    // The moon circle, radius 1: a closed double ring, eight pull-in triangles on its line, eight ticks inward, and
    // a crescent in a faint halo.
    private static let moonFrame = circle(1).union(circle(0.9))
    private static let moonTicks = ticks(0.9, 0.7, count: 8)
    private static let moonBlocks: Path = {
        var p = Path()
        for i in 0..<8 {
            let deg = Double(i) * 45 + 22.5
            p.move(to: polar(1, deg))
            p.addLine(to: polar(1.13, deg - 3.5))
            p.addLine(to: polar(1.13, deg + 3.5))
            p.closeSubpath()
        }
        return p
    }()

    // MARK: Drawing

    static func draw(_ ctx: inout GraphicsContext, size: CGSize, pose: DiagramPose) {
        let short = min(size.width, size.height)
        guard short > 1 else { return }
        drawMist(&ctx, size: size, pose: pose)
        greatCircle(&ctx, at: CGPoint(x: size.width * 0.1, y: size.height * 0.92), radius: max(short * 0.62, 260), pose: pose)
        moonCircle(&ctx, at: CGPoint(x: size.width * 0.9, y: size.height * 0.13), radius: max(short * 0.16, 70), pose: pose)
    }

    private static func drawMist(_ ctx: inout GraphicsContext, size: CGSize, pose: DiagramPose) {
        let banks: [(CGPoint, CGSize, Double)] = [
            (CGPoint(x: size.width * 0.3 + pose.mist * size.width * 0.08, y: size.height * 0.74), CGSize(width: size.width * 0.7, height: size.height * 0.28), 1),
            (CGPoint(x: size.width * 0.7 - pose.mist * size.width * 0.08, y: size.height * 0.3), CGSize(width: size.width * 0.6, height: size.height * 0.22), 0.7),
        ]
        // Each bank is a unit disc stretched into an ellipse, so its gradient fades to nothing exactly at its edge.
        for (centre, extent, weight) in banks {
            var c = ctx
            c.opacity = mistStrength * weight
            c.translateBy(x: centre.x, y: centre.y)
            c.scaleBy(x: extent.width / 2, y: extent.height / 2)
            c.fill(circle(1), with: .radialGradient(Gradient(colors: [Color.white, Color.white.opacity(0)]), center: .zero, startRadius: 0, endRadius: 1))
        }
    }

    /// Strokes a unit path scaled to `r`, so the line keeps its width at any size, trimmed to how far it has drawn.
    private static func stroke(_ ctx: GraphicsContext, _ path: Path, r: Double, turn: Double = 0, width: Double, drawn: Double = 1, alpha: Double = 1) {
        guard drawn > 0 else { return }
        var c = ctx
        c.opacity *= alpha
        c.rotate(by: .degrees(turn))
        let scaled = path.applying(CGAffineTransform(scaleX: r, y: r))
        c.stroke(drawn < 1 ? scaled.trimmedPath(from: 0, to: drawn) : scaled, with: .style(ThemeColor.accent),
                 style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    private static func greatCircle(_ base: inout GraphicsContext, at centre: CGPoint, radius r: Double, pose: DiagramPose) {
        var ctx = base
        ctx.translateBy(x: centre.x, y: centre.y)
        ctx.opacity = ink
        let d = pose.drawIn
        // The outer isolating ring never turns; it is drawn first and heaviest.
        stroke(ctx, frame, r: r, width: 1.8, drawn: d[0])
        stroke(ctx, frameInner, r: r, width: 1, drawn: d[0])
        stroke(ctx, wheel, r: r, turn: pose.ticksTurn, width: 0.9, drawn: d[1])
        stroke(ctx, scriptBounds, r: r, turn: pose.scriptTurn, width: 0.9, drawn: d[2])
        stroke(ctx, scriptRing, r: r, turn: pose.scriptTurn, width: 0.8, drawn: d[2])
        stroke(ctx, pillarRing, r: r, turn: pose.pillarsTurn, width: 1.4, drawn: d[3])
        stroke(ctx, innerRing, r: r, width: 1.1, drawn: d[4], alpha: pose.centre)
        // The four runes at the diagonals, each upright toward its own direction.
        if d[5] > 0 {
            for (i, rune) in runes.enumerated() {
                let deg = Double(i) * 90 + 45
                var c = ctx
                c.opacity *= pose.runes[i] * d[5]
                let at = polar(0.48 * r, deg)
                c.translateBy(x: at.x, y: at.y)
                c.rotate(by: .degrees(deg))
                c.stroke(rune.lines.applying(CGAffineTransform(scaleX: r, y: r)), with: .style(ThemeColor.accent),
                         style: StrokeStyle(lineWidth: 1.3, lineCap: .round, lineJoin: .round))
                let dot = CGPoint(x: rune.dot.x * r, y: rune.dot.y * r)
                let dr = 0.006 * r
                c.fill(Path(ellipseIn: CGRect(x: dot.x - dr, y: dot.y - dr, width: 2 * dr, height: 2 * dr)), with: .style(ThemeColor.accent))
            }
            // The centre: counterchanged halves (not a yin-yang), the disc's left half and the inner disc's right half.
            var c = ctx
            c.opacity *= pose.centre * d[5]
            let cr = 0.13 * r, ir = cr * 0.55
            var halves = Path()
            halves.addArc(center: .zero, radius: cr, startAngle: .degrees(90), endAngle: .degrees(270), clockwise: false)
            halves.closeSubpath()
            var inner = Path()
            inner.addArc(center: .zero, radius: ir, startAngle: .degrees(90), endAngle: .degrees(270), clockwise: false)
            inner.closeSubpath()
            c.fill(halves.subtracting(inner), with: .style(ThemeColor.accent))
            var right = Path()
            right.addArc(center: .zero, radius: ir, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false)
            right.closeSubpath()
            c.fill(right, with: .style(ThemeColor.accent))
            stroke(ctx, centreRing, r: r, width: 1.4, drawn: d[5], alpha: pose.centre)
        }
        // A short bright arc travelling the frame.
        if let glint = pose.glint {
            var c = ctx
            c.opacity = ink * 3
            var arc = Path()
            arc.addArc(center: .zero, radius: 0.96 * r, startAngle: .degrees(glint - 90), endAngle: .degrees(glint - 87), clockwise: false)
            c.stroke(arc, with: .style(ThemeColor.accent), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
        }
    }

    private static func moonCircle(_ base: inout GraphicsContext, at centre: CGPoint, radius r: Double, pose: DiagramPose) {
        var ctx = base
        ctx.translateBy(x: centre.x, y: centre.y)
        // A faint halo behind the crescent, from the lines' own colour.
        var halo = ctx
        halo.opacity = ink * pose.halo
        halo.fill(Path(ellipseIn: CGRect(x: -0.8 * r, y: -0.8 * r, width: 1.6 * r, height: 1.6 * r)),
                  with: .radialGradient(Gradient(colors: [Color.white.opacity(0.6), Color.white.opacity(0)]), center: .zero, startRadius: 0, endRadius: 0.8 * r))
        ctx.opacity = ink * 1.15
        let d = pose.drawIn
        stroke(ctx, moonFrame, r: r, width: 1.4, drawn: d[0])
        stroke(ctx, moonTicks, r: r, turn: pose.moonTurn, width: 1, drawn: d[2])
        stroke(ctx, moonBlocks, r: r, turn: pose.moonBlocksTurn, width: 1, drawn: d[3])
        // The crescent: a disc with an offset disc taken out of it.
        if d[4] > 0 {
            var c = ctx
            c.opacity *= d[4]
            let moon = Path(ellipseIn: CGRect(x: -0.3 * r, y: -0.3 * r, width: 0.6 * r, height: 0.6 * r))
            let bite = Path(ellipseIn: CGRect(x: -0.13 * r, y: -0.36 * r, width: 0.52 * r, height: 0.52 * r))
            c.fill(moon.subtracting(bite), with: .style(ThemeColor.accent))
        }
    }
}
