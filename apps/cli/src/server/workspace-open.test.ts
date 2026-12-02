import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { judgeAgentPath, judgeOpening } from "./workspace-open.ts";

const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "idlebiz-outside-")));
const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "idlebiz-workspace-")));
const product = realpathSync.native(mkdtempSync(path.join(tmpdir(), "idlebiz-product-")));

mkdirSync(path.join(root, "docs"));

mkdirSync(path.join(root, "Report.app"));

writeFileSync(path.join(root, "run.command"), "#!/bin/sh\n");

writeFileSync(path.join(root, "README.MD"), "# hi\n");

symlinkSync(path.join(root, "run.command"), path.join(root, "notes.md"));

writeFileSync(path.join(root, "a.md"), "# hi\n");

writeFileSync(path.join(root, "b.md"), "# hi\n");

mkdirSync(path.join(root, "Bare/Contents"), { recursive: true });

writeFileSync(path.join(root, "Bare/Contents/PkgInfo"), "APPL????");

const onMac = process.platform === "darwin";

if (onMac) {
  execFileSync("/usr/bin/xattr", [
    "-w",
    "com.apple.LaunchServices.OpenWith",
    "x",
    path.join(root, "a.md"),
  ]);
  execFileSync("/usr/bin/xattr", [
    "-wx",
    "com.apple.FinderInfo",
    `616c69734d414353${"0".repeat(48)}`,
    path.join(root, "b.md"),
  ]);
  execFileSync("/usr/bin/xattr", [
    "-wx",
    "com.apple.FinderInfo",
    `00000000000000002000${"0".repeat(44)}`,
    path.join(root, "Bare"),
  ]);
}

writeFileSync(path.join(outside, "secret.md"), "# not yours\n");

symlinkSync(path.join(outside, "secret.md"), path.join(root, "out.md"));

writeFileSync(path.join(product, "index.html"), "<p>hi</p>\n");

after(() => {
  for (const dir of [root, product, outside]) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("judgeOpening", () => {
  for (const [rel, real] of [
    ["Report.app/", path.join(root, "Report.app")],
    ["run.command", path.join(root, "run.command")],
    ["notes.md", path.join(root, "run.command")],
  ] as const) {
    it(`reveals ${JSON.stringify(rel)} at its real path`, () => {
      assert.deepEqual(judgeOpening([root], rel), { kind: "reveal", path: real });
    });
  }

  for (const rel of [
    "out.md",
    "../x",
    `../${path.basename(outside)}/secret.md`,
    "missing.md",
    path.join(outside, "secret.md"),
  ]) {
    it(`refuses ${JSON.stringify(rel)}`, () => {
      assert.equal(judgeOpening([root], rel), null);
    });
  }

  describe("on macOS, where it can read what LaunchServices would do", { skip: !onMac }, () => {
    for (const [rel, real] of [
      ["", root],
      ["docs/", path.join(root, "docs")],
      ["README.MD", path.join(root, "README.MD")],
    ] as const) {
      it(`opens ${JSON.stringify(rel)}`, () => {
        assert.deepEqual(judgeOpening([root], rel), { kind: "open", path: real });
      });
    }

    it("opens an absolute path inside a root", () => {
      assert.deepEqual(judgeOpening([root, product], product), { kind: "open", path: product });
    });

    it("tries every root and skips one that does not exist", () => {
      assert.deepEqual(judgeOpening([path.join(root, "gone"), root, product], "index.html"), {
        kind: "open",
        path: path.join(product, "index.html"),
      });
    });

    for (const [rel, real] of [
      ["Bare", path.join(root, "Bare")],
      ["a.md", path.join(root, "a.md")],
      ["b.md", path.join(root, "b.md")],
    ] as const) {
      it(`reveals ${JSON.stringify(rel)}, which its attributes mark as an app`, () => {
        assert.deepEqual(judgeOpening([root], rel), { kind: "reveal", path: real });
      });
    }
  });
});

describe("judgeAgentPath", () => {
  const save = realpathSync.native(mkdtempSync(path.join(tmpdir(), "idlebiz-save-")));
  const shared = path.join(save, "acme", "shared");
  const first = path.join(save, "acme", "products", "gizmo", "workspace");
  const second = path.join(save, "acme", "products", "side-quest", "workspace");

  for (const dir of [shared, first, second]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "index.html"), "<p>hi</p>\n");
  }

  const roots = [shared, first, second];
  after(() => rmSync(save, { force: true, recursive: true }));

  for (const [token, dir] of [
    [path.join(second, "index.html"), second],
    [path.join(first, "index.html"), first],
    ["/Users/else/.idlebiz/acme/products/side-quest/workspace/index.html", second],
    ["/Users/else/.idlebiz/acme/products/gizmo/workspace/index.html", first],
    ["/Users/else/.idlebiz/acme/shared/index.html", shared],
    ["index.html", shared],
  ] as const) {
    it(`opens ${JSON.stringify(token)} under the root it names`, () => {
      assert.equal(judgeAgentPath(roots, token)?.path, path.join(dir, "index.html"));
    });
  }

  it("refuses an absolute path that names no workspace", () => {
    assert.equal(judgeAgentPath(roots, "/etc/index.html"), null);
  });
});
