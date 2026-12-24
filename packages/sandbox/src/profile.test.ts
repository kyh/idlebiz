import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { realPathOf, sandboxFor } from "./machine.ts";
import { sandboxedCommand, signInCommand, withoutKeychainHelper } from "./profile.ts";
import type { Sandbox } from "./profile.ts";
import { SANDBOX as SANDBOX_FIXTURE } from "./sandbox.fixture.ts";
import { readBack } from "./read-back.ts";

const SANDBOX: Sandbox = {
  ...SANDBOX_FIXTURE,
  skillFolders: [],
  sockets: [],
  unreadable: [{ match: "subpath", path: "/Users/me/.idlebiz/vault.json" }],
  writable: [],
};

const WORKSPACE = "/Users/me/.idlebiz/company/products/ledger/workspace";

it("starts a CLI with macOS's Keychain helper refused and nothing else", () => {
  const { bin, lines, runs } = readBack(withoutKeychainHelper(["stripe", "projects"]));

  assert.equal(bin, "/usr/bin/sandbox-exec");
  assert.deepEqual(lines, [
    "(version 1)",
    "(allow default)",
    '(deny process-exec (literal "/usr/bin/security"))',
  ]);
  assert.deepEqual(runs, ["stripe", "projects"]);
});

describe("sandboxedCommand", () => {
  it("runs argv under sandbox-exec with the profile inline", () => {
    const { bin, flag, profile, runs } = readBack(
      sandboxedCommand(SANDBOX, "claude", ["node", "a.js"]),
    );

    assert.deepEqual([bin, flag], ["/usr/bin/sandbox-exec", "-p"]);
    assert.match(profile, /^\(version 1\)\n\(allow default\)/u);
    assert.deepEqual(runs, ["node", "a.js"]);
  });

  it("hands every path over as a parameter, never quoted into the profile", () => {
    const odd = '/Users/me/we"ird) (allow file-read*';

    const { denied, profile } = readBack(
      sandboxedCommand({ ...SANDBOX, unreadable: [{ match: "subpath", path: odd }] }, "claude", []),
    );

    assert.ok(!profile.includes('we"ird'));
    assert.deepEqual(denied("file-read* file-write*"), [odd, "/Users/me/.codex"]);
  });

  it("denies every write, then allows each runner the scratch folders and its own state, never the other's", () => {
    const claude = readBack(sandboxedCommand(SANDBOX, "claude", []));
    const codex = readBack(sandboxedCommand(SANDBOX, "codex", []));

    for (const { lines } of [claude, codex]) {
      assert.ok(lines.includes("(deny file-write*)"));
      assert.ok(
        lines.indexOf("(deny file-write*)") <
          lines.findIndex((line) => line.startsWith("(allow file-write* (subpath (param")),
      );
    }

    assert.ok(
      new Set(claude.allowed("file-write*")).isSupersetOf(
        new Set([
          "/private/tmp",
          "/Users/me/.claude/sessions",
          "/Users/me/.agent-browser/namespaces/idlebiz-c",
        ]),
      ),
    );
    assert.ok(!claude.allowed("file-write*").includes("/Users/me/.claude"));
    assert.ok(!claude.allowed("file-write*").includes("/Users/me/.codex/auth.json"));
    assert.ok(claude.denied("file-read* file-write*").includes("/Users/me/.codex"));
    assert.ok(codex.allowed("file-write*").includes("/Users/me/.codex/auth.json"));
    assert.ok(codex.denied("file-read* file-write*").includes("/Users/me/.claude"));
    assert.ok(
      claude.lineOf("deny", "file-write*", "/Users/me/.claude") <
        claude.lineOf("allow", "file-write*", "/Users/me/.claude/sessions"),
    );
    assert.ok(
      claude.lineOf("allow", "file-write*", "/private/tmp") <
        claude.lineOf("deny", "file-write*", "/Users/me/.claude"),
    );
  });

  it("has codex runs find the founder's codex rules missing, and claude runs find none of codex's home", () => {
    const codex = readBack(sandboxedCommand(SANDBOX, "codex", []));
    const claude = readBack(sandboxedCommand(SANDBOX, "claude", []));
    const hidden = codex.lineOf("deny", "file-read* file-write*", "/Users/me/.codex/rules");
    assert.match(codex.lines[hidden] ?? "", /\(with errno ENOENT\)\)$/u);
    assert.equal(
      codex.lines.slice(hidden + 1).some((line) => line.includes("file-")),
      false,
    );
    assert.ok(!claude.params.includes("/Users/me/.codex/rules"));
    assert.ok(claude.denied("file-read* file-write*").includes("/Users/me/.codex"));
  });

  it("closes the Keychain to codex runs whichever program asks, and leaves it to claude's", () => {
    const keychain = /\(deny mach-lookup \(global-name "com\.apple\.SecurityServer"\)/u;
    const claude = readBack(sandboxedCommand(SANDBOX, "claude", [])).profile;
    const codex = readBack(sandboxedCommand(SANDBOX, "codex", [])).profile;
    assert.match(codex, keychain);
    assert.doesNotMatch(claude, keychain);
    assert.ok(!`${claude}${codex}`.includes("/usr/bin/security"));
  });

  it("closes the pasteboard, where the founder pastes a key, to every run whichever program asks, and leaves it to a sign-in", () => {
    const pasteboard = '(deny mach-lookup (global-name "com.apple.pasteboard.1"))';

    for (const runner of ["claude", "codex"] as const) {
      assert.ok(readBack(sandboxedCommand(SANDBOX, runner, [])).lines.includes(pasteboard));
      assert.ok(!readBack(signInCommand(SANDBOX, runner, [])).lines.includes(pasteboard));
    }
  });

  it("closes the save, reopens the run's own folders, then holds every later rule inside them", () => {
    const sandbox: Sandbox = {
      ...SANDBOX,
      claudeProjects: {
        own: "/Users/me/.claude/projects/-w",
        projects: "/Users/me/.claude/projects",
      },
      runsAsFounder: [{ match: "subpath", path: "/private/tmp/shims" }],
      writable: [{ match: "subpath", path: WORKSPACE }],
    };

    const { lineOf, lines, denied } = readBack(sandboxedCommand(sandbox, "claude", []));
    const scratch = lineOf("allow", "file-write*", "/private/tmp");
    const save = lineOf("deny", "file-write*", "/Users/me/.idlebiz");
    const reopened = lineOf("allow", "file-write*", WORKSPACE);
    const shim = lineOf("deny", "file-write*", "/private/tmp/shims");
    const opened = lines.findIndex((line) => line.includes('(require-not (regex #"/\\.git/'));
    const kept = lineOf("deny", "file-write-create file-write-unlink", WORKSPACE);
    assert.equal(
      [scratch, save, reopened, shim, opened, kept].every((at) => at > -1),
      true,
    );
    assert.ok(scratch < save);
    assert.ok(save < reopened);
    assert.ok(reopened < shim);
    assert.ok(reopened < opened);
    assert.ok(reopened < kept);
    assert.ok(denied("file-write-create file-write-unlink").includes(WORKSPACE));
    const home = lineOf("deny", "file-write*", "/Users/me/.claude");
    assert.ok(home > -1);
    const ownProject = lineOf("allow", "file-write*", "/Users/me/.claude/projects/-w");
    assert.ok(ownProject > home);
    assert.ok(ownProject < opened);
    assert.ok(
      !readBack(sandboxedCommand(sandbox, "codex", [])).params.includes(
        "/Users/me/.claude/projects/-w",
      ),
    );
  });

  it("lets no run open anything through LaunchServices, and only a sign-in open the browser", () => {
    const opensNothing = "(deny lsopen)";

    for (const runner of ["claude", "codex"] as const) {
      assert.ok(readBack(sandboxedCommand(SANDBOX, runner, [])).lines.includes(opensNothing));
      assert.ok(!readBack(signInCommand(SANDBOX, runner, [])).lines.includes(opensNothing));
    }
  });

  it("lets no run mount, have launchd start a job or have cfprefsd write a preference, each outside the sandbox", () => {
    const doneForIt = [
      "(deny file-mount file-unmount)",
      "(deny job-creation)",
      "(deny user-preference-write)",
    ];

    for (const runner of ["claude", "codex"] as const) {
      const { lines } = readBack(sandboxedCommand(SANDBOX, runner, []));
      assert.deepEqual(
        lines.filter((line) => /file-mount|job-creation|user-preference/u.test(line)),
        doneForIt,
      );
      assert.doesNotMatch(
        readBack(signInCommand(SANDBOX, runner, [])).profile,
        /file-mount|job-creation|user-preference/u,
      );
    }
  });

  it("connects to no socket but DNS's, syslog's, the run's own folders' and its runner's agent-browser namespace", () => {
    const agent = "/private/tmp/cc-socks";

    const { allowed, denied, lines, lineOf, profile } = readBack(
      sandboxedCommand(
        {
          ...SANDBOX,
          sockets: [{ match: "subpath", path: agent }],
          writable: [{ match: "subpath", path: WORKSPACE }],
        },
        "claude",
        [],
      ),
    );

    const none = lines.indexOf("(deny network-outbound (remote unix-socket))");
    assert.notEqual(none, -1);
    assert.equal(
      lines[none + 1],
      '(allow network-outbound (remote unix-socket (literal "/private/var/run/mDNSResponder")) (remote unix-socket (literal "/private/var/run/syslog")))',
    );
    assert.deepEqual(allowed("network-outbound"), [
      WORKSPACE,
      "/Users/me/.agent-browser/namespaces/idlebiz-c",
    ]);
    assert.ok(lineOf("allow", "network-outbound", WORKSPACE) > none);
    assert.ok(denied("file-write*").includes(agent));
    assert.ok(profile.includes('(deny network-outbound (remote tcp "localhost:9222"))'));
  });

  it("lets a run connect to its own line to the company, and names no other run's", () => {
    const own = "/Users/me/.idlebiz/.run/0123456789ab";

    const { allowed, denied } = readBack(
      sandboxedCommand({ ...SANDBOX, apiSocket: [{ match: "subpath", path: own }] }, "codex", []),
    );

    assert.deepEqual(allowed("network-outbound"), [
      "/Users/me/.agent-browser/namespaces/idlebiz-x",
      own,
    ]);
    assert.ok(denied("file-write*").includes("/Users/me/.idlebiz"));
    assert.ok(!allowed("file-write*").includes(own));
    assert.deepEqual(readBack(sandboxedCommand(SANDBOX, "codex", [])).allowed("network-outbound"), [
      "/Users/me/.agent-browser/namespaces/idlebiz-x",
    ]);
  });

  it("has every deny report the run's label, a parameter apart from the paths, and none without one", () => {
    const labelled = readBack(
      sandboxedCommand({ ...SANDBOX, label: 'run:ann/t") (allow default' }, "claude", []),
    );

    const denies = labelled.lines.filter((line) => line.startsWith("(deny "));
    assert.ok(denies.length > 10);

    for (const line of denies) {
      assert.match(line, / \(with message \(param "LABEL"\)\)\)$/u);
    }

    assert.ok(!labelled.profile.includes("run:ann"));
    const argv = sandboxedCommand({ ...SANDBOX, label: "run:ann/t" }, "claude", ["true"]);
    assert.deepEqual(argv.slice(-3), ["-D", "LABEL=run:ann/t", "true"]);
    assert.ok(!readBack(sandboxedCommand(SANDBOX, "claude", [])).profile.includes("with message"));
  });

  it("leaves out a rule with nothing to reach, which would reach everything", () => {
    const bare: Sandbox = {
      ...SANDBOX,
      closedPorts: [],
      runners: {
        claude: {
          absent: [],
          account: [],
          folder: "/Users/me/.claude",
          home: [],
          personal: [],
          state: [],
        },
        codex: {
          absent: [],
          account: [],
          folder: "/Users/me/.codex",
          home: [],
          personal: [],
          state: [],
        },
      },
      save: [],
      scratch: [],
      unreadable: [],
    };

    const { lines } = readBack(sandboxedCommand(bare, "claude", []));
    assert.deepEqual(
      lines.filter((line) => /^\((?:allow|deny) [\w* -]+\)$/u.test(line)),
      [
        "(allow default)",
        "(deny lsopen)",
        "(deny file-mount file-unmount)",
        "(deny job-creation)",
        "(deny user-preference-write)",
        "(deny file-write*)",
      ],
    );
  });
});

describe("a runner's home moved out of HOME", () => {
  let box = "";
  let home = "";
  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-moved-")));
    home = path.join(box, "home");
    mkdirSync(path.join(home, ".idlebiz"), { recursive: true });
  });
  afterEach(() => {
    rmSync(box, { force: true, recursive: true });
  });

  const sandboxMoving = (env: Record<string, string>) =>
    sandboxFor({
      clis: [],
      closedPorts: [],
      env,
      home,
      hostOnly: [],
      pathDirs: [],
      save: path.join(home, ".idlebiz"),
      scratch: [path.join(box, "tmp")],
      shims: [],
      sshAgent: null,
      writable: [],
    });

  it("keeps the one in HOME, account file and all, from the other runner's runs, and opens none of it", async () => {
    const moved = path.join(box, "stand-in/claude");
    const sandbox = await sandboxMoving({ CLAUDE_CONFIG_DIR: moved });
    const usual = [path.join(home, ".claude"), path.join(home, ".claude.json")];
    assert.deepEqual(sandbox.runners.claude.home, [
      { match: "subpath", path: moved },
      { match: "subpath", path: path.join(home, ".claude") },
      { match: "prefix", path: path.join(home, ".claude.json") },
    ]);
    assert.deepEqual(sandbox.runners.claude.account, [
      { match: "prefix", path: path.join(moved, ".claude.json") },
    ]);
    assert.ok(
      new Set(
        readBack(sandboxedCommand(sandbox, "codex", [])).denied("file-read* file-write*"),
      ).isSupersetOf(new Set([moved, ...usual])),
    );
    assert.ok(
      new Set(readBack(sandboxedCommand(sandbox, "claude", [])).denied("file-write*")).isSupersetOf(
        new Set(usual),
      ),
    );
    const signIn = readBack(signInCommand(sandbox, "claude", [])).allowed("file-write*");
    assert.ok(signIn.includes(path.join(moved, ".claude.json")));
    assert.ok(!signIn.includes(path.join(home, ".claude.json")));
  });

  it("keeps codex's from claude's runs too, and names a home moved to where it was once", async () => {
    const moved = path.join(box, "stand-in/codex");

    const sandbox = await sandboxMoving({
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
      CODEX_HOME: moved,
    });

    assert.deepEqual(sandbox.runners.codex.home, [
      { match: "subpath", path: moved },
      { match: "subpath", path: path.join(home, ".codex") },
    ]);
    assert.ok(
      new Set(
        readBack(sandboxedCommand(sandbox, "claude", [])).denied("file-read* file-write*"),
      ).isSupersetOf(new Set([moved, path.join(home, ".codex")])),
    );
    assert.deepEqual(sandbox.runners.claude.home, [
      { match: "subpath", path: path.join(home, ".claude") },
      { match: "prefix", path: path.join(home, ".claude.json") },
    ]);
  });

  it("keeps the account file in HOME theirs when the home is moved to where a link in HOME leads", async () => {
    const dotfiles = path.join(box, "dotfiles/claude");
    mkdirSync(dotfiles, { recursive: true });
    symlinkSync(dotfiles, path.join(home, ".claude"));
    const sandbox = await sandboxMoving({ CLAUDE_CONFIG_DIR: dotfiles });
    const theirs = path.join(home, ".claude.json");
    assert.deepEqual(sandbox.runners.claude.home, [
      { match: "subpath", path: dotfiles },
      { match: "prefix", path: theirs },
    ]);
    assert.deepEqual(sandbox.runners.claude.account, [
      { match: "prefix", path: path.join(dotfiles, ".claude.json") },
    ]);
    assert.ok(
      readBack(sandboxedCommand(sandbox, "codex", []))
        .denied("file-read* file-write*")
        .includes(theirs),
    );
    assert.ok(
      readBack(sandboxedCommand(sandbox, "claude", []))
        .denied("file-write*")
        .includes(theirs),
    );
  });
});

describe("realPathOf", () => {
  let box = "";
  beforeEach(() => {
    box = realpathSync(mkdtempSync(path.join(tmpdir(), "idlebiz-real-")));
  });
  afterEach(() => {
    rmSync(box, { force: true, recursive: true });
  });

  it("follows every symlink on the way, and keeps what does not exist yet as named", async () => {
    mkdirSync(path.join(box, "elsewhere"));
    symlinkSync(path.join(box, "elsewhere"), path.join(box, "link"));
    assert.equal(await realPathOf(path.join(box, "link")), path.join(box, "elsewhere"));
    assert.equal(
      await realPathOf(path.join(box, "link/new/file.html")),
      path.join(box, "elsewhere/new/file.html"),
    );
    const linkedTmp = path.join(tmpdir(), path.basename(box));
    assert.equal(await realPathOf(linkedTmp), box);
  });
});
