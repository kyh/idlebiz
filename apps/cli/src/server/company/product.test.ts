import { writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { openProduct, openWorkspacePath } from "./product.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";

freshSave();

beforeEach(() => {
  foundAcme();
});

describe("opening from the workspace", () => {
  it("turns away a link to nothing as the founder's answer, not a fault", async () => {
    await assert.rejects(openWorkspacePath("gone.md"), RefusalError);
  });

  it("turns away an entry outside the product's workspace as the founder's answer", async () => {
    const [product] = store.listProducts();

    if (product === undefined) {
      throw new Error("a company is founded with its first product");
    }

    writeFileSync(path.join(product.workspaceDir, "PRODUCT.md"), "entry: ../../../../etc/hosts\n");
    await assert.rejects(openProduct(product.id), RefusalError);
  });
});
