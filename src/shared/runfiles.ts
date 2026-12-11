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
  [/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Package\.resolved)$/, "dependencies (their install scripts run)"],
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
  [/(?:^|\/)[^/]*\.setup\.[^/]*$/, "test and tool setup files (they run before the tests)"],
  [/(?:^|\/)(?!src(?:\.[^/]*)?$)[^/]*rc(?:\.[^/]*)?$/, "run-command settings (*rc, *rc.*; not the folder src)"],
  [/(?:^|\/)(?:conftest\.py|sitecustomize\.py|usercustomize\.py|noxfile\.py|gulpfile\.[^/]*|Gruntfile\.[^/]*|Dangerfile[^/]*|deno\.jsonc?)$/, "scripts and settings a tool runs by name"],
];

/**
 * The rules as matched: without regard to case, as his disk (case-insensitive) would open the file, so `.NPMRC` or
 * `PACKAGE.JSON` is the file npm reads.
 */
export const RISKY_RULES: [RegExp, string][] = ALWAYS_RISKY.map(([re, why]) => [new RegExp(re.source, re.flags.includes("i") ? re.flags : `${re.flags}i`), why]);
