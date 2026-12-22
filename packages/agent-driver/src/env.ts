const text = (value: string | undefined) => {
  const trimmed = value?.trim();

  return trimmed === "" ? undefined : trimmed;
};

/** The CLI that `name` (`CLAUDE_BIN`, `CODEX_BIN`) names, or undefined when unset or blank. */
export const cliOverride = (name: string) => text(process.env[name]);
