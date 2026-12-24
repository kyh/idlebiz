/** Kills the process group `pid` leads, which a child spawned detached does; false when it is gone or never started. */
export const killGroup = (pid: number | undefined) => {
  if (pid === undefined) {
    return false;
  }

  try {
    process.kill(-pid, "SIGKILL");

    return true;
  } catch {
    return false;
  }
};
