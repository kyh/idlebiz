import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rootDir, productWorkspace } from "../paths.ts";
import type { Product } from "@repo/domain/domain";
import { parseDoc, serializeDoc } from "./frontmatter.ts";
import { docToProduct, productToDoc } from "./product-codec.ts";
import { tempSave } from "../test-support/save.ts";

tempSave();

const roundTrip = (p: Product) => docToProduct(parseDoc(serializeDoc(productToDoc(p))));

const widget: Product = {
  createdAt: 1_699_000_000_000,
  description: "A widget that widgets.",
  id: "widget",
  lastShipAt: 1_700_000_000_000,
  name: "Widget",
  revenueUsd: 12.5,
  ships: 3,
  users: 42,
  vercel: { projectId: "prj_1", projectName: "widget", teamId: "team_1" },
  workspaceDir: productWorkspace("widget"),
};

const gadget: Product = {
  createdAt: 1_699_000_000_000,
  description: "Not yet anything.",
  id: "gadget",
  lastShipAt: null,
  name: "Gadget",
  revenueUsd: null,
  ships: 0,
  users: null,
  vercel: null,
  workspaceDir: productWorkspace("gadget"),
};

describe("product codec", () => {
  for (const product of [
    widget,
    gadget,
    {
      createdAt: 1_699_000_000_000,
      description: "On a personal Vercel account.",
      id: "personal-team",
      lastShipAt: null,
      name: "Personal",
      revenueUsd: null,
      ships: 1,
      users: 0,
      vercel: { projectId: "prj_2", projectName: "personal", teamId: null },
      workspaceDir: productWorkspace("personal-team"),
    },
  ] satisfies Product[]) {
    it(`round-trips ${product.id}`, () => {
      assert.deepEqual(roundTrip(product), product);
    });
  }

  it("writes no workspace, which its slug alone places", () => {
    const written = serializeDoc(productToDoc(widget));
    assert.ok(!written.includes("workspace"));
    assert.ok(!written.includes(rootDir()));
  });
});
