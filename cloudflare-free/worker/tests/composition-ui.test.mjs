import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { COMPOSITION_UI } from "../src/ui/client-composition.js";
import { htmlPage } from "../src/page.js";

/**
 * Modul klien dijalankan di sandbox `vm` dengan stub untuk fungsi bagian klien lain
 * (toast, confirmBox, saveAssets, dst.), jadi alur tombol "Hapus komposisi" teruji tanpa browser.
 */
function makeSandbox({ apiKey = "secret", confirm = true, fetchImpl, assets = [] } = {}) {
  const log = { toasts: [], fetches: [], saved: null, goto: [], confirms: [], saves: 0 };
  const ctx = {
    apiKey,
    ID_RE: /^[a-zA-Z0-9_-]{1,64}$/,
    prefs: { quality: "standard", composition: "promo" },
    isNum: (n) => typeof n === "number" && Number.isFinite(n) && n >= 0,
    describeError: (status) => `umum:${status}`,
    describeNet: (r) => `jaringan:${r.err}`,
    toast: (text, kind) => log.toasts.push({ text, kind }),
    go: (path) => log.goto.push(path),
    confirmBox: async (title, text, okLabel, danger) => {
      log.confirms.push({ title, text, okLabel, danger });
      return confirm;
    },
    loadAssets: () => assets,
    saveAssets: (list) => {
      log.saves++;
      log.saved = list;
    },
    savePrefs: () => {},
    $: () => null,
    parseRoute: () => ({ name: "dashboard", arg: "" }),
    renderRcList: () => {},
    updateDetail: () => {},
    renderMedia: () => {},
    renderSettings: () => {},
    AbortController,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    fetch: async (url, init) => {
      log.fetches.push({ url, init });
      return fetchImpl(url, init);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(COMPOSITION_UI, ctx);
  return { ctx, log };
}

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

test("describeDeleteError menerjemahkan kode galat server", () => {
  const { ctx } = makeSandbox();
  const d = (status, data) => ctx.describeDeleteError(status, data);
  assert.match(d(404, { error: "composition_not_found" }), /tidak ditemukan/);
  assert.match(d(403, { error: "composition_protected" }), /dilindungi/);
  assert.match(d(413, { error: "composition_too_large" }), /200 file/);
  assert.match(d(422, { error: "unsupported_entry" }), /tidak didukung/);
  assert.match(d(409, { error: "concurrent_commit" }), /bersamaan/);
  assert.match(d(500, { error: "internal_error" }), /galat/);
  assert.match(
    d(502, { error: "delete_failed", step: "update_ref", github_status: 403 }),
    /update_ref.*403.*Read and write/s,
  );
  assert.match(d(502, { error: "delete_failed", github_status: 404 }), /tidak punya akses/);
  assert.match(d(502, { error: "delete_failed", github_status: 401 }), /kedaluwarsa/);
  // Kode tidak dikenal jatuh ke describeError umum.
  assert.equal(d(401, { error: "unauthorized" }), "umum:401");
  assert.equal(d(500, {}), "umum:500");
});

test("deleteJson mengirim DELETE dengan x-api-key dan mengembalikan status + data", async () => {
  const { ctx, log } = makeSandbox({ fetchImpl: async () => reply(200, { ok: true }) });
  const r = await ctx.deleteJson("/composition/promo", "kunci");
  assert.deepEqual({ status: r.status, data: r.data }, { status: 200, data: { ok: true } });
  assert.equal(log.fetches[0].url, "/composition/promo");
  assert.equal(log.fetches[0].init.method, "DELETE");
  assert.equal(log.fetches[0].init.headers["x-api-key"], "kunci");
  assert.equal(log.fetches[0].init.cache, "no-store");
});

test("deleteJson tidak melempar saat jaringan gagal, timeout, atau header tidak valid", async () => {
  const make = (err) => makeSandbox({ fetchImpl: async () => Promise.reject(err) }).ctx;
  const abort = Object.assign(new Error("x"), { name: "AbortError" });
  assert.equal((await make(abort).deleteJson("/u", "k")).err, "timeout");
  assert.equal((await make(new TypeError("Invalid header value")).deleteJson("/u", "k")).err, "badkey");
  assert.equal((await make(new TypeError("Failed to fetch")).deleteJson("/u", "k")).err, "network");
});

test("deleteJson memberi data kosong bila balasan bukan JSON", async () => {
  const { ctx } = makeSandbox({ fetchImpl: async () => new Response("<html>", { status: 502 }) });
  const r = await ctx.deleteJson("/u", "k");
  assert.equal(r.status, 502);
  assert.deepEqual({ ...r.data }, {});
});

test("alur sukses: konfirmasi, DELETE, bersihkan data lokal, toast ok", async () => {
  const assets = [
    { id: "promo/a.png", composition: "promo" },
    { id: "lain/b.png", composition: "lain" },
  ];
  const { ctx, log } = makeSandbox({
    assets,
    fetchImpl: async () =>
      reply(200, { ok: true, deleted_files: 3, r2_deleted: 2, r2_complete: true, commit_sha: "d".repeat(40) }),
  });
  await ctx.deleteCompositionFlow("promo");

  assert.equal(log.confirms.length, 1);
  assert.equal(log.confirms[0].danger, true);
  assert.match(log.confirms[0].title, /promo/);
  assert.match(log.confirms[0].text, /Video hasil render.*tidak ikut terhapus/s);

  assert.equal(log.fetches.length, 1);
  assert.equal(log.fetches[0].url, "/composition/promo");
  assert.equal(log.fetches[0].init.method, "DELETE");

  assert.deepEqual(log.saved, [{ id: "lain/b.png", composition: "lain" }]);
  assert.equal(ctx.prefs.composition, "contoh");

  const last = log.toasts[log.toasts.length - 1];
  assert.equal(last.kind, "ok");
  assert.match(last.text, /promo dihapus \(3 file, 2 aset R2\)/);
});

test("nama komposisi di-encode pada URL", async () => {
  const { ctx, log } = makeSandbox({ fetchImpl: async () => reply(200, { ok: true }) });
  await ctx.deleteCompositionFlow("a_b-1");
  assert.equal(log.fetches[0].url, "/composition/a_b-1");
});

test("sukses sebagian (R2 belum bersih) memberi peringatan, bukan ok", async () => {
  for (const body of [
    { ok: true, deleted_files: 1, r2_deleted: 5, r2_complete: false },
    { ok: true, deleted_files: 1, r2_deleted: 0, r2_complete: false, r2_error: true },
  ]) {
    const { ctx, log } = makeSandbox({ fetchImpl: async () => reply(200, body) });
    await ctx.deleteCompositionFlow("promo");
    const last = log.toasts[log.toasts.length - 1];
    assert.equal(last.kind, "warn");
    assert.match(last.text, /R2 mungkin tersisa/);
  }
});

test("batal di dialog: tidak ada permintaan dan data lokal utuh", async () => {
  const { ctx, log } = makeSandbox({ confirm: false, fetchImpl: async () => reply(200, { ok: true }) });
  await ctx.deleteCompositionFlow("promo");
  assert.equal(log.fetches.length, 0);
  assert.equal(log.saves, 0);
  assert.equal(ctx.prefs.composition, "promo");
});

test("tanpa API key: arahkan ke Pengaturan, tanpa dialog dan tanpa permintaan", async () => {
  const { ctx, log } = makeSandbox({ apiKey: "", fetchImpl: async () => reply(200, { ok: true }) });
  await ctx.deleteCompositionFlow("promo");
  assert.deepEqual(log.goto, ["settings"]);
  assert.equal(log.confirms.length, 0);
  assert.equal(log.fetches.length, 0);
  assert.equal(log.toasts[0].kind, "err");
});

test("komposisi contoh dan nama tidak valid diabaikan di klien", async () => {
  const { ctx, log } = makeSandbox({ fetchImpl: async () => reply(200, { ok: true }) });
  for (const name of ["contoh", "a.b", "", "x".repeat(65), "../x"]) {
    await ctx.deleteCompositionFlow(name);
  }
  assert.equal(log.confirms.length, 0);
  assert.equal(log.fetches.length, 0);
});

test("galat server ditampilkan sebagai toast err tanpa menyentuh data lokal", async () => {
  const cases = [
    [403, { error: "composition_protected" }, /dilindungi/],
    [404, { error: "composition_not_found" }, /tidak ditemukan/],
    [409, { error: "concurrent_commit" }, /bersamaan/],
    [401, { error: "unauthorized" }, /umum:401/],
  ];
  for (const [status, body, pattern] of cases) {
    const { ctx, log } = makeSandbox({ fetchImpl: async () => reply(status, body) });
    await ctx.deleteCompositionFlow("promo");
    const last = log.toasts[log.toasts.length - 1];
    assert.equal(last.kind, "err", String(status));
    assert.match(last.text, pattern);
    assert.equal(log.saves, 0);
    assert.equal(ctx.prefs.composition, "promo");
  }
});

test("kegagalan jaringan memakai pesan describeNet", async () => {
  const { ctx, log } = makeSandbox({
    fetchImpl: async () => Promise.reject(new TypeError("Failed to fetch")),
  });
  await ctx.deleteCompositionFlow("promo");
  const last = log.toasts[log.toasts.length - 1];
  assert.equal(last.kind, "err");
  assert.equal(last.text, "jaringan:network");
});

test("halaman rakitan memuat modul, memanggil init, dan skripnya valid secara sintaks", async () => {
  const html = await htmlPage().text();
  const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const client = scripts.find((s) => s.includes("initCompositionDelete"));
  assert.ok(client, "skrip klien tidak ditemukan");

  assert.ok(client.includes("function deleteCompositionFlow"));
  assert.ok(client.includes("'/composition/'"));
  // Init harus setelah initViews (butuh #rdReuse/#rdRetry) dan sebelum halaman pertama dirender.
  const iViews = client.indexOf("initViews();initCompositionDelete();");
  const iRoute = client.indexOf("onRoute();resumePending()");
  assert.ok(iViews > 0 && iRoute > iViews);

  // Hanya diurai, tidak dijalankan.
  assert.doesNotThrow(() => new vm.Script(client));
});

test("modul klien mematuhi aturan String.raw: tanpa backtick dan tanpa ${", () => {
  assert.equal(COMPOSITION_UI.includes("`"), false);
  assert.equal(COMPOSITION_UI.includes("${"), false);
});
