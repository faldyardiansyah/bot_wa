import fs from 'fs';
import { downloadMediaMessage } from '@whiskeysockets/baileys';

// ====== WAJIB DIISI: nomor kamu (bukan nomor bot), awali 62 ======
const OWNERS = ['6282316375856', '6283101454137'];

const DB_FILE = './database.json';
const QRIS_FILE = './qris.jpg';
const SPAM_KEYWORDS = [
    'jual wdp', 'topup murah', 'dm murah', 'diamond murah', 'chip higgs', 'open jasa',
    'ready akun', 'sewa bot', 'join grup', 'klik link', 'chat.whatsapp.com', 't.me/', 'wa.me/'
];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const nomor = (jid = '') => jid.split('@')[0].split(':')[0];
const rupiah = (n) => 'Rp ' + Number(n).toLocaleString('id-ID');
const processed = new Set();

function getDb() {
    let db = {};
    // Kalau file rusak, sengaja error supaya data lama tidak tertimpa data kosong
    if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8') || '{}');
    db.products ||= [];
    db.customCommands ||= {};
    db.settings ||= {};
    db.orders ||= [];
    return db;
}

function saveDb(db) {
    fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 2));
    fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

// "10k", "80rb", "15.000", "2,5k" -> angka
function parseHarga(teks) {
    const m = teks.trim().match(/^(?:rp\.?\s*)?(\d+(?:[.,]\d+)*)\s*(k|rb|ribu)?$/i);
    if (!m) return 0;
    let n = m[2] ? parseFloat(m[1].replace(',', '.')) * 1000 : Number(m[1].replace(/[.,]/g, ''));
    if (n < 1000) n *= 1000;
    return Math.round(n);
}

const cariProduk = (db, nama) => {
    const q = nama.toLowerCase().trim();
    return db.products.find((p) => p.name.toLowerCase() === q || p.id.toLowerCase() === q);
};

const tanyaBukti = new Map(); // foto yang belum dipastikan bukti TF
const daftarTerakhir = new Map(); // nomor di list -> id produk
const menunggu = new Map(); // pembeli yang lagi ditanya ID tujuan
const HARGA = String.raw`(?:rp\.?\s*)?\d+(?:[.,]\d+)*\s*(?:k|rb|ribu)?`;
const tersedia = (p) => p.stok === undefined || p.stok > 0;
const bersihkan = (t) => t
    .replace(/^(?:(?:tolong|bos|min|kak|coba|bisa|eh|bot)\s+)+/i, '')
    .replace(/(?:\s+(?:dong|ya|yaa|deh|nih|bos|min|kak|aja))+[\s.!?]*$/i, '')
    .trim();

// Batalkan order dan kembalikan stoknya
function batalkan(db, order, status = 'BATAL') {
    const p = db.products.find((x) => x.id === order.productId);
    if (p && p.stok !== undefined) p.stok += 1;
    order.status = status;
}

// Tandai selesai. Produk yang stoknya sudah habis dihapus dari katalog
function selesaikan(db, order) {
    Object.assign(order, { status: 'BERHASIL', tungguNilai: true, selesai: Date.now() });
    const masihJalan = db.orders.some((o) => o.productId === order.productId &&
        ['MENUNGGU BAYAR', 'CEK PEMBAYARAN', 'DIPROSES'].includes(o.status));
    if (!masihJalan) db.products = db.products.filter((p) => !(p.id === order.productId && p.stok === 0));
}

const kirimKe = (sock, daftar, isi) => Promise.all(daftar.map((n) =>
    sock.sendMessage(`${n}@s.whatsapp.net`, isi).catch(console.error)));

// Admin grup, selain bot dan owner
function adminGrup(sock, meta) {
    const bot = [sock.user.id, sock.user.lid].filter(Boolean).map(nomor);
    return meta.participants
        .filter((p) => p.admin)
        .map((p) => ({ jid: p.phoneNumber || p.id, ids: [p.id, p.lid, p.phoneNumber].filter(Boolean).map(nomor) }))
        .filter((a) => !a.ids.some((i) => bot.includes(i) || OWNERS.includes(i)));
}

const NAMA_TOKO = 'VANSAKA STORE';
const hias = (isi) => `🔥 *${NAMA_TOKO}* 🎮\n\n${isi}`;

// Semua teks & caption yang dikirim bot otomatis diberi merek toko
const bermerek = (sock) => ({
    get user() { return sock.user; },
    groupMetadata: (jid) => sock.groupMetadata(jid),
    groupParticipantsUpdate: (...a) => sock.groupParticipantsUpdate(...a),
    sendMessage: (jid, isi, opsi) => {
        const pesan = { ...isi };
        if (pesan.text) pesan.text = hias(pesan.text);
        if (pesan.caption) pesan.caption = hias(pesan.caption);
        return sock.sendMessage(jid, pesan, opsi);
    }
});

export async function handleMessages(sock, chatUpdate) {
    if (chatUpdate.type && chatUpdate.type !== 'notify') return;
    for (const msg of chatUpdate.messages || []) {
        if (!msg.message || msg.key.fromMe) continue;
        const chat = msg.key.remoteJid;
        if (chat === 'status@broadcast' || processed.has(msg.key.id)) continue;
        processed.add(msg.key.id);
        setTimeout(() => processed.delete(msg.key.id), 30000);
        try {
            await proses(bermerek(sock), msg, chat);
        } catch (e) {
            console.error('Error handler:', e);
        }
    }
}

async function proses(sock, msg, chat) {
    const content = msg.message.ephemeralMessage?.message || msg.message;
    const text = (content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || '').trim();
    const lower = text.toLowerCase();
    const kata = lower.replace(/[!?.,]/g, '').trim();
    const ctx = content.extendedTextMessage?.contextInfo;
    const isGroup = chat.endsWith('@g.us');
    const sender = isGroup ? (msg.key.participant || msg.participant) : chat;
    const k = msg.key;
    const ids = [sender, k.participantPn, k.senderPn, k.participantAlt, k.remoteJidAlt].filter(Boolean).map(nomor);
    const isOwner = ids.some((id) => OWNERS.includes(id));

    const reply = async (isi, extra = {}) => {
        await delay(1500);
        return sock.sendMessage(chat, { text: isi, ...extra }, { quoted: msg });
    };

    // ---------- Cek admin & anti-spam ----------
    let meta, isSenderAdmin = false, isBotAdmin = false;
    const cariMember = (list) => meta.participants.find((p) =>
        [p.id, p.jid, p.lid, p.phoneNumber].filter(Boolean).some((x) => list.includes(nomor(x))));

    if (isGroup) {
        meta = await sock.groupMetadata(chat);
        isSenderAdmin = Boolean(cariMember(ids)?.admin);
        isBotAdmin = Boolean(cariMember([sock.user.id, sock.user.lid].filter(Boolean).map(nomor))?.admin);

        if (!isOwner && !isSenderAdmin && isBotAdmin && SPAM_KEYWORDS.some((w) => lower.includes(w))) {
            await sock.sendMessage(chat, { delete: { remoteJid: chat, fromMe: false, id: k.id, participant: sender } });
            await sock.groupParticipantsUpdate(chat, [sender], 'remove');
            return sock.sendMessage(chat, { text: `⚠️ Spam dari @${nomor(sender)} dihapus dan dikeluarkan.`, mentions: [sender] });
        }
    }

    const isAdmin = isOwner || isSenderAdmin;
    const db = getDb();
    const kunci = `${chat}|${sender}`;
    const milik = (o) => o.buyer === sender || (o.ids || []).some((i) => ids.includes(i));
    let m;

    // Order yang belum dibayar lebih dari 60 menit hangus
    const basi = db.orders.filter((o) => o.status === 'MENUNGGU BAYAR' && Date.now() - Date.parse(o.waktu) > 3600000);
    if (basi.length) {
        basi.forEach((o) => batalkan(db, o, 'HANGUS'));
        saveDb(db);
    }

    if (kata === 'cekid') return reply(ids.join(', '));

    const kirimQris = async (caption) => {
        const image = db.settings.useLocalQris && fs.existsSync(QRIS_FILE)
            ? fs.readFileSync(QRIS_FILE)
            : db.settings.qrisUrl ? { url: db.settings.qrisUrl } : null;
        if (!image) return reply(`${caption}\n\n(QRIS belum dipasang, tunggu admin ya kak)`);
        await delay(1500);
        return sock.sendMessage(chat, { image, caption }, { quoted: msg });
    };

    // ---------- Bukti transfer ----------
    // Foto hanya diteruskan kalau ber-caption bukti/tf, atau pembeli menjawab "ya"
    let bukti = null;
    const jawab = bersihkan(kata);
    if (content.imageMessage && !lower.includes('qris')) {
        if (!db.orders.some((o) => milik(o) && o.status === 'MENUNGGU BAYAR')) return;
        if (/\b(bukti|tf|transfer)\b/.test(lower)) bukti = { key: k, message: content };
        else {
            tanyaBukti.set(kunci, { key: k, message: content });
            return reply('🤔 Ini bukti transfernya ya kak? Balas *ya* atau *bukan* 😊');
        }
    } else if (tanyaBukti.has(kunci) && /^(ya|iya|iyaa|y|bukan|tidak|nggak|gak)$/.test(jawab)) {
        if (/^(ya|iya|iyaa|y)$/.test(jawab)) bukti = tanyaBukti.get(kunci);
        const benar = Boolean(bukti);
        tanyaBukti.delete(kunci);
        if (!benar) return reply('👌 Oke kak! Kalau udah transfer, kirim buktinya ya 📸');
    }
    if (bukti) {
        const order = [...db.orders].reverse().find((o) => milik(o) && o.status === 'MENUNGGU BAYAR');
        if (!order) return;
        // Admin grup tempat order dibuat ikut dikirimi bukti
        let admins = [];
        if (order.chat.endsWith('@g.us')) {
            admins = adminGrup(sock, await sock.groupMetadata(order.chat));
        }
        const foto = await downloadMediaMessage(bukti, 'buffer', {});
        const baru = getDb();
        const o = baru.orders.find((x) => x.no === order.no);
        if (!o || o.status !== 'MENUNGGU BAYAR') return;
        o.status = 'CEK PEMBAYARAN';
        o.approvers = admins.flatMap((a) => a.ids);
        saveDb(baru);
        const tujuanKirim = new Set(OWNERS.map((n) => `${n}@s.whatsapp.net`));
        admins.forEach((a) => tujuanKirim.add(a.jid));
        for (const jid of tujuanKirim) {
            await sock.sendMessage(jid, {
                image: foto,
                caption: `🔔 *BUKTI TRANSFER MASUK*\n\nInvoice: ${o.no}\nProduk: ${o.item}\nTotal: ${rupiah(o.price)}\nTujuan: ${o.tujuan}\nPembeli: ${ids.join(' / ')}\n\nCek mutasi dulu, lalu balas:\n*terima ${o.no}* atau *tolak ${o.no}*\nKalau pesanan sudah dikirim: *done ${o.no}*`
            }).catch(console.error);
        }
        return reply(`📨 Sip, bukti buat *${o.no}* udah sampai ke admin!\n⏳ Tunggu dicek bentar ya kak 😊`);
    }

    if (!text) return;
    const cmd = bersihkan(text);
    const c = cmd.toLowerCase();

    // ---------- Keputusan order (owner / admin) ----------
    // ---------- Pembeli konfirmasi pesanan sudah masuk (tanpa nomor invoice) ----------
    if (/^(done|sudah masuk|udah masuk|dah masuk|sudah diterima|udah diterima)$/.test(c.replace(/[!.,]/g, ''))) {
        const order = db.orders.find((o) => milik(o) && o.status === 'DIPROSES');
        if (order) {
            selesaikan(db, order);
            saveDb(db);
            await kirimKe(sock, OWNERS, { text: `✅ *TRANSAKSI BERHASIL* (dikonfirmasi pembeli)\n${order.no}\n${order.item} - ${rupiah(order.price)}\nTujuan: ${order.tujuan}` });
            return reply(`🎉 Yeay, *${order.item}* udah diterima!\n🙏 Makasih udah jajan di VANSAKA STORE 💙\n\n⭐ Kasih nilai dong, balas *1* sampai *5*`);
        }
    }

    // Bisa juga reply notifikasi bukti lalu ketik "done"
    const kutipan = ctx?.quotedMessage?.imageMessage?.caption || ctx?.quotedMessage?.conversation || ctx?.quotedMessage?.extendedTextMessage?.text || '';
    const noKutip = kutipan.match(/\bINV[A-Z0-9]{5,}\b/)?.[0];
    let perintah = noKutip && /^(terima|proses|selesai|done|tolak)$/.test(c) ? `${c} ${noKutip.toLowerCase()}` : c;

    // Cukup ketik "terima" / "tolak" / "done" kalau cuma ada satu order yang cocok
    if (/^(terima|proses|selesai|done|tolak)$/.test(perintah)) {
        const boleh = db.orders.filter((o) => isOwner || (o.approvers || []).some((i) => ids.includes(i)));
        let cocok = boleh.filter((o) => o.status === (/^(done|selesai)$/.test(perintah) ? 'DIPROSES' : 'CEK PEMBAYARAN'));
        if (!cocok.length && /^(done|selesai)$/.test(perintah)) cocok = boleh.filter((o) => o.status === 'CEK PEMBAYARAN');
        if (cocok.length === 1) perintah = `${perintah} ${cocok[0].no.toLowerCase()}`;
        else if (cocok.length > 1) {
            return reply(`Ada ${cocok.length} pesanan nih bos, yang mana?\n\n${cocok.map((o) => `• *${perintah} ${o.no}* (${o.item}, ${o.tujuan})`).join('\n')}`);
        } else if (isOwner) return reply('Belum ada pesanan yang perlu diproses bos 👌');
    }
    if ((m = perintah.match(/^(terima|proses|selesai|done|tolak|batal)\s+(inv\w+)$/))) {
        const order = db.orders.find((o) => o.no.toLowerCase() === m[2]);
        if (!order) return reply('Nomor invoice nggak ketemu.');
        if (isOwner || (order.approvers || []).some((i) => ids.includes(i))) {
            if (['BERHASIL', 'BATAL', 'HANGUS', 'DITOLAK'].includes(order.status)) return reply(`Order ini udah *${order.status}*.`);
            if (m[1] === 'tolak' || m[1] === 'batal') batalkan(db, order, 'DITOLAK');
            else if (m[1] === 'selesai' || m[1] === 'done') selesaikan(db, order);
            else order.status = 'DIPROSES';
            saveDb(db);
            const pesan = {
                DIPROSES: `✅ Yeay, pembayaran masuk kak! 💸\n⚡ *${order.item}* lagi diproses, tunggu bentar ya 😊\n\nKalau udah masuk, balas *done* aja ya kak 👌`,
                BERHASIL: `🎉 *Pesanan sukses!* 🎉\n💎 *${order.item}* udah terkirim, cek akunnya ya kak\n\n🙏 Makasih udah jajan di VANSAKA STORE 💙\n\n⭐ Kasih nilai dong! Balas *1* sampai *5*, boleh sekalian komentar.\nContoh: 5 cepet banget`,
                DITOLAK: `Mohon maaf kak, order *${order.no}* belum bisa kami proses. Silakan hubungi admin ya 🙏`
            }[order.status];
            await sock.sendMessage(order.chat, { text: pesan });
            if (order.status === 'BERHASIL') {
                await kirimKe(sock, OWNERS, { text: `✅ *TRANSAKSI BERHASIL*\n${order.no}\n${order.item} - ${rupiah(order.price)}\nTujuan: ${order.tujuan}` });
            }
            return reply(order.status === 'DIPROSES' ? `Oke, diproses. Kalau udah terkirim ketik *done ${order.no}*` : 'Siap, status diupdate.');
        }
    }

    // ================= PERINTAH ADMIN (bahasa santai) =================
    if (isAdmin) {
        // Respon otomatis: "balas ff = isi balasan"
        if ((m = text.match(/^(?:tambah|balas|set)\s+([\w-]+)\s*[:=]\s*([\s\S]+)/i)) ||
            (m = text.match(/^(?:tolong\s+)?(?:kalo ada yang|kalo|jika)\s+(?:ngetik|chat|tanya|bilang)\s+(.+?)\s+(?:balesnya|balasnya|jawabnya|jawab aja|balas aja)\s+([\s\S]+)/i))) {
            db.customCommands[m[1].toLowerCase().replace(/^!|["']/g, '')] = m[2].trim();
            saveDb(db);
            return reply('Siap bos, udah aku inget.');
        }

        // Tambah: "tambahin wdp 3x harganya 70k stok 5 dong"
        if ((m = c.match(/^(?:tambah(?:in|kan)?|masukin)\s+(?:produk\s+)?(.+)$/))) {
            let isi = m[1], stok;
            const s1 = isi.match(/\b(?:stok|stock)\s*(\d+)\b|\b(\d+)\s*(?:stok|stock)\b/);
            if (s1) {
                stok = Number(s1[1] || s1[2]);
                isi = isi.replace(s1[0], ' ').replace(/\s+/g, ' ').trim();
            }
            const h = isi.match(new RegExp(`^(.+?)\\s+(?:(?:dengan\\s+)?harga(?:nya)?\\s+(${HARGA})|(\\d+\\s*(?:k|rb|ribu)|\\d{4,}|\\d{1,3}(?:\\.\\d{3})+))$`));
            if (!h) return reply('Harganya berapa bos? Contoh: *tambahin wdp 3x harga 70k stok 5*');
            const name = h[1].trim(), price = parseHarga(h[2] || h[3]);
            if (cariProduk(db, name)) return reply(`*${name}* udah ada bos. Ketik aja *${name} jadi 25k* buat ganti harga.`);
            db.products.push({ id: 'p_' + Date.now().toString(36), name, price, stok });
            saveDb(db);
            return reply(`✅ Sip, *${name}* masuk katalog\nHarga: ${rupiah(price)}\nStok: ${stok ?? 'tanpa batas'}`);
        }

        // Stok: "stok wdp1 jadi 5"
        if ((m = c.match(/^(?:(?:ganti|ubah|update|isi)\s+)?(?:stok|stock)\s+(.+?)\s+(?:(?:jadi|ke)\s+)?(\d+)$/))) {
            const p = cariProduk(db, m[1]);
            if (!p) return reply(`Produk "${m[1]}" nggak ketemu bos.`);
            p.stok = Number(m[2]);
            saveDb(db);
            return reply(`✅ Stok *${p.name}* sekarang ${p.stok}.`);
        }

        // Harga: "wdp1 jadi 25k" / "ubah harga wdp1 ke 25k"
        if ((m = c.match(new RegExp(`^(?:(?:ganti|ubah|update)\\s+)?(?:harga\\s+)?(.+?)\\s+(?:jadi|ke|sekarang)\\s+(${HARGA})$`)))) {
            const p = cariProduk(db, m[1]);
            if (p) {
                p.price = parseHarga(m[2]);
                saveDb(db);
                return reply(`✅ Oke, *${p.name}* sekarang ${rupiah(p.price)}.`);
            }
            if (/^(ganti|ubah|update|harga)/.test(c)) return reply(`Produk "${m[1]}" nggak ketemu bos. Cek nama di *list*.`);
        }

        // Hapus: "hapus wdp 3x dong"
        if ((m = c.match(/^(?:hapus(?:in)?|buang|ilangin)\s+(?:(?:produk|kata|respon|perintah)\s+)?(.+)$/))) {
            const p = cariProduk(db, m[1]);
            if (p) {
                db.products = db.products.filter((x) => x !== p);
                saveDb(db);
                return reply(`🗑️ *${p.name}* udah aku hapus.`);
            }
            if (Object.hasOwn(db.customCommands, m[1])) {
                delete db.customCommands[m[1]];
                saveDb(db);
                return reply(`🗑️ Respon *${m[1]}* udah dihapus.`);
            }
            return reply(`"${m[1]}" nggak ketemu bos.`);
        }

        if (/(qris baru|ganti qris|ini qris|update qris)/.test(lower)) {
            const quoted = ctx?.quotedMessage;
            if (!content.imageMessage && !quoted?.imageMessage) return reply('Kirim/reply foto QRIS-nya bos.');
            const target = content.imageMessage ? { key: k, message: content } : { key: k, message: quoted };
            fs.writeFileSync(QRIS_FILE, await downloadMediaMessage(target, 'buffer', {}));
            db.settings.useLocalQris = true;
            saveDb(db);
            return reply('QRIS baru udah disimpan bos.');
        }

        if (/(daftar|list|cek) perintah|perintah apa aja/.test(lower)) {
            return reply('*Respon tersimpan:*\n' + (Object.keys(db.customCommands).join('\n') || '-'));
        }

        if (/^(daftar|list|cek) (order|pesanan)$/.test(kata)) {
            const aktif = db.orders.filter((o) => !['SELESAI', 'BATAL'].includes(o.status));
            return reply(aktif.map((o) => `*${o.no}* | ${o.item} | ${o.tujuan} | ${o.status}`).join('\n') || 'Nggak ada order aktif.');
        }

        if (isGroup && /^(kick|tendang|keluarin|usir)\b/.test(kata)) {
            if (!isBotAdmin) return reply('Jadikan aku admin grup dulu bos.');
            const target = ctx?.mentionedJid?.[0] || ctx?.participant;
            if (!target) return reply('Reply atau tag orangnya bos.');
            const member = cariMember([nomor(target)]);
            if (member?.admin || OWNERS.includes(nomor(member?.phoneNumber || target))) return reply('Itu admin/owner, nggak aku kick.');
            if (ctx.stanzaId) {
                await sock.sendMessage(chat, { delete: { remoteJid: chat, fromMe: false, id: ctx.stanzaId, participant: ctx.participant } });
            }
            await sock.groupParticipantsUpdate(chat, [target], 'remove');
            return reply('Beres bos, udah dikeluarin.');
        }

        if (isGroup && /^(tagall|tag all|panggil semua)/.test(lower)) {
            const semua = meta.participants.map((p) => p.id);
            const pesan = text.replace(/^(tagall|tag all|panggil semua)/i, '').trim() || 'Ada pengumuman nih.';
            return reply(`📢 ${pesan}\n\n${semua.map((p) => '@' + nomor(p)).join(' ')}`, { mentions: semua });
        }
    }

    // ================= LAYANAN PEMBELI =================
    const daftar = () => (daftarTerakhir.set(kunci, db.products.filter(tersedia).map((p) => p.id)), db.products.filter(tersedia)).map((p, i) =>
        `${i + 1}. *${p.name}* - ${rupiah(p.price)}${p.stok !== undefined ? ` (stok ${p.stok})` : ''}`).join('\n') || 'Produk lagi kosong.';

    // ---------- Penilaian ----------
    const belumDinilai = [...db.orders].reverse().find((o) =>
        milik(o) && o.status === 'BERHASIL' && !o.rating && Date.now() - o.selesai < 86400000);
    if (belumDinilai) {
        const nilai = cmd.match(/^(?:nilai|rating|bintang)\s*([1-5])(?:\s+([\s\S]+))?$/i) ||
            (belumDinilai.tungguNilai && cmd.match(/^([1-5])(?:\s*(?:bintang|⭐))?(?:\s+(\D[\s\S]*))?$/i));
        if (nilai) {
            belumDinilai.rating = Number(nilai[1]);
            belumDinilai.ulasan = nilai[2]?.trim() || '';
            saveDb(db);
            await kirimKe(sock, OWNERS, { text: `Penilaian baru ${'⭐'.repeat(belumDinilai.rating)} (${belumDinilai.rating}/5)\n${belumDinilai.no} - ${belumDinilai.item}\nKomentar: ${belumDinilai.ulasan || '-'}` });
            return reply(belumDinilai.rating >= 4 ? '🥰 Makasih bintangnya kak! Ditunggu order berikutnya ya 🚀' : 'Makasih masukannya kak, maaf kalau ada yang kurang. Bakal kami perbaiki 🙏');
        }
    }
    const lewatiNilai = () => {
        if (!belumDinilai?.tungguNilai) return;
        belumDinilai.tungguNilai = false;
        saveDb(db);
    };

    const buatOrder = async (p, tujuan) => {
        menunggu.delete(kunci);
        // Satu pembeli cuma boleh punya satu order belum dibayar
        db.orders.filter((o) => milik(o) && o.status === 'MENUNGGU BAYAR').forEach((o) => batalkan(db, o));
        if (!tersedia(p)) {
            saveDb(db);
            return reply(`Yah, *${p.name}* udah habis kak 🙏`);
        }
        if (p.stok !== undefined) p.stok -= 1;
        const order = {
            no: 'INV' + Date.now().toString(36).toUpperCase(), chat, buyer: sender, ids,
            productId: p.id, item: p.name, price: p.price, tujuan,
            status: 'MENUNGGU BAYAR', waktu: new Date().toISOString()
        };
        const admins = isGroup ? adminGrup(sock, meta) : [];
        order.approvers = admins.flatMap((a) => a.ids);
        db.orders.push(order);
        saveDb(db);
        const notif = { text: `🛒 *PESANAN BARU*\nInvoice: ${order.no}\nProduk: ${p.name}\nTotal: ${rupiah(p.price)}\nID (server) & nickname: ${tujuan}\nDari: ${isGroup ? 'grup ' + meta.subject : 'chat pribadi'}\nStatus: menunggu pembayaran` };
        await kirimKe(sock, OWNERS, notif);
        for (const a of admins) await sock.sendMessage(a.jid, notif).catch(console.error);
        return kirimQris(`🧾 *INVOICE ${order.no}*\n\nProduk: ${p.name}\nTujuan: ${tujuan}\nTotal: *${rupiah(p.price)}*\n\n📲 Scan QRIS, bayar pas sesuai total ya\n📸 Terus kirim *bukti TF* di sini\n⏳ Maksimal 60 menit kak`);
    };

    // Ketik "2" atau "beli 2" sesuai nomor di list
    const pilihNomor = c.match(/^(?:(?:mau\s+)?(?:beli|order|pesan)\s+)?(?:no(?:mor)?\s*)?(\d{1,2})$/);
    if (pilihNomor && daftarTerakhir.has(kunci)) {
        const p = db.products.find((x) => x.id === daftarTerakhir.get(kunci)[pilihNomor[1] - 1]);
        if (!p) return reply('Nomor itu nggak ada kak, ketik *list* lagi ya.');
        if (!tersedia(p)) return reply(`Yah, *${p.name}* udah habis kak 🙏`);
        menunggu.set(kunci, { id: p.id, waktu: Date.now() });
        return reply(`😍 Mantap, pilihan kakak:\n💎 *${p.name}*\n💰 *${rupiah(p.price)}*\n\n📝 Kirim *ID (server) & nickname* ya kak\nContoh: 12345678 (2109) Budi`);
    }

    if (kata === 'batal') {
        menunggu.delete(kunci);
        const o = db.orders.find((x) => milik(x) && x.status === 'MENUNGGU BAYAR');
        if (!o) return;
        batalkan(db, o);
        saveDb(db);
        return reply(`👌 Oke kak, order *${o.no}* dibatalin. Kapan-kapan mampir lagi ya 😊`);
    }

    // "beli wdp1" atau "mau beli wdp1 | 12345 (2109) | Budi"
    if ((m = cmd.match(/^(?:(?:aku|saya)\s+)?(?:mau\s+)?(?:beli|order|pesan)\s+([\s\S]+)$/i))) {
        const [nama, ...data] = m[1].split('|').map((x) => x.trim());
        const p = cariProduk(db, nama);
        if (!p) return reply(`Mau yang mana kak?\n\n${daftar()}\n\nBalas *nomornya* aja ya.`);
        if (!tersedia(p)) return reply(`Yah, *${p.name}* udah habis kak 🙏`);
        if (data.length) return buatOrder(p, data.join(' / '));
        menunggu.set(kunci, { id: p.id, waktu: Date.now() });
        return reply(`😍 Mantap, pilihan kakak:\n💎 *${p.name}*\n💰 *${rupiah(p.price)}*\n\n📝 Kirim *ID (server) & nickname* ya kak\nContoh: 12345678 (2109) Budi`);
    }

    const pilih = menunggu.get(kunci);
    if (pilih && Date.now() - pilih.waktu < 600000 && /\d{5,}/.test(text)) {
        const p = db.products.find((x) => x.id === pilih.id);
        if (p) return buatOrder(p, text);
    }

    if (kata === 'status') {
        const punya = db.orders.filter(milik).slice(-5);
        return reply(punya.map((o) => `${o.no} | ${o.item} | *${o.status}*`).join('\n') || '📭 Belum ada pesanan nih kak. Ketik *list* yuk! 🛒');
    }

    if (Object.hasOwn(db.customCommands, kata)) return reply(db.customCommands[kata]);

    const produk = cariProduk(db, kata);
    if (produk) {
        return reply(tersedia(produk)
            ? `📦 *${produk.name}*\nHarga: *${rupiah(produk.price)}*\n\nMau? Ketik *beli ${produk.name}*`
            : `Yah, *${produk.name}* lagi habis kak 🙏`);
    }

    if (/qris|barcode|mau bayar/.test(lower)) return kirimQris('Ini QRIS-nya kak. Kalau udah transfer, kirim foto buktinya ya 🙏');

    if (/pricelist|daftar harga|list harga|jual apa/.test(lower) || ['list', 'harga', 'produk'].includes(kata)) {
        lewatiNilai();
        return reply(`🛒 *Ready stock nih kak!* ✨\n\n${daftar()}\n\n👉 Mau yang mana? Balas *nomornya* aja ya 😉`);
    }

    if (/\bwdp\b/.test(lower)) {
        const wdp = db.products.filter((p) => /wdp/i.test(p.name + p.id) && tersedia(p));
        return reply(wdp.map((p) => `💎 *${p.name}* - ${rupiah(p.price)}`).join('\n') || 'WDP lagi kosong kak.');
    }

    if (/\border\b|mau pesan|cara beli/.test(lower)) return reply('Gampang kak, ketik *beli nama produk*. Lihat produknya di *list*.');

    if (['menu', 'halo', 'hallo', 'hai', 'hi', 'p', 'min', 'kak', 'pagi', 'siang', 'sore', 'malam', 'assalamualaikum'].includes(kata)) {
        return reply('👋 Haii kak, *selamat datang di VANSAKA STORE!* 🥳\n\nMau top up apa nih hari ini? 💎\n\n🛒 *list* — lihat produk & harga\n📦 *status* — cek pesananmu\n💳 *qris* — buat bayar\n❌ *batal* — batalin pesanan\n\nYuk ketik *list*, gas order! 🚀');
    }
}