import { describe, expect, it } from "vitest";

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
    expect(h1).toBe("# IdleBiz");
    expect(blank).toBe("");
    expect(summary?.startsWith("> ")).toBe(true);
  });

  it("carries when-to-use guidance before the link sections", () => {
    const guidance = llms.indexOf("**When to use IdleBiz:**");
    expect(guidance).toBeGreaterThan(0);
    expect(guidance).toBeLessThan(llms.indexOf("## "));
  });

  it("links every page with an absolute URL, the Terms of Use included", () => {
    for (const page of servedPages) {
      expect(llms).toContain(`(https://idlebiz.com${page.path})`);
    }

    expect(llms).toContain("- [Terms of Use](https://idlebiz.com/terms): ");
    expect(llms).not.toMatch(/\]\(\//u);
  });

  it("says the release runs only on Apple silicon, since every .dmg is arm64", () => {
    expect(llms).toMatch(/\*\*Requirements\*\*: an Apple silicon Mac/u);
    expect(llms).toMatch(/\*\*Not a fit\*\*: Intel Macs/u);
  });
});

describe("renderHomeMarkdown", () => {
  it("is the same pitch and guidance as the page, with the download", () => {
    const home = renderHomeMarkdown();
    expect(home.startsWith("# IdleBiz\n")).toBe(true);
    expect(h2Sections(home)).toEqual(["## When to use IdleBiz", "## Get started", "## Pages"]);
    expect(home).toContain("https://github.com/kyh/idlebiz/releases/latest");
  });
});

describe("renderProsePageMarkdown", () => {
  it("renders each trust page with enough real content", () => {
    for (const page of servedPages) {
      const markdown = renderProsePageMarkdown(page);
      expect(markdown.startsWith(`# ${page.heading}\n`)).toBe(true);
      expect(markdown.length).toBeGreaterThan(500);
    }
  });

  it("claims no Stripe token of the founder's, which this site never handles", () => {
    expect(renderProsePageMarkdown(privacyPage)).not.toMatch(/access token|Stripe Connect/iu);
  });

  it("renders a table as a GFM pipe table under its header row", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    expect(markdown).toContain(
      "\n| Purpose | Categories of personal information involved | Legal basis |\n| --- | --- | --- |\n| Service delivery and operations |",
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

    expect(renderProsePageMarkdown(page)).toContain(String.raw`| this \| that |`);
  });

  it("renders bold terms, subheadings, in-page anchors and a divider", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    expect(markdown).toContain("- **Contact data**, such as your name and email address");
    expect(markdown).toContain("\n### Data Processing outside Europe\n");
    expect(markdown).toContain(
      "[Personal information we collect](#personal-information-we-collect)",
    );
    expect(markdown).toMatch(/\n---\n\nThis template was prepared and made publicly available/u);
  });

  it("makes a link to another page of the site absolute, and leaves mail as it is", () => {
    const markdown = renderProsePageMarkdown(termsPage);
    expect(markdown).toContain("[idlebiz.com/privacy](https://idlebiz.com/privacy)");
    expect(markdown).toContain("(https://idlebiz.com/privacy#tracking--other-technologies)");
    expect(markdown).toContain("[kai@kyh.io](mailto:kai@kyh.io)");
  });
});

describe("what the site claims the app does", () => {
  const everyPage = [renderHomeMarkdown(), ...servedPages.map(renderProsePageMarkdown)];

  it("never lists a push beside the deploys and payment links the app signs for, since nothing pushes code", () => {
    for (const markdown of everyPage) {
      expect(markdown).not.toMatch(
        /(?:deploy|payment link)[^.]*\bpush|\bpush[^.]*(?:deploy|payment link)/iu,
      );
    }
  });

  it("does not promise the sandbox keeps every credential out of reach, since a claude run reaches the Keychain", () => {
    for (const markdown of everyPage) {
      expect(markdown).not.toMatch(/credentials[^.]*out of reach/iu);
    }
  });

  it("names Printful among who receives buyers' details and whose key the app stores", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    expect(markdown).toMatch(/Printful[^.]*(?:name|address)/iu);
    expect(markdown).toMatch(/Stripe, Vercel and Printful keys/u);
  });

  it("names where the CLIs keep each run's transcript, since deleting ~/.idlebiz leaves them", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    const cut = markdown.indexOf("## Your choices");

    for (const at of ["~/.claude/projects", "~/.codex/sessions"]) {
      expect(markdown.slice(0, cut)).toContain(at);
      expect(markdown.slice(cut)).toContain(at);
    }
  });

  it("names the app's update checks of GitHub and the IP address each shows it, never that a check sends nothing", () => {
    const markdown = renderProsePageMarkdown(privacyPage);
    expect(markdown).toMatch(/asks GitHub for the latest IdleBiz release[^.]*every six hours/u);
    expect(markdown).toMatch(/requests shows GitHub your IP address/u);
    expect(markdown).toMatch(/GitHub also answers the desktop app's update checks/u);
    expect(markdown).not.toMatch(/\bupdate[^.]*\bnothing\b|\bnothing\b[^.]*\bupdate/iu);
  });
});

describe("renderNotFoundMarkdown", () => {
  it("names the missing path and points at recovery surfaces", () => {
    const body = renderNotFoundMarkdown("/nope");
    expect(body).toContain("`/nope`");
    expect(body).toContain("https://idlebiz.com/sitemap.xml");
    expect(body).toContain("https://idlebiz.com/llms.txt");
  });
});
