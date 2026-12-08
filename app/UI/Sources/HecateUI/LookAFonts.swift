import CoreText
import Foundation

/// Look A's two typefaces, bundled in HecateUI's resources (SIL Open Font License; the licences sit beside the files):
/// Inter Regular, Medium and SemiBold, and JetBrains Mono Regular, the only weights the Juice drawings use.
/// Registered for this process the first time a font is asked for, so the Mac app, the iPhone app and the test
/// host all get them without an Info.plist entry. If a file is missing or registration fails, `resolves` is false
/// for that face and look A draws SF instead.
enum LookAFonts {
    struct Face: Hashable {
        let postScriptName: String
        let file: String
    }

    static let interRegular = Face(postScriptName: "Inter-Regular", file: "Inter-Regular")
    static let interMedium = Face(postScriptName: "Inter-Medium", file: "Inter-Medium")
    static let interSemiBold = Face(postScriptName: "Inter-SemiBold", file: "Inter-SemiBold")
    static let mono = Face(postScriptName: "JetBrainsMono-Regular", file: "JetBrainsMono-Regular")
    static let all = [interRegular, interMedium, interSemiBold, mono]

    private static func url(_ face: Face) -> URL? {
        Bundle.module.url(forResource: face.file, withExtension: "ttf", subdirectory: "Resources/Fonts")
            ?? Bundle.module.url(forResource: face.file, withExtension: "ttf", subdirectory: "Fonts")
            ?? Bundle.module.url(forResource: face.file, withExtension: "ttf")
    }

    /// The faces that registered, filled once.
    private static let registered: Set<String> = {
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
    static func resolves(_ face: Face) -> Bool {
        guard registered.contains(face.postScriptName) else { return false }
        let font = CTFontCreateWithName(face.postScriptName as CFString, 12, nil)
        return CTFontCopyPostScriptName(font) as String == face.postScriptName
    }
}
