import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { JsonValue } from "@repo/domain/json";
import { fetchOk } from "../lib/http.ts";
import { report } from "../lib/report.ts";
import type { VendorAnswer } from "../lib/vendor-call.ts";
import type { BillingPeriod } from "../stripe/link-record.ts";
import { answeringWhop, whopDelete, whopGet, whopPatch, whopPost } from "./api.ts";
import type { WhopCredential } from "./api.ts";
import type { LessonFile } from "./lesson-files.ts";

/** One page of what a buyer gets: text, files to download, or both. */
export interface Lesson {
  title: string;
  content: string | null;
  files: readonly LessonFile[];
}

interface OfferRequest {
  credential: WhopCredential;
  name: string;
  description: string | null;
  cents: number;
  every: BillingPeriod | null;
  affiliatePercent: number | null;
  lessons: readonly Lesson[];
}

/**
 * What is `made` has none to sell until `openWhopOffer`, so one that `failed` sells nothing, even
 * when Whop made its price and the answer was lost. `left` names what of it still stands on Whop,
 * when IdleBiz could not take it down again.
 */
export type OfferResult =
  | { kind: "made"; variantId: string; productId: string; url: string }
  | { kind: "refused"; reason: string }
  | { kind: "failed"; reason: string; left: string | null };

/**
 * Makes an offer on Whop. `every` is how often each buyer is charged again, or null to charge
 * once, and `affiliatePercent` the share of each sale an affiliate who brought the buyer keeps, or
 * null for no affiliates.
 */
export type WhopOfferer = (req: OfferRequest) => Promise<OfferResult>;

const COURSES_APP = "app_0vPZThfBpAwLo";

const Made = z.object({ id: z.string().min(1) });
const MadeProduct = z.object({ id: z.string().regex(/^prod_\w+$/u) });

const MadeVariant = z.object({
  id: z.string().regex(/^plan_\w+$/u),
  purchase_url: z.url(),
});

const UploadSchema = z.object({
  id: z.string(),
  upload_headers: z.record(z.string(), z.string()).nullish(),
  upload_url: z.url(),
});

const UploadStatusSchema = z.object({
  upload_status: z.enum(["pending", "processing", "ready", "failed"]),
});

const UPLOAD_TIMEOUT_MS = 3 * 60_000;
const READY_POLL_MS = 1500;
const READY_POLLS = 40;

const waitUntilReady = async (key: string, id: string, name: string) => {
  for (let poll = 0; poll < READY_POLLS; poll += 1) {
    const { upload_status: status } = UploadStatusSchema.parse(
      await whopGet(key, `/files/${encodeURIComponent(id)}`),
    );

    if (status === "ready") {
      return;
    }

    if (status === "failed") {
      throw new Error(`Whop could not take the file ${name}`);
    }

    await sleep(READY_POLL_MS);
  }

  throw new Error(`Whop was still processing ${name} after a minute`);
};

const upload = async (key: string, file: LessonFile) => {
  const {
    id,
    upload_headers: headers,
    upload_url: url,
  } = UploadSchema.parse(
    await whopPost(key, "/files", { filename: file.name, visibility: "private" }),
  );

  await fetchOk(url, {
    body: new Uint8Array(file.data),
    headers: headers ?? {},
    method: "PUT",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });

  await waitUntilReady(key, id, file.name);

  return id;
};

const PERIOD_DAYS = { month: 30, year: 365 } satisfies Record<BillingPeriod, number>;

const priceOf = (cents: number, every: BillingPeriod | null) =>
  every === null
    ? { billing_type: "one_time", initial_price: cents / 100 }
    : {
        billing_period: PERIOD_DAYS[every],
        billing_type: "renewal",
        initial_price: 0,
        renewal_price: cents / 100,
      };

const affiliatesOf = (percent: number | null) =>
  percent === null
    ? { global_affiliate_status: "disabled", member_affiliate_status: "disabled" }
    : {
        global_affiliate_percentage: percent,
        global_affiliate_status: "enabled",
        member_affiliate_percentage: percent,
        member_affiliate_status: "enabled",
      };

const NONE_TO_SELL = { stock: 0, unlimited_stock: false } as const;

const fillCourse = async (
  key: string,
  experienceId: string,
  name: string,
  lessons: readonly Lesson[],
) => {
  const post = async (path: string, body: JsonValue) =>
    Made.parse(await whopPost(key, path, body)).id;

  const courseId = await post("/courses", {
    experience_id: experienceId,
    title: name,
    visibility: "visible",
  });

  const chapterId = await post("/course_chapters", { course_id: courseId, title: name });

  for (const { content, files, title } of lessons) {
    const lessonId = await post("/course_lessons", {
      chapter_id: chapterId,
      content,
      lesson_type: "text",
      title,
    });

    const attachments: { id: string }[] = [];

    for (const file of files) {
      attachments.push({ id: await upload(key, file) });
    }

    await whopPatch(key, `/course_lessons/${encodeURIComponent(lessonId)}`, {
      attachments,
      visibility: "visible",
    });
  }
};

const takeDown = async (key: string, made: readonly string[]) => {
  const left: string[] = [];

  for (const path of made.toReversed()) {
    const gone = await answeringWhop("cleanup", () => whopDelete(key, path));

    if (gone.kind !== "ok" && gone.kind !== "missing") {
      report("whop cleanup", new Error(`${path} is left on Whop: ${gone.reason}`));
      left.push(path.slice(path.lastIndexOf("/") + 1));
    }
  }

  return left.length === 0 ? null : left.join(", ");
};

/**
 * Put a product on Whop whole: its lessons and files behind Whop's own access check, then the
 * price, whose checkout is what anyone buys through. Whop's Courses app shows a buyer the lessons
 * only while they have access. The price is made with none to sell, for `openWhopOffer` to open
 * once the save holds it, and what a failure leaves is taken down.
 */
export const sellOnWhop: WhopOfferer = async ({
  affiliatePercent,
  cents,
  credential: { accountId, key },
  description,
  every,
  lessons,
  name,
}) => {
  const made: string[] = [];

  const offered = await answeringWhop("offer", async () => {
    const product = MadeProduct.parse(
      await whopPost(key, "/products", {
        account_id: accountId,
        description,
        title: name,
        visibility: "hidden",
        ...affiliatesOf(affiliatePercent),
      }),
    );

    const productPath = `/products/${encodeURIComponent(product.id)}`;
    made.push(productPath);

    const experience = Made.parse(
      await whopPost(key, "/experiences", {
        account_id: accountId,
        app_id: COURSES_APP,
        is_public: false,
        name,
      }),
    );

    const experiencePath = `/experiences/${encodeURIComponent(experience.id)}`;
    made.push(experiencePath);
    await fillCourse(key, experience.id, name, lessons);
    await whopPost(key, `${experiencePath}/attach`, { product_id: product.id });
    await whopPatch(key, productPath, { visibility: "visible" });

    const variant = MadeVariant.parse(
      await whopPost(key, "/variants", {
        account_id: accountId,
        currency: "usd",
        product_id: product.id,
        title: name,
        ...NONE_TO_SELL,
        visibility: "hidden",
        ...priceOf(cents, every),
      }),
    );

    return {
      productId: product.id,
      url: variant.purchase_url,
      variantId: variant.id,
    };
  });

  if (offered.kind === "ok") {
    return { kind: "made", ...offered.value };
  }

  const left = await takeDown(key, made);

  return offered.kind === "refused"
    ? { kind: "refused", reason: offered.reason }
    : { kind: "failed", left, reason: offered.reason };
};

const StockSchema = z.object({ stock: z.number().nullish(), unlimited_stock: z.boolean() });
const StandingSchema = StockSchema.extend({ visibility: z.string() });

/**
 * How a price nobody noted as opened stands at Whop: `made`, as `sellOnWhop` left it; `open`, when
 * only the answer to opening it was lost; or `changed` there since, which is the founder's doing.
 */
export const pendingOffer = (
  key: string,
  variantId: string,
): Promise<VendorAnswer<"made" | "open" | "changed">> =>
  answeringWhop("offer check", async () => {
    const {
      stock,
      unlimited_stock: unlimited,
      visibility,
    } = StandingSchema.parse(await whopGet(key, `/variants/${encodeURIComponent(variantId)}`));

    if (visibility === "visible" && unlimited) {
      return "open";
    }

    return visibility === "hidden" && !unlimited && stock === 0 ? "made" : "changed";
  });

const setVariant = async (key: string, variantId: string, body: JsonValue) =>
  StockSchema.parse(await whopPatch(key, `/variants/${encodeURIComponent(variantId)}`, body));

/** Start a price selling. Answers whether it does; asking again of one already open answers the same. */
export const openWhopOffer = (key: string, variantId: string): Promise<VendorAnswer<boolean>> =>
  answeringWhop("offer opening", async () => {
    const opened = await setVariant(key, variantId, {
      unlimited_stock: true,
      visibility: "visible",
    });

    return opened.unlimited_stock;
  });

/**
 * Stop a price selling: it has none left to sell and Whop shows it to nobody. Whoever bought
 * keeps their access. Answers whether it is off; asking again of one already off answers the same.
 */
export const closeWhopOffer = (key: string, variantId: string): Promise<VendorAnswer<boolean>> =>
  answeringWhop("offer switch-off", async () => {
    const closed = await setVariant(key, variantId, { ...NONE_TO_SELL, visibility: "archived" });

    return !closed.unlimited_stock && closed.stock === 0;
  });
