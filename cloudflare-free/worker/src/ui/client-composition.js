/**
 * Klien bagian 4: tombol "Hapus komposisi" di detail render (memanggil DELETE /composition/:nama).
 *
 * KEPUTUSAN:
 *  - Tombol dibuat dari JS (seperti tombol "Pakai lagi") supaya markup.js tidak perlu diubah.
 *  - Menghapus komposisi di server = hapus folder di repo GitHub (satu commit) + aset besar di R2.
 *    Video hasil render dan riwayat lokal TIDAK ikut terhapus; dialog konfirmasi menjelaskannya.
 *  - Komposisi "contoh" dilindungi server (403), jadi tombolnya disembunyikan untuknya.
 *  - Setelah sukses, hanya data lokal yang menunjuk ke komposisi itu dibersihkan (daftar aset dan
 *    preferensi komposisi bawaan). Riwayat render dibiarkan karena videonya masih ada.
 *  - updateDetail dibungkus (bukan diubah) agar visibilitas tombol selalu ikut status detail.
 *
 * ATURAN: tanpa backtick dan tanpa ${ (String.raw); tulis string dengan tanda kutip tunggal.
 */
export const COMPOSITION_UI = String.raw`
/* ===== hapus komposisi ===== */
var PROTECTED_COMPS = { contoh: 1 };
var DELETE_TIMEOUT_MS = 60000;   // hapus bisa memakai ~10 subrequest GitHub + R2

// DELETE dengan timeout; tidak pernah melempar. Mengembalikan { status, data, err? }.
async function deleteJson(url, key) {
  var ctrl = new AbortController();
  var to = setTimeout(function () { ctrl.abort(); }, DELETE_TIMEOUT_MS);
  try {
    var res = await fetch(url, { method: 'DELETE', headers: { 'x-api-key': key }, cache: 'no-store', signal: ctrl.signal });
    var data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    return { status: res.status, data: data };
  } catch (e) {
    if (e && e.name === 'AbortError') return { status: 0, data: {}, err: 'timeout' };
    if (e && e.name === 'TypeError' && /header|value/i.test(String(e.message))) return { status: 0, data: {}, err: 'badkey' };
    return { status: 0, data: {}, err: 'network' };
  } finally {
    clearTimeout(to);
  }
}

function describeDeleteError(status, data) {
  var code = data && typeof data.error === 'string' ? data.error : '';
  switch (code) {
    case 'composition_not_found': return 'Komposisi tidak ditemukan di repo (mungkin sudah dihapus).';
    case 'composition_protected': return 'Komposisi contoh dilindungi karena dipakai sebagai templat, jadi tidak bisa dihapus.';
    case 'composition_too_large': return 'Folder komposisi terlalu besar untuk dihapus lewat halaman ini (maks 200 file). Hapus lewat GitHub.';
    case 'unsupported_entry': return 'Folder berisi entri yang tidak didukung (mis. submodule). Hapus lewat GitHub.';
    case 'concurrent_commit': return 'Ada commit lain yang bersamaan. Coba lagi sebentar lagi.';
    case 'delete_failed': {
      var gs = data && data.github_status;
      var msg = 'Gagal menghapus di GitHub' + (data && data.step ? ' pada langkah ' + data.step : '') + (gs ? ' (GitHub ' + gs + ')' : '') + '.';
      if (gs === 404) return msg + ' Token salah atau tidak punya akses ke repo.';
      if (gs === 403) return msg + ' Izin token Contents belum Read and write.';
      if (gs === 401) return msg + ' GITHUB_TOKEN tidak valid atau kedaluwarsa.';
      return msg;
    }
    case 'internal_error': return 'Terjadi galat di server. Coba lagi.';
    default: return describeError(status, data);
  }
}

// Bersihkan data lokal yang menunjuk ke komposisi yang baru dihapus.
function forgetCompositionLocally(name) {
  saveAssets(loadAssets().filter(function (a) { return a.composition !== name; }));
  if (prefs.composition === name) { prefs.composition = 'contoh'; savePrefs(); }
  var mc = $('mComp');
  if (mc && mc.value.trim() === name) mc.value = prefs.composition;
  var c = $('composition');
  if (c && c.value.trim() === name) c.value = '';
}

async function deleteCompositionFlow(name) {
  if (!ID_RE.test(name) || PROTECTED_COMPS[name]) return;
  if (!apiKey) { toast('Isi API key di Pengaturan dulu.', 'err'); go('settings'); return; }
  var ok = await confirmBox(
    'Hapus komposisi ' + name + '?',
    'Folder komposisi dihapus dari repo GitHub (satu commit) dan aset besarnya dihapus dari R2. ' +
      'Video hasil render dan riwayat di perangkat ini tidak ikut terhapus. ' +
      'Pemulihan hanya bisa lewat riwayat commit GitHub.',
    'Hapus komposisi',
    true
  );
  if (!ok) return;

  var b = $('rdDelComp');
  if (b) b.disabled = true;
  toast('Menghapus komposisi ' + name + '\u2026', 'warn');
  var r = await deleteJson('/composition/' + encodeURIComponent(name), apiKey);
  if (b) b.disabled = false;

  if (r.status === 200 && r.data && r.data.ok) {
    forgetCompositionLocally(name);
    var d = r.data;
    var partial = d.r2_error || d.r2_complete === false;
    toast(
      'Komposisi ' + name + ' dihapus (' + (isNum(d.deleted_files) ? d.deleted_files : 0) + ' file, ' + (isNum(d.r2_deleted) ? d.r2_deleted : 0) + ' aset R2).' +
        (partial ? ' Sebagian aset R2 mungkin tersisa; ulangi hapus untuk membersihkan.' : ''),
      partial ? 'warn' : 'ok'
    );
    var rt = parseRoute();
    if (rt.name === 'renders') { renderRcList(rt.arg); if (rt.arg) updateDetail(rt.arg); }
    else if (rt.name === 'media') renderMedia();
    else if (rt.name === 'settings') renderSettings();
    return;
  }
  toast(r.err ? describeNet(r) : describeDeleteError(r.status, r.data), 'err');
}

// Tampilkan tombol hanya bila detail menunjuk ke komposisi yang valid dan tidak dilindungi.
function syncDelCompButton() {
  var b = $('rdDelComp');
  if (!b) return;
  var it = detailId ? findHist(detailId) : null;
  var name = it ? it.composition : '';
  var show = !!it && ID_RE.test(name) && !PROTECTED_COMPS[name];
  b.hidden = !show;
  if (show) {
    b.setAttribute('data-comp', name);
    b.title = 'Hapus komposisi ' + name + ' dari repo';
  } else {
    b.removeAttribute('data-comp');
  }
}

function initCompositionDelete() {
  var anchor = $('rdReuse') || $('rdRetry');
  if (!anchor || !anchor.parentNode) return;
  var btn = button('Hapus komposisi', 'danger', 'trash', function () {
    var name = btn.getAttribute('data-comp');
    if (name) deleteCompositionFlow(name);
  });
  btn.id = 'rdDelComp';
  btn.hidden = true;
  anchor.parentNode.insertBefore(btn, anchor.nextSibling);

  // Bungkus updateDetail: jalankan versi asli, lalu sinkronkan visibilitas tombol.
  var baseUpdateDetail = updateDetail;
  updateDetail = function (id) {
    baseUpdateDetail(id);
    syncDelCompButton();
  };
  syncDelCompButton();
}
`;
