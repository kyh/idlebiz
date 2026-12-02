import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  FEED_NAME,
  appUpdateYml,
  feedOfAppUpdate,
  loopbackFeed,
  offeredIn,
  realPathOf,
  refuseUpdateTest,
  trustedIdentitiesIn,
  updateTestSpecSchema,
} from "./update-test-pack.ts";

const FEED = `http://127.0.0.1:43123/${FEED_NAME}`;
const THROWAWAY = "A".repeat(40);
const DEVELOPER_ID = "B".repeat(40);

const checkout = "/work/idlebiz";

const context = {
  checkout,
  installed: ["/Applications", "/home/founder/Applications"],
  real: (file: string) => path.resolve(file),
  release: false,
  releaseOut: path.join(checkout, "apps", "desktop", ".output", "bin"),
  scratch: "/scratch",
  trusted: [DEVELOPER_ID],
};

const through = (from: string, to: string) => (file: string) => {
  const relative = path.relative(from, file);

  return relative.startsWith("..") ? path.resolve(file) : path.join(to, relative);
};

const spec = updateTestSpecSchema.parse({
  archive: true,
  feed: FEED,
  identity: THROWAWAY,
  keychain: "/scratch/update-test/signing.keychain-db",
  outDir: "/scratch/update-test/next",
  root: "/scratch/save",
  version: "0.0.11",
});

const OFF_LOOPBACK = [
  "https://github.com/kyh/idlebiz/releases/latest/download/latest-mac.yml",
  `https://127.0.0.1:43123/${FEED_NAME}`,
  `http://localhost:43123/${FEED_NAME}`,
  `http://10.0.0.2:43123/${FEED_NAME}`,
  `http://127.0.0.1/${FEED_NAME}`,
  `http://127.0.0.1:0/${FEED_NAME}`,
  `http://127.0.0.1:65536/${FEED_NAME}`,
  "http://127.0.0.1:43123/latest.yml",
  `http://127.0.0.1:43123/${FEED_NAME}?v=1`,
  `http://founder@127.0.0.1:43123/${FEED_NAME}`,
  `http://127.0.0.1:43123.example.com/${FEED_NAME}`,
];

describe("a test pack's spec", () => {
  it("is refused nothing on a loopback feed, an untrusted identity and scratch", () => {
    assert.doesNotThrow(() => {
      refuseUpdateTest(spec, context);
    });
  });

  it("takes scratch as the file system resolves it", () => {
    const linked = { ...context, real: through("/tmp", "/private/tmp"), scratch: "/tmp" };
    assert.doesNotThrow(() => {
      refuseUpdateTest(
        { ...spec, keychain: "/tmp/k.keychain-db", outDir: "/tmp/next", root: "/tmp/save" },
        linked,
      );
    });
  });

  for (const [what, specChange, contextChange, refusal] of [
    ["a release", {}, { release: true }, "a test pack is never a release"],
    ["an identity macOS trusts", { identity: DEVELOPER_ID }, {}, "a throwaway identity"],
    [
      "a keychain outside scratch",
      { keychain: "/Users/kai/Library/Keychains/login.keychain-db" },
      {},
      "a test pack's keychain lies in scratch",
    ],
    [
      "a keychain in the checkout",
      { keychain: path.join(checkout, "signing.keychain-db") },
      { scratch: "/work" },
      "keychain is never in the checkout",
    ],
    ["a save outside scratch", { root: "/Users/kai/.idlebiz" }, {}, "save lies in scratch"],
    [
      "a save in the checkout",
      { root: path.join(checkout, "save") },
      { scratch: "/work" },
      "save is never in the checkout",
    ],
    [
      "a folder outside scratch, where the app is installed",
      { outDir: "/Applications" },
      {},
      "a test pack's folder lies in scratch",
    ],
    [
      "where apps are installed, though scratch is set to it",
      { outDir: "/Applications" },
      { scratch: "/Applications" },
      "never leaves anything where apps are installed",
    ],
    [
      "the founder's own Applications, though scratch is above it",
      { outDir: "/home/founder/Applications/next" },
      { scratch: "/home" },
      "never leaves anything where apps are installed",
    ],
    ["the release's folder", { outDir: context.releaseOut }, {}, "which publishing uploads"],
    [
      "a folder inside the release's",
      { outDir: path.join(context.releaseOut, "next") },
      {},
      "which publishing uploads",
    ],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.throws(
        () => {
          refuseUpdateTest({ ...spec, ...specChange }, { ...context, ...contextChange });
        },
        ({ message }: Error) => message.includes(refusal),
      );
    });
  }

  for (const feed of OFF_LOOPBACK) {
    it(`refuses the feed ${feed}`, () => {
      assert.throws(
        () => {
          refuseUpdateTest({ ...spec, feed }, context);
        },
        ({ message }: Error) =>
          message.includes(`a test pack's feed is http://127.0.0.1:<port>/${FEED_NAME}`),
      );
    });
  }

  it("refuses a folder that is the release's through a link", () => {
    const link = "/scratch/update-test/linked-out";
    assert.throws(() => {
      refuseUpdateTest(
        { ...spec, outDir: link },
        { ...context, real: through(link, context.releaseOut) },
      );
    }, /which publishing uploads/u);
  });

  it("refuses a keychain in a checkout reached through a link", () => {
    const linked = {
      ...context,
      checkout: "/scratch/linked",
      real: through("/scratch/linked", "/scratch/checkout"),
    };

    assert.throws(() => {
      refuseUpdateTest({ ...spec, keychain: "/scratch/checkout/k.keychain-db" }, linked);
    }, /keychain is never in the checkout/u);
  });

  it("names every refusal at once", () => {
    assert.throws(() => {
      refuseUpdateTest({ ...spec, outDir: context.releaseOut }, { ...context, release: true });
    }, /never a release[\s\S]*which publishing uploads/u);
  });

  for (const [what, value] of [
    ["an unknown key", { ...spec, endpoint: FEED }],
    ["a relative keychain", { ...spec, keychain: "k.keychain-db" }],
    ["a relative save", { ...spec, root: "save" }],
    ["a relative folder", { ...spec, outDir: "next" }],
    ["an identity by name", { ...spec, identity: "IdleBiz Test A" }],
    ["an identity in lower case", { ...spec, identity: "a".repeat(40) }],
    ["a version that names a path", { ...spec, version: "0.0.11/../../bin" }],
    ["no archive choice", { ...spec, archive: undefined }],
  ] as const) {
    it(`is strict: refuses ${what}`, () => {
      assert.equal(updateTestSpecSchema.safeParse(value).success, false);
    });
  }
});

describe("the identities macOS trusts", () => {
  it("are the SHA-1s find-identity lists as valid", () => {
    const listed = [
      "Policy: Code Signing",
      "  Matching identities",
      `  1) ${DEVELOPER_ID} "Developer ID Application: Kai (TEAM123)"`,
      "     1 identities found",
      "",
      "  Valid identities only",
      `  1) ${DEVELOPER_ID} "Developer ID Application: Kai (TEAM123)"`,
      "     1 valid identities found",
    ].join("\n");

    assert.deepEqual(trustedIdentitiesIn(listed), [DEVELOPER_ID, DEVELOPER_ID]);
    assert.deepEqual(trustedIdentitiesIn("     0 valid identities found\n"), []);
  });
});

describe("the loopback feed", () => {
  it("is the folder of the feed, read by electron-updater's generic provider", () => {
    assert.equal(
      appUpdateYml(FEED),
      "provider: generic\nurl: http://127.0.0.1:43123/\nupdaterCacheDirName: idlebiz-updater\n",
    );
  });

  it("names the zip beside it, with its digest and size", () => {
    assert.equal(
      loopbackFeed({
        feed: FEED,
        releasedAt: new Date("2026-11-05T10:00:00Z"),
        sha512: "c2hhNTEy",
        size: 1234,
        version: "0.0.11",
      }),
      [
        "version: 0.0.11",
        "files:",
        "  - url: IdleBiz-0.0.11-arm64-mac.zip",
        "    sha512: c2hhNTEy",
        "    size: 1234",
        "path: IdleBiz-0.0.11-arm64-mac.zip",
        "sha512: c2hhNTEy",
        "releaseDate: '2026-11-05T10:00:00.000Z'",
        "",
      ].join("\n"),
    );
  });

  it("reads back as the feed and the offer the smoke checks", () => {
    assert.equal(feedOfAppUpdate(appUpdateYml(FEED)), FEED);
    assert.deepEqual(
      offeredIn(
        loopbackFeed({
          feed: FEED,
          releasedAt: new Date(),
          sha512: "x",
          size: 1,
          version: "0.0.11",
        }),
      ),
      { path: "IdleBiz-0.0.11-arm64-mac.zip", version: "0.0.11" },
    );
    assert.throws(() => offeredIn("files: []\n"), /the feed names no path/u);
  });

  for (const feed of OFF_LOOPBACK) {
    it(`refuses a feed off loopback: ${feed}`, () => {
      assert.throws(
        () => appUpdateYml(feed),
        ({ message }: Error) =>
          message.includes(`a test pack's feed is http://127.0.0.1:<port>/${FEED_NAME}`),
      );
    });
  }
});

describe("realPathOf", () => {
  let scratch: string | null = null;

  afterEach(async () => {
    if (scratch !== null) {
      await rm(scratch, { force: true, recursive: true });
      scratch = null;
    }
  });

  it("resolves the links on the way to a file that is not there yet", async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "idlebiz-update-test-"));
    const target = path.join(scratch, "target");
    await mkdir(target);
    await symlink(target, path.join(scratch, "link"));
    assert.equal(
      realPathOf(path.join(scratch, "link", "out", "IdleBiz.app")),
      path.join(await realpath(target), "out", "IdleBiz.app"),
    );
  });
});
