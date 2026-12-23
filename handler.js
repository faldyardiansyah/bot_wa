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

export async function handleMessages(sock, chatUpdate) {
    const msg = chatUpdate.messages?.[0];
    if (!msg?.message || msg.key.fromMe) return;
    const chat = msg.key.remoteJid;
    if (chat === 'status@broadcast') return;
    if (processed.has(msg.key.id)) return;
    processed.add(msg.key.id);
    setTimeout(() => processed.delete(msg.key.id), 30000);

    try {
        await proses(sock, msg, chat);
    } catch (e) {
        console.error('Error handler:', e);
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
    let m;

    if (kata === 'cekid') return reply(ids.join(', '));

    // ---------- Bukti transfer ----------
    if (content.imageMessage && !lower.includes('qris')) {
        const order = [...db.orders].reverse().find((o) => o.buyer === sender && o.chat === chat && o.status === 'MENUNGGU BAYAR');
        if (!order) return;
        order.status = 'CEK PEMBAYARAN';
        saveDb(db);
        for (const o of OWNERS) {
            await sock.sendMessage(`${o}@s.whatsapp.net`, { forward: msg }).catch(console.error);
            await sock.sendMessage(`${o}@s.whatsapp.net`, {
                text: `🔔 Bukti bayar *${order.no}*\n${order.item} - ${rupiah(order.price)}\nTujuan: ${order.tujuan}\n\nCek mutasi dulu, lalu ketik: *proses ${order.no}*`
            }).catch(console.error);
        }
        return reply(`Bukti untuk *${order.no}* udah masuk ya kak, admin cek dulu 🙏`);
    }

    if (!text) return;

    // ================= PERINTAH ADMIN =================
    if (isAdmin) {
        if ((m = text.match(/(?:tambah|tambahin|masukin)\s+produk\s+(.+?)\s+harga(?:nya)?\s+(.+?)(?:\s+(?:dong|ya|kak|min|bos))?$/i))) {
            const name = m[1].trim(), price = parseHarga(m[2]);
            if (!price) return reply('Harganya belum kebaca bos. Contoh: tambah produk ff 70 diamond harga 10k');
            if (cariProduk(db, name)) return reply('Produk itu udah ada bos, pakai *ganti harga* aja.');
            db.products.push({ id: 'p_' + Date.now().toString(36), name, price, desc: 'Proses cepat & terpercaya' });
            saveDb(db);
            return reply(`✅ *${name}* ditambah, harga ${rupiah(price)}`);
        }

        if ((m = lower.match(/hapus(?:in)?\s+produk\s+(.+?)(?:\s+(?:dong|ya|kak|min|bos))?$/))) {
            const p = cariProduk(db, m[1]);
            if (!p) return reply(`Produk "${m[1]}" nggak ketemu bos.`);
            db.products = db.products.filter((x) => x !== p);
            saveDb(db);
            return reply(`✅ *${p.name}* udah dihapus.`);
        }

        if ((m = lower.match(/(?:ganti|ubah)\s+harga\s+(.+?)\s+(?:jadi|ke)\s+((?:rp\.?\s*)?\d[\d.,]*\s*(?:k|rb|ribu)?)/))) {
            const p = cariProduk(db, m[1]), price = parseHarga(m[2]);
            if (!p || !price) return reply('Nama produk harus persis seperti di *list*. Contoh: ganti harga wdp1 jadi 25k');
            p.price = price;
            saveDb(db);
            return reply(`Siap, harga *${p.name}* jadi ${rupiah(price)}`);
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

        if ((m = text.match(/^(?:tambah|balas|set)\s+([\w-]+)\s*[:=]\s*([\s\S]+)/i)) ||
            (m = text.match(/^(?:tolong\s+)?(?:kalo ada yang|kalo|jika)\s+(?:ngetik|chat|tanya|bilang)\s+(.+?)\s+(?:balesnya|balasnya|jawabnya|jawab aja|balas aja)\s+([\s\S]+)/i))) {
            db.customCommands[m[1].toLowerCase().replace(/^!|["']/g, '')] = m[2].trim();
            saveDb(db);
            return reply('Siap bos, respon udah disimpan.');
        }

        if ((m = lower.match(/^(?:tolong\s+)?hapus\s+(?:(?:kata|respon|perintah)\s+)?(.+?)(?:\s+(?:dong|ya))?$/))) {
            if (!Object.hasOwn(db.customCommands, m[1])) return reply('Respon itu nggak ada bos.');
            delete db.customCommands[m[1]];
            saveDb(db);
            return reply(`Respon *${m[1]}* dihapus.`);
        }

        if (/(daftar|list|cek) perintah|perintah apa aja/.test(lower)) {
            return reply('*Respon tersimpan:*\n' + (Object.keys(db.customCommands).join('\n') || '-'));
        }

        if (/^(daftar|list|cek) (order|pesanan)$/.test(kata)) {
            const aktif = db.orders.filter((o) => !['SELESAI', 'BATAL'].includes(o.status));
            return reply(aktif.map((o) => `*${o.no}* | ${o.item} | ${o.tujuan} | ${o.status}`).join('\n') || 'Nggak ada order aktif.');
        }

        if ((m = kata.match(/^(proses|selesai|batal)\s+(inv\w+)$/))) {
            const order = db.orders.find((o) => o.no.toLowerCase() === m[2]);
            if (!order) return reply('Nomor invoice nggak ketemu.');
            order.status = { proses: 'DIPROSES', selesai: 'SELESAI', batal: 'BATAL' }[m[1]];
            saveDb(db);
            await sock.sendMessage(order.chat, { text: `📦 Order *${order.no}* (${order.item}): *${order.status}*` });
            return reply('Status diupdate.');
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
    // beli <produk> | <ID (server)> | <nickname>
    if (/^beli\s/.test(lower)) {
        const [nama, id, nick] = text.slice(5).split('|').map((x) => x.trim());
        const p = nama && cariProduk(db, nama);
        if (!p || !id || !nick) return reply('Formatnya:\n*beli nama produk | ID (server) | nickname*\n\nNama produk sesuai *list* ya kak.');
        const order = {
            no: 'INV' + Date.now().toString(36).toUpperCase(), chat, buyer: sender,
            item: p.name, price: p.price, tujuan: `${id} / ${nick}`,
            status: 'MENUNGGU BAYAR', waktu: new Date().toISOString()
        };
        db.orders.push(order);
        saveDb(db);
        return reply(`🧾 *${order.no}*\nItem: ${p.name}\nTujuan: ${order.tujuan}\nTotal: *${rupiah(p.price)}*\n\nKetik *qris* untuk bayar, lalu kirim foto buktinya di chat ini.`);
    }

    if (kata === 'status') {
        const punya = db.orders.filter((o) => o.buyer === sender).slice(-5);
        return reply(punya.map((o) => `${o.no} | ${o.item} | *${o.status}*`).join('\n') || 'Belum ada order kak.');
    }

    if (Object.hasOwn(db.customCommands, kata)) return reply(db.customCommands[kata]);

    const produk = cariProduk(db, kata);
    if (produk) return reply(`📦 *${produk.name}*\nHarga: *${rupiah(produk.price)}*\n\nPesan: *beli ${produk.name} | ID (server) | nickname*`);

    if (/qris|barcode|mau bayar/.test(lower)) {
        const caption = 'Scan QRIS ini ya kak, lalu kirim foto bukti transfernya 🙏';
        const image = db.settings.useLocalQris && fs.existsSync(QRIS_FILE)
            ? fs.readFileSync(QRIS_FILE)
            : db.settings.qrisUrl ? { url: db.settings.qrisUrl } : null;
        if (!image) return reply('QRIS belum tersedia kak, tunggu admin ya.');
        await delay(1500);
        return sock.sendMessage(chat, { image, caption }, { quoted: msg });
    }

    const daftar = () => db.products.map((p, i) => `${i + 1}. *${p.name}* - ${rupiah(p.price)}`).join('\n') || 'Belum ada produk.';

    if (/pricelist|daftar harga|list harga|jual apa/.test(lower) || ['list', 'harga', 'produk'].includes(kata)) {
        return reply(`*Daftar Harga*\n\n${daftar()}\n\nPesan: *beli nama produk | ID (server) | nickname*`);
    }

    if (/\bwdp\b/.test(lower)) {
        const wdp = db.products.filter((p) => /wdp/i.test(p.name + p.id));
        return reply(wdp.map((p) => `💎 *${p.name}* - ${rupiah(p.price)}`).join('\n') || 'WDP lagi kosong kak.');
    }

    if (/\border\b|mau pesan|cara beli/.test(lower)) {
        return reply('Cara order:\n*beli nama produk | ID (server) | nickname*\n\nLihat produk: ketik *list*');
    }

    if (['menu', 'halo', 'p', 'hai', 'min', 'kak'].includes(kata)) {
        return reply('Halo kak! 😊\n• *list*: daftar harga\n• *beli*: buat pesanan\n• *qris*: bayar\n• *status*: cek pesanan');
    }
}