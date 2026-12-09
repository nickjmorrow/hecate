/**
 * The old name of the agent-setup review service, kept in this one place. A config written before the rename holds
 * `harness.<name>Url`, and the owner's harness folder is still named `ops/<name>/`: the config loader still reads that key
 * (the new `reviewUrl` wins when both are set) and the runner's guard still refuses that folder's scripts. Nothing else
 * should spell it; build any key or path from this.
 */
export const LEGACY_REVIEW_NAME = "tend";
