import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { posix, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Only the English index defines public pairs. Never crawl docs/ or read link targets.
const pairs = [["README.md", "README.zh-CN.md"]];
for (const entry of readdirSync(resolve(root, "docs/en"), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".md")) {
    pairs.push(["docs/en/" + entry.name, "docs/" + entry.name]);
  }
}

function indexPage(file) {
  const full = resolve(root, file);
  assert.ok(lstatSync(full, { throwIfNoEntry: false })?.isFile(), "Missing public page: " + file);
  const links = [], headings = new Set(), examples = [];
  let fence;
  for (const [i, line] of readFileSync(full, "utf8").split(/\r?\n/).entries()) {
    const at = file + ":" + (i + 1);
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence.marker) && !marker[2].trim()) {
        if (fence.json) examples.push(fence);
        fence = undefined;
      } else if (fence.json) fence.lines.push(line);
      continue;
    }
    if (marker) {
      fence = { marker: marker[1], at, json: /^json\b/i.test(marker[2].trim()), lines: [] };
      continue;
    }
    const heading = /^ {0,3}#{1,6}\s+(.+)/.exec(line);
    if (heading) {
      const base = heading[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "").replaceAll(" ", "-");
      let id = base;
      for (let n = 1; headings.has(id); n++) id = base + "-" + n;
      headings.add(id);
    }
    const prose = line.replace(/(\x60+).*?\1/g, "");
    for (const [, label, href] of prose.matchAll(/\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g)) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
      const [path, fragment = ""] = href.split("#");
      const relative = decodeURIComponent(path.split("?")[0]);
      const target = relative ? posix.join(posix.dirname(file), relative) : file;
      links.push({ at, label, href, target, anchor: decodeURIComponent(fragment) });
    }
  }
  assert.ok(!fence, file + " has an unclosed code fence");
  return { links, headings, examples };
}

const pages = new Map(pairs.flat().map(file => [file, indexPage(file)]));

test("each public guide links to its translation and is reachable from its own README", () => {
  assert.ok(pairs.length > 1, "No public guides found");
  for (const lang of [0, 1]) {
    const local = new Set(pairs.map(pair => pair[lang]));
    const reached = new Set([pairs[0][lang]]);
    for (const file of reached) {
      for (const { target } of pages.get(file).links) if (local.has(target)) reached.add(target);
    }
    for (const pair of pairs) {
      const file = pair[lang], other = pair[1 - lang];
      const label = lang === 0 ? "简体中文" : "English";
      assert.ok(pages.get(file).links.some(link => link.label === label && link.target === other),
        file + " needs a language switch to " + other);
    }
    assert.deepEqual([...local].filter(file => !reached.has(file)), [], "Unreachable from " + pairs[0][lang]);
  }
});

test("public Markdown links point to local files and matching heading anchors", () => {
  const broken = [];
  for (const { links } of pages.values()) {
    for (const { at, href, target, anchor } of links) {
      const page = pages.get(target);
      const local = !/^(?:\.\.(?:\/|$)|\/)/.test(target) && !target.includes("\\");
      const exists = page || (local && !target.startsWith("docs/") && existsSync(resolve(root, target)));
      if (!exists || (anchor && !page?.headings.has(anchor))) broken.push(at + " → " + href);
    }
  }
  assert.deepEqual(broken, [], "Invalid local links or anchors");
});

test("fenced JSON examples in public documentation are valid JSON", () => {
  for (const { examples } of pages.values()) {
    for (const { at, lines } of examples) assert.doesNotThrow(() => JSON.parse(lines.join("\n")), at);
  }
});
