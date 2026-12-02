import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { z } from "zod";
import { atomicWrite, readJsonFileForUpdate, readJsonlTail } from "./fs.ts";

const root = mkdtempSync(path.join(tmpdir(), "idlebiz-jsonl-"));
const file = path.join(root, "activity.jsonl");
const RowSchema = z.object({ value: z.number() });

after(() => rmSync(root, { force: true, recursive: true }));

describe("JSONL tail", () => {
  for (const separator of ["", "\n"]) {
    it(`reads the requested rows with final separator ${JSON.stringify(separator)}`, () => {
      writeFileSync(file, `{"value":1}\n{"value":2}\n{"value":3}${separator}`);

      assert.deepEqual(readJsonlTail(file, RowSchema, 1), [{ value: 3 }]);
      assert.deepEqual(readJsonlTail(file, RowSchema, 2), [{ value: 2 }, { value: 3 }]);
    });
  }

  for (const limit of [0, -1]) {
    it(`returns no rows for limit ${limit}`, () => {
      writeFileSync(file, '{"value":1}\n');

      assert.deepEqual(readJsonlTail(file, RowSchema, limit), []);
    });
  }

  it("skips malformed JSON and rows rejected by the schema", () => {
    writeFileSync(file, '{"value":1}\nnot-json\n{"value":"invalid"}\n{"value":2}\n');

    assert.deepEqual(readJsonlTail(file, RowSchema, 4), [{ value: 1 }, { value: 2 }]);
  });

  it("drops the partial first line when a log exceeds the byte cap", () => {
    const oversized = JSON.stringify({ padding: "x".repeat(1024 * 1024), value: 1 });
    writeFileSync(file, `${oversized}\n{"value":2}\n{"value":3}\n`);

    assert.deepEqual(readJsonlTail(file, RowSchema, 10), [{ value: 2 }, { value: 3 }]);
  });
});

describe("JSON file read for an update", () => {
  const json = path.join(root, "config.json");

  it("is null only when the file does not exist", () => {
    rmSync(json, { force: true });

    assert.equal(readJsonFileForUpdate(json, RowSchema), null);
  });

  it("reads a file the schema accepts", () => {
    writeFileSync(json, '{"value":1}');

    assert.deepEqual(readJsonFileForUpdate(json, RowSchema), { value: 1 });
  });

  for (const text of ['{"value":1,}', '{"value":"one"}']) {
    it(`refuses ${JSON.stringify(text)} rather than reading it as empty`, () => {
      writeFileSync(json, text);

      assert.throws(
        () => readJsonFileForUpdate(json, RowSchema),
        ({ message }: Error) => message.includes(`IdleBiz can't read ${json}`),
      );
    });
  }
});

for (const durable of [false, true]) {
  describe(`atomicWrite, durable: ${String(durable)}`, () => {
    const secrets = path.join(root, "vault.json");
    const leak = path.join(root, "leak");

    for (const [kind, plantLink] of [
      ["a symlink", symlinkSync],
      ["a hard link", linkSync],
    ] as const) {
      it(`never writes through ${kind} planted as its tmp`, () => {
        rmSync(`${secrets}.tmp`, { force: true });
        writeFileSync(leak, "");
        plantLink(leak, `${secrets}.tmp`);

        atomicWrite(secrets, "CANARY-NEW-KEY", { durable, mode: 0o600 });

        assert.equal(readFileSync(leak, "utf-8"), "");
        assert.equal(readFileSync(secrets, "utf-8"), "CANARY-NEW-KEY");
        assert.equal(existsSync(`${secrets}.tmp`), false);
      });
    }

    it("gives the file its mode and content over a tmp a crash left with another", () => {
      writeFileSync(`${secrets}.tmp`, "stale", { mode: 0o644 });

      atomicWrite(secrets, "{}", { durable, mode: 0o600 });

      assert.match(statSync(secrets).mode.toString(8), /600$/u);
      assert.equal(readFileSync(secrets, "utf-8"), "{}");
    });
  });
}
