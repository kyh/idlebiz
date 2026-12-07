import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  HANDOFF_TTL_MS,
  SESSION_COOKIE,
  createPageSession,
  fromCommand,
  fromOwnOrigin,
  loopbackOrigin,
} from "./page-session.ts";

const cookieOf = (setCookie: string | null) => {
  const pair = setCookie?.split(";")[0];

  if (pair === undefined) {
    throw new Error("the handoff set no cookie");
  }

  return pair;
};

describe("the page's session", () => {
  it("takes the founder's token as a bearer alone, never as a cookie", () => {
    const session = createPageSession();
    assert.equal(session.founderCalls(`Bearer ${session.founderToken}`), true);
    assert.equal(session.founderCalls(session.founderToken), false);
    assert.equal(session.founderCalls(`Bearer ${session.founderToken}x`), false);
    assert.equal(session.signedIn(`${SESSION_COOKIE}=${session.founderToken}`), false);
    assert.equal(createPageSession().founderCalls(`Bearer ${session.founderToken}`), false);
  });

  it("calls a request a command's only when no browser stamped it", () => {
    assert.equal(fromCommand({}), true);
    assert.equal(fromCommand({ originHeader: "http://127.0.0.1:1" }), false);
    assert.equal(fromCommand({ secFetchSite: "none" }), false);
  });

  it("signs a page in once per handoff, with a cookie no script reads", () => {
    const session = createPageSession();
    const nonce = session.mintHandoff();
    const setCookie = session.redeemHandoff(nonce);
    assert.ok(setCookie !== null);
    assert.match(
      setCookie,
      new RegExp(`^${SESSION_COOKIE}=[\\w-]+; HttpOnly; SameSite=Strict; Path=/$`, "u"),
    );
    assert.equal(session.redeemHandoff(nonce), null);
    assert.equal(session.signedIn(cookieOf(setCookie)), true);
    assert.equal(session.signedIn(`theme=dark; ${cookieOf(setCookie)}`), true);
  });

  it("lets a handoff die unspent after five minutes", () => {
    let now = 1000;
    const session = createPageSession(() => now);
    const nonce = session.mintHandoff();
    now += HANDOFF_TTL_MS;
    assert.equal(session.redeemHandoff(nonce), null);
  });

  it("knows no nonce it never minted, and no other boot's session", () => {
    const session = createPageSession();
    const other = createPageSession();
    assert.equal(session.redeemHandoff("made-up"), null);
    assert.equal(session.signedIn(cookieOf(other.redeemHandoff(other.mintHandoff()))), false);
    assert.equal(session.signedIn(), false);
    assert.equal(session.signedIn(`${SESSION_COOKIE}=`), false);
  });
});

describe("who a request may come from", () => {
  it("names this server's own loopback host, and only that", () => {
    assert.equal(loopbackOrigin("127.0.0.1:5100", 5100), "http://127.0.0.1:5100");
    assert.equal(loopbackOrigin("localhost:5100", 5100), "http://localhost:5100");

    for (const host of ["127.0.0.1:5101", "evil.example:5100", "127.0.0.1", ""]) {
      assert.equal(loopbackOrigin(host, 5100), null);
    }
  });

  it("takes a call from the page's own origin alone", () => {
    const origin = "http://127.0.0.1:5100";

    const from = (headers: { secFetchSite?: string; originHeader?: string }) =>
      fromOwnOrigin({ origin, ...headers });

    assert.equal(from({ secFetchSite: "same-origin" }), true);
    assert.equal(from({ secFetchSite: "none" }), true);
    assert.equal(from({ originHeader: origin, secFetchSite: "same-site" }), false);
    assert.equal(from({ originHeader: origin, secFetchSite: "cross-site" }), false);
    assert.equal(from({ originHeader: origin }), true);
    assert.equal(from({ originHeader: "http://127.0.0.1:5101" }), false);
    assert.equal(from({}), false);
  });
});
