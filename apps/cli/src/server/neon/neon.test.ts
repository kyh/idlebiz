import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import { createDatabase, neonKeyStatus, removeNeonKey, saveNeonKey } from "./neon.ts";
import { RefusalError } from "../refusal.ts";
import { answerFetch, interceptNetwork } from "../test-support/network.ts";
import { freshSave } from "../test-support/save.ts";

interceptNetwork();

freshSave();

const KEY = "napi_founder_key_000000000wxyz";

describe("the Neon key", () => {
  it("refuses what is not a key, asking Neon nothing", async () => {
    const asked: string[] = [];
    answerFetch((url) => {
      asked.push(url);

      return Response.json({ projects: [] });
    });

    await assert.rejects(saveNeonKey("not a key"), RefusalError);
    assert.deepEqual(asked, []);
  });

  it("keeps nothing Neon turns away", async () => {
    answerFetch(() => Response.json({ message: "invalid API key" }, { status: 401 }));

    await assert.rejects(saveNeonKey(KEY), /organization API key/u);
    assert.deepEqual(neonKeyStatus(), { state: "unset" });
  });

  it("keeps a key Neon takes, showing only its last four", async () => {
    answerFetch((url, init) => {
      assert.equal(url, "https://console.neon.tech/api/v2/projects?limit=1");
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${KEY}`);

      return Response.json({ projects: [] });
    });

    await saveNeonKey(KEY);
    assert.deepEqual(neonKeyStatus(), { last4: "wxyz", state: "set" });

    await removeNeonKey();
    assert.deepEqual(neonKeyStatus(), { state: "unset" });
  });
});

describe("createDatabase", () => {
  it("makes a project and answers its URL through the pooler", async () => {
    const bodies: string[] = [];
    answerFetch((url, init) => {
      assert.equal(url, "https://console.neon.tech/api/v2/projects");
      bodies.push(z.string().parse(init.body));

      return Response.json(
        {
          connection_uris: [
            {
              connection_parameters: { pooler_host: "ep-x-pooler.us-east-2.aws.neon.tech" },
              connection_uri:
                "postgresql://owner:secret@ep-x.us-east-2.aws.neon.tech/neondb?sslmode=require",
            },
          ],
          project: { id: "proud-river-123" },
        },
        { status: 201 },
      );
    });

    assert.deepEqual(await createDatabase(KEY, "idlebiz-acme"), {
      kind: "created",
      projectId: "proud-river-123",
      url: "postgresql://owner:secret@ep-x-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
    });
    assert.deepEqual(bodies, ['{"project":{"name":"idlebiz-acme"}}']);
  });

  it("tells a refused key apart from a project Neon will not make", async () => {
    answerFetch(() => Response.json({ message: "nope" }, { status: 401 }));
    assert.deepEqual(await createDatabase(KEY, "idlebiz-acme"), { kind: "refused" });

    answerFetch(() => Response.json({ message: "project limit reached" }, { status: 422 }));
    assert.deepEqual(await createDatabase(KEY, "idlebiz-acme"), {
      kind: "failed",
      reason: "Neon said: project limit reached",
    });
  });
});
