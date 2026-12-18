import SharedUI
import SwiftUI
#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// A picture in a question or one of its answers, fetched from the hub once and fitted to the width it is given.
/// While it loads, or if the hub can't give it, a quiet box of the same shape stands in.
struct PictureView: View {
    @Environment(HubStore.self) private var store
    let id: String
    var maxHeight: CGFloat = 240
    var radius: CGFloat = Radius.control
    var label = "Picture"
    @State private var image: Image?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                image.resizable().scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                    .accessibilityLabel(label)
            } else {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(ThemeColor.field)
                    .overlay {
                        if failed {
                            Image(systemName: "photo.badge.exclamationmark").foregroundStyle(ThemeColor.dim)
                        } else {
                            WaitDotsA().foregroundStyle(ThemeColor.dim)
                        }
                    }
                    .frame(height: maxHeight / 2)
                    .accessibilityLabel(failed ? "\(label) couldn't load" : "Loading \(label.lowercased())")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: maxHeight, alignment: .leading)
        .task(id: id) {
            guard let data = await store.picture(id), let loaded = Self.image(data) else {
                failed = true
                return
            }
            image = loaded
        }
    }

    static func image(_ data: Data) -> Image? {
        #if os(macOS)
            NSImage(data: data).map { Image(nsImage: $0) }
        #else
            UIImage(data: data).map { Image(uiImage: $0) }
        #endif
    }
}
