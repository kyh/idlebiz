import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addressOf, listContacts, noteContact, touchContact } from "./contacts.ts";
import { contactsFile } from "../paths.ts";
import { faultReported } from "../test-support/reports.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";

freshSave();

describe("addressOf", () => {
  it("reads the address out of a header, lowercased, and nothing out of a non-address", () => {
    assert.equal(addressOf("Dana Lee <Dana@Example.com>"), "dana@example.com");
    assert.equal(addressOf(" lee@example.com "), "lee@example.com");
    assert.equal(addressOf("not an address"), null);
  });
});

describe("the contact book", () => {
  it("keeps nobody before a company is founded", () => {
    touchContact("dana@example.com", "wrote", 1);
    foundAcme();
    assert.deepEqual(listContacts(null, 10), []);
  });

  it("counts each dealing with one person under their address, keeping the name a header gave", () => {
    foundAcme();
    touchContact('"Dana Lee" <dana@example.com>', "wrote", 1);
    touchContact("DANA@example.com", "mailed", 2);
    touchContact("dana@example.com", "bought", 3, "acme");

    assert.partialDeepStrictEqual(listContacts(null, 10), [
      {
        email: "dana@example.com",
        firstSeen: 1,
        lastSeen: 3,
        name: "Dana Lee",
        product: "acme",
        touches: { bought: 1, mailed: 1, wrote: 1 },
      },
    ]);
  });

  it("leaves a book it cannot read as it is, and loses no dealing's caller to it", (t) => {
    foundAcme();
    touchContact("dana@example.com", "wrote", 1);
    writeFileSync(contactsFile(), "{ half a book");
    const logged = t.mock.method(console, "error", () => null);

    touchContact("lee@example.com", "wrote", 2);

    assert.ok(faultReported(logged, "contact book"));
    assert.equal(readFileSync(contactsFile(), "utf-8"), "{ half a book");
  });

  it("lists the latest first and finds a person by a note", () => {
    foundAcme();
    touchContact("old@example.com", "wrote", 1);
    touchContact("new@example.com", "wrote", 2);
    noteContact("old@example.com", "Priya", "wants a team plan", "Olu");

    assert.deepEqual(
      listContacts(null, 10).map((c) => c.email),
      ["old@example.com", "new@example.com"],
    );
    assert.deepEqual(
      listContacts("TEAM PLAN", 10).map((c) => c.name),
      ["Olu"],
    );
  });
});
