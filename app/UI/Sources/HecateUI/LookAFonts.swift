import CoreText
import Foundation

/// Look A's two typefaces, bundled in HecateUI's resources (SIL Open Font License; the licences sit beside the files):
/// Inter Regular, Medium and SemiBold, and JetBrains Mono Regular and Medium, the only weights the Juice drawings use.
/// Registered for this process the first time a font is asked for, so the Mac app, the iPhone app and the test
/// host all get them without an Info.plist entry. If a file is missing or registration fails, `resolves` is false
/// for that face and look A draws SF instead. A missing resource bundle is the same: SF, not a crash.
enum LookAFonts {
    struct Face: Hashable {
        let postScriptName: String
        let file: String
    }

    static let interRegular = Face(postScriptName: "Inter-Regular", file: "Inter-Regular")
    static let interMedium = Face(postScriptName: "Inter-Medium", file: "Inter-Medium")
    static let interSemiBold = Face(postScriptName: "Inter-SemiBold", file: "Inter-SemiBold")
    static let mono = Face(postScriptName: "JetBrainsMono-Regular", file: "JetBrainsMono-Regular")
    static let monoMedium = Face(postScriptName: "JetBrainsMono-Medium", file: "JetBrainsMono-Medium")
    static let all = [interRegular, interMedium, interSemiBold, mono, monoMedium]

    private final class Anchor {}

    /// HecateUI's resource bundle, found without `Bundle.module`, whose generated accessor traps when the bundle is
    /// missing: a broken or hand-copied build then draws SF instead of crashing at launch.
    /// Where it sits: the Mac app's Contents/Resources, the iPhone app's top folder, and under `swift test` either inside
    /// the test bundle's Resources (Xcode 27's SwiftPM) or beside the .xctest in the build folder (older SwiftPM, as on
    /// the CI runner), hence the test bundle's parent folder last.
    private static let bundle: Bundle? = {
        let name = "HecateUI_HecateUI.bundle"
        let hosts = [Bundle.main, Bundle(for: Anchor.self)]
        let inside = hosts.flatMap { [$0.resourceURL, $0.bundleURL, $0.executableURL?.deletingLastPathComponent()] }
        let roots = (inside + [Bundle(for: Anchor.self).bundleURL.deletingLastPathComponent()]).compactMap { $0 }
        for root in roots {
            if let bundle = Bundle(url: root.appendingPathComponent(name)) { return bundle }
        }
        return nil
    }()

    private static func url(_ face: Face) -> URL? {
        guard let bundle else { return nil }
        return bundle.url(forResource: face.file, withExtension: "ttf", subdirectory: "Resources/Fonts")
            ?? bundle.url(forResource: face.file, withExtension: "ttf", subdirectory: "Fonts")
            ?? bundle.url(forResource: face.file, withExtension: "ttf")
    }

    /// The faces that registered, filled once.
    private static let registered: Set<String> = {
        DesignTextRendering.apply()
        var names = Set<String>()
        for face in all {
            guard let url = url(face) else { continue }
            var error: Unmanaged<CFError>?
            let ok = CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error)
            // Already registered (the app asked twice, or a host did) counts as registered.
            let already = error.map { CFErrorGetCode($0.takeRetainedValue()) == CTFontManagerError.alreadyRegistered.rawValue } ?? false
            if ok || already { names.insert(face.postScriptName) }
        }
        return names
    }()

    /// Registers every bundled face (safe to call again).
    static func register() { _ = registered }

    /// Whether the face is registered and CoreText finds it by its PostScript name.
    static func resolves(_ face: Face) -> Bool { resolved.contains(face.postScriptName) }

    /// The registered faces CoreText finds by PostScript name, checked once.
    private static let resolved: Set<String> = Set(all.map(\.postScriptName).filter { name in
        guard registered.contains(name) else { return false }
        return CTFontCopyPostScriptName(CTFontCreateWithName(name as CFString, 12, nil)) as String == name
    })
}

/// How the Juice designs' text is drawn, so the built text is as heavy as the design's. The designs set
/// `-webkit-font-smoothing: antialiased` (design/juice/*.html), which draws a font's outlines as they are. A Mac app's
/// text goes through CoreGraphics' font smoothing, which thickens the stems: measured on Inter Regular at 13 pt, a stem
/// of 1.44 px against the design's 1.14 px (+26%) and 30% more ink; at 26 pt, +13%. Turning smoothing off for this process
/// (the per-app `AppleFontSmoothing` preference, set before the first text is drawn, kept in memory only) gave 1.143 px,
/// the design's. iOS draws no such thickening, so only the Mac needs it.
public enum DesignTextRendering {
    /// Safe to call again; call before any text is drawn (the app's launch does, and the first Look A font does).
    public static func apply() {
        #if os(macOS)
            // design/proof/weight.ts sets this to draw the same samples with the Mac's smoothing left on, for the "before" figures.
            if ProcessInfo.processInfo.environment["HECATE_FONT_SMOOTHING"] != nil { return }
            UserDefaults.standard.register(defaults: ["AppleFontSmoothing": 0])
        #endif
    }
}
