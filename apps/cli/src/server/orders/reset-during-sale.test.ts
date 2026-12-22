import { writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PaymentLinker } from "../stripe/links.ts";
import type { RunContext } from "../tools/define.ts";
import * as store from "../store/store.ts";
import { askBox } from "../agents/ask-box.ts";
import { callTool } from "../tools/index.ts";
import { switchOffBeforeReset } from "../stripe/reset-links.ts";
import { unaskedIntegrations } from "../test-support/integrations.ts";
import { foundAcme, hire, tempSave } from "../test-support/save.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { waitFor } from "@repo/test-support/wait-for";

interceptNetwork();

const root = tempSave();

describe("a reset while Stripe makes a signed payment link", () => {
  it("waits for the link, switches it off with the rest, and makes no link after", async () => {
    store.initStore();
    const company = foundAcme([hire("Priya")]);
    const employee = store.getEmployee("priya");

    if (!employee) {
      throw new Error("no priya");
    }

    writeFileSync(
      path.join(root, "vault.json"),
      JSON.stringify({ STRIPE_SECRET_KEY: "rk_live_founder" }),
    );
    const switchedOff: string[] = [];
    answerFetch((url: string) => {
      const id = /\/v1\/payment_links\/(?<id>\w+)$/u.exec(new URL(url).pathname)?.groups?.id;

      if (id === undefined) {
        return Promise.reject(new Error(`unexpected call to ${url}`));
      }

      switchedOff.push(id);

      return Promise.resolve(Response.json({ active: false, id }));
    });
    const stripe = Promise.withResolvers<Awaited<ReturnType<PaymentLinker>>>();
    let links = 0;
    const asked: unknown[] = [];

    const ctx: RunContext = {
      ...unaskedIntegrations,
      asks: askBox((ask) => asked.push(ask)),
      assign: (taskId) => asked.push(taskId),
      company,
      createPaymentLink: () => {
        links += 1;

        return stripe.promise;
      },
      employee,
      run: { betId: null, origin: "founder", productId: "acme", runId: "run", taskId: "task" },
      stripeAccess: () => Promise.resolve({ kind: "granted" }),
      runners: { pickRunner: () => "claude", restingRunner: () => null, signedIn: () => true },
    };

    const action =
      'payment link "Pro plan" at $9.00 on acme delivering "Email the key" and email each buyer how to get it';

    const link = { amountUsd: 9, delivery: "Email the key", name: "Pro plan" };
    store.grantApproval("task", action);

    const making = callTool(ctx, "create_payment_link", link);
    await waitFor(() => assert.equal(links, 1));
    const reset = switchOffBeforeReset();
    stripe.resolve({
      id: "plink_late",
      kind: "made",
      subscription: null,
      url: "https://buy.stripe.com/late",
    });
    await making;

    assert.equal(await reset, null);
    assert.deepEqual(switchedOff, ["plink_late"]);

    store.grantApproval("task", action);
    const refused = await callTool(ctx, "create_payment_link", link);
    assert.equal(refused?.kind, "refused");
    assert.ok(refused?.text.includes("resetting"));
    assert.equal(links, 1);
    assert.deepEqual(asked, []);
  });
});
