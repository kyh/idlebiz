import { createRouterClient } from "@orpc/server";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { founderActions } from "./founder-actions.ts";
import { createPageRouter } from "./router.ts";

const page = () =>
  createRouterClient(
    createPageRouter({
      founder: founderActions({
        announce: (task) => task,
        enqueue: () => null,
        file: () => {
          throw new Error("these tests file nothing");
        },
      }),
      resetGame: () => Promise.resolve(),
    }),
  );

describe("the page's router", () => {
  it("keeps a fault the page raised in main's log, named as the page's, its stack after it", async (t) => {
    const logged = t.mock.method(console, "error");
    await page().app.fault({ message: "the panel broke", where: "crash-screen" });
    await page().app.fault({
      message: "it threw",
      stack: "boot@page.js:1:2",
      where: "office-boot",
    });
    assert.deepEqual(
      logged.mock.calls.map(({ arguments: [label, detail] }) => [String(label), String(detail)]),
      [
        ["[page:crash-screen]", "the panel broke"],
        ["[page:office-boot]", "it threw\nboot@page.js:1:2"],
      ],
    );
  });

  it("refuses a fault longer than the page clips one to, saying how long it may be", async () => {
    await assert.rejects(
      page().app.fault({ message: "x".repeat(501), where: "window" }),
      /Keep it to 500 characters or fewer\./u,
    );
  });
});
