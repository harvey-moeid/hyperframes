import test, { afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";
import { handleDeleteComposition } from "../src/compositions.js";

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

const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);
const NEW_TREE = "c".repeat(40);
const NEW_COMMIT = "d".repeat(40);
const REPO_PREFIX = "/repos/o/r";
const ROOT = "cloudflare-free/compositions";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * GitHub palsu. `dirs` memetakan path folder → daftar entri `contents`.
 * `overrides` bisa mengganti status per langkah: repo, ref, commit, tree, new_commit, update_ref.
 */
function installGithub({ dirs = {}, overrides = {} } = {}) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = init.method || "GET";
    const sub = url.pathname.slice(REPO_PREFIX.length);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, sub, body, headers: init.headers });
    const status = (step, ok) => overrides[step] ?? ok;

    if (sub === "" && method === "GET") {
      return status("repo", 200) === 200
        ? json({ default_branch: "main" })
        : json({}, overrides.repo);
    }
    if (sub === "/git/ref/heads/main") {
      return status("ref", 200) === 200 ? json({ object: { sha: HEAD } }) : json({}, overrides.ref);
    }
    if (sub === `/git/commits/${HEAD}`) {
      return status("commit", 200) === 200
        ? json({ tree: { sha: TREE } })
        : json({}, overrides.commit);
    }
    if (sub.startsWith("/contents/")) {
      const dir = decodeURIComponent(sub.slice("/contents/".length));
      return dirs[dir] ? json(dirs[dir]) : json({ message: "Not Found" }, 404);
    }
    if (sub === "/git/trees" && method === "POST") {
      return status("tree", 201) === 201 ? json({ sha: NEW_TREE }, 201) : json({}, overrides.tree);
    }
    if (sub === "/git/commits" && method === "POST") {
      return status("new_commit", 201) === 201
        ? json({ sha: NEW_COMMIT }, 201)
        : json({}, overrides.new_commit);
    }
    if (sub === "/git/refs/heads/main" && method === "PATCH") {
      return status("update_ref", 200) === 200
        ? json({ ref: "refs/heads/main" })
        : json({ message: "Update is not a fast forward" }, overrides.update_ref);
    }
    return json({ message: `unhandled ${method} ${sub}` }, 500);
  };
  return calls;
}

const file = (path) => ({ type: "file", path });
const dir = (path) => ({ type: "dir", path });

/** Komposisi "promo": index.html + assets/logo.png + assets/font.woff2. */
const promoDirs = {
  [`${ROOT}/promo`]: [file(`${ROOT}/promo/index.html`), dir(`${ROOT}/promo/assets`)],
  [`${ROOT}/promo/assets`]: [
    file(`${ROOT}/promo/assets/logo.png`),
    file(`${ROOT}/promo/assets/font.woff2`),
  ],
};

function makeBucket(initial = {}) {
  const objects = new Map(Object.entries(initial));
  return {
    objects,
    async list({ prefix, limit }) {
      const rows = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .slice(0, limit)
        .map((key) => ({ key }));
      return { objects: rows, truncated: false };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    API_KEY: "secret",
    GITHUB_TOKEN: "token",
    GITHUB_REPO: "o/r",
    VIDEOS: makeBucket(),
    ...overrides,
  };
}

function call(name, { method = "DELETE", key = "secret", env = makeEnv() } = {}) {
  const headers = key === null ? {} : { "x-api-key": key };
  const request = new Request(`https://worker.test/composition/${name}`, { method, headers });
  return handleDeleteComposition(request, env, name);
}

test("metode selain DELETE ditolak 405 dengan header allow", async () => {
  const calls = installGithub();
  const res = await call("promo", { method: "GET" });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("allow"), "DELETE");
  assert.equal(calls.length, 0);
});

test("500 server_not_configured bila secret atau binding belum ada", async () => {
  installGithub();
  for (const missing of ["API_KEY", "GITHUB_TOKEN", "VIDEOS"]) {
    const res = await call("promo", { env: makeEnv({ [missing]: undefined }) });
    assert.equal(res.status, 500, missing);
    assert.deepEqual(await res.json(), { error: "server_not_configured" });
  }
  const bad = await call("promo", { env: makeEnv({ GITHUB_REPO: "bukan-repo" }) });
  assert.equal(bad.status, 500);
});

test("401 untuk x-api-key salah atau tidak ada, tanpa menyentuh GitHub", async () => {
  const calls = installGithub({ dirs: promoDirs });
  const wrong = await call("promo", { key: "salah" });
  const absent = await call("promo", { key: null });
  assert.equal(wrong.status, 401);
  assert.equal(absent.status, 401);
  assert.equal(calls.length, 0);
});

test("400 untuk nama komposisi tidak valid", async () => {
  const calls = installGithub();
  for (const name of ["a.b", "bad name", "x".repeat(65), "..%2F..", "a%2Fb"]) {
    const res = await call(name);
    assert.equal(res.status, 400, name);
    assert.deepEqual(await res.json(), { error: "invalid_composition" });
  }
  assert.equal(calls.length, 0);
});

test("403 untuk komposisi contoh (dilindungi), tanpa menyentuh GitHub", async () => {
  const calls = installGithub();
  const res = await call("contoh");
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "composition_protected", composition: "contoh" });
  assert.equal(calls.length, 0);
});

test("404 bila folder tidak ada di repo dan R2 kosong", async () => {
  installGithub();
  const res = await call("hantu");
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "composition_not_found", composition: "hantu" });
});

test("folder sudah tiada tetapi sisa aset R2 dibersihkan tanpa commit", async () => {
  const calls = installGithub();
  const env = makeEnv({
    VIDEOS: makeBucket({ "assets/hantu/a.mp4": "x", "assets/hantu/b.mp4": "y" }),
  });
  const res = await call("hantu", { env });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    composition: "hantu",
    deleted_files: 0,
    commit_sha: null,
    r2_deleted: 2,
    r2_complete: true,
  });
  assert.equal(env.VIDEOS.objects.size, 0);
  assert.equal(
    calls.some((c) => c.method !== "GET"),
    false,
  );
});

test("sukses: semua file dihapus dalam SATU commit, R2 dibersihkan tepat sasaran", async () => {
  const calls = installGithub({ dirs: promoDirs });
  const env = makeEnv({
    VIDEOS: makeBucket({
      "assets/promo/big.mp4": "1",
      "assets/promo/sub/deep.mp4": "2",
      "assets/promo-2/keep.mp4": "tetangga dengan awalan mirip",
      "renders/r1.mp4": "video render",
      "render-assets/r1/big.mp4": "snapshot immutable",
    }),
  });

  const res = await call("promo", { env });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    composition: "promo",
    deleted_files: 3,
    commit_sha: NEW_COMMIT,
    r2_deleted: 2,
    r2_complete: true,
  });

  const writes = calls.filter((c) => c.method !== "GET");
  assert.deepEqual(
    writes.map((c) => `${c.method} ${c.sub}`),
    ["POST /git/trees", "POST /git/commits", "PATCH /git/refs/heads/main"],
  );

  const [tree, commit, ref] = writes.map((c) => c.body);
  assert.equal(tree.base_tree, TREE);
  assert.deepEqual(tree.tree.map((e) => e.path).sort(), [
    `${ROOT}/promo/assets/font.woff2`,
    `${ROOT}/promo/assets/logo.png`,
    `${ROOT}/promo/index.html`,
  ]);
  assert.ok(tree.tree.every((e) => e.sha === null && e.type === "blob" && e.mode === "100644"));
  assert.deepEqual(commit.parents, [HEAD]);
  assert.equal(commit.tree, NEW_TREE);
  assert.match(commit.message, /hapus komposisi promo/);
  assert.deepEqual(ref, { sha: NEW_COMMIT, force: false });

  // Yang harus tetap ada: tetangga berawalan mirip, video hasil render, snapshot per render.
  assert.deepEqual([...env.VIDEOS.objects.keys()].sort(), [
    "assets/promo-2/keep.mp4",
    "render-assets/r1/big.mp4",
    "renders/r1.mp4",
  ]);
});

test("GitHub menerima token lewat header Authorization", async () => {
  const calls = installGithub({ dirs: promoDirs });
  await call("promo");
  const auth = calls[0].headers.authorization;
  assert.equal(auth, "Bearer token");
});

test("409 concurrent_commit bila update_ref ditolak, R2 tidak disentuh", async () => {
  installGithub({ dirs: promoDirs, overrides: { update_ref: 422 } });
  const env = makeEnv({ VIDEOS: makeBucket({ "assets/promo/big.mp4": "1" }) });
  const res = await call("promo", { env });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "concurrent_commit" });
  assert.equal(env.VIDEOS.objects.has("assets/promo/big.mp4"), true);
});

test("413 bila file lebih dari 200", async () => {
  const many = Array.from({ length: 201 }, (_, i) => file(`${ROOT}/besar/f${i}.txt`));
  installGithub({ dirs: { [`${ROOT}/besar`]: many } });
  const res = await call("besar");
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "composition_too_large" });
});

test("413 bila folder bersarang lebih dari 6", async () => {
  const dirs = { [`${ROOT}/dalam`]: [] };
  let path = `${ROOT}/dalam`;
  dirs[path] = [dir(`${path}/d1`)];
  for (let i = 1; i <= 6; i++) {
    path = `${path}/d${i}`;
    dirs[path] = [dir(`${path}/d${i + 1}`)];
  }
  installGithub({ dirs });
  const res = await call("dalam");
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "composition_too_large" });
});

test("422 untuk entri yang tidak didukung (mis. submodule)", async () => {
  installGithub({
    dirs: { [`${ROOT}/aneh`]: [{ type: "submodule", path: `${ROOT}/aneh/x` }] },
  });
  const res = await call("aneh");
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: "unsupported_entry" });
});

test("502 bila GitHub mengembalikan path di luar folder komposisi", async () => {
  installGithub({
    dirs: { [`${ROOT}/curang`]: [file(".github/workflows/render-video.yml")] },
  });
  const res = await call("curang");
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), {
    error: "delete_failed",
    step: "contents",
    github_status: 502,
  });
});

test("502 delete_failed menyebut langkah dan status GitHub", async () => {
  installGithub({ dirs: promoDirs, overrides: { repo: 500 } });
  const res = await call("promo");
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "delete_failed", step: "repo", github_status: 500 });
});

test("sukses sebagian: commit jadi tetapi R2 error dilaporkan lewat r2_error", async () => {
  installGithub({ dirs: promoDirs });
  const bucket = makeBucket();
  bucket.list = async () => {
    throw new Error("r2 down");
  };
  const res = await call("promo", { env: makeEnv({ VIDEOS: bucket }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    composition: "promo",
    deleted_files: 3,
    commit_sha: NEW_COMMIT,
    r2_deleted: 0,
    r2_complete: false,
    r2_error: true,
  });
});

test("r2_complete false bila listing R2 masih terpotong setelah 5 halaman", async () => {
  installGithub({ dirs: promoDirs });
  let n = 0;
  const bucket = makeBucket();
  bucket.list = async () => ({ objects: [{ key: `assets/promo/f${n++}` }], truncated: true });
  const res = await call("promo", { env: makeEnv({ VIDEOS: bucket }) });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.r2_deleted, 5);
  assert.equal(body.r2_complete, false);
});
