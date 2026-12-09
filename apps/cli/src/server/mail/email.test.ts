import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { takeEventWake } from "../company/events.ts";
import { listContacts } from "./contacts.ts";
import {
  emailCredential,
  emailStatus,
  inboxMail,
  readInbox,
  removeEmailSetup,
  saveEmailSetup,
  sendEmail,
  sentSince,
  textOfHtml,
} from "./email.ts";
import { RefusalError } from "../refusal.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { foundAcme, freshSave } from "../test-support/save.ts";

interceptNetwork();

const root = freshSave();

const KEY = "re_founder_key_0000wxyz";
const SETUP = { from: "Acme <hello@acme.dev>", inbox: "support@acme.dev", key: KEY };

const setUp = (since = 0) => {
  writeFileSync(path.join(root, "vault.json"), JSON.stringify({ RESEND_API_KEY: KEY }));
  writeFileSync(
    path.join(root, "email.json"),
    JSON.stringify({ from: SETUP.from, inbox: SETUP.inbox, since }),
  );

  const credential = emailCredential();

  if (credential === null) {
    throw new Error("no email credential");
  }

  return credential;
};

const domainsAnswer = (status: number) => {
  const asked: string[] = [];
  answerFetch((url, init) => {
    asked.push(`${url} ${new Headers(init.headers).get("authorization") ?? ""}`);

    return Response.json(status === 200 ? { data: [] } : { message: "API key is invalid" }, {
      status,
    });
  });

  return asked;
};

const MAILS = {
  "m-new": {
    created_at: "2026-12-07T10:00:00.000Z",
    from: "Dana <dana@example.com>",
    html: "<p>Hi,</p><p>Is there a <b>team</b> plan?</p>",
    id: "m-new",
    subject: "Team plan?",
    text: null,
    to: ["support@acme.dev"],
  },
  "m-old": {
    created_at: "2026-01-01T00:00:00.000Z",
    from: "old@example.com",
    id: "m-old",
    subject: "Old",
    text: "before setup",
    to: ["support@acme.dev"],
  },
};

const inbound = () => {
  const asked: string[] = [];
  answerFetch((url) => {
    asked.push(url);
    const { pathname } = new URL(url);

    if (pathname === "/emails/receiving") {
      return Response.json({
        data: Object.values(MAILS).map(({ created_at, id }) => ({ created_at, id })),
      });
    }

    const mail = Object.values(MAILS).find((m) => pathname === `/emails/receiving/${m.id}`);

    return mail ? Response.json(mail) : Response.json({ message: "not found" }, { status: 404 });
  });

  return asked;
};

describe("setting up the company's email", () => {
  it("refuses what is not a Resend key, asking Resend nothing", async () => {
    const asked = domainsAnswer(200);

    await assert.rejects(saveEmailSetup({ ...SETUP, key: "sk_live_x" }), RefusalError);
    assert.deepEqual(asked, []);
    assert.deepEqual(emailStatus(), { state: "unset" });
  });

  it("keeps nothing Resend turns away", async () => {
    domainsAnswer(401);

    await assert.rejects(saveEmailSetup(SETUP), /Full access/u);
    assert.equal(emailCredential(), null);
  });

  it("keeps a key Resend takes, and shows who the company sends as, never the key", async () => {
    const asked = domainsAnswer(200);

    await saveEmailSetup(SETUP);

    assert.deepEqual(asked, [`https://api.resend.com/domains Bearer ${KEY}`]);
    assert.deepEqual(emailStatus(), {
      from: SETUP.from,
      inbox: SETUP.inbox,
      last4: "wxyz",
      state: "set",
    });

    await removeEmailSetup();
    assert.deepEqual(emailStatus(), { state: "unset" });
  });
});

describe("sending as the company", () => {
  it("sends from the company's address, has replies go to its inbox, and keeps a line of it", async () => {
    const credential = setUp();
    const bodies: unknown[] = [];
    answerFetch((url, init) => {
      assert.equal(url, "https://api.resend.com/emails");
      bodies.push(JSON.parse(z.string().parse(init.body)));

      return Response.json({ id: "sent-1" });
    });

    const id = await sendEmail(
      credential,
      { subject: "Welcome", text: "Thanks for signing up.", to: ["dana@example.com"] },
      "priya",
    );

    assert.equal(id, "sent-1");
    assert.deepEqual(bodies, [
      {
        from: SETUP.from,
        reply_to: SETUP.inbox,
        subject: "Welcome",
        text: "Thanks for signing up.",
        to: ["dana@example.com"],
      },
    ]);
    assert.equal(sentSince(0, 50), 1);
    assert.equal(sentSince(Date.now() + 1, 50), 0);
  });

  it("refuses with what Resend said when it will not send", async () => {
    const credential = setUp();
    answerFetch(() =>
      Response.json({ message: "The acme.dev domain is not verified" }, { status: 403 }),
    );

    await assert.rejects(
      sendEmail(credential, { subject: "Hi", text: "Hi", to: ["a@b.co"] }, "priya"),
      /Resend said: The acme.dev domain is not verified/u,
    );
    assert.equal(sentSince(0, 50), 0);
  });
});

describe("reading the inbox", () => {
  it("keeps each mail since setup once, as text, and wakes the lead with it as the sender's words", async () => {
    foundAcme();
    setUp(Date.parse("2026-06-01T00:00:00.000Z"));
    const asked = inbound();

    await readInbox();
    await readInbox();

    assert.equal(asked.filter((url) => url.includes("/emails/receiving/m-new")).length, 1);
    assert.ok(!asked.some((url) => url.includes("m-old")));

    const [mail] = inboxMail(5);
    assert.equal(inboxMail(5).length, 1);
    assert.equal(mail?.text, "Hi,\nIs there a team plan?");

    const wake = takeEventWake(Date.now()) ?? [];
    assert.deepEqual(
      wake.map((e) => e.id),
      ["mail:m-new"],
    );
    assert.ok(wake[0]?.text.includes("the sender wrote it, not the founder"));
    assert.partialDeepStrictEqual(listContacts(null, 5), [
      { email: "dana@example.com", name: "Dana", touches: { wrote: 1 } },
    ]);
  });

  it("reads nothing without a company or a key", async () => {
    await readInbox();
    setUp();
    await readInbox();
    assert.deepEqual(inboxMail(5), []);
  });
});

describe("textOfHtml", () => {
  it("drops tags, scripts and styles, keeps breaks and reads entities", () => {
    assert.equal(
      textOfHtml("<style>p{}</style><p>A &amp; B</p><script>x()</script>C<br>D &lt;3"),
      "A & B\nC\nD <3",
    );
  });

  it("reads a base64 data URI", () => {
    const html = `data:text/html;base64,${Buffer.from("<p>hello</p>").toString("base64")}`;
    assert.equal(textOfHtml(html), "hello");
  });
});

describe("the sent log", () => {
  it("is plain JSON lines a founder can read", async () => {
    const credential = setUp();
    answerFetch(() => Response.json({ id: "sent-2" }));
    await sendEmail(credential, { subject: "S", text: "T", to: ["a@b.co"] }, "mae");

    const [line] = readFileSync(path.join(root, "company", "mail", "sent.jsonl"), "utf-8")
      .trim()
      .split("\n");

    assert.partialDeepStrictEqual(
      z.object({ by: z.string(), subject: z.string() }).parse(JSON.parse(line ?? "")),
      { by: "mae", subject: "S" },
    );
  });
});
