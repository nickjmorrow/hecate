import Foundation
import UserNotifications
#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// What a notification offers, by the shape of the inbox item (Juice design: Yes / No / Open on an approval, one
/// button per option on a short question, Open alone otherwise), and what each button does.
enum NotifyActions {
    /// The category pushes from the hub name: approvals carry Yes / No / Open, a question's options vary so it carries Open only.
    static let approvalCategory = "hecate.approval"
    static let questionCategory = "hecate.question"
    /// A risky item: Deny and Open at most, never Allow, Yes or an option.
    static let riskyCategory = "hecate.risky"
    static let openID = "open"
    static let yesID = "yes"
    static let noID = "no"
    static let titleLimit = 22

    struct Action: Equatable {
        var id: String
        var title: String
        /// Opens the app (a foreground action); the rest answer in the background.
        var foreground: Bool
    }

    struct Plan: Equatable {
        var category: String
        var actions: [Action]
        /// The option labels the action ids "answer.N" stand for, the suggested one first.
        var labels: [String]
    }

    /// What a button means once pressed.
    enum Reply: Equatable {
        case answer(String)
        case open
    }

    static let open = Action(id: openID, title: "Open", foreground: true)

    /// A button's title cut to fit, with an ellipsis.
    static func fit(_ label: String) -> String {
        let t = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.count <= titleLimit ? t : String(t.prefix(titleLimit - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    static func plan(for item: InboxItem) -> Plan {
        // A risky item can't be allowed or answered from a notification: Deny (an approval) and Open only.
        if item.isRisky {
            let deny = item.kind == .approval ? [Action(id: noID, title: "Deny", foreground: false)] : []
            return Plan(category: riskyCategory, actions: deny + [open], labels: [])
        }
        if item.kind == .approval {
            return Plan(category: approvalCategory, actions: [
                Action(id: yesID, title: "Yes", foreground: false), Action(id: noID, title: "No", foreground: false), open,
            ], labels: [])
        }
        guard (2...3).contains(item.options.count) else {
            return Plan(category: questionCategory, actions: [open], labels: [])
        }
        // The usual answer first (the default); a risky question has none, and its buttons keep the same order.
        let ordered = item.answersInOrder
        let labels = ordered.map(\.label)
        let actions = ordered.indices.map { Action(id: "answer.\($0)", title: fit(AnswerLabel.shown(ordered[$0].label, suggested: false)), foreground: false) }
        return Plan(category: "hecate.q:" + labels.joined(separator: "|"), actions: actions + [open], labels: labels)
    }

    /// Open opens the app. An answer must not be given from a locked phone: it needs the device unlocked.
    static func options(for action: Action) -> UNNotificationActionOptions {
        action.foreground ? [.foreground] : [.authenticationRequired]
    }

    static func category(_ plan: Plan) -> UNNotificationCategory {
        UNNotificationCategory(
            identifier: plan.category,
            actions: plan.actions.map { UNNotificationAction(identifier: $0.id, title: $0.title, options: options(for: $0)) },
            intentIdentifiers: [],
            options: []
        )
    }

    /// The categories every launch knows, so a push or a notification left from an earlier run still has its buttons.
    static var fixed: [UNNotificationCategory] {
        [
            category(Plan(category: approvalCategory, actions: [Action(id: yesID, title: "Yes", foreground: false), Action(id: noID, title: "No", foreground: false), open], labels: [])),
            category(Plan(category: questionCategory, actions: [open], labels: [])),
            category(Plan(category: riskyCategory, actions: [Action(id: noID, title: "Deny", foreground: false), open], labels: [])),
        ]
    }

    /// A pressed button as an answer to the item, or nil for a plain tap (which opens the app).
    static func reply(action: String, userInfo: [AnyHashable: Any]) -> Reply? {
        switch action {
        case yesID: return .answer("Allow")
        case noID: return .answer("Deny")
        case openID: return .open
        default:
            guard action.hasPrefix("answer."), let n = Int(action.dropFirst("answer.".count)),
                  let labels = userInfo["options"] as? [String], labels.indices.contains(n) else { return nil }
            return .answer(labels[n])
        }
    }

    /// The inbox item a delivered notification is about, whether we posted it or the hub pushed it.
    static func inboxId(_ n: UNNotification) -> String? {
        n.request.content.userInfo["inboxId"] as? String
    }

    static func userInfo(_ item: InboxItem, _ plan: Plan) -> [String: Any] {
        ["inboxId": item.id, "projectId": item.projectId, "options": plan.labels]
    }
}

/// A notification for each question or approval that starts waiting on him while Hecate isn't in front, with no
/// sound and with the answers as buttons. A tap opens the Inbox; answering an item (here or on another device) takes
/// its notification away. The system asks him once whether Hecate may notify him; if he says no, nothing is shown
/// and nothing is worked around. On the iPhone this is best effort: it runs while iOS lets the app run.
@MainActor public final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    public static let shared = Notifier()

    /// The open items already seen; nil until the first refresh, whose items are history and never announced.
    private var seen: Set<String>?
    private var asked = false
    /// Categories made for questions so far, kept so each notification's buttons exist when it is posted.
    private var made: [String: UNNotificationCategory] = [:]
    /// The order they were made in, so the oldest go first.
    private var madeOrder: [String] = []
    /// Opens the Inbox in the window, set by the window; with none, the hecate:// link does it (Mac).
    var openInbox: (() -> Void)?

    /// At launch, before anything is clicked: a click on a notification from an earlier run lands here.
    public static func setUp() {
        let center = UNUserNotificationCenter.current()
        center.delegate = shared
        center.setNotificationCategories(Set(NotifyActions.fixed))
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

    private var inFront: Bool {
        #if os(macOS)
            NSApp.isActive
        #else
            UIApplication.shared.applicationState == .active
        #endif
    }

    /// For the iPhone app: the store's inbox, once the hub has answered (the board and the inbox come together).
    public func heard(_ store: HubStore) {
        guard store.board != nil else { return }
        heard(store.inbox, resting: Set((store.board?.projects ?? []).filter(\.resting).map(\.id))) { store.project($0)?.name }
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
            if !gone.isEmpty {
                center.removeDeliveredNotifications(withIdentifiers: Array(gone))
                Task { await Notifier.clear(gone) }
            }
        } else {
            Task {
                let left = await center.deliveredNotifications().filter { !ids.contains($0.request.identifier) && !ids.contains(NotifyActions.inboxId($0) ?? "") }
                if !left.isEmpty { center.removeDeliveredNotifications(withIdentifiers: left.map(\.request.identifier)) }
            }
        }
        let new = Self.fresh(open, seen: seen, resting: resting)
        seen = ids
        // Nothing new, or he is looking at Hecate: the badge and the cards say it.
        guard !new.isEmpty, !inFront else { return }
        let names = Dictionary(uniqueKeysWithValues: new.map { ($0.id, projectName($0.projectId)) })
        Task {
            // A pushed alert for the same item may already be showing: don't add a second.
            let shown = Set(await center.deliveredNotifications().compactMap { NotifyActions.inboxId($0) })
            for item in new where !shown.contains(item.id) { post(item, projectName: names[item.id] ?? nil) }
        }
    }

    private func post(_ item: InboxItem, projectName: String?) {
        let center = UNUserNotificationCenter.current()
            let (title, body) = Self.words(item, project: projectName)
            let plan = NotifyActions.plan(for: item)
            if plan.category != NotifyActions.approvalCategory, plan.category != NotifyActions.questionCategory, plan.category != NotifyActions.riskyCategory, made[plan.category] == nil {
                // Only the oldest layouts go, so recent notifications keep their buttons.
                while madeOrder.count >= 30 { made[madeOrder.removeFirst()] = nil }
                made[plan.category] = NotifyActions.category(plan)
                madeOrder.append(plan.category)
            }
            center.setNotificationCategories(Set(NotifyActions.fixed + made.values))
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = nil
            content.threadIdentifier = item.projectId
            content.categoryIdentifier = plan.category
            content.userInfo = NotifyActions.userInfo(item, plan)
            center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil))
    }

    #if os(iOS)
        private var background: UIBackgroundTaskIdentifier = .invalid

        /// iOS suspends the app soon after it leaves the front: asking for the little time it grants keeps the hub's
        /// stream open long enough to announce what arrives just then.
        public func enteredBackground() {
            guard background == .invalid else { return }
            background = UIApplication.shared.beginBackgroundTask { [weak self] in self?.endBackground() }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(25))
                endBackground()
            }
        }

        private func endBackground() {
            guard background != .invalid else { return }
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
    #endif

    /// The system asks him once, the first time the app has the inbox; his answer is remembered.
    private func askOnce() {
        guard !asked else { return }
        asked = true
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert]) { _, _ in }
    }

    /// A button's answer, sent to the hub as the app does. Already answered elsewhere counts as done; anything else
    /// leaves the notification and adds a quiet one saying so.
    nonisolated static func send(_ label: String, to id: String, title: String?) async {
        let center = UNUserNotificationCenter.current()
        do {
            guard let (url, token) = Credentials.load() else { throw HubClient.Failure.http(0, "not paired") }
            _ = try await HubClient(baseURL: url, token: token).answer(id, with: label)
        } catch HubClient.Failure.http(409, _) {
            // someone got there first
        } catch {
            let content = UNMutableNotificationContent()
            content.title = "Couldn't answer: open Hecate"
            if let title { content.body = title }
            content.sound = nil
            try? await center.add(UNNotificationRequest(identifier: "failed.\(id)", content: content, trigger: nil))
            return
        }
        await clear([id])
    }

    /// Takes away every delivered notification for these items, ours (named by the item) and a pushed one (named by Apple, carrying the item in `inboxId`).
    nonisolated static func clear(_ ids: Set<String>) async {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: Array(ids))
        let pushed = await center.deliveredNotifications().filter { ids.contains(NotifyActions.inboxId($0) ?? "") }.map(\.request.identifier)
        if !pushed.isEmpty { center.removeDeliveredNotifications(withIdentifiers: pushed) }
    }

    public nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let content = response.notification.request.content
        let reply = NotifyActions.reply(action: response.actionIdentifier, userInfo: content.userInfo)
        if case let .answer(label) = reply, let id = content.userInfo["inboxId"] as? String {
            await Notifier.send(label, to: id, title: content.body)
            return
        }
        #if os(macOS)
            await MainActor.run {
                if let open = Notifier.shared.openInbox {
                    NSApp.activate()
                    open()
                } else {
                    MenuBarText.openHere(.inbox)
                }
            }
        #endif
    }

    public nonisolated func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification) async -> UNNotificationPresentationOptions {
        [] // in front: the app shows it already
    }
}
