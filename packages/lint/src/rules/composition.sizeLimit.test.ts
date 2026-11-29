// fallow-ignore-file code-duplication
import { describe, it, expect } from "vitest";
import { lintHyperframeHtml } from "../hyperframeLinter.js";
import {
  MAX_COMPOSITION_HTML_BYTES,
  MAX_EXPANDED_ELEMENTS,
} from "../sizeLimits.js";

// These four rules mirror the hard, render-time budgets enforced in
// packages/core/src/compiler/compositionSizeLimit.ts, so Studio (or any
// `@hyperframes/lint/browser` consumer) can warn about them before a render
// is ever attempted. See the rule comments in ../rules/composition.ts for the
// full rationale and the exact numbers each one checks against.

function htmlOfByteLength(targetBytes: number): string {
  const prefix = `<!doctype html><html><body><div data-composition-id="main" data-width="10" data-height="10" data-duration="1"><!--`;
  const suffix = `--></div></body></html>`;
  const padding = Math.max(0, targetBytes - prefix.length - suffix.length);
  return prefix + "x".repeat(padding) + suffix;
}

describe("composition_file_exceeds_byte_limit", () => {
  const find = (findings: Array<{ code: string }>) =>
    findings.find((f) => f.code === "composition_file_exceeds_byte_limit");

  it("errors when a composition file is over the hard byte limit", async () => {
    const html = htmlOfByteLength(MAX_COMPOSITION_HTML_BYTES + 1024);
    const result = await lintHyperframeHtml(html);
    const finding = find(result.findings);
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("error");
    expect(finding?.message).toContain("MB");
    expect(result.ok).toBe(false);
  });

  it("does not error exactly at the limit", async () => {
    const html = htmlOfByteLength(MAX_COMPOSITION_HTML_BYTES);
    const result = await lintHyperframeHtml(html);
    expect(find(result.findings)).toBeUndefined();
  });

  it("does not error for an ordinary small composition", async () => {
    const html = `<!doctype html><html><body>
      <div data-composition-id="main" data-width="1920" data-height="1080" data-duration="5"></div>
    </body></html>`;
    const result = await lintHyperframeHtml(html);
    expect(find(result.findings)).toBeUndefined();
  });

  it("applies the same limit to sub-composition files", async () => {
    const html = htmlOfByteLength(MAX_COMPOSITION_HTML_BYTES + 1024);
    const result = await lintHyperframeHtml(html, { isSubComposition: true });
    expect(find(result.findings)).toBeDefined();
  });

  it("counts UTF-8 bytes, not UTF-16 code units, for multi-byte characters", async () => {
    // A single CJK character is 1 UTF-16 code unit but 3 UTF-8 bytes; this
    // guards against undercounting a file full of such characters relative to
    // the real limit, which is a byte limit (statSync / Buffer.byteLength).
    const charCount = Math.floor((MAX_COMPOSITION_HTML_BYTES + 3000) / 3);
    const html = `<!doctype html><html><body><div data-composition-id="main" data-width="10" data-height="10" data-duration="1"><!--${"文".repeat(charCount)}--></div></body></html>`;
    const result = await lintHyperframeHtml(html);
    expect(find(result.findings)).toBeDefined();
  });
});

describe("composition_file_approaching_byte_limit", () => {
  const find = (findings: Array<{ code: string }>) =>
    findings.find((f) => f.code === "composition_file_approaching_byte_limit");

  it("warns past 70% of the byte limit but under the hard limit", async () => {
    const html = htmlOfByteLength(Math.floor(MAX_COMPOSITION_HTML_BYTES * 0.8));
    const result = await lintHyperframeHtml(html);
    const finding = find(result.findings);
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("warning");
    expect(result.ok).toBe(true);
  });

  it("does not warn for a small composition well under the threshold", async () => {
    const html = `<!doctype html><html><body>
      <div data-composition-id="main" data-width="1920" data-height="1080" data-duration="5"></div>
    </body></html>`;
    const result = await lintHyperframeHtml(html);
    expect(find(result.findings)).toBeUndefined();
  });

  it("does not double-fire once the hard limit is exceeded (the error rule owns that range)", async () => {
    const html = htmlOfByteLength(MAX_COMPOSITION_HTML_BYTES + 1024);
    const result = await lintHyperframeHtml(html);
    expect(find(result.findings)).toBeUndefined();
    expect(
      result.findings.find((f) => f.code === "composition_file_exceeds_byte_limit"),
    ).toBeDefined();
  });
});

describe("composition_mount_count_heavy", () => {
  const find = (findings: Array<{ code: string }>) =>
    findings.find((f) => f.code === "composition_mount_count_heavy");

  const withMounts = (count: number) => {
    const mounts = Array.from(
      { length: count },
      (_, i) =>
        `<div data-composition-id="m${i}" data-composition-src="compositions/m${i}.html" data-start="0" data-duration="1"></div>`,
    ).join("\n");
    return `<!doctype html><html><body>
      <div data-composition-id="main" data-width="1920" data-height="1080" data-duration="1">${mounts}</div>
    </body></html>`;
  };

  it("warns when a file directly mounts a very large number of sub-compositions", async () => {
    const result = await lintHyperframeHtml(withMounts(201));
    const finding = find(result.findings);
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("warning");
    expect(finding?.message).toContain("201");
  });

  it("does not warn for a modest, ordinary number of mounts", async () => {
    const result = await lintHyperframeHtml(withMounts(5));
    expect(find(result.findings)).toBeUndefined();
  });
});

describe("composition_element_count_heavy", () => {
  const find = (findings: Array<{ code: string }>) =>
    findings.find((f) => f.code === "composition_element_count_heavy");

  const subCompositionWithElements = (count: number) =>
    `<template><div data-composition-id="scene" data-width="100" data-height="100" data-duration="1">` +
    Array.from({ length: count }, (_, i) => `<div id="e${i}"></div>`).join("") +
    `</div></template>`;

  it("only applies to sub-compositions, since the entry page is charged separately", async () => {
    const html = subCompositionWithElements(60_000);
    const asEntry = await lintHyperframeHtml(html, { isSubComposition: false });
    expect(find(asEntry.findings)).toBeUndefined();
  });

  it("warns (not errors) when a sub-composition holds a large share of the budget alone", async () => {
    const html = subCompositionWithElements(Math.floor(MAX_EXPANDED_ELEMENTS * 0.6));
    const result = await lintHyperframeHtml(html, { isSubComposition: true });
    const finding = find(result.findings);
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("warning");
  }, 20_000);

  it("errors when a single sub-composition alone already exceeds the whole render-wide budget", async () => {
    const html = subCompositionWithElements(MAX_EXPANDED_ELEMENTS + 10);
    const result = await lintHyperframeHtml(html, { isSubComposition: true });
    const finding = find(result.findings);
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe("error");
    expect(finding?.message).toContain("regardless of what else is in the render");
  }, 20_000);

  it("does not warn for an ordinary small sub-composition", async () => {
    const html = subCompositionWithElements(10);
    const result = await lintHyperframeHtml(html, { isSubComposition: true });
    expect(find(result.findings)).toBeUndefined();
  });
});
