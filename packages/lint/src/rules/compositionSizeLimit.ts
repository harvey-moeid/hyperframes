import type { LintContext, HyperframeLintFinding, OpenTag } from "../context";
import { readAttr } from "../utils";
import {
  MAX_COMPOSITION_HTML_BYTES,
  MAX_COMPOSITION_MOUNTS,
  MAX_EXPANDED_ELEMENTS,
} from "../sizeLimits";

const BUDGET_WARNING_FRACTION = 0.7;
const COMPOSITION_FILE_BYTE_WARN_THRESHOLD = Math.floor(
  MAX_COMPOSITION_HTML_BYTES * BUDGET_WARNING_FRACTION,
);
// One file cannot see the render-wide mount total, so this is a local authoring threshold.
const LOCAL_MOUNT_COUNT_WARN_THRESHOLD = 200;
const ELEMENT_COUNT_WARN_THRESHOLD = Math.floor(MAX_EXPANDED_ELEMENTS * 0.5);

// Bytes, not UTF-16 units, to match the size the render measures.
function utf8ByteLength(source: string): number {
  return new TextEncoder().encode(source).length;
}

function countDirectSubCompositionMounts(tags: readonly OpenTag[]): number {
  let count = 0;
  for (const tag of tags) {
    if (readAttr(tag.raw, "data-composition-src")) count += 1;
  }
  return count;
}

export const compositionSizeLimitRules: Array<(ctx: LintContext) => HyperframeLintFinding[]> = [
  ({ rawSource }) => {
    const bytes = utf8ByteLength(rawSource);
    if (bytes <= MAX_COMPOSITION_HTML_BYTES) return [];

    const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return [
      {
        code: "composition_file_exceeds_byte_limit",
        severity: "error",
        message:
          `This composition file is ${mb(bytes)}, over the ${mb(MAX_COMPOSITION_HTML_BYTES)} limit ` +
          "for one composition HTML file. The render refuses this file outright, whether it is the " +
          "entry composition or mounted as a sub-composition, before it reads anything else in it.",
        fixHint:
          "Move large inline data (base64 images, embedded fonts, JSON blobs) into separate asset " +
          "files and reference them by path instead of inlining them. Splitting the scene into smaller " +
          "sub-compositions mounted with data-composition-src also helps, since each mounted file is " +
          "checked against this same limit independently.",
      },
    ];
  },

  ({ rawSource }) => {
    const bytes = utf8ByteLength(rawSource);
    if (bytes <= COMPOSITION_FILE_BYTE_WARN_THRESHOLD || bytes > MAX_COMPOSITION_HTML_BYTES) {
      return [];
    }
    const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return [
      {
        code: "composition_file_approaching_byte_limit",
        severity: "warning",
        message:
          `This composition file is ${mb(bytes)}, past ${Math.round(BUDGET_WARNING_FRACTION * 100)}% ` +
          `of the ${mb(MAX_COMPOSITION_HTML_BYTES)} hard limit for one composition HTML file. Past ` +
          "that limit the render refuses the file outright.",
        fixHint:
          "Move large inline data (base64 images, embedded fonts, JSON) into separate asset files " +
          "referenced by path, or split the scene into smaller sub-compositions mounted with " +
          "data-composition-src, before this file grows any further.",
      },
    ];
  },

  ({ tags }) => {
    const mountCount = countDirectSubCompositionMounts(tags);
    if (mountCount < LOCAL_MOUNT_COUNT_WARN_THRESHOLD) return [];
    return [
      {
        code: "composition_mount_count_heavy",
        severity: "warning",
        message:
          `This file directly mounts ${mountCount} sub-compositions via data-composition-src. ` +
          `A render refuses to inline more than ${MAX_COMPOSITION_MOUNTS.toLocaleString()} mounts in ` +
          "total across every file it touches, and this file alone already contributes a large share " +
          "of a reasonable project's worth of that budget.",
        fixHint:
          "Where mounts repeat the same source with different data-variable-values, consider whether " +
          "fewer, parameterised mounts (or a loop driven from data) could reach the same result. Full " +
          "project-wide visibility into the mount budget needs `npx hyperframes lint` or `validate`, " +
          "which can see every file, not just this one.",
      },
    ];
  },

  ({ tags, options }) => {
    if (!options.isSubComposition) return [];
    const elementCount = tags.length;
    if (elementCount < ELEMENT_COUNT_WARN_THRESHOLD) return [];

    const guaranteedToFailAlone = elementCount > MAX_EXPANDED_ELEMENTS;
    const severity: HyperframeLintFinding["severity"] = guaranteedToFailAlone ? "error" : "warning";
    return [
      {
        code: "composition_element_count_heavy",
        severity,
        message: guaranteedToFailAlone
          ? `This sub-composition holds ${elementCount.toLocaleString()} elements by itself, already over ` +
            `the ${MAX_EXPANDED_ELEMENTS.toLocaleString()}-element budget one render allows across every ` +
            "mounted sub-composition combined. Mounting this file anywhere will fail with " +
            "COMPOSITION_TOO_LARGE regardless of what else is in the render."
          : `This sub-composition holds ${elementCount.toLocaleString()} elements, already a large share ` +
            `of the ${MAX_EXPANDED_ELEMENTS.toLocaleString()}-element budget one render allows across ` +
            "every mounted sub-composition combined. Mounting it alongside other large sub-compositions " +
            "risks exceeding that budget even though this file alone is under it.",
        fixHint:
          "Split this sub-composition into smaller .html files mounted separately with " +
          "data-composition-src, so the element count, and the risk of tripping the render-wide " +
          "budget, is spread across files instead of concentrated in one.",
      },
    ];
  },
];
