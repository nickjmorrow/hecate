import SharedUI
import SwiftUI

/// What a project shows as its icon, in this order: the SF Symbol he picked, else the app icon the hub found in its
/// folder, else a tile with the first letter of its name in a colour that stays the same for the project.
public enum ProjectIcon: Equatable, Sendable {
    case symbol(String)
    case app
    case letter(Character, tile: Int)

    public static func of(_ p: ProjectRow) -> ProjectIcon {
        if let symbol = p.icon, !symbol.isEmpty { return .symbol(symbol) }
        if p.appIcon == true { return .app }
        return .letter(firstLetter(p.name), tile: tile(for: p.id))
    }

    /// The name's first letter or digit, upper case ("?" for a name with neither).
    public static func firstLetter(_ name: String) -> Character {
        name.first { $0.isLetter || $0.isNumber }.map { Character($0.uppercased()) } ?? "?"
    }

    /// Which palette colour a project id gets: a fixed hash (FNV-1a over the UTF-8 bytes; Swift's own hashing changes
    /// from one launch to the next), so a project keeps its colour on every device and every launch.
    public static func tile(for id: String) -> Int {
        var h: UInt32 = 2_166_136_261
        for byte in id.utf8 {
            h ^= UInt32(byte)
            h = h &* 16_777_619
        }
        return Int(h % UInt32(palette.count))
    }

    /// Eight mid-tone colours that sit quietly on the dark sidebar, each with the light letter on it readable: the
    /// .hecate theme's project extras.
    static let palette: [ThemeExtra] = ["projectBlue", "projectGreen", "projectRust", "projectPlum",
                                        "projectOchre", "projectTeal", "projectRose", "projectGrey"].map(ThemeExtra.init)
}

public extension ProjectRow {
    /// The name the app's icon is cached under: it changes when the file does (the hub sends its modification time).
    var appIconKey: String? { appIcon == true ? "\(id)@\(Int(appIconAt ?? 0))" : nil }
}

/// The app icons fetched so far, by `appIconKey`.
@MainActor final class AppIconCache {
    static let shared = AppIconCache()
    private var images: [String: Data] = [:]

    func data(for key: String) -> Data? { images[key] }

    func load(_ p: ProjectRow, from client: HubClient?) async -> Data? {
        guard let key = p.appIconKey else { return nil }
        if let data = images[key] { return data }
        guard let client, let data = try? await client.appIcon(project: p.id, at: p.appIconAt), Self.image(data) != nil else { return nil }
        images[key] = data
        return data
    }

    func clear() { images = [:] }

    /// Puts a picture in the cache (for tests and previews, which have no hub).
    func seed(_ key: String, _ data: Data) { images[key] = data }

    /// The picture the bytes make (nil when they are not an image).
    static func image(_ data: Data) -> Image? {
        #if os(macOS)
            NSImage(data: data).map { Image(nsImage: $0) }
        #else
            UIImage(data: data).map { Image(uiImage: $0) }
        #endif
    }
}

/// A project's icon at the sidebar's size: 16 pt wide and 14 pt high, as tall as the SF Symbol it replaces, so a row is
/// no taller for it. `scale` draws the same icon larger (a title bar's 1.4).
struct ProjectIconA: View {
    @Environment(HubStore.self) private var store
    let project: ProjectRow
    var scale: CGFloat = 1
    @State private var fetched: Data?

    static let side: CGFloat = 14
    /// The size beside a title in a header, on the Mac and on the iPhone.
    static let titleScale: CGFloat = 1.4
    private var side: CGFloat { Self.side * scale }

    var body: some View {
        content
            .frame(width: 16 * scale, height: side)
            .accessibilityHidden(true)
            .task(id: project.appIconKey) {
                fetched = nil
                guard ProjectIcon.of(project) == .app else { return }
                fetched = await AppIconCache.shared.load(project, from: store.client)
            }
    }

    @ViewBuilder private var content: some View {
        switch ProjectIcon.of(project) {
        case let .symbol(name):
            Image(systemName: name).font(LookA.icon(11 * scale)).foregroundStyle(LookA.secondary)
        case .app:
            // The letter tile stands in until the picture arrives (or when the hub cannot give it).
            if let data = fetched ?? project.appIconKey.flatMap({ AppIconCache.shared.data(for: $0) }), let image = AppIconCache.image(data) {
                image.resizable().interpolation(.high).scaledToFit().frame(width: side, height: side)
                    .clipShape(.rect(cornerRadius: Radius.xs * scale, style: .continuous))
            } else {
                tile(project)
            }
        case .letter:
            tile(project)
        }
    }

    private func tile(_ p: ProjectRow) -> some View {
        Text(String(ProjectIcon.firstLetter(p.name))).font(LookA.text(9 * scale, .semibold)).foregroundStyle(LookA.white)
            .frame(width: side, height: side)
            .background(ProjectIcon.palette[ProjectIcon.tile(for: p.id)], in: .rect(cornerRadius: Radius.xs * scale, style: .continuous))
    }
}
