import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    Browsers
} from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'fs';
import { handleMessages } from './handler.js';

// Nomor yang dipakai BOT (awali 62)
const NOMOR_BOT = '6283895962992';

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: state,
        browser: Browsers.macOS('Chrome'),
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000
    });

    let sudahMinta = false;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // Kode pairing diminta sekali, saat koneksi sudah siap
        if (qr && !sudahMinta && !sock.authState.creds.registered) {
            sudahMinta = true;
            try {
                const code = await sock.requestPairingCode(NOMOR_BOT);
                console.log(`\n🔑 KODE PAIRING: ${code.match(/.{1,4}/g).join('-')}`);
                console.log('WhatsApp > Perangkat Tertaut > Tautkan dengan nomor telepon\n');
            } catch (err) {
                console.error('Gagal membuat kode pairing:', err);
            }
        }

        if (connection === 'open') {
            console.log('✅ Bot WhatsApp Jualan berhasil terhubung!');
        }

        if (connection === 'close') {
            const status = lastDisconnect?.error?.output?.statusCode;
            console.log(`⚠️ Koneksi terputus (Status: ${status})`);

            if (status === DisconnectReason.loggedOut) {
                fs.rmSync('auth_info', { recursive: true, force: true });
                console.log('Sesi logout dan sudah dihapus. Restart bot dari panel untuk minta kode baru.');
            } else {
                console.log('🔄 Menghubungkan ulang dalam 5 detik...');
                setTimeout(connectToWhatsApp, 5000);
            }
        }
    });

    sock.ev.on('messages.upsert', async (chatUpdate) => {
        try {
            await handleMessages(sock, chatUpdate);
        } catch (error) {
            console.error('Error pesan:', error);
        }
    });
}

connectToWhatsApp();