import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askForInbox, takeOpening } from "./inbox-opening.ts";

describe("the Inbox a menu click asks for", () => {
  it("is opened once, by the first look after the click", () => {
    assert.equal(takeOpening(), null);

    askForInbox();
    askForInbox();

    assert.equal(takeOpening(), "inbox");
    assert.equal(takeOpening(), null);
  });
});
