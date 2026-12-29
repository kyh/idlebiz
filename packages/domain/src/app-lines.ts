import type { LaunchAtLogin, UpdateStatus } from "./domain.ts";
import { unreachable } from "./errors.ts";

/** What each answer about opening at login means to the founder. */
export const LAUNCH_AT_LOGIN_LINES: Readonly<Record<LaunchAtLogin, string>> = {
  "not-found":
    "macOS could not register IdleBiz. Add it under System Settings → General → Login Items.",
  off: "IdleBiz opens only when you open it.",
  on: "IdleBiz starts in the menu bar when you log in, and the office picks up where it left off.",
  "requires-approval":
    "IdleBiz is switched off under System Settings → General → Login Items. Only you can switch it back on there.",
  unavailable: "Only the installed app can open at login.",
};

/** What main last heard of the release feed, as the founder reads it. */
export const updateLine = (status: UpdateStatus) => {
  switch (status.kind) {
    case "off": {
      return status.why;
    }

    case "checking": {
      return "Checking for a newer IdleBiz…";
    }

    case "current": {
      return "IdleBiz is up to date. It checks again every six hours.";
    }

    case "available": {
      return `IdleBiz ${status.version} is ready. Updating stops the office's runs, installs it and opens IdleBiz again.`;
    }

    case "installing": {
      return `Downloading IdleBiz ${status.version}. IdleBiz opens again on it shortly.`;
    }

    case "failed": {
      return `Couldn't check for updates: ${status.reason}`;
    }

    default: {
      return unreachable(status);
    }
  }
};
