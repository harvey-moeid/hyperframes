// fallow-ignore-file code-duplication
import { describe, it, expect } from "vitest";
import type { LintContext, OpenTag } from "../context.js";
import { compositionSizeLimitRules } from "../rules/compositionSizeLimit.js";
import { MAX_COMPOSITION_HTML_BYTES, MAX_EXPANDED_ELEMENTS } from "../sizeLimits.js";

function context(rawSource = "", tags: OpenTag[] = [], isSubComposition = false): LintContext {
  return {
    locate: () => ({}),
    source: rawSource,
    rawSource,
    tags,
    styles: [],
    scripts: [],
    compositionIds: new Set<string>(),
    rootTag: null,
    rootCompositionId: null,
    options: { isSubComposition },
  };
}

const [fileTooLarge, fileApproachingLimit, mountCountHeavy, elementCountHeavy] =
  compositionSizeLimitRules;

describe("composition_file_exceeds_byte_limit", () => {
  it("errors when a composition file is over the hard byte limit", () => {
    const finding = fileTooLarge(context("x".repeat(MAX_COMPOSITION_HTML_BYTES + 1)))[0];
    expect(finding?.code).toBe("composition_file_exceeds_byte_limit");
    expect(finding?.severity).toBe("error");
  });

  it("does not error exactly at the limit", () => {
    expect(fileTooLarge(context("x".repeat(MAX_COMPOSITION_HTML_BYTES))).length).toBe(0);
  });

  it("counts UTF-8 bytes rather than UTF-16 code units", () => {
    const source = "文".repeat(Math.ceil((MAX_COMPOSITION_HTML_BYTES + 1) / 3));
    expect(fileTooLarge(context(source))[0]?.code).toBe("composition_file_exceeds_byte_limit");
  });
});

describe("composition_file_approaching_byte_limit", () => {
  it("warns past 70% of the byte limit but under the hard limit", () => {
    const finding = fileApproachingLimit(
      context("x".repeat(Math.floor(MAX_COMPOSITION_HTML_BYTES * 0.8))),
    )[0];
    expect(finding?.code).toBe("composition_file_approaching_byte_limit");
    expect(finding?.severity).toBe("warning");
  });

  it("does not warn below the threshold or after the hard limit", () => {
    expect(fileApproachingLimit(context("<div></div>"))).toEqual([]);
    expect(fileApproachingLimit(context("x".repeat(MAX_COMPOSITION_HTML_BYTES + 1)))).toEqual([]);
  });
});

describe("composition_mount_count_heavy", () => {
  const mount: OpenTag = {
    raw: '<div data-composition-src="compositions/scene.html">',
    name: "div",
    attrs: 'data-composition-src="compositions/scene.html"',
    index: 0,
  };

  it("warns when a file mounts many sub-compositions", () => {
    const finding = mountCountHeavy(context("", new Array(201).fill(mount)))[0];
    expect(finding?.code).toBe("composition_mount_count_heavy");
    expect(finding?.severity).toBe("warning");
    expect(finding?.message).toContain("201");
  });

  it("does not warn for a modest number of mounts", () => {
    expect(mountCountHeavy(context("", new Array(5).fill(mount)))).toEqual([]);
  });
});

describe("composition_element_count_heavy", () => {
  const element: OpenTag = {
    raw: "<div>",
    name: "div",
    attrs: "",
    index: 0,
  };

  it("only applies to sub-compositions", () => {
    expect(
      elementCountHeavy(context("", new Array(60_000).fill(element), false)),
    ).toEqual([]);
  });

  it("warns when a sub-composition uses a large share of the budget", () => {
    const finding = elementCountHeavy(
      context("", new Array(Math.floor(MAX_EXPANDED_ELEMENTS * 0.6)).fill(element), true),
    )[0];
    expect(finding?.code).toBe("composition_element_count_heavy");
    expect(finding?.severity).toBe("warning");
  });

  it("errors when one sub-composition exceeds the entire budget", () => {
    const finding = elementCountHeavy(
      context("", new Array(MAX_EXPANDED_ELEMENTS + 10).fill(element), true),
    )[0];
    expect(finding?.code).toBe("composition_element_count_heavy");
    expect(finding?.severity).toBe("error");
    expect(finding?.message).toContain("regardless of what else is in the render");
  });

  it("does not warn for a small sub-composition", () => {
    expect(elementCountHeavy(context("", new Array(10).fill(element), true))).toEqual([]);
  });
});
