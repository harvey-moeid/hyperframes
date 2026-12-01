import test, { afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";
import app from "../src/index.js";

// Workers menyediakan crypto.subtle.timingSafeEqual; Node tidak. Tiru untuk tes.
if (typeof crypto.subtle.timingSafeEqual !== "function") {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    configurable: true,
    value: (a, b) => nodeTimingSafeEqual(new Uint8Array(a), new Uint8Array(b)),
  });
}

// Handler mencatat galat lewat console.error; diredam agar keluaran tes bersih.
const realConsoleError = console.error;
console.error = () => {};
after(() => {
  console.error = realConsoleError;
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const OLD_SHA = "e".repeat(40);
const NEW_COMMIT = "f".repeat(40);
const REPO_PREFIX = "/repos/o/r";
const ROOT = "cloudflare-free/compositions";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * GitHub palsu untuk Contents API dan dispatches.
 * `existing` = path file yang sudah ada di repo (nilainya sha lama).
 * `putStatusOverride` memaksa status balasan PUT (mis. 409 untuk sha yang sudah berubah).
 */
function installGithub({ existing = [], putStatusOverride } = {}) {
  const files = new Map(existing.map((path) => [path, OLD_SHA]));
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = init.method || "GET";
    const sub = url.pathname.slice(REPO_PREFIX.length);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, sub, body });

    if (sub.startsWith("/contents/")) {
      const path = decodeURIComponent(sub.slice("/contents/".length));
      if (method === "GET") {
        return files.has(path)
          ? json({ sha: files.get(path) })
          : json({ message: "Not Found" }, 404);
      }
      if (method === "PUT") {
        if (putStatusOverride) return json({ message: "override" }, putStatusOverride);
        if (files.has(path)) {
          // Perilaku GitHub: file ada tetapi sha tidak dikirim -> 422.
          if (!body.sha) return json({ message: "sha wasn't supplied" }, 422);
          if (body.sha !== files.get(path)) return json({ message: "does not match" }, 409);
          return json({ commit: { sha: NEW_COMMIT } }, 200);
        }
        return json({ commit: { sha: NEW_COMMIT } }, 201);
      }
    }
    if (sub === "/dispatches" && method === "POST") return new Response(null, { status: 204 });
    return json({ message: `unhandled ${method} ${sub}` }, 500);
  };
  return calls;
}

/** Bucket R2 palsu: put create-only (etagDoesNotMatch "*"), delete, list. */
function makeBucket() {
  const objects = new Map();
  return {
    objects,
    async put(key, value, options = {}) {
      if (options.onlyIf && options.onlyIf.etagDoesNotMatch === "*" && objects.has(key)) {
        return null;
      }
      objects.set(key, value);
      return { key, size: String(value).length, etag: "etag" };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    async list({ prefix }) {
      const rows = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key, size: 1, etag: "etag" }));
      return { objects: rows, truncated: false };
    },
  };
}

const makeEnv = (overrides = {}) => ({
  API_KEY: "secret",
  GITHUB_TOKEN: "token",
  GITHUB_REPO: "o/r",
  VIDEOS: makeBucket(),
  ...overrides,
});

function render(payload, env = makeEnv()) {
  const request = new Request("https://worker.test/render", {
    method: "POST",
    headers: { "x-api-key": "secret", "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return app.fetch(request, env);
}

const indexPath = (name) => `${ROOT}/${name}/index.html`;
const putsOf = (calls) => calls.filter((c) => c.method === "PUT");
const dispatchesOf = (calls) => calls.filter((c) => c.sub === "/dispatches");
const lockKeys = (env) => [...env.VIDEOS.objects.keys()].filter((k) => k.endsWith(".lock.json"));

test("tanpa overwrite komposisi yang sudah ada tetap ditolak 409 dan tidak ada dispatch", async () => {
  const calls = installGithub({ existing: [indexPath("promo")] });
  const env = makeEnv();
  const res = await render({ id: "r1", composition: "promo", html: "<p>baru</p>" }, env);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "composition_already_exists", composition: "promo" });
  assert.equal(dispatchesOf(calls).length, 0);
  assert.deepEqual(lockKeys(env), []);
});

test("overwrite true menimpa komposisi yang sudah ada: sha lama dikirim, render di-dispatch", async () => {
  const calls = installGithub({ existing: [indexPath("promo")] });
  const res = await render({
    id: "r2",
    composition: "promo",
    html: "<p>versi 2</p>",
    overwrite: true,
  });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(body.committed, true);
  assert.equal(body.commit_sha, NEW_COMMIT);

  const [put] = putsOf(calls);
  assert.equal(put.sub, `/contents/${indexPath("promo")}`);
  assert.equal(put.body.sha, OLD_SHA);

  const [dispatch] = dispatchesOf(calls);
  assert.equal(dispatch.body.client_payload.composition, "promo");
  assert.equal(dispatch.body.client_payload.sha, NEW_COMMIT);
});

test("overwrite true pada komposisi baru tetap membuatnya tanpa sha", async () => {
  const calls = installGithub();
  const res = await render({ id: "r3", composition: "baru", html: "<p>x</p>", overwrite: true });
  assert.equal(res.status, 202);
  const [put] = putsOf(calls);
  assert.equal(put.body.sha, undefined);
});

test("overwrite true pada komposisi contoh ditolak 403 tanpa menyentuh GitHub atau R2", async () => {
  const calls = installGithub({ existing: [indexPath("contoh")] });
  const env = makeEnv();
  const res = await render(
    { id: "r4", composition: "contoh", html: "<p>x</p>", overwrite: true },
    env,
  );
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "composition_protected", composition: "contoh" });
  assert.equal(calls.length, 0);
  assert.equal(env.VIDEOS.objects.size, 0);
});

test("overwrite yang bukan boolean ditolak 400 invalid_overwrite", async () => {
  const calls = installGithub();
  for (const overwrite of ["true", 1, null, [], {}]) {
    const res = await render({ id: "r5", composition: "promo", html: "<p>x</p>", overwrite });
    assert.equal(res.status, 400, JSON.stringify(overwrite));
    assert.deepEqual(await res.json(), { error: "invalid_overwrite" });
  }
  assert.equal(calls.length, 0);
});

test("overwrite true tanpa html ditolak 400, overwrite false tanpa html tetap diterima", async () => {
  const calls = installGithub();
  const bad = await render({ id: "r6", composition: "promo", overwrite: true });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: "invalid_overwrite" });
  assert.equal(calls.length, 0);

  const ok = await render({ id: "r7", composition: "promo", overwrite: false });
  assert.equal(ok.status, 202);
});

test("409 composition_changed bila sha berubah di antara baca dan tulis, lock dilepas", async () => {
  const calls = installGithub({ existing: [indexPath("promo")], putStatusOverride: 409 });
  const env = makeEnv();
  const res = await render(
    { id: "r8", composition: "promo", html: "<p>x</p>", overwrite: true },
    env,
  );
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "composition_changed", composition: "promo" });
  assert.equal(dispatchesOf(calls).length, 0);
  assert.deepEqual(lockKeys(env), []);
});

test("status GitHub lain saat commit tetap 502 commit_failed", async () => {
  installGithub({ putStatusOverride: 500 });
  const res = await render({ id: "r9", composition: "promo", html: "<p>x</p>", overwrite: true });
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "commit_failed", github_status: 500 });
});
