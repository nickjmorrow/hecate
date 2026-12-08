// Ink metrics of the type samples (weight.ts): swift measure.swift <png13> <png26> <scale>. Prints JSON, lengths in CSS px.
// Light text (#EEE) on the window colour: coverage = (pixel - background) / (#EE - background).
import CoreGraphics
import Foundation
import ImageIO

func load(_ path: String) -> (w: Int, h: Int, lum: [Double]) {
    let url = URL(fileURLWithPath: path)
    let src = CGImageSourceCreateWithURL(url as CFURL, nil)!
    let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
    let w = img.width, h = img.height
    var px = [UInt8](repeating: 0, count: w * h * 4)
    let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    var lum = [Double](repeating: 0, count: w * h)
    for i in 0 ..< w * h {
        lum[i] = (Double(px[i * 4]) + Double(px[i * 4 + 1]) + Double(px[i * 4 + 2])) / 3
    }
    return (w, h, lum)
}

struct Result { var lStem = 0.0, nStem = 0.0, lInk = 0.0, nInk = 0.0, sentInk = 0.0, scale = 1.0 }

func measure(_ path: String, fg: Double, scale: Double) -> Result {
    let (w, h, lum) = load(path)
    let bg = lum[2 * w + 2]
    let cov = lum.map { max(0, min(1, ($0 - bg) / (fg - bg))) }
    // row sums
    var rows = [Double](repeating: 0, count: h)
    for y in 0 ..< h {
        for x in 0 ..< w {
            rows[y] += cov[y * w + x]
        }
    }
    var bands: [(Int, Int)] = []
    var y = 0
    while y < h {
        if rows[y] > 0.3 {
            var e = y; while e + 1 < h && rows[e + 1] > 0.3 {
                e += 1
            }; bands.append((y, e)); y = e + 1
        } else {
            y += 1
        }
    }
    // merge bands separated by < 2 rows (tittle of i etc.)
    var merged: [(Int, Int)] = []
    for b in bands {
        if let l = merged.last, b.0 - l.1 <= 1 {
            merged[merged.count - 1].1 = b.1
        } else {
            merged.append(b)
        }
    }
    guard merged.count >= 3 else { print("bands", merged); return Result() }
    var r = Result(); r.scale = scale
    let (l0, l1) = merged[0], (n0, n1) = merged[1], (s0, s1) = merged[2]
    func ink(_ a: Int, _ b: Int) -> Double {
        (a ... b).reduce(0) { $0 + rows[$1] }
    }
    r.lInk = ink(l0, l1) / 16 / (scale * scale)
    r.nInk = ink(n0, n1) / 16 / (scale * scale)
    r.sentInk = ink(s0, s1) / (scale * scale)
    // stem of l: middle row of the band. n: row at 75% down its band (below the arch).
    let lm = (l0 + l1) / 2
    r.lStem = rows[lm] / 16 / scale
    let nm = n0 + Int(Double(n1 - n0) * 0.75)
    r.nStem = rows[nm] / 32 / scale
    return r
}

let a = CommandLine.arguments
let scale = Double(a[3])!
let fg = 238.0
let r13 = measure(a[1], fg: fg, scale: scale)
let r26 = measure(a[2], fg: fg, scale: scale)
func f(_ v: Double) -> String {
    String(format: "%.3f", v)
}

func obj(_ r: Result) -> String {
    #"{"lStem": \#(f(r.lStem)), "nStem": \#(f(r.nStem)), "lInk": \#(f(r.lInk)), "nInk": \#(f(r.nInk)), "sentenceInk": \#(f(r.sentInk))}"#
}

print(#"{"13": \#(obj(r13)), "26": \#(obj(r26))}"#)
