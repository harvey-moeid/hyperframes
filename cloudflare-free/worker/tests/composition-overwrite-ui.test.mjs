import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { OVERWRITE_UI } from "../src/ui/client-overwrite.js";
import { htmlPage } from "../src/page.js";

/**
 * Modul klien dijalankan di sandbox `vm` dengan DOM tiruan minimal dan stub untuk bagian klien lain
 * (confirmBox, submitRender, describeError), jadi alur kotak centang "Timpa komposisi" teruji tanpa browser.
 */
function makeSandbox({
  confirm = true,
  submitResult = { ok: true, id: "r1" },
  withDom = true,
} = {}) {
  const log = { confirms: [], submits: [] };
  const created = [];
  const makeEl = (tag) => {
    const el = {
      tag,
      id: "",
      type: "",
      className: "",
      textContent: "",
      checked: false,
      children: [],
      parentNode: null,
      nextSibling: null,
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      insertBefore(node, ref) {
        node.parentNode = el;
        const at = ref ? el.children.indexOf(ref) : -1;
        if (at < 0) el.children.push(node);
        else el.children.splice(at, 0, node);
        return node;
      },
    };
    created.push(el);
    return el;
  };

  const container = makeEl("div");
  const field = makeEl("div");
  const nameInput = makeEl("input");
  nameInput.id = "newName";
  container.appendChild(field);
  field.appendChild(nameInput);

  const ctx = {
    $: (id) => created.find((el) => el.id === id && (withDom || id !== "newName")) || null,
    h: (tag, cls, text) => {
      const el = makeEl(tag);
      if (cls) el.className = cls;
      if (text !== undefined && text !== null) el.textContent = text;
      return el;
    },
    document: { createElement: (tag) => makeEl(tag) },
    describeError: (status) => `umum:${status}`,
    confirmBox: async (title, text, okLabel, danger) => {
      log.confirms.push({ title, text, okLabel, danger });
      return confirm;
    },
    submitRender: async (payload, quality) => {
      log.submits.push({ payload, quality });
      return submitResult;
    },
  };
  vm.createContext(ctx);
  vm.runInContext(OVERWRITE_UI, ctx);
  ctx.initCompositionOverwrite();
  return { ctx, log, container, field };
}

const checkbox = (ctx) => ctx.$("overwriteComp");

test("init menyisipkan kotak centang tepat setelah field nama komposisi", () => {
  const { ctx, container, field } = makeSandbox();
  const cb = checkbox(ctx);
  assert.ok(cb, "kotak centang tidak dibuat");
  assert.equal(cb.type, "checkbox");
  assert.equal(cb.checked, false);
  const [first, second] = container.children;
  assert.equal(first, field);
  assert.equal(second.children[0].children[0], cb);
  assert.equal(second.children[0].children[1].textContent, "Timpa komposisi bila nama sudah ada");
});

test("init tidak melakukan apa pun bila #newName tidak ada, dan tidak ganda bila dipanggil ulang", () => {
  const missing = makeSandbox({ withDom: false });
  assert.equal(checkbox(missing.ctx), null);

  const { ctx, container } = makeSandbox();
  const before = container.children.length;
  ctx.initCompositionOverwrite();
  assert.equal(container.children.length, before);
});

test("tanpa dicentang: payload diteruskan apa adanya, tanpa dialog", async () => {
  const { ctx, log } = makeSandbox();
  const payload = { quality: "standard", composition: "promo", html: "<p>x</p>" };
  const r = await ctx.submitRender(payload, "standard");
  assert.equal(r.ok, true);
  assert.equal(log.confirms.length, 0);
  assert.equal(log.submits.length, 1);
  assert.equal(log.submits[0].payload, payload);
  assert.equal("overwrite" in log.submits[0].payload, false);
});

test("dicentang: konfirmasi, lalu kirim overwrite true tanpa mengubah payload asli", async () => {
  const { ctx, log } = makeSandbox();
  checkbox(ctx).checked = true;
  const payload = { quality: "high", composition: "promo", html: "<p>x</p>", id: "abc" };
  const r = await ctx.submitRender(payload, "high");

  assert.equal(r.ok, true);
  assert.equal(log.confirms.length, 1);
  assert.equal(log.confirms[0].danger, true);
  assert.match(log.confirms[0].title, /promo/);
  assert.match(log.confirms[0].text, /riwayat commit GitHub/);
  assert.equal(log.submits.length, 1);
  assert.deepEqual(
    { ...log.submits[0].payload },
    { quality: "high", composition: "promo", html: "<p>x</p>", id: "abc", overwrite: true },
  );
  assert.equal(log.submits[0].quality, "high");
  assert.equal("overwrite" in payload, false);
  // Berhasil: kotak dikosongkan agar penimpaan berikutnya selalu disengaja.
  assert.equal(checkbox(ctx).checked, false);
});

test("dicentang lalu dibatalkan di dialog: tidak ada permintaan dan kotak tetap dicentang", async () => {
  const { ctx, log } = makeSandbox({ confirm: false });
  checkbox(ctx).checked = true;
  const payload = { quality: "draft", composition: "promo", html: "<p>x</p>" };
  const r = await ctx.submitRender(payload, "draft");
  assert.equal(r.ok, false);
  assert.match(r.msg, /Dibatalkan/);
  assert.equal(log.submits.length, 0);
  assert.equal(checkbox(ctx).checked, true);
});

test("gagal dikirim: kotak tetap dicentang supaya bisa dicoba lagi", async () => {
  const { ctx, log } = makeSandbox({ submitResult: { ok: false, msg: "gagal" } });
  checkbox(ctx).checked = true;
  const payload = { quality: "draft", composition: "promo", html: "<p>x</p>" };
  const r = await ctx.submitRender(payload, "draft");
  assert.equal(r.ok, false);
  assert.equal(log.submits.length, 1);
  assert.equal(log.submits[0].payload.overwrite, true);
  assert.equal(checkbox(ctx).checked, true);
});

test("komposisi contoh ditolak di klien tanpa dialog dan tanpa permintaan", async () => {
  const { ctx, log } = makeSandbox();
  checkbox(ctx).checked = true;
  const payload = { quality: "draft", composition: "contoh", html: "<p>x</p>" };
  const r = await ctx.submitRender(payload, "draft");
  assert.equal(r.ok, false);
  assert.match(r.msg, /dilindungi/);
  assert.equal(log.confirms.length, 0);
  assert.equal(log.submits.length, 0);
});

test("payload tanpa html (Coba lagi) atau tanpa nama komposisi tidak ikut ditimpa", async () => {
  const { ctx, log } = makeSandbox();
  checkbox(ctx).checked = true;

  const retry = { quality: "standard", composition: "promo", sha: "a".repeat(40) };
  await ctx.submitRender(retry, "standard");
  const auto = { quality: "standard", html: "<p>x</p>" };
  await ctx.submitRender(auto, "standard");

  assert.equal(log.confirms.length, 0);
  assert.equal(log.submits.length, 2);
  assert.equal(log.submits[0].payload, retry);
  assert.equal(log.submits[1].payload, auto);
  assert.equal(checkbox(ctx).checked, true);
});

test("describeError menerjemahkan kode galat baru dan meneruskan kode lain ke versi asli", () => {
  const { ctx } = makeSandbox();
  const d = (status, data) => ctx.describeError(status, data);
  assert.match(d(409, { error: "composition_already_exists" }), /Centang Timpa komposisi/);
  assert.match(d(409, { error: "composition_changed" }), /Coba lagi/);
  assert.match(d(403, { error: "composition_protected" }), /dilindungi/);
  assert.match(d(400, { error: "invalid_overwrite" }), /tidak valid/);
  assert.equal(d(401, { error: "unauthorized" }), "umum:401");
  assert.equal(d(500, {}), "umum:500");
  assert.equal(d(500, null), "umum:500");
});

test("halaman rakitan memuat modul, memanggil init sebelum initCreate, dan skripnya valid", async () => {
  const html = await htmlPage().text();
  const scripts = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map(
    (m) => m[1],
  );
  const client = scripts.find((s) => s.includes("initCompositionOverwrite"));
  assert.ok(client, "skrip klien tidak ditemukan");
  assert.ok(client.includes("function submitWithOverwrite"));
  // Urutan init lama (hapus komposisi) harus tetap utuh; timpa menyusul sebelum initCreate.
  assert.ok(
    client.includes("initViews();initCompositionDelete();initCompositionOverwrite();initCreate();"),
  );
  assert.doesNotThrow(() => new vm.Script(client));
});

test("modul klien mematuhi aturan String.raw: tanpa backtick dan tanpa ${", () => {
  assert.equal(OVERWRITE_UI.includes("`"), false);
  assert.equal(OVERWRITE_UI.includes("${"), false);
});
