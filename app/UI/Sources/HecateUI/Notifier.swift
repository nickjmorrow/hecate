#if os(macOS)
    import AppKit
    import UserNotifications

    /// A Mac notification for each question or approval that starts waiting on him while Hecate isn't in front, with
    /// no sound. A click opens the Inbox; answering an item (here or on another device) takes its notification away.
    /// macOS asks him once whether Hecate may notify him; if he says no, nothing is shown and nothing is worked around.
    @MainActor public final class Notifier: NSObject, UNUserNotificationCenterDelegate {
        public static let shared = Notifier()

        /// The open items already seen; nil until the first refresh, whose items are history and never announced.
        private var seen: Set<String>?
        private var asked = false
        /// Opens the Inbox in the window, set by the window; with none, the hecate:// link does it.
        var openInbox: (() -> Void)?

        /// At launch, before anything is clicked: a click on a notification from an earlier run lands here.
        public static func setUp() {
            UNUserNotificationCenter.current().delegate = shared
        }

        /// The items to announce: open ones not seen before, except from a project he has made inactive or archived.
        /// Before the first refresh, none.
        nonisolated static func fresh(_ open: [InboxItem], seen: Set<String>?, resting: Set<String> = []) -> [InboxItem] {
            guard let seen else { return [] }
            return open.filter { $0.status == .open && !seen.contains($0.id) && !resting.contains($0.projectId) }
        }

        /// The notification's words: which project, what kind, and the question itself.
        nonisolated static func words(_ item: InboxItem, project: String?) -> (title: String, body: String) {
            let who = project ?? item.projectId
            return (item.kind == .approval ? "\(who) needs your OK" : "\(who) asks", item.title)
        }

        /// Called with the inbox on every refresh.
        func heard(_ open: [InboxItem], resting: Set<String> = [], projectName: (String) -> String?) {
            // Off for a run on stand-in data (`-hecate.notify NO`), so it never asks or shows anything.
            guard UserDefaults.standard.object(forKey: "hecate.notify") as? Bool ?? true else { return }
            askOnce()
            let center = UNUserNotificationCenter.current()
            let ids = Set(open.map(\.id))
            // Answered or withdrawn since: its notification goes. On the first refresh that includes ones left from
            // an earlier run, answered while the app was closed.
            if let seen {
                let gone = seen.subtracting(ids)
                if !gone.isEmpty { center.removeDeliveredNotifications(withIdentifiers: Array(gone)) }
            } else {
                Task {
                    let left = await center.deliveredNotifications().map(\.request.identifier).filter { !ids.contains($0) }
                    if !left.isEmpty { center.removeDeliveredNotifications(withIdentifiers: left) }
                }
            }
            let new = Self.fresh(open, seen: seen, resting: resting)
            seen = ids
            // Nothing new, or he is looking at Hecate: the badge and the cards say it.
            guard !new.isEmpty, !NSApp.isActive else { return }
            for item in new {
                let (title, body) = Self.words(item, project: projectName(item.projectId))
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.sound = nil
                content.threadIdentifier = item.projectId
                center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil))
            }
        }

        /// macOS asks him once, the first time the app has the inbox; his answer is remembered by macOS.
        private func askOnce() {
            guard !asked else { return }
            asked = true
            let center = UNUserNotificationCenter.current()
            center.delegate = self
            center.requestAuthorization(options: [.alert]) { _, _ in }
        }

        public nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive _: UNNotificationResponse) async {
            await MainActor.run {
                if let open = Notifier.shared.openInbox {
                    NSApp.activate()
                    open()
                } else {
                    MenuBarText.openHere(.inbox)
                }
            }
        }

        public nonisolated func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification) async -> UNNotificationPresentationOptions {
            [] // in front: the app shows it already
        }
    }
#endif
