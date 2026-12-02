import { setImmediate as settle } from "node:timers/promises";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { freshModules } from "@repo/test-support/fresh-modules";
import { ORPCError } from "@orpc/client";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { contract } from "@repo/contract/contract";
import { FAULT_LIMITS } from "@repo/contract/app-contract";
import { RPC_PREFIX } from "@repo/contract/routes";

interface Fault {
  where: string;
  message: string;
  stack?: string | undefined;
}

const os = implement(contract);

const fakeMain = () => {
  const faults: Fault[] = [];
  let down = false;

  const handler = new RPCHandler({
    app: {
      fault: os.app.fault.handler(({ input }) => {
        faults.push(input);
      }),
    },
  });

  const api = async (url: string, init: RequestInit) => {
    if (down) {
      throw new TypeError("Load failed");
    }

    const { response } = await handler.handle(
      new Request(new URL(url, "http://127.0.0.1:1"), init),
      {
        context: {},
        prefix: RPC_PREFIX,
      },
    );

    return (response ?? new Response(null, { status: 404 })) satisfies Response;
  };

  return {
    api,
    faults,
    goAway: () => {
      down = true;
    },
  };
};

const freshReporter = async (api: ReturnType<typeof fakeMain>["api"]) => {
  mock.method(globalThis, "fetch", api);
  freshModules();
  const { reportFault } = await import("#/renderer/report-fault.ts");

  return reportFault;
};

describe("reportFault", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it("sends where a fault was raised, its message and its stack, clipped to what main takes", async () => {
    const { api, faults } = fakeMain();
    const reportFault = await freshReporter(api);
    const fault = new Error("x".repeat(FAULT_LIMITS.message + 100));
    fault.stack = "y".repeat(FAULT_LIMITS.stack + 100);
    reportFault("z".repeat(FAULT_LIMITS.where + 10), fault, "in <Hud>");
    await settle();
    const [sent] = faults;
    assert.equal(sent?.where.length, FAULT_LIMITS.where);
    assert.equal(sent?.message.length, FAULT_LIMITS.message);
    assert.equal(sent?.message.endsWith("…"), true);
    assert.equal(sent?.stack?.length, FAULT_LIMITS.stack);
  });

  it("puts what follows the stack after it, and sends no stack when there is none", async () => {
    const { api, faults } = fakeMain();
    const reportFault = await freshReporter(api);
    const fault = new Error("the panel broke");
    fault.stack = "draw@page.js:1:2";
    reportFault("crash-screen", fault, "\n    in Hud");
    reportFault("rejection", "a string thrown");
    await settle();
    assert.deepEqual(faults, [
      {
        message: "the panel broke",
        stack: "draw@page.js:1:2\n\n    in Hud",
        where: "crash-screen",
      },
      { message: "a string thrown", where: "rejection" },
    ]);
  });

  it("sends a few a minute, so a fault in every frame is not sent every frame", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 0 });
    const { api, faults } = fakeMain();
    const reportFault = await freshReporter(api);

    for (let frame = 0; frame < 60; frame += 1) {
      reportFault("window", new Error(`frame ${frame}`));
    }

    await settle();
    assert.deepEqual(
      faults.map((f) => f.message),
      ["frame 0", "frame 1", "frame 2", "frame 3", "frame 4"],
    );
    t.mock.timers.setTime(60_000);
    reportFault("window", new Error("a minute on"));
    await settle();
    assert.equal(faults.at(-1)?.message, "a minute on");
  });

  it("sends none of main's answers, which main logged if they were faults", async () => {
    const { api, faults } = fakeMain();
    const reportFault = await freshReporter(api);
    reportFault("office-boot", new ORPCError("INTERNAL_SERVER_ERROR", { message: "no company" }));
    reportFault("rejection", new ORPCError("CONFLICT", { message: "That task is taken." }));
    reportFault("office-boot", new TypeError("Load failed"));
    await settle();
    assert.deepEqual(
      faults.map(({ message, where }) => ({ message, where })),
      [{ message: "Load failed", where: "office-boot" }],
    );
  });

  it("drops a report main cannot take, never leaving it unhandled", async () => {
    const { api, faults, goAway } = fakeMain();
    const reportFault = await freshReporter(api);
    goAway();
    reportFault("office-boot", new Error("main went away"));
    await settle();
    assert.deepEqual(faults, []);
  });
});
