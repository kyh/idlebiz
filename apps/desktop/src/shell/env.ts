/** The shell's whole environment, live and unfiltered: `mainEnv` chooses what main gets of it. */
export const inheritedEnv = () => process.env;

/** The save a development launch names, untrimmed: main resolves the same variable for itself. */
export const launchedRoot = () => process.env.IDLEBIZ_ROOT_DIR;
