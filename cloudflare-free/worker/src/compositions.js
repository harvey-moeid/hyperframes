/**
 * DELETE /composition/:nama — hapus satu komposisi dari repo dan dari R2.
 *
 * Yang dihapus:
 *   1. Seluruh folder cloudflare-free/compositions/<nama>/ di default branch GitHub,
 *      dalam SATU commit (Git Data API: tree dengan sha:null, lalu commit, lalu update ref).
 *   2. Aset besar di R2 pada prefix assets/<nama>/.
 *
 * Yang TIDAK dihapus:
 *   - Video hasil render (renders/<id>.mp4) dan penandanya.
 *   - Snapshot aset per render (render-assets/<id>/), yang memang immutable.
 *
 * Dilindungi x-api-key. Komposisi "contoh" dilindungi karena dipakai sebagai templat/default.
 * Batas Workers Free: maks 50 subrequest per invocation; handler ini memakai sekitar 10.
 */

import { safeEqual } from "./auth.js";

const ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,100}$/;

const BASE_PATH = "cloudflare-free/compositions";
const PROTECTED = new Set(["contoh"]);
// Batas penelusuran folder: komposisi normal hanya index.html + assets/.
const MAX_DIRS = 6;
const MAX_FILES = 200;
const MAX_R2_PAGES = 5;

const json = (data, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });

const githubHeaders = (env) => ({
  accept: "application/vnd.github+json",
  authorization: `Bearer ${env.GITHUB_TOKEN}`,
  "content-type": "application/json",
  "user-agent": "hyperframes-render-worker",
  "x-github-api-version": "2022-11-28",
});

class GithubError extends Error {
  constructor(step, status) {
    super(`${step}_${status}`);
    this.step = step;
    this.status = status;
  }
}

async function github(env, step, path, init = {}) {
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    ...init,
    headers: githubHeaders(env),
  });
  return { res, step };
}

async function githubJson(env, step, path, init, okStatuses = [200]) {
  const { res } = await github(env, step, path, init);
  if (!okStatuses.includes(res.status)) {
    console.error("delete_composition_github", step, res.status);
    throw new GithubError(step, res.status);
  }
  try {
    return await res.json();
  } catch {
    throw new GithubError(step, 502);
  }
}

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

/** Default branch, SHA commit terbarunya, dan SHA tree-nya. */
async function readHead(env) {
  const repo = await githubJson(env, "repo", "");
  const branch = repo && typeof repo.default_branch === "string" ? repo.default_branch : "";
  if (!BRANCH_RE.test(branch)) throw new GithubError("repo", 502);

  const ref = await githubJson(env, "ref", `/git/ref/heads/${encodePath(branch)}`);
  const head = ref && ref.object && typeof ref.object.sha === "string" ? ref.object.sha : "";
  if (!SHA_RE.test(head)) throw new GithubError("ref", 502);

  const commit = await githubJson(env, "commit", `/git/commits/${head}`);
  const tree = commit && commit.tree && typeof commit.tree.sha === "string" ? commit.tree.sha : "";
  if (!SHA_RE.test(tree)) throw new GithubError("commit", 502);

  return { branch, head, tree };
}

/**
 * Daftar semua file di folder komposisi pada commit `head`.
 * Mengembalikan null bila folder tidak ada. Melempar bila terlalu besar.
 */
async function listCompositionFiles(env, composition, head) {
  const root = `${BASE_PATH}/${composition}`;
  const files = [];
  const queue = [root];
  let dirs = 0;

  while (queue.length) {
    const dir = queue.shift();
    if (++dirs > MAX_DIRS) throw new GithubError("too_many_directories", 413);

    const { res } = await github(env, "contents", `/contents/${encodePath(dir)}?ref=${head}`);
    if (res.status === 404 && dir === root) return null;
    if (res.status !== 200) {
      console.error("delete_composition_github", "contents", res.status);
      throw new GithubError("contents", res.status);
    }

    let entries;
    try {
      entries = await res.json();
    } catch {
      throw new GithubError("contents", 502);
    }
    if (!Array.isArray(entries)) throw new GithubError("contents", 502);

    for (const entry of entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path.startsWith(`${root}/`)) {
        throw new GithubError("contents", 502);
      }
      if (entry.type === "dir") queue.push(entry.path);
      else if (entry.type === "file" || entry.type === "symlink") files.push(entry.path);
      else throw new GithubError("unsupported_entry", 422);
      if (files.length > MAX_FILES) throw new GithubError("too_many_files", 413);
    }
  }
  return files;
}

/** Hapus semua `paths` dalam satu commit dan geser ref default branch ke commit itu. */
async function commitDeletion(env, state, composition, paths) {
  const tree = await githubJson(
    env,
    "tree",
    "/git/trees",
    {
      method: "POST",
      body: JSON.stringify({
        base_tree: state.tree,
        tree: paths.map((path) => ({ path, mode: "100644", type: "blob", sha: null })),
      }),
    },
    [201],
  );
  if (!tree || !SHA_RE.test(tree.sha ?? "")) throw new GithubError("tree", 502);

  const commit = await githubJson(
    env,
    "new_commit",
    "/git/commits",
    {
      method: "POST",
      body: JSON.stringify({
        message: `chore(cloudflare-free): hapus komposisi ${composition} dari halaman web`,
        tree: tree.sha,
        parents: [state.head],
      }),
    },
    [201],
  );
  if (!commit || !SHA_RE.test(commit.sha ?? "")) throw new GithubError("new_commit", 502);

  // force:false → bila ada commit lain masuk setelah kita membaca head, GitHub menolak (422)
  // dan tidak ada yang tertimpa.
  await githubJson(
    env,
    "update_ref",
    `/git/refs/heads/${encodePath(state.branch)}`,
    { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) },
    [200],
  );
  return commit.sha;
}

/** Hapus aset besar komposisi di R2 (assets/<nama>/...). Mengembalikan jumlah objek terhapus. */
async function deleteR2Assets(bucket, composition) {
  const prefix = `assets/${composition}/`;
  let deleted = 0;
  for (let page = 0; page < MAX_R2_PAGES; page++) {
    const listed = await bucket.list({ prefix, limit: 1000 });
    const keys = (listed.objects || []).map((item) => item.key);
    if (keys.length) {
      await bucket.delete(keys);
      deleted += keys.length;
    }
    if (!listed.truncated) return { deleted, complete: true };
  }
  return { deleted, complete: false };
}

function githubFailure(err) {
  if (err.step === "too_many_files" || err.step === "too_many_directories") {
    return json({ error: "composition_too_large" }, 413);
  }
  if (err.step === "unsupported_entry") {
    return json({ error: "unsupported_entry" }, 422);
  }
  // update_ref 422 / tree 409 berarti ada commit lain bersamaan: aman diulang.
  if (err.step === "update_ref" && (err.status === 422 || err.status === 409)) {
    return json({ error: "concurrent_commit" }, 409);
  }
  return json({ error: "delete_failed", step: err.step, github_status: err.status }, 502);
}

/** DELETE /composition/:nama — 200 {ok, composition, deleted_files, commit_sha, r2_deleted} */
export async function handleDeleteComposition(request, env, composition) {
  if (request.method !== "DELETE") {
    return json({ error: "method_not_allowed" }, 405, { allow: "DELETE" });
  }
  if (!env.API_KEY || !env.GITHUB_TOKEN || !env.VIDEOS || !REPO_RE.test(env.GITHUB_REPO ?? "")) {
    return json({ error: "server_not_configured" }, 500);
  }
  const provided = request.headers.get("x-api-key") ?? "";
  if (!(await safeEqual(provided, env.API_KEY))) {
    return json({ error: "unauthorized" }, 401);
  }
  if (!ID_RE.test(composition)) return json({ error: "invalid_composition" }, 400);
  if (PROTECTED.has(composition)) return json({ error: "composition_protected", composition }, 403);

  try {
    const state = await readHead(env);
    const files = await listCompositionFiles(env, composition, state.head);
    if (files === null) {
      // Folder sudah tidak ada di repo; tetap bersihkan sisa aset besar di R2.
      const r2 = await deleteR2Assets(env.VIDEOS, composition);
      if (r2.deleted === 0) return json({ error: "composition_not_found", composition }, 404);
      return json({
        ok: true,
        composition,
        deleted_files: 0,
        commit_sha: null,
        r2_deleted: r2.deleted,
        r2_complete: r2.complete,
      });
    }
    if (files.length === 0) return json({ error: "composition_not_found", composition }, 404);

    const commitSha = await commitDeletion(env, state, composition, files);
    // Commit sudah terjadi dan tidak bisa dibatalkan di sini, jadi kegagalan R2
    // dilaporkan sebagai sukses sebagian, bukan sebagai galat.
    let r2 = { deleted: 0, complete: false };
    let r2Error = false;
    try {
      r2 = await deleteR2Assets(env.VIDEOS, composition);
    } catch (err) {
      r2Error = true;
      console.error("delete_composition_r2", err instanceof Error ? err.message : String(err));
    }
    const result = {
      ok: true,
      composition,
      deleted_files: files.length,
      commit_sha: commitSha,
      r2_deleted: r2.deleted,
      r2_complete: r2.complete,
    };
    if (r2Error) result.r2_error = true;
    return json(result);
  } catch (err) {
    if (err instanceof GithubError) return githubFailure(err);
    console.error("delete_composition_failed", err instanceof Error ? err.message : String(err));
    return json({ error: "internal_error" }, 500);
  }
}
