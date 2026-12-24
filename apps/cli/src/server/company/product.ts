import { readFileSync } from "node:fs";
import path from "node:path";
import { host } from "../host.ts";
import * as store from "../store/store.ts";
import { vercelTokenOf } from "../vercel/product-project.ts";
import { latestDeployment } from "../vercel/projects.ts";
import { judgeAgentPath, judgeOpening } from "./workspace-open.ts";
import type { Opening } from "./workspace-open.ts";
import type { VercelBinding } from "@repo/domain/domain";
import type { DeployRead, ProductStatus } from "@repo/domain/integrations";
import { RefusalError } from "../refusal.ts";

const productEntry = (productId: string) => {
  const { workspaceDir } = store.requireProduct(productId);

  try {
    const text = readFileSync(path.join(workspaceDir, "PRODUCT.md"), "utf-8");
    const entry = /^\s*`?entry`?\s*:\s*`?(?<entry>[^`\n]+?)`?\s*$/mu.exec(text)?.groups?.entry;

    return entry?.trim() ?? null;
  } catch {
    return null;
  }
};

const openTarget = async (opening: Opening) => {
  await host().open({
    kind: opening.kind === "reveal" ? "reveal" : "path",
    target: opening.path,
  });
};

/**
 * Open a path an agent wrote with the OS default app ("" is shared/ itself). Agents write
 * paths relative to the workspace they ran in, so a relative one is tried against shared/
 * and every product's workspace, and the first that has it wins.
 */
export const openWorkspacePath = async (rel: string) => {
  const opening = judgeAgentPath(
    [store.requireCompany().workspaceDir, ...store.listProducts().map((p) => p.workspaceDir)],
    rel,
  );

  if (opening === null) {
    throw new RefusalError("no such path in the workspace");
  }

  await openTarget(opening);
};

const deployOf = async (productId: string, binding: VercelBinding): Promise<DeployRead> => {
  const token = vercelTokenOf(productId);

  return token === null ? { kind: "none" } : await latestDeployment(binding, token);
};

/** Where a product really is: its entry, and the latest deploy when it is bound to one. */
export const productStatus = async (productId: string): Promise<ProductStatus> => {
  const { vercel } = store.requireProduct(productId);

  return {
    deploy: vercel ? await deployOf(productId, vercel) : null,
    entry: productEntry(productId),
  };
};

/** Open the product where it lives: a URL in the browser, a path in its workspace with its app. */
export const openProduct = async (productId: string) => {
  const product = store.requireProduct(productId);
  const entry = productEntry(productId) ?? "index.html";

  if (/^https?:\/\//u.test(entry)) {
    await host().open({ kind: "url", target: entry });

    return;
  }

  const opening = judgeOpening([product.workspaceDir], entry);

  if (opening === null) {
    throw new RefusalError("the product's entry is not in its workspace");
  }

  await openTarget(opening);
};
