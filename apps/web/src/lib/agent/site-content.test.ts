import { existsSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import sitemap from "#/app/sitemap.ts";
import { siteConfig } from "#/lib/site-config.ts";

import {
  renderHomeMarkdown,
  renderLlmsTxt,
  renderNotFoundMarkdown,
  renderProsePageMarkdown,
} from "./markdown.ts";
import {
  findProsePage,
  generalLegalCredit,
  headingAnchors,
  headingSlug,
  isPlainRun,
  legalRevisedOn,
  legalSourcePath,
  privacyPage,
  prosePages,
  servedPages,
  siteLinks,
  termsPage,
} from "./site-content.ts";
import type { ProseBlock, ProsePage, Run } from "./site-content.ts";

type LinkRun = Extract<Run, { kind: "link" }>;

const isLink = (run: Run): run is LinkRun => !isPlainRun(run) && run.kind === "link";

const runsOf = (block: ProseBlock) => {
  if (block.kind === "paragraph") {
    return block.runs;
  }

  if (block.kind === "bullets") {
    return block.items.flat();
  }

  if (block.kind === "list") {
    return block.items.flatMap(
      ({ href, label }) => (href ? [{ href, kind: "link", text: label }] : []) satisfies Run[],
    );
  }

  return [];
};

const linksOf = (page: ProsePage) =>
  page.blocks
    .flatMap(runsOf)
    .filter(isLink)
    .map((run) => run.href);

const headingsOf = (page: ProsePage) =>
  page.blocks.flatMap((block) => (block.kind === "heading" ? [block.text] : []));

const legalPages = [privacyPage, termsPage];

describe("heading anchors", () => {
  it("slug a heading the way GitHub does, so the Markdown twin's links resolve too", () => {
    assert.equal(headingSlug("Tracking & Other Technologies"), "tracking--other-technologies");
    assert.equal(headingSlug("11. Dispute Resolution"), "11-dispute-resolution");
    assert.equal(headingSlug("Data Processing outside Europe"), "data-processing-outside-europe");
  });

  it("number a repeated heading rather than give two headings one id", () => {
    const anchors = [...headingAnchors(privacyPage.blocks).values()];
    assert.ok(anchors.includes("retention"));
    assert.ok(anchors.includes("retention-1"));
    assert.equal(new Set(anchors).size, anchors.length);
  });

  it("back every in-page link on every page", () => {
    for (const page of servedPages) {
      for (const href of linksOf(page)) {
        const [pathname, fragment] = href.split("#");

        if (fragment === undefined) {
          continue;
        }

        const target = pathname ? findProsePage(pathname) : page;
        assert.notEqual(target, undefined, href);
        assert.ok([...headingAnchors(target?.blocks ?? []).values()].includes(fragment), href);
      }
    }
  });
});

describe("the Privacy Policy", () => {
  const markdown = renderProsePageMarkdown(privacyPage);

  it("keeps the template's sections, in its order", () => {
    assert.deepEqual(headingsOf(privacyPage), [
      "Personal information we collect",
      "Tracking & Other Technologies",
      "How we use your personal information",
      "Retention",
      "How we share your personal information",
      "Your choices",
      "Other sites and services",
      "Security",
      "International data transfer",
      "Children",
      "Changes to this Privacy Policy",
      "How to contact us",
      "State privacy rights notice",
      "Notice to European users",
    ]);
  });

  it("states its effective date in words", () => {
    assert.equal(legalRevisedOn, "November 25, 2026");
  });

  it("opens with its effective date and an index of every section", () => {
    assert.ok(markdown.includes(`Effective as of ${legalRevisedOn}.`));

    const index = headingsOf(privacyPage)
      .map((heading) => `- [${heading}](#${headingSlug(heading)})`)
      .join("\n");

    assert.ok(markdown.includes(`**Index**\n\n${index}\n`));
  });

  it("points its previous versions at the history of the file that holds its text", () => {
    assert.ok(
      linksOf(privacyPage).includes(`${siteConfig.repository}/commits/main/${legalSourcePath}`),
    );
    const root = path.resolve(import.meta.dirname, "../../../../..");
    assert.equal(
      path.join(root, legalSourcePath),
      path.join(import.meta.dirname, "site-content.ts"),
    );
    assert.equal(existsSync(path.join(root, legalSourcePath)), true);
  });

  it("names the founder, not us, as the one answerable for buyers' data", () => {
    assert.match(
      markdown,
      /we never receive it: you, as the founder running the company, decide how your buyers' personal information is used/u,
    );
  });

  it("keeps the promises the old page made", () => {
    for (const promise of [
      "Our website does not use cookies or other tracking technologies",
      "We use no analytics on the website or in the desktop app.",
      "We do not sell your personal information or share it with advertisers.",
      "It has no telemetry and no crash reporting to us.",
      "never handed to your employees",
      "sends us nothing about you or your company",
    ]) {
      assert.ok(markdown.includes(promise));
    }
  });

  it("says Kaiyu Hsu is the controller, with no representative or officer it does not have", () => {
    assert.ok(markdown.includes("Kaiyu Hsu, who provides IdleBiz, is the controller"));
    assert.doesNotMatch(markdown, /Representative in the|Data Protection Officer/u);
  });
});

describe("the Terms of Use", () => {
  const markdown = renderProsePageMarkdown(termsPage);

  it("numbers its eleven sections as the template does, so cross-references hold", () => {
    assert.deepEqual(headingsOf(termsPage), [
      "1. Accounts",
      "2. Access to the Site",
      "3. Privacy",
      "4. Indemnification",
      "5. Third-Party Services & Other Users",
      "6. Disclaimers",
      "7. Limitation of Liability",
      "8. Term and Termination",
      "9. State-Specific Legal Notices",
      "10. General",
      "11. Dispute Resolution",
    ]);
  });

  it("is version 1.0, revised on the same day the Privacy Policy took effect", () => {
    assert.ok(markdown.includes(`**Version 1.0 Last revised:** ${legalRevisedOn}`));
  });

  it("defines the Site as the website and the desktop app, run by Kaiyu Hsu", () => {
    assert.match(
      markdown,
      /The website located at idlebiz\.com, together with the IdleBiz desktop app for macOS \(collectively, the "\*\*Site\*\*"\) is owned and operated by Kaiyu Hsu/u,
    );
  });

  it("claims no open-source license, since the repository has none", () => {
    assert.ok(markdown.includes("It is not released under an open-source license"));
    assert.doesNotMatch(markdown, /MIT License|licensed under the/u);
  });

  it("links the Privacy Policy", () => {
    assert.ok(linksOf(termsPage).includes("/privacy"));
  });

  it("is served, in the sitemap and in the lists agents read, but not in the visible footer or any page's text", () => {
    const termsUrl = `${siteConfig.url}${termsPage.path}`;
    assert.equal(findProsePage(termsPage.path), termsPage);
    assert.ok(
      sitemap()
        .map(({ url }) => url)
        .includes(termsUrl),
    );
    assert.ok(siteLinks.map(({ href }) => href).includes(termsPage.path));

    for (const list of [renderLlmsTxt(), renderHomeMarkdown(), renderNotFoundMarkdown("/nope")]) {
      assert.ok(list.includes(`[${termsPage.title}](${termsUrl})`));
    }

    assert.ok(!prosePages.includes(termsPage));

    for (const page of servedPages) {
      assert.ok(
        !linksOf(page)
          .map((href) => href.split("#")[0])
          .includes(termsPage.path),
      );
    }
  });

  it("resolves disputes before JAMS in San Francisco County, under California law", () => {
    assert.ok(markdown.includes("administered by JAMS"));
    assert.ok(markdown.includes("the laws of the State of California"));
    assert.ok(
      markdown.includes("the state and federal courts located in San Francisco County, California"),
    );
    assert.doesNotMatch(markdown, /DecisionLayer/u);
  });
});

describe("both legal documents", () => {
  it("end with General Legal's credit, after a divider", () => {
    for (const page of legalPages) {
      assert.deepEqual(page.blocks.at(-2), { kind: "rule" });
      assert.deepEqual(page.blocks.at(-1), { kind: "paragraph", runs: [generalLegalCredit] });
    }
  });

  it("leave no placeholder, bracket or drafting note from the template", () => {
    for (const page of legalPages) {
      const markdown = renderProsePageMarkdown(page);
      assert.doesNotMatch(markdown, /<mark>|INSERT|\{\{|\bTBD\b/u);
      assert.doesNotMatch(markdown, /\[[^\]]*\](?!\()/u);
    }
  });

  it("give one email address for every request", () => {
    for (const page of legalPages) {
      const mail = linksOf(page).filter((href) => href.startsWith("mailto:"));
      assert.ok(mail.length > 0);
      assert.deepEqual(new Set(mail), new Set([`mailto:${siteConfig.email}`]));
    }
  });

  it("set the minimum age at 18", () => {
    assert.ok(
      renderProsePageMarkdown(termsPage).includes(
        "You must be at least 18 years old to use the Site.",
      ),
    );
    assert.ok(
      renderProsePageMarkdown(privacyPage).includes(
        "The Service is not intended for use by anyone under 18 years of age.",
      ),
    );
  });

  it("give every table row one cell per column", () => {
    for (const page of servedPages) {
      for (const block of page.blocks) {
        if (block.kind === "table") {
          for (const row of block.rows) {
            assert.equal(row.length, block.columns.length);
          }
        }
      }
    }
  });
});
