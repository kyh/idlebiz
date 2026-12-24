import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshSave } from "../test-support/save.ts";
import { fakeStripeCli } from "../test-support/stripe-cli.ts";
import { createDatabase } from "./neon.ts";

freshSave();

const cli = fakeStripeCli();

describe("a product's database", () => {
  it("is the same one however often it is asked for, answered with its pooled URL", async () => {
    const made = {
      kind: "created",
      url: "postgresql://owner:se'cret@ep-db-acme-pooler.eu.aws.neon.tech/neondb?sslmode=require",
    };

    assert.deepEqual(await createDatabase({ id: "acme" }), made);
    assert.deepEqual(await createDatabase({ id: "acme" }), made);
  });

  it("is refused in Neon's words", async () => {
    cli.refuse("add neon/postgres", { code: "PROVIDER_ERROR", message: "Project limit reached" });

    assert.deepEqual(await createDatabase({ id: "acme" }), {
      kind: "failed",
      reason: "Project limit reached",
    });
  });
});
