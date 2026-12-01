/**
 * Klien bagian 5: opsi "Timpa komposisi" di form Buat video (mode "Tulis baru").
 * Memakai opsi `overwrite: true` pada POST /render.
 *
 * KEPUTUSAN:
 *  - Kotak centang dibuat dari JS (seperti tombol "Hapus komposisi") supaya markup.js tidak berubah.
 *    Kotak berada di dalam #newBox, jadi otomatis tersembunyi di mode "Sudah ada di repo".
 *  - submitRender dibungkus (bukan diubah): bila kotak dicentang, payload punya html, dan nama
 *    komposisi diisi, dialog konfirmasi tampil lalu payload dikirim dengan overwrite: true.
 *    Tombol "Coba lagi" (payload tanpa html) dan nama otomatis (web-ID) tidak terpengaruh.
 *  - Komposisi "contoh" dilindungi server (403); klien menolaknya lebih dulu dengan pesan jelas.
 *  - Kotak dikosongkan setelah render berhasil dimulai agar penimpaan berikutnya selalu disengaja.
 *  - describeError dibungkus untuk kode galat baru (composition_changed, composition_protected,
 *    invalid_overwrite) dan memperbarui pesan composition_already_exists agar menyebut opsi timpa.
 *
 * ATURAN: tanpa backtick dan tanpa ${ (String.raw); tulis string dengan tanda kutip tunggal.
 */
export const OVERWRITE_UI = String.raw`
/* ===== timpa komposisi ===== */
var OVERWRITE_PROTECTED = 'contoh';
var OVERWRITE_MESSAGES = {
  composition_already_exists: 'Nama komposisi sudah ada di repo dan belum ditimpa. Centang Timpa komposisi bila nama sudah ada, atau pilih nama lain.',
  composition_changed: 'Komposisi berubah saat sedang ditimpa. Coba lagi sebentar lagi.',
  composition_protected: 'Komposisi contoh dilindungi karena dipakai sebagai templat, jadi tidak bisa ditimpa.',
  invalid_overwrite: 'Opsi timpa tidak valid. Muat ulang halaman lalu coba lagi.'
};

function overwriteChecked() {
  var cb = $('overwriteComp');
  return !!(cb && cb.checked);
}

// Salinan payload dengan overwrite: true; payload asli tidak diubah.
function withOverwrite(payload) {
  var next = {};
  for (var k in payload) next[k] = payload[k];
  next.overwrite = true;
  return next;
}

async function submitWithOverwrite(base, payload, quality) {
  var name = payload && typeof payload.composition === 'string' ? payload.composition : '';
  var wants = overwriteChecked() && payload && typeof payload.html === 'string' && name !== '';
  if (!wants) return base(payload, quality);
  if (name === OVERWRITE_PROTECTED) {
    return { ok: false, msg: OVERWRITE_MESSAGES.composition_protected };
  }
  var ok = await confirmBox(
    'Timpa komposisi ' + name + '?',
    'Bila komposisi ini sudah ada di repo, index.html lamanya diganti dengan isi kotak komposisi, ' +
      'lalu render dimulai dari versi baru. Aset di folder assets/ tidak berubah. ' +
      'Versi lama tetap bisa dipulihkan lewat riwayat commit GitHub.',
    'Timpa dan render',
    true
  );
  if (!ok) return { ok: false, msg: 'Dibatalkan. Tidak ada yang diubah.' };
  var r = await base(withOverwrite(payload), quality);
  if (r && r.ok) {
    var cb = $('overwriteComp');
    if (cb) cb.checked = false;
  }
  return r;
}

function initCompositionOverwrite() {
  var nameInput = $('newName');
  if (!nameInput || !nameInput.parentNode || !nameInput.parentNode.parentNode || $('overwriteComp')) return;

  var wrap = h('div', 'field');
  var lab = h('label', 'check');
  var cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.id = 'overwriteComp';
  lab.appendChild(cb);
  lab.appendChild(h('span', null, 'Timpa komposisi bila nama sudah ada'));
  wrap.appendChild(lab);
  wrap.appendChild(h('p', 'hint', 'Tanpa centang ini, nama yang sudah ada tetap ditolak. Yang diganti hanya index.html; berkas di folder assets/ tidak disentuh. Versi lama tetap ada di riwayat commit GitHub. Komposisi contoh tidak bisa ditimpa.'));
  var field = nameInput.parentNode;
  field.parentNode.insertBefore(wrap, field.nextSibling);

  var baseDescribeError = describeError;
  describeError = function (status, data) {
    var code = data && typeof data.error === 'string' ? data.error : '';
    if (Object.prototype.hasOwnProperty.call(OVERWRITE_MESSAGES, code)) return OVERWRITE_MESSAGES[code];
    return baseDescribeError(status, data);
  };

  var baseSubmitRender = submitRender;
  submitRender = function (payload, quality) {
    return submitWithOverwrite(baseSubmitRender, payload, quality);
  };
}
`;
