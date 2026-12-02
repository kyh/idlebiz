import assert from "node:assert/strict";
import { it } from "node:test";
import type { ProductStatus } from "@repo/domain/integrations";
import { deploymentOf, productStateOf } from "./product-state.ts";

const deployment = { createdAt: 1, state: "READY", url: "https://acme.vercel.app" };

it("says a refused token needs a reconnect, not that nothing shipped", () => {
  const status: ProductStatus = { deploy: { kind: "refused" }, entry: "index.html" };

  assert.equal(productStateOf(status), "vercel refused: reconnect");
  assert.equal(deploymentOf(status), null);
});

it("reads a ready deploy as live and anything else by its state", () => {
  assert.equal(productStateOf({ deploy: { deployment, kind: "deployed" }, entry: null }), "LIVE");
  assert.equal(
    productStateOf({
      deploy: { deployment: { ...deployment, state: "BUILDING" }, kind: "deployed" },
      entry: null,
    }),
    "building",
  );
});

it("falls back to the entry when nothing is deployed or nothing is bound", () => {
  assert.equal(productStateOf({ deploy: { kind: "none" }, entry: "index.html" }), "local build");
  assert.equal(productStateOf({ deploy: null, entry: null }), "unshipped");
});
