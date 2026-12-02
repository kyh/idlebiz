import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sha1In } from "./test-identity.ts";

describe("a throwaway identity's SHA-1", () => {
  it("is the fingerprint openssl prints, in capitals with no colons", () => {
    const pairs = Array.from({ length: 20 }, (_, index) => index.toString(16).padStart(2, "0"));
    assert.equal(sha1In(`SHA1 Fingerprint=${pairs.join(":")}\n`), pairs.join("").toUpperCase());
    assert.equal(sha1In(`sha1 Fingerprint=${pairs.join(":").toUpperCase()}`).length, 40);
  });

  it("is refused where openssl printed none", () => {
    assert.throws(() => sha1In("unable to load certificate"), /no SHA-1 fingerprint/u);
  });
});
