#if os(macOS)
    import AppKit
    import Observation

    /// A new build waiting beside the running app. app/scripts/build-mac.sh never replaces a running Hecate: it
    /// stages the new copy as `.Hecate.app.staged` next to it. The app notices, says "New version ready", and swaps
    /// it in when he restarts it from that line, when he quits, or at the next launch before a window opens.
    @MainActor @Observable public final class AppUpdate {
        public static let shared = AppUpdate(app: Bundle.main.bundleURL)

        /// The quiet line the sidebar foot and the menu bar menu show while one is ready.
        public static let line = "New version ready: restart to load it"

        /// Whether a complete new build is staged beside this copy.
        public private(set) var ready = false

        let app: URL
        private var timer: Timer?
        private static let checkEvery: TimeInterval = 15

        init(app: URL) {
            self.app = app
        }

        /// Where build-mac.sh stages a new build of this copy.
        nonisolated static func staged(for app: URL) -> URL {
            app.deletingLastPathComponent().appendingPathComponent(".\(app.lastPathComponent).staged")
        }

        /// A staged bundle counts only once it is whole (the script renames it into place last).
        nonisolated static func isComplete(_ bundle: URL) -> Bool {
            let fm = FileManager.default
            return fm.fileExists(atPath: bundle.appendingPathComponent("Contents/Info.plist").path)
                && fm.isExecutableFile(atPath: bundle.appendingPathComponent("Contents/MacOS/Hecate").path)
        }

        /// Puts the staged build in this copy's place. Returns whether it did; on a failure the old copy stays.
        @discardableResult
        nonisolated static func swapIn(_ app: URL) -> Bool {
            let staged = staged(for: app)
            guard isComplete(staged) else { return false }
            let fm = FileManager.default
            let old = app.deletingLastPathComponent().appendingPathComponent(".\(app.lastPathComponent).old")
            try? fm.removeItem(at: old)
            do {
                try fm.moveItem(at: app, to: old)
            } catch {
                return false
            }
            do {
                try fm.moveItem(at: staged, to: app)
            } catch {
                try? fm.moveItem(at: old, to: app)
                return false
            }
            try? fm.removeItem(at: old)
            return true
        }

        /// At launch, before any window: a staged build replaces this copy and starts in its place. Returns whether
        /// it did, in which case this process should end at once.
        public nonisolated static func takeStagedAtLaunch() -> Bool {
            let app = Bundle.main.bundleURL
            // Another copy of this same app is running: its bundle isn't moved from under it; that copy swaps on quit.
            guard !otherCopyRunning(app), swapIn(app) else { return false }
            relaunch(app)
            return true
        }

        nonisolated static func otherCopyRunning(_ app: URL) -> Bool {
            let me = getpid()
            return NSWorkspace.shared.runningApplications.contains {
                $0.processIdentifier != me && $0.bundleURL?.resolvingSymlinksInPath().path == app.resolvingSymlinksInPath().path
            }
        }

        /// Watches for a staged build, and swaps one in when the app quits.
        public func start() {
            guard timer == nil else { return }
            check()
            timer = Timer.scheduledTimer(withTimeInterval: Self.checkEvery, repeats: true) { _ in
                MainActor.assumeIsolated { AppUpdate.shared.check() }
            }
            NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: nil) { [app] _ in
                // Only now, as it quits: the running copy is never moved while it can still go on running.
                let restart = MainActor.assumeIsolated { AppUpdate.shared.restartAfterQuit }
                if Self.swapIn(app), restart { Self.relaunch(app) }
            }
        }

        func check() {
            let now = Self.isComplete(Self.staged(for: app))
            if now != ready { ready = now }
        }

        /// Set by "Restart": the quit that follows swaps the new build in and opens it.
        private var restartAfterQuit = false

        /// "Restart": this copy quits; as it goes, the new build goes in and starts.
        public func restartNow() {
            check()
            guard ready else { return }
            restartAfterQuit = true
            NSApp.terminate(nil)
        }

        /// Opens a fresh copy of the app at `app` once this one has gone, with the same launch arguments.
        nonisolated static func relaunch(_ app: URL) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/sh")
            // Waits for this process to end (so there's never two menu bar items), then opens the new copy.
            p.arguments = ["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; shift; exec /usr/bin/open -n \"$@\"", "sh", String(getpid()), app.path, "--args"] + CommandLine.arguments.dropFirst()
            try? p.run()
        }
    }
#endif
