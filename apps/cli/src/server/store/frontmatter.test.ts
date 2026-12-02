import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDoc, serializeDoc } from "./frontmatter.ts";

const file = (...head: string[]) => ["---", ...head, "---", "Body."].join("\n");

describe("frontmatter as the app writes it", () => {
  for (const value of [
    "Acme",
    "",
    "'single quotes'",
    "a # that is no comment",
    "| no block",
    "key: no key",
    'a "quote" and a \\ backslash',
    "two\nlines",
    "a line\u2028separator",
    "a paragraph\u2029separator",
    "ünïcödé ✓",
    "42",
    "true",
    "null",
    0,
    -1.5,
    1e21,
    Number.MAX_SAFE_INTEGER,
    true,
    false,
    null,
  ]) {
    it(`reads back ${JSON.stringify(value)} as it was written`, () => {
      const doc = { body: "Body.\n", fields: { name: value }, metadata: { note: value } };

      assert.deepEqual(parseDoc(serializeDoc(doc)), doc);
    });
  }

  it("writes a line or paragraph separator escaped, and reads one an older write left raw", () => {
    const value = "a\u2028b\u2029c";

    assert.ok(
      serializeDoc({ body: "", fields: { name: value }, metadata: {} }).includes(
        String.raw`name: "a\u2028b\u2029c"`,
      ),
    );
    assert.deepEqual(parseDoc(file(`name: ${JSON.stringify(value)}`)).fields, { name: value });
  });
});

describe("frontmatter a founder edits", () => {
  it("reads what YAML reads, as YAML reads it", () => {
    assert.deepEqual(
      parseDoc(
        file(
          "# the founder's own note",
          "name: Acme Rockets",
          "website: https://acme.example/launch?ref=1",
          "",
          "seats: 12",
          "tagline: Infinity",
          "motto: -Infinity",
          "autopilot: false",
          "leaderId: ~",
          "description:",
          "metadata:",
          "    format: 16",
          "    # a note under metadata",
          "    founderName: Kai",
        ),
      ),
      {
        body: "Body.",
        fields: {
          autopilot: false,
          description: null,
          leaderId: null,
          motto: "-Infinity",
          name: "Acme Rockets",
          seats: 12,
          tagline: "Infinity",
          website: "https://acme.example/launch?ref=1",
        },
        metadata: { format: 16, founderName: "Kai" },
      },
    );
  });

  for (const [head, refusal] of [
    [["name: 'Acme'"], "line 2: name is in single quotes"],
    [["name: Acme", 'slug: "acme" # hand note'], "line 3: slug is not one JSON string"],
    [["name: Acme # hand note"], "line 2: name has a comment after it"],
    [["description: |", "  Ships to-dos."], 'line 2: description starts with "|"'],
    [["description: Ships to-dos", "  and plans them."], "line 3 is indented"],
    [['name: "Acme'], "line 2: name is not one JSON string"],
    [["name: Acme", "a note with no key"], 'line 3 is not "key: value"'],
    [["tags:", "- launch"], 'line 3 is not "key: value"'],
    [["name: Acme", "name: Acme Rockets"], "line 3: name is set twice"],
    [["name: Acme: the rocket company"], "line 2: name holds a colon"],
    [["metadata:", "  format: 16", "    createdAt: 1"], "line 4 is indented"],
    [["metadata:", "\tformat: 16"], 'line 3 is not "key: value"'],
  ] as const) {
    it(`refuses ${JSON.stringify(head)}, naming its line`, () => {
      assert.throws(
        () => parseDoc(file(...head)),
        ({ message }: Error) => message.includes(refusal),
      );
    });
  }

  it("names a file of another schema as that, before a line it cannot read", () => {
    assert.throws(
      () => parseDoc(file("description: >", "  Someone else's.", 'schema: "agentcompanies/v9"')),
      /written as "agentcompanies\/v9"/u,
    );
  });
});
