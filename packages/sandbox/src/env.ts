/** This process's whole environment, live, which a sandbox reads its runners' moved homes from. */
export const inheritedEnv = () => process.env;

/** PATH as it stands, untrimmed: a sandbox keeps from a run each folder a CLI is really looked up in. */
export const commandPath = () => process.env.PATH ?? "";

/** The ssh agent's socket exactly as named, since the sandbox closes that path, or null for none. */
export const sshAgentSocket = () => {
  const agent = process.env.SSH_AUTH_SOCK;

  return agent === undefined || agent === "" ? null : agent;
};
