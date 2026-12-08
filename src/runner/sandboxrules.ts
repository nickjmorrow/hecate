// Service rules for the check sandbox (appended to checkProfile in check.ts). The profile starts from
// `(allow default)` and denies file writes, network and private reads; without these rules a command inside could
// still ask a service outside the sandbox to run something for it (launchd job submission, LaunchServices opening a
// .command file in a terminal, an Apple Event to a scripting app), and that would run with none of the limits.
//
// The boundary is the service deny, not the exec deny: a copied or self-written binary speaks to the same services.
//  - mach-lookup is an allow-list: only the services below can be reached at all (found by running node, npm,
//    npm test, tsc, git, the shell tools, xcrun, the Claude CLI and TLS fetches under `(deny mach-lookup)` and reading
//    launchd's "denied lookup" log lines). Everything else, LaunchServices and the Apple Event server included, is
//    refused by launchd before any message reaches it.
//  - Apple Events, LaunchServices opens and launchd job creation are denied as operations too: launchd checks
//    "job-creation" itself on a submission, which reaches it through the bootstrap port and not a lookup.
//  - The named escape services are denied once more after the allow-list, so a later, wider allowance cannot
//    re-open them; and the launcher tools are refused exec, as a second line only.
// Inferred by review and never exercised: that these routes would have worked without the rules. Nothing here, and
// nothing in its tests, ever submits a job, opens anything or sends a real Apple Event.

import { SECRET_FOLDER_PATTERNS } from "./private-paths.ts";

/** Mach services a check may look up; each was asked for by a workload run under a deny-all profile. */
export const MACH_ALLOW = [
  "com.apple.system.notification_center", // notifyd: libc notify_* (ls, id, node, git, tsc)
  "com.apple.system.opendirectoryd.libinfo", // user and group names (id, whoami, node, git, curl)
  "com.apple.system.opendirectoryd.membership", // group membership (git, python3, xcrun)
  "com.apple.logd", // os_log (node, git, curl, the Claude CLI)
  "com.apple.system.logger", // asl, the older log path (same callers on older systems)
  "com.apple.bsd.dirhelper", // DARWIN_USER_CACHE_DIR; without it /usr/bin/git's xcrun shim falls back to xcodebuild (1.5 s a call)
  "com.apple.SystemConfiguration.configd", // proxy settings (curl, git over https)
  "com.apple.SystemConfiguration.DNSConfiguration", // resolver settings (node, curl)
  "com.apple.FSEvents", // file watchers, read only
];

/**
 * Chromium's per-browser rendezvous server, which its child processes look up by "<bundle id>
 * .MachPortRendezvousServer.<browser pid>" (refused, headless Chromium hangs). Only Chromium's own builds
 * (org.chromium.Chromium: chrome-headless-shell, which Playwright runs headless, and Puppeteer's Chromium), found in
 * the denial log. Not Chrome for Testing: it stops at LaunchServices before any child starts (and the file rules
 * stopped it before these rules), so no lookup of its server was ever seen. Not everyday Chrome (com.google.Chrome).
 * Such a browser running outside the sandbox could be looked up too; inferred from Chromium's design, not tested:
 * its server hands ports only to the child processes it started, by their audit token.
 */
export const MACH_ALLOW_PREFIXES = ["org.chromium.Chromium.MachPortRendezvousServer."];

/**
 * Services that run or open things outside the sandbox, or change what runs later: denied by name after the
 * allow-list (they are already outside it; this keeps them shut if it ever widens).
 */
export const MACH_DENY = [
  "com.apple.coreservices.launchservicesd", // LaunchServices: open an app or a document (a .command in a terminal)
  "com.apple.coreservices.appleevents", // the Apple Event server (osascript, System Events, a terminal's do script)
  "com.apple.CoreServices.coreservicesd", // LaunchServices' older server
  "com.apple.coreservices.quarantine-resolver",
  "com.apple.coreservices.sharedfilelistd", // login items
  "com.apple.xpc.smd", // ServiceManagement: register launch agents and login items
  "com.apple.backgroundtaskmanagementagent",
  "com.apple.cfprefsd.agent", // writes another app's settings (a terminal's startup command) past the file rules
  "com.apple.cfprefsd.daemon",
  "com.apple.dock.server",
  "com.apple.CoreSimulator.CoreSimulatorService", // simctl spawn runs a program outside
  "com.apple.securityd.xpc", // keychain items (no check needs one)
  "com.apple.SecurityServer",
  "com.apple.pasteboard.1",
];
/** Name prefixes denied the same way (LaunchServices' database and helpers, Shortcuts, Automator). */
export const MACH_DENY_PREFIXES = ["com.apple.lsd.", "com.apple.coreservices.lsuseractivity", "com.apple.shortcuts", "com.apple.WorkflowKit", "com.apple.automator"];

/** Launchers refused exec as a second line (the service rules above are the boundary). */
export const EXEC_DENY = ["/bin/launchctl", "/usr/bin/open", "/usr/bin/osascript", "/usr/bin/osacompile", "/usr/bin/automator", "/usr/bin/shortcuts", "/usr/bin/lsappinfo"];

const q = (s: string) => JSON.stringify(s);

/** What one process may do to another: allowed only within the run's own sandbox. */
const TASK_OPS = "signal process-info* mach-priv-task-port mach-task-read mach-task-inspect mach-task-name";

/** The rules, as the last lines of the check profile (later rules win). */
export function serviceRules(opts: { chromium?: boolean } = {}): string {
  // The checks user's profile leaves Chromium's rendezvous prefix out: a Swift check has no browser to start.
  const prefixes = opts.chromium === false ? [] : MACH_ALLOW_PREFIXES;
  return [
    // The boundary: no service outside the allow-list can be reached.
    "(deny mach-lookup)",
    `(allow mach-lookup ${[...MACH_ALLOW.map((n) => `(global-name ${q(n)})`), ...prefixes.map((n) => `(global-name-prefix ${q(n)})`)].join(" ")})`,
    `(deny mach-lookup ${MACH_DENY.map((n) => `(global-name ${q(n)})`).join(" ")} ${MACH_DENY_PREFIXES.map((n) => `(global-name-prefix ${q(n)})`).join(" ")})`,
    "(deny appleevent-send)",
    "(deny lsopen)",
    "(deny job-creation)",
    // Other processes' arguments and environment (sysctl KERN_PROCARGS2, what `ps -E` reads); a process's own stay readable.
    // Both denies are needed together on this macOS version: either alone leaves the read open (checked by probe). The
    // allow keeps what shares the sandbox. The process-info* pair below covers process-info-pidinfo as well; these two
    // lines stay so the procargs rule reads whole on its own.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny process-info-pidinfo)",
    "(allow process-info-pidinfo (target same-sandbox))",
    // The process list: KERN_PROC_ALL (and the per-pid entry of a process outside the sandbox) refused; a process's
    // own entry and its children's stay readable (the kernel lets KERN_PROC_PID through for those). proc_listallpids
    // is refused by the process-info* deny below. Together they hide the hub, the runner and everything else running.
    '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
    `(deny process-exec ${EXEC_DENY.map((p) => `(literal ${q(p)})`).join(" ")})`,
    // Private folders known by a pattern, not a path (private-paths.ts).
    ...SECRET_FOLDER_PATTERNS.map((r) => `(deny file-read* file-write* (regex #"${r}"))`),
    // Other processes: no signal (the hub and runner cannot be killed), no reading their state, no task port (with
    // Developer Mode on, that would be control of the runner's node). The run's own processes keep all three.
    // mach-task-read, -inspect and -name are a second layer: mach-priv-task-port already refuses them here.
    `(deny ${TASK_OPS})`,
    `(allow ${TASK_OPS} (target same-sandbox))`,
  ].join("\n");
}
