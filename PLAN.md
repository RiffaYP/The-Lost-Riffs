# The Lost Riffs — Perbaikan & Rencana (sesi berikutnya)

Status: refactor modul + player retarget sudah jalan. Build OK, self-check PASS.
Sisa masalah kecil: arah hadap model player masih ke kamera.

## Kondisi saat ini

- Arsitektur: `src/main.js` (bootstrap) + modul: `config, stage, utils, world,
  collectibles, npc, boundaries, audio, input, player, ui`.
- Player memakai `models/male_character_rigged.fbx` (rig Tripo) — rig-nya BEDA
  sumbu/rest pose dari klip Mixamo, jadi klip di-retarget world-space di
  `src/player.js` (`retargetClipWorld`). Hasil: pose/animasi sudah wajar.
- Komentar & dokumentasi konsisten. File eksperimen (`replace_retarget.cjs`,
  `retargetClip_fixed.*`, `check_braces.ps1`, `main.js.backup*`) sudah dihapus.
- `.gitignore` mencakup node_modules, dist, log, backup, probe.

## Bug yang tersisa

### 1. Arah hadap player salah (prioritas utama)
- Gejala: karakter menghadap kamera (kita lihat wajah) saat seharusnya punggung.
- Lokasi:
  - `src/player.js`: `visualRoot.rotation.y = 0` (baru diubah dari PI).
  - `src/player.js` `PlayerController._updateHorizontalMovement`:
    `this.player.rotation.y = dampAngle(player.rotation.y, targetYaw + Math.PI, ...)`.
- Fakta terukur: dengan `visualRoot = PI` tetap terlihat wajah => model Tripo
  native menghadap **+Z**. Kombinasi benar yang perlu dicoba/diverifikasi:
  - `visualRoot.rotation.y = Math.PI` (model +Z -> -Z) lalu controller
    `+ Math.PI` (nose -Z) => total 2*PI... perlu dites ulang kombinasi:
    (a) visualRoot=PI & controller tanpa +PI,
    (b) visualRoot=0 & controller +PI,
    (c) visualRoot=PI & controller +PI.
  Verifikasi: saat idle (kamera di belakang) harus terlihat PUNGGUNG; saat
  tekan W (menjauh) punggung tetap ke kamera.
- Cara cepat: matikan sementara `visualRoot` rotation, lihat orientasi mentah,
  lalu set konstanta yang benar di SATU tempat (hindari +PI dobel).
- Saran rapi: hapus `+ Math.PI` dari controller; taruh orientasi model murni di
  `visualRoot.rotation.y` supaya hanya ada satu sumber arah.

## Rencana perbaikan (berurutan)

### Langkah 1 — Fix arah hadap (0.5 sesi)
1. Set `visualRoot.rotation.y` ke nilai yang membuat model menghadap -Z.
2. Hapus penyesuaian ganda (`+ Math.PI`) di `PlayerController` bila perlu.
3. Uji: idle, jalan maju/mundur/kiri/kanan, sprint, jump.

### Langkah 2 — Verifikasi retarget di beberapa klip (0.5 sesi)
- Uji walk/run/jump: pastikan tidak ada sendi kaku/terbalik (delta rest Tripo
  vs Mixamo bisa beda per-tulang, khususnya Spine1/Spine2 vs Chest).
- Bila ada tulang aneh: tambahkan `localOffsets` koreksi per-bone di
  `retargetClipWorld`, atau map `Chest -> mixamorigSpine2`.

### Langkah 3 — NPC Emma (0.5 sesi)
- Emma & Jason memakai rig Mixamo asli (jalan). Pastikan Emma tetap beda dari
  player (player Tripo sudah beda). Cukup cek model & idle.

### Langkah 4 — Map & collision polish (1 sesi)
- Riser panggung sudah datar. Cek collider crate/speaker/amp tidak bikin nyangkut.
- Tambah: ground texture (atau gradient) agar tidak polos; opsional minimap.
- Rapikan dinding (visual vs collision) — saat ini dua sumber, sudah diselaraskan
  via `world.propBoxes`; pastikan tinggi dinding visual = collision (`wallHeight`).

### Langkah 5 — Bersih-asli aset (1 sesi)
- Putuskan aset mana yang dipakai final. Kandidat tak terpakai:
  `3d male character.glb`, `male_character.glb`, `male_character_rigged.glb`,
  `male_character.fbx`, `Running Jump.fbx`, `Walking Left Turn.fbx`,
  `Walking Turn 180.fbx`. Hapus atau pindah ke `public/models/unused/`.
- Total `public/models` ~168 MB. Putuskan strategi push (lihat bawah).

### Langkah 6 — Git & push (0.5 sesi)
- Repo belum di-init. `git init`, commit awal.
- Aset 168 MB: pilih (a) commit apa adanya, (b) Git LFS, (c) gitignore aset
  besar. Jason.fbx 51 MB & female 47 MB masih <100 MB jadi commit langsung OK.
- Remote: https://github.com/RiffaYP/The-Lost-Riffs

## Catatan teknis penting (jangan lupa)

- Player rig (Tripo) BEDA dari Mixamo: sumbu bone tidak paralel
  (LeftArm Tripo +X, Mixamo +Y). Retarget lokal GAGAL; pakai world-space
  (`retargetClipWorld`). Jangan kembali ke rename-track atau delta lokal saja.
- `retargetClipWorld` sampling 60 fps, mixer skratch di source skinned mesh.
  Hasil track: `<Bone>.quaternion` pada model (mixer di `model`).
- Hips.position TIDAK di-retarget (posisi bone dipertahankan). Bila player
  terlihat mengambang/turun saat animasi, cek Hips.position.
- Self-check: `node scripts/check-rebind.mjs` (harus PASS).
- Build: `npm run build`. Dev: `npm run dev` (port 5173/5174).

## File penting
- `src/player.js` — retarget + controller + kamera + mouse look.
- `src/config.js` — semua tuning (playerScale 0.01, asset path).
- `src/npc.js` — Emma/Jason + stage.
- `src/world.js` — map, prop collider (`propBoxes`).
- `scripts/check-rebind.mjs` — verifikasi binding rig.
