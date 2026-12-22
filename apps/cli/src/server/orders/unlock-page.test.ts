import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openUnlockPage } from "./unlock-page.ts";
import { answerFetch, failFetch, interceptNetwork } from "../test-support/network.ts";

interceptNetwork();

const PAGE = "https://acme.example/unlock?session_id=cs_1";

const landingAt = (location: string) => {
  answerFetch((url: string) =>
    url === PAGE
      ? new Response(null, { headers: { Location: location }, status: 307 })
      : new Response("home"),
  );
};

describe("openUnlockPage", () => {
  it("follows the page to where it ends, and takes one that turns away a made-up checkout as open", async () => {
    landingAt("https://acme.example/?unlock=refused");
    assert.deepEqual(await openUnlockPage(PAGE, false), { kind: "opens" });
  });

  it("is broken when it refuses a checkout that is paid", async () => {
    landingAt("https://acme.example/?unlock=refused");
    const opened = await openUnlockPage(PAGE, true);
    assert.ok(opened.kind === "broken" && opened.why.startsWith("it refuses a checkout"));
  });

  it("is broken when its server could not ask Stripe", async () => {
    landingAt("https://acme.example/?unlock=retry");
    const opened = await openUnlockPage(PAGE, false);
    assert.ok(opened.kind === "broken" && opened.why.startsWith("its server could not ask Stripe"));
  });

  for (const status of [401, 404, 500]) {
    it(`is broken when it answers ${status}`, async () => {
      answerFetch(() => new Response(null, { status }));
      assert.deepEqual(await openUnlockPage(PAGE, false), {
        kind: "broken",
        why: `it answers ${status}`,
      });
    });
  }

  it("takes a 402 for a made-up checkout as an answer, and for a paid one as shut", async () => {
    answerFetch(() => new Response(null, { status: 402 }));
    assert.deepEqual(await openUnlockPage(PAGE, false), { kind: "opens" });
    assert.deepEqual(await openUnlockPage(PAGE, true), { kind: "broken", why: "it answers 402" });
  });

  it("follows no redirect off its own host, or off https, and still reads what one says", async () => {
    const asked: string[] = [];

    const sendTo = (location: string) => {
      answerFetch((url: string) => {
        asked.push(url);

        return new Response(null, { headers: { Location: location }, status: 307 });
      });
    };

    for (const elsewhere of [
      "http://127.0.0.1:5100/",
      "https://localhost/",
      "http://acme.example/",
      "https://acme.example:8443/",
      "https://app.other.example/",
    ]) {
      sendTo(elsewhere);
      assert.deepEqual(await openUnlockPage(PAGE, true), { kind: "opens" });
    }

    sendTo("https://app.other.example/?unlock=retry");
    const opened = await openUnlockPage(PAGE, false);
    assert.equal(opened.kind, "broken");
    assert.deepEqual(new Set(asked), new Set([PAGE]));
  });

  it("follows its own host with and without www, to a page that is missing", async () => {
    answerFetch((url: string) =>
      url === PAGE
        ? new Response(null, {
            headers: { Location: "https://www.acme.example/gone" },
            status: 308,
          })
        : new Response(null, { status: 404 }),
    );
    assert.deepEqual(await openUnlockPage(PAGE, false), {
      kind: "broken",
      why: "it answers 404",
    });
  });

  it("is broken when it redirects without end", async () => {
    answerFetch(() => new Response(null, { headers: { Location: PAGE }, status: 307 }));
    const opened = await openUnlockPage(PAGE, false);
    assert.ok(opened.kind === "broken" && opened.why.includes("redirects more than 10 times"));
  });

  it("is broken when nothing answers", async () => {
    failFetch();
    const opened = await openUnlockPage(PAGE, false);
    assert.ok(opened.kind === "broken" && opened.why.startsWith("it did not load"));
  });
});
