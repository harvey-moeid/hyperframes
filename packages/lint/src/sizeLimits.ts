export const MAX_COMPOSITION_HTML_BYTES = 16 * 1024 * 1024;
export const MAX_EXPANDED_COMPOSITION_BYTES = 4 * MAX_COMPOSITION_HTML_BYTES;

/**
 * Per-render ceiling on how many sub-composition mounts (`data-composition-src`)
 * one render may inline. Enforced server-side in
 * `packages/core/src/compiler/compositionSizeLimit.ts`'s `CompositionExpansionBudget`.
 * Kept here, in the browser-safe entry, so client-side tooling (the lint rules in
 * `./rules/composition.ts`, and any editor UI built on `@hyperframes/lint/browser`)
 * can warn about it before a render is ever attempted.
 */
export const MAX_COMPOSITION_MOUNTS = 10_000;

/**
 * Per-render ceiling on how many elements a render may inline from sub-composition
 * mounts, combined. About 4x the largest composition observed across 7 days of
 * production renders (24,800 elements), so real projects have wide headroom.
 * Enforced server-side alongside {@link MAX_COMPOSITION_MOUNTS}; exposed here for
 * the same reason.
 */
export const MAX_EXPANDED_ELEMENTS = 100_000;
