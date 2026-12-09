import { mkdirSync } from "node:fs";
import { productsDir, retiredDir } from "../paths.ts";
import { safeReaddir } from "./load.ts";
import { heldIn, uniqueSlug } from "./slugs.ts";
import { z } from "zod";
import { MAX_LIVE_PRODUCTS, portfolioHasRoom } from "@repo/domain/bets";
import { RefusalError } from "../refusal.ts";
import type { Company, Product, ProductDraft, VercelBinding } from "@repo/domain/domain";
import { ProductDraftSchema, UNNAMED_PRODUCT_DESCRIPTION } from "@repo/domain/domain";
import { listEmployees, newProduct } from "./employees.ts";
import { current, maybeCurrent, patchIn, saveEmployee, saveProduct } from "./state.ts";
import { metricsPatch } from "./company.ts";
import type { MetricsSnapshot } from "./company.ts";

export const firstProduct = (co: Company) =>
  newProduct(uniqueSlug(co.name, [], heldIn(productsDir(), retiredDir())), {
    createdAt: co.createdAt,
    description: co.mission ?? UNNAMED_PRODUCT_DESCRIPTION,
    name: co.name,
  });

export const getProduct = (id: string) =>
  maybeCurrent()?.products.find((product) => product.id === id) ?? null;

export const requireProduct = (id: string) => {
  const p = getProduct(id);

  if (!p) {
    throw new RefusalError(`no product ${id}`);
  }

  return p;
};

export const listProducts = () => [...current().products] satisfies Product[];

/**
 * Whether `id` is a product of this company, live, retired or one boot could not read: a
 * retired product's paid orders still ship, and an unread one's are kept for when it reads again.
 */
export const madeProduct = (id: string) =>
  current().products.some((product) => product.id === id) ||
  [productsDir(), retiredDir()].some((dir) => safeReaddir(dir).includes(id));

/**
 * Whether `id` was retired: its package sits under retired/ and none under products/. A product
 * boot could not read is missing from the loaded ones but still in products/, so it never reads
 * as retired, and its payment links are never switched off for it.
 */
export const isRetiredProduct = (id: string) =>
  heldIn(retiredDir())(id) && !heldIn(productsDir())(id);

export const requireMadeProduct = (id: string) => {
  if (!madeProduct(id)) {
    throw new RefusalError(`no product ${id}`);
  }
};

const patchProduct = (id: string, patch: Partial<Product>) =>
  patchIn(current().products, id, patch, saveProduct);

/** Past the cap a new product has to replace a killed one, whoever starts it: the founder's panel too. */
export const createProduct = (named: ProductDraft) => {
  const { products: list } = current();

  if (!portfolioHasRoom(list.length)) {
    throw new RefusalError(
      `The company already runs ${MAX_LIVE_PRODUCTS} products; kill_product one before starting another.`,
    );
  }

  const id = uniqueSlug(
    named.name,
    list.map((p) => p.id),
    heldIn(productsDir(), retiredDir()),
  );

  const product = newProduct(id, {
    createdAt: Date.now(),
    description: named.description.trim(),
    name: named.name.trim(),
  });

  mkdirSync(product.workspaceDir, { recursive: true });
  saveProduct(product);
  list.push(product);

  for (const e of listEmployees()) {
    saveEmployee(e);
  }

  return product;
};

/** What a tool is told when it names a product the company does not have. */
export const noSuchProduct = (productId: string) =>
  `No product "${productId}" here — the products are ${listProducts()
    .map((p) => p.id)
    .join(", ")}.`;

/**
 * Give a live product the name and description the lead picked for it. Its slug stays, since
 * its workspace, bets, links and orders are all keyed by it.
 */
export const nameProduct = (productId: string, named: ProductDraft) => {
  if (getProduct(productId) === null) {
    throw new RefusalError(
      isRetiredProduct(productId)
        ? `${productId} is retired: name a live product.`
        : noSuchProduct(productId),
    );
  }

  const draft = ProductDraftSchema.safeParse(named);

  if (!draft.success) {
    throw new RefusalError(z.prettifyError(draft.error));
  }

  if (draft.data.description === UNNAMED_PRODUCT_DESCRIPTION) {
    throw new RefusalError("Describe what the product is, in a line of your own.");
  }

  const product = patchProduct(productId, draft.data);

  for (const e of listEmployees()) {
    saveEmployee(e);
  }

  return product;
};

/** One project per product: two on one would each count its visitors, and each deploy replace the other's site. */
export const setProductVercel = (productId: string, vercel: VercelBinding | null) => {
  const holder =
    vercel &&
    current().products.find((p) => p.id !== productId && p.vercel?.projectId === vercel.projectId);

  if (vercel && holder) {
    throw new RefusalError(
      `${holder.name} is already bound to the Vercel project ${vercel.projectName}; pick another project, or disconnect ${holder.name} from it first.`,
    );
  }

  return patchProduct(productId, { vercel });
};

/** Real numbers per product, from the pulse. */
export const setProductMetrics = (productId: string, snapshot: MetricsSnapshot) => {
  const product = getProduct(productId);
  const patch = product ? metricsPatch(product, snapshot) : {};

  if (Object.keys(patch).length > 0) {
    patchProduct(productId, patch);
  }
};
