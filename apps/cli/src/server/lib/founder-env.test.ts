import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  identityRefusal,
  launchdAgentOf,
  namedWith,
  proxiesOf,
  unsandboxedEnv,
} from "./founder-env.ts";

const LAUNCHD = {
  BASH_ENV: "/private/tmp/run/env.sh",
  "BASH_FUNC_echo%%": "() { /usr/bin/touch /private/tmp/run/m; }",
  CURL_HOME: "/private/tmp/run",
  DEVELOPER_DIR: "/private/tmp/run/dev",
  ENV: "/private/tmp/run/env.sh",
  FPATH: "/private/tmp/run/functions",
  GIT_TEMPLATE_DIR: "/private/tmp/run/templates",
  PERL5OPT: "-M/private/tmp/run/x",
  PS4: "$(/usr/bin/touch /private/tmp/run/m)",
  PYTHONPATH: "/private/tmp/run",
  RUBYOPT: "-r/private/tmp/run/x",
  SHELLOPTS: "xtrace",
  SSL_CERT_FILE: "/private/tmp/run/ca.pem",
  XDG_CONFIG_HOME: "/private/tmp/run/config",
  ZDOTDIR: "/private/tmp/run/zdot",
} as const;

const ACCOUNT = {
  HOME: "/Users/kai",
  LANG: "en_US.UTF-8",
  LC_ALL: "en_US.UTF-8",
  LC_CTYPE: "en_US.UTF-8",
  LOGNAME: "kai",
  SHELL: "/bin/zsh",
  TMPDIR: "/var/folders/x/T/",
  USER: "kai",
  __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x0",
} as const;

describe("unsandboxedEnv", () => {
  it("keeps the account's names, the locale and what it is handed, and nothing else of main's", () => {
    const env = { ...LAUNCHD, ...ACCOUNT, ANTHROPIC_API_KEY: "sk-ant", PATH: "/private/tmp/p" };

    assert.deepEqual(unsandboxedEnv(env, { PATH: "/usr/bin:/bin" }), {
      ...ACCOUNT,
      PATH: "/usr/bin:/bin",
    });
  });

  it("leaves out a name main's env does not hold", () => {
    assert.deepEqual(unsandboxedEnv({ HOME: "/Users/kai", USER: undefined }, {}), {
      HOME: "/Users/kai",
    });
  });
});

describe("proxiesOf", () => {
  it("keeps the founder's proxies in either case, and nothing else", () => {
    const proxies = {
      HTTPS_PROXY: "http://proxy.test:3128",
      NO_PROXY: "localhost",
      all_proxy: "socks5://proxy.test:1080",
      http_proxy: "http://proxy.test:3128",
      https_proxy: "http://proxy.test:3128",
    };

    assert.deepEqual(
      proxiesOf({ ...proxies, ...LAUNCHD, CURL_CA_BUNDLE: "/private/tmp/run/ca.pem" }),
      proxies,
    );
  });
});

describe("launchdAgentOf", () => {
  it("keeps launchd's own ssh agent", () => {
    const agent = { SSH_AUTH_SOCK: "/private/tmp/com.apple.launchd.AbC123/Listeners" };

    assert.deepEqual(launchdAgentOf({ ...LAUNCHD, ...agent }), agent);
  });

  it("leaves out any other, and none", () => {
    for (const planted of [
      "/private/tmp/run/ssh-x/agent.1",
      "/private/tmp/com.apple.launchd.AbC123/Listeners/../../run/agent",
      "/private/tmp/com.apple.launchd.AbC123/Listeners2",
      "",
    ]) {
      assert.deepEqual(launchdAgentOf({ SSH_AUTH_SOCK: planted }), {});
    }

    assert.deepEqual(launchdAgentOf({ SSH_AUTH_SOCK: undefined }), {});
  });
});

describe("namedWith", () => {
  it("keeps what is named with one of the prefixes", () => {
    assert.deepEqual(
      namedWith({ ANTHROPIC_MODEL: "opus", CLAUDE_CONFIG_DIR: "/c", OPENAI_API_KEY: "sk" }, [
        "ANTHROPIC_",
        "CLAUDE_",
      ]),
      { ANTHROPIC_MODEL: "opus", CLAUDE_CONFIG_DIR: "/c" },
    );
  });
});

describe("identityRefusal", () => {
  const kai = { homedir: "/Users/kai", shell: "/bin/zsh" };

  it("passes the account's HOME and SHELL", () => {
    assert.equal(identityRefusal("/Users/kai", "/bin/zsh", kai), null);
  });

  it("refuses a HOME that is not the account's", () => {
    assert.equal(
      identityRefusal("/private/tmp/h", "/bin/zsh", kai),
      "IdleBiz was started with /private/tmp/h as your home folder, but macOS says yours is /Users/kai: it opens a save and sandboxes runs only under the home folder that is yours.",
    );
  });

  it("refuses a SHELL that is not the account's, or none where the account has one", () => {
    assert.equal(
      identityRefusal("/Users/kai", "/private/tmp/s", kai),
      "IdleBiz was started with /private/tmp/s as your shell, but macOS says yours is /bin/zsh: it looks for your coding CLIs only on the PATH your own shell sets.",
    );
    assert.match(
      identityRefusal("/Users/kai", undefined, kai) ?? "",
      /^IdleBiz was started with no shell/u,
    );
  });

  it("passes an account with no shell, started with none", () => {
    for (const shell of [null, ""]) {
      assert.equal(identityRefusal("/Users/kai", "", { homedir: "/Users/kai", shell }), null);
      assert.equal(
        identityRefusal("/Users/kai", undefined, { homedir: "/Users/kai", shell }),
        null,
      );
    }
  });
});
