// Files that decide what runs as him, whatever the recipe says: build scripts, hooks, CI, tool settings, agent instructions.
// One list for the ship code (src/runner/ship.ts: what a ship must warn about) and for the risky classifier
// (src/shared/risky.ts: an edit of one of these is never an ordinary approval).
//
// This list is known to be incomplete, by nature: tools keep adding files that run code. New classes go here, in this one
// place, and both the ship warning and the risky classifier pick them up.

/** Claude Code's own settings, hooks, commands, agents and skills, and .mcp.json: they run in his own unsandboxed sessions. */
export const CLAUDE_CODE_FILES = /(?:^|\/)\.claude\/(?:settings[^/]*\.json|hooks\/|commands\/|agents\/|skills\/)|(?:^|\/)\.mcp\.json$/i;
/** CLAUDE.md and AGENTS.md: every agent session reads them as instructions. */
export const AGENT_INSTRUCTION_FILES = /(?:^|\/)(?:CLAUDE(?:\.local)?\.md|AGENTS\.md)$/i;

/** Lockfiles by name: the node ones (read by tree lookups) and every other ecosystem's. */
export const NODE_LOCKFILE_NAMES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"];
export const LOCKFILE_FILES = new RegExp(`(?:^|/)(?:${[...NODE_LOCKFILE_NAMES, "Cargo.lock", "go.sum", "poetry.lock", "Pipfile.lock", "uv.lock", "Gemfile.lock", "composer.lock", "Package.resolved", "Podfile.lock", "flake.lock"].map((n) => n.replaceAll(".", "\\.")).join("|")})$`);

/** Files that decide what runs as him, whatever the recipe says: build scripts, hooks, CI. */
export const ALWAYS_RISKY: [RegExp, string][] = [
  [/(?:^|\/)package\.json$/, "npm scripts and dependencies"],
  [/(?:^|\/)\.npmrc$/, "npm settings"],
  [/(?:^|\/)(?:GNUmakefile|[Mm]akefile)$|\.mk$/, "make"],
  [/(?:^|\/)\.(?:githooks|husky)\//, "git hooks"],
  [/^\.git\/hooks\//, "git hooks"],
  [/(?:^|\/)(?:\.pre-commit-config\.ya?ml|lefthook(?:-local)?\.ya?ml|\.lefthook(?:-local)?\.ya?ml|\.simple-git-hooks(?:\.c?js|\.json)?)$/, "git hooks"],
  [/^\.github\/(?:workflows|actions)\//, "CI"],
  [/^(?:\.gitlab-ci\.ya?ml|\.travis\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|Jenkinsfile|\.drone\.ya?ml|appveyor\.ya?ml|codemagic\.ya?ml)$/, "CI"],
  [/^\.(?:circleci|buildkite)\//, "CI"],
  [/(?:^|\/)(?:tsconfig[^/]*\.json|jsconfig\.json|(?:vite|vitest|webpack|rollup|esbuild|babel|jest|playwright|eslint|postcss|tailwind|next|nuxt|svelte|astro|metro)\.config\.[cm]?[jt]s|\.babelrc(?:\.[a-z]+)?|\.eslintrc(?:\.[a-z]+)?)$/, "build settings"],
  [/(?:^|\/)(?:Package\.swift|project\.yml|[^/]+\.xcconfig|build\.rs|Cargo\.toml|setup\.py|setup\.cfg|pyproject\.toml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|CMakeLists\.txt|Rakefile|Gemfile|\.envrc|\.gitmodules|\.gitattributes)$/, "build settings"],
  [LOCKFILE_FILES, "dependencies (their install scripts run)"],
  [/(?:^|\/)(?:\.yarnrc(?:\.ya?ml)?|\.pnpmfile\.c?js|bunfig\.toml|\.yarn\/(?:plugins|releases)\/.*)$/, "package manager settings"],
  [/(?:^|\/)\.?justfile$/, "build settings"],
  [/(?:^|\/)(?:\.?mise(?:\.[^/]*)?\.toml|\.mise\/.*|\.tool-versions|\.node-version|\.nvmrc|\.python-version|\.ruby-version)$/, "tool versions (an installer runs)"],
  [CLAUDE_CODE_FILES, "Claude Code settings, hooks or commands"],
  [/(?:^|\/)\.vscode\/(?:tasks|settings|launch|extensions)\.json$|(?:^|\/)\.idea\//, "editor tasks and run settings"],
  [/(?:^|\/)(?:Dockerfile(?:\.[^/]*)?|[^/]*\.Dockerfile|docker-compose[^/]*\.ya?ml|compose(?:\.[^/]*)?\.ya?ml)$/, "container build settings"],
  [/(?:^|\/)(?:requirements[^/]*\.txt|Pipfile|go\.mod|go\.sum)$/, "dependencies (their install scripts run)"],
  [AGENT_INSTRUCTION_FILES, "instructions every agent session reads"],
  [/(?:^|\/)[^/]*\.code-workspace$/, "editor workspace settings (tasks and launch run)"],
  [/(?:^|\/)node_modules\//, "installed packages (their code runs)"],
  [/(?:^|\/)Plugins\/|(?:^|\/)Sources\/[^/]*(?:Macros|Plugin)\//, "Swift macro and plugin targets (they run at build time)"],
  // Other agents' instructions and rules (Claude's own are above), and tool config by its name: the quick path takes none of these.
  [/(?:^|\/)(?:CLAUDE|AGENTS|GEMINI|copilot-instructions)[^/]*$|(?:^|\/)[^/]*\.mdc$/, "instructions an agent reads"],
  [/(?:^|\/)[^/]*\.config\.[^/]*$/, "tool settings (*.config.*)"],
  [/(?:^|\/)(?:[^/]*\.conf\.[^/]*|conf\.py)$/, "tool settings (*.conf.*, conf.py: karma, wdio, sphinx)"],
  [/(?:^|\/)[^/]*\.setup\.[^/]*$/, "test and tool setup files (they run before the tests)"],
  [/(?:^|\/)(?!src(?:\.[^/]*)?$)[^/]*rc(?:\.[^/]*)?$/, "run-command settings (*rc, *rc.*; not the folder src)"],
  [/(?:^|\/)(?:conftest\.py|sitecustomize\.py|usercustomize\.py|noxfile\.py|gulpfile\.[^/]*|Gruntfile\.[^/]*|Dangerfile[^/]*|deno\.jsonc?)$/, "scripts and settings a tool runs by name"],
];

/**
 * Every file that commands run, so editing one is never ordinary (an edit there is a command later). This is its own list
 * here, not the runner's `RUN_FILES` (src/runner/check.ts): that list is the check's narrower one (what the project's check
 * runs), lives in the runner with its sandbox imports, and lacks lockfiles, CI, hooks, shell scripts and build config.
 */
export const RUN_DIRS = new Set(["scripts", "bin", ".github", ".gitlab", ".husky", ".githooks", ".circleci", ".buildkite"]);
export const RUN_NAME = new RegExp(
  [
    // manifests and lockfiles
    "^(?:package\\.json|package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|pnpm-workspace\\.yaml|yarn\\.lock|package\\.swift|package\\.resolved|cargo\\.toml|cargo\\.lock|pyproject\\.toml|poetry\\.lock|setup\\.cfg|setup\\.py|tox\\.ini|pytest\\.ini|gemfile|gemfile\\.lock|go\\.mod|go\\.sum|requirements.*\\.txt|build\\.gradle.*|pom\\.xml)$",
    // scripts and make
    "\\.(?:sh|bash|zsh|command|ps1|bat|cmd)$",
    "^(?:makefile|gnumakefile|justfile)$|\\.mk$",
    // build and tool config
    "^tsconfig.*\\.json$",
    "^(?:vite|vitest|webpack|rollup|babel|eslint|jest|karma|playwright|cypress|prettier|postcss|tailwind|next|svelte)\\.config\\.",
    "^vitest\\.workspace\\.|^karma\\.conf\\.|^conftest\\.py$",
    "^\\.(?:babelrc|eslintrc|mocharc|nycrc|prettierrc)",
    "\\.(?:xcodeproj|xcworkspace|xcconfig|pbxproj)$",
    "^(?:dockerfile.*|docker-compose.*\\.ya?ml|compose\\.ya?ml)$|\\.dockerfile$",
    // CI, git config
    "^\\.gitlab-ci\\.ya?ml$|^\\.travis\\.ya?ml$|^azure-pipelines\\.ya?ml$|^jenkinsfile$",
    "^\\.gitattributes$|^\\.gitmodules$",
  ].join("|"),
);


/**
 * Run files by the name of a path segment (any segment: a folder named `scripts` or `bin` makes everything under it one), lower-cased.
 * They are rules of the same list: ship's classifier and isProtected both read RISKY_RULES.
 */
const bySegment = {
  test: (path: string) => path.toLowerCase().split(/[\\/]/).some((seg) => RUN_DIRS.has(seg) || RUN_NAME.test(seg)),
};

/**
 * The rules as matched: without regard to case, as his disk (case-insensitive) would open the file, so `.NPMRC` or
 * `PACKAGE.JSON` is the file npm reads.
 */
export const RISKY_RULES: [{ test(path: string): boolean }, string][] = [
  ...ALWAYS_RISKY.map(([re, why]): [RegExp, string] => [new RegExp(re.source, re.flags.includes("i") ? re.flags : `${re.flags}i`), why]),
  [bySegment, "a manifest, script, folder or setting that commands run by its name"],
];
