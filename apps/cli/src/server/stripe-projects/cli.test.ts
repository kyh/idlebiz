import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { stripeProjectsDir } from "../paths.ts";
import { freshSave } from "../test-support/save.ts";
import { stripeProjects, standInForStripeCli } from "./cli.ts";

freshSave();

const answering = (script: string) => {
  standInForStripeCli([process.execPath, "-e", script]);
};

const ENV = "process.stdout.write(JSON.stringify({ ok: true, data: process.env }))";

describe("stripeProjects", () => {
  it("runs the CLI in a home of IdleBiz's own, with none of main's env but the founder's name and proxies", async () => {
    answering(ENV);
    const answer = await stripeProjects(["status"]);

    assert.ok(answer.ok);
    assert.partialDeepStrictEqual(answer.data, {
      HOME: path.join(stripeProjectsDir(), "home"),
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
    assert.ok(!JSON.stringify(answer.data).includes("NODE_OPTIONS"));
  });

  it("answers what is no JSON as a refusal that shows nothing shaped like a key", async () => {
    answering(
      'process.stderr.write("bad key secret_abcdefghijklmnopqrstuvwxyz\\n"); process.exit(3)',
    );
    const answer = await stripeProjects(["status"]);

    assert.ok(!answer.ok);
    assert.equal(answer.error.code, "UNREADABLE");
    assert.ok(answer.error.message.includes("exit 3"));
    assert.ok(!answer.error.message.includes("abcdefghij"));
  });

  it("runs one call at a time, since each rewrites the same project files", async () => {
    answering(
      'const fs = require("node:fs"); if (fs.existsSync("busy")) process.exit(1); fs.writeFileSync("busy", ""); setTimeout(() => { fs.rmSync("busy"); process.stdout.write(`{"ok":true}`); }, 150)',
    );
    const answers = await Promise.all([stripeProjects(["one"]), stripeProjects(["two"])]);

    assert.deepEqual(
      answers.map(({ ok }) => ok),
      [true, true],
    );
  });

  it("kills a call given up on, and starts none given up on before its turn", async () => {
    answering("setInterval(() => {}, 1000)");
    const giving = new AbortController();
    const first = stripeProjects(["one"], giving.signal);
    const second = stripeProjects(["two"], giving.signal);
    giving.abort();

    await assert.rejects(first, { name: "AbortError" });
    await assert.rejects(second, { name: "AbortError" });
    assert.ok(!existsSync(path.join(stripeProjectsDir(), "project", "busy")));
  });
});
