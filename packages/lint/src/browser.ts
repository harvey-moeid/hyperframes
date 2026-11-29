/**
 * Browser-safe entry for @hyperframes/lint.
 *
 * Exposes the composition rule engine — HTML-string in, findings out — with
 * **zero Node.js dependencies**: no `node:fs`, no filesystem, no server. This
 * lets browser-only editors and tools validate compositions entirely
 * client-side, before any network call.
 *
 * The Node-only project layer (`lintProject`, which walks a directory) is NOT
 * exported here — import it from the main `@hyperframes/lint` entry in Node.
 */
export type {
  HyperframeLintSeverity,
  HyperframeLintFinding,
  HyperframeLintResult,
  HyperframeLinterOptions,
} from "./types.js";
export { lintHyperframeHtml, lintMediaUrls } from "./hyperframeLinter.js";
export { shouldBlockRender } from "./shouldBlockRender.js";
/**
 * The render-time size budget these constants describe (file size, mount
 * count, expanded element count) is enforced in
 * `packages/core/src/compiler/compositionSizeLimit.ts`, which is Node-only.
 * Re-exported here, from the dependency-free `sizeLimits.js` module, so a
 * browser-only editor can build its own progress indicator or warning UI
 * against the exact numbers the server will enforce, without pulling in the
 * compiler.
 */
export {
  MAX_COMPOSITION_HTML_BYTES,
  MAX_EXPANDED_COMPOSITION_BYTES,
  MAX_COMPOSITION_MOUNTS,
  MAX_EXPANDED_ELEMENTS,
} from "./sizeLimits.js";
