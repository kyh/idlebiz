import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  renderHomeMarkdown,
  renderLlmsTxt,
  renderNotFoundMarkdown,
  renderProsePageMarkdown,
} from "./markdown.ts";
import { privacyPage, servedPages, termsPage } from "./site-content.ts";
import type { ProsePage } from "./site-content.ts";

const h2Sections = (markdown: string) =>
  markdown.split("\n").filter((line) => line.startsWith("## "));

describe("renderLlmsTxt", () => {
  const llms = renderLlmsTxt();

  it("follows the llmstxt.org shape: H1, then a blockquote summary", () => {
    const [h1, blank, summary] = llms.split("\n");
    assert.equal(h1, "# IdleBiz");
    assert.equal(blank, "");
    assert.equal(summary?.startsWith("> "), true);
  });

  it("carries when-to-use guidance before the link sections", () => {
    const guidance = llms.indexOf("**When to use IdleBiz:**");
    assert.ok(guidance > 0);
    assert.ok(guidance < llms.indexOf("## "));
  });

  it("links every page with an absolute URL, the Terms of Use included", () => {
    for (const page of servedPages) {
      assert.ok(llms.includes(`(https://idlebiz.com${page.path})`));
    }

    assert.ok(llms.includes("- [Terms of Use](https://idlebiz.com/terms): "));
    assert.doesNotMatch(llms, /\]\(\//u);
  });

  it("says the release runs only on Apple silicon, since every .dmg is arm64", () => {
    assert.match(llms, /\*\*Requirements\*\*: an Apple silicon Mac/u);
    assert.match(llms, /\*\*Not a fit\*\*: Intel Macs/u);
  });
});

describe("renderHomeMarkdown", () => {
  it("is the same pitch and guidance as the page, with the download", () => {
    const home = renderHomeMarkdown();
    assert.equal(home.startsWith("# IdleBiz\n"), true);
    assert.deepEqual(h2Sections(home), ["## When to use IdleBiz", "## Get started", "## Pages"]);
    assert.ok(home.includes("https://github.com/kyh/idlebiz/releases/latest"));
  });
});

describe("renderProsePageMarkdown", () => {
  it("renders each trust page with enough real content", () => {
    for (const page of servedPages) {
      const markdown = renderProsePageMarkdown(page);
      assert.equal(markdown.startsWith(`# ${page.heading}\n`), true);
      assert.ok(markdown.length > 500);
    }
  });

  it("claims no Stripe token of the founder's, which this site never handles", () => {
    assert.doesNotMatch(renderProsePageMarkdown(privacyPage), /access token|Stripe Connect/iu);
  });

  it("renders a table as a GFM pipe table under its header row", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    assert.ok(
      markdown.includes(
        "\n| Purpose | Categories of personal information involved | Legal basis |\n| --- | --- | --- |\n| Service delivery and operations |",
      ),
    );
  });

  it("escapes a pipe inside a cell, so it cannot split the cell", () => {
    const page: ProsePage = {
      blocks: [{ columns: ["Which"], kind: "table", rows: [["this | that"]] }],
      description: "A table.",
      heading: "Table",
      path: "/table",
      schemaType: "WebPage",
      title: "Table",
    };

    assert.ok(renderProsePageMarkdown(page).includes(String.raw`| this \| that |`));
  });

  it("renders bold terms, subheadings, in-page anchors and a divider", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    assert.ok(markdown.includes("- **Contact data**, such as your name and email address"));
    assert.ok(markdown.includes("\n### Data Processing outside Europe\n"));
    assert.ok(
      markdown.includes("[Personal information we collect](#personal-information-we-collect)"),
    );
    assert.match(markdown, /\n---\n\nThis template was prepared and made publicly available/u);
  });

  it("makes a link to another page of the site absolute, and leaves mail as it is", () => {
    const markdown = renderProsePageMarkdown(termsPage);
    assert.ok(markdown.includes("[idlebiz.com/privacy](https://idlebiz.com/privacy)"));
    assert.ok(markdown.includes("(https://idlebiz.com/privacy#tracking--other-technologies)"));
    assert.ok(markdown.includes("[kai@kyh.io](mailto:kai@kyh.io)"));
  });
});

describe("what the site claims the app does", () => {
  const everyPage = [renderHomeMarkdown(), ...servedPages.map(renderProsePageMarkdown)];

  it("never lists a push beside the deploys and payment links the app signs for, since nothing pushes code", () => {
    for (const markdown of everyPage) {
      assert.doesNotMatch(
        markdown,
        /(?:deploy|payment link)[^.]*\bpush|\bpush[^.]*(?:deploy|payment link)/iu,
      );
    }
  });

  it("does not promise the sandbox keeps every credential out of reach, since a claude run reaches the Keychain", () => {
    for (const markdown of everyPage) {
      assert.doesNotMatch(markdown, /credentials[^.]*out of reach/iu);
    }
  });

  it("names Printful and Whop among who receives buyers' details and whose key the app stores", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    assert.match(markdown, /Printful[^.]*(?:name|address)/iu);
    assert.match(markdown, /Whop[^.]*buyers' details/u);
    assert.match(markdown, /Stripe, Whop, Vercel and Printful keys/u);
  });

  it("names where the CLIs keep each run's transcript, since deleting ~/.idlebiz leaves them", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    const cut = markdown.indexOf("## Your choices");

    for (const at of ["~/.claude/projects", "~/.codex/sessions"]) {
      assert.ok(markdown.slice(0, cut).includes(at));
      assert.ok(markdown.slice(cut).includes(at));
    }
  });

  it("names the app's update checks of GitHub and the IP address each shows it, never that a check sends nothing", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    assert.match(markdown, /asks GitHub for the latest IdleBiz release[^.]*every six hours/u);
    assert.match(markdown, /requests shows GitHub your IP address/u);
    assert.match(markdown, /GitHub also answers the desktop app's update checks/u);
    assert.doesNotMatch(markdown, /\bupdate[^.]*\bnothing\b|\bnothing\b[^.]*\bupdate/iu);
  });
});

describe("renderNotFoundMarkdown", () => {
  it("names the missing path and points at recovery surfaces", () => {
    const body = renderNotFoundMarkdown("/nope");
    assert.ok(body.includes("`/nope`"));
    assert.ok(body.includes("https://idlebiz.com/sitemap.xml"));
    assert.ok(body.includes("https://idlebiz.com/llms.txt"));
  });
});
