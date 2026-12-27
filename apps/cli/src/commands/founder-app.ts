import { ORPCError } from "@orpc/client";
import { LAUNCH_AT_LOGIN_LINES, updateLine } from "@repo/domain/app-lines";
import type { AuthFlowEvent } from "@repo/domain/domain";
import { unreachable } from "@repo/domain/errors";
import { defineCommand } from "citty";
import { apiOf, isOn, oneOf } from "./founder-io.ts";
import type { FounderIo } from "./founder-io.ts";

const authLine = (event: Exclude<AuthFlowEvent, { type: "error" }>) => {
  switch (event.type) {
    case "url": {
      return `Sign in there, in your browser: ${event.url}`;
    }

    case "progress": {
      return event.message;
    }

    case "done": {
      return "Signed in.";
    }

    default: {
      return unreachable(event);
    }
  }
};

const login = async (io: FounderIo) => {
  const api = apiOf(io);
  const events = await api.events();
  await api.agents.startLogin();

  for await (const event of events) {
    if (event.name !== "auth") {
      continue;
    }

    if (event.data.type === "error") {
      throw new Error(event.data.message);
    }

    io.out(authLine(event.data));

    if (event.data.type === "done") {
      return;
    }
  }

  throw new Error("IdleBiz closed before the sign-in ended");
};

const UNDER_WAY = ["login", "connect"] as const;

const cancel = async (io: FounderIo, typed: string) => {
  const api = apiOf(io);
  const what = oneOf(UNDER_WAY, typed);
  await (what === "login" ? api.agents.cancelLogin() : api.connections.cancel());
  io.out(`Cancelled the ${what}.`);
};

const openAtLogin = async (io: FounderIo, typed: string | undefined) => {
  const api = apiOf(io);

  const state =
    typed === undefined
      ? await api.app.launchAtLogin()
      : await api.app.setLaunchAtLogin({ on: isOn(typed) });

  io.out(LAUNCH_AT_LOGIN_LINES[state]);
};

const update = async (io: FounderIo, install: boolean) => {
  const api = apiOf(io);

  if (!install) {
    io.out(updateLine(await api.app.update()));

    return;
  }

  try {
    await api.app.installUpdate();
  } catch (error) {
    if (error instanceof ORPCError) {
      throw error;
    }
  }

  io.out("IdleBiz is closing to update, and opens again on the new version.");
};

/** The founder's verbs on the app itself and the CLIs it runs, for the program's command list. */
export const appCommands = (io: FounderIo) => ({
  cancel: defineCommand({
    args: { what: { description: UNDER_WAY.join(" or "), required: true, type: "positional" } },
    meta: { description: "Give up on the login or connect under way", name: "cancel" },
    run: ({ args }) => cancel(io, args.what),
  }),
  login: defineCommand({
    meta: { description: "Set up Claude Code or Codex: find, install, sign in", name: "login" },
    run: () => login(io),
  }),
  "open-at-login": defineCommand({
    args: { on: { description: "on or off", required: false, type: "positional" } },
    meta: { description: "Whether IdleBiz opens when you log in", name: "open-at-login" },
    run: ({ args }) => openAtLogin(io, args.on),
  }),
  update: defineCommand({
    args: { install: { description: "Install it: runs stop", type: "boolean" } },
    meta: { description: "Whether a newer IdleBiz is out", name: "update" },
    run: ({ args }) => update(io, args.install === true),
  }),
});
