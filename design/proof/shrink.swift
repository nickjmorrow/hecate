// Flattens a render onto the window colour, trims the blank rows under it (the test frames are taller than the screens)
// and halves it to 1x, in place.
// Usage: swift design/proof/shrink.swift <file.png>...   (headless: draws into a bitmap, opens nothing)
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

for path in CommandLine.arguments.dropFirst() {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { continue }
    let w = image.width, h = image.height
    var px = [UInt8](repeating: 0, count: w * h * 4)
    let space = CGColorSpaceCreateDeviceRGB()
    let info = CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space, bitmapInfo: info) else { continue }
    // Flatten onto the window colour first: a render can be transparent where the view has no background of its own.
    ctx.setFillColor(CGColor(red: 0x0B / 255.0, green: 0x0E / 255.0, blue: 0x0D / 255.0, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    // The background is the bottom-left pixel; keep rows down to the last one that differs, plus a little margin.
    let bg = Array(px[((h - 1) * w) * 4 ..< ((h - 1) * w) * 4 + 4])
    var last = h - 1
    rows: while last > 0 {
        for x in 0 ..< w {
            let o = (last * w + x) * 4
            if abs(Int(px[o]) - Int(bg[0])) > 2 || abs(Int(px[o + 1]) - Int(bg[1])) > 2 || abs(Int(px[o + 2]) - Int(bg[2])) > 2 {
                break rows
            }
        }
        last -= 1
    }
    let keep = min(h, last + 1 + 24)
    guard let cropped = ctx.makeImage()?.cropping(to: CGRect(x: 0, y: 0, width: w, height: keep)) else { continue }
    let nw = max(1, w / 2), nh = max(1, keep / 2)
    guard let out = CGContext(data: nil, width: nw, height: nh, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info) else { continue }
    out.interpolationQuality = .high
    out.draw(cropped, in: CGRect(x: 0, y: 0, width: nw, height: nh))
    guard let small = out.makeImage(), let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else { continue }
    CGImageDestinationAddImage(dest, small, nil)
    CGImageDestinationFinalize(dest)
}
