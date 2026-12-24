import { page } from './page.js';

// Ubah paket dan harga di sini
const PACKS = [
  { price: 16000, coins: 3500000 },
  { price: 80000, coins: 17500000 },
  { price: 160000, coins: 35000000 },
];
const json = (d, status = 200) => Response.json(d, { status });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response(page(PACKS), { headers: { 'content-type': 'text/html;charset=utf-8' } });
    if (url.pathname === '/api/order' && req.method === 'POST') return order(req, env, url);
    if (url.pathname === '/api/notify' && req.method === 'POST') return notify(req, env);
    if (url.pathname === '/api/saldo') {
      if (!env.APP_KEY || req.headers.get('authorization') !== `Bearer ${env.APP_KEY}`) return json({ error: 'Ditolak' }, 401);
      const u = await env.DB.prepare('SELECT coins FROM users WHERE id=?').bind(url.searchParams.get('id')).first();
      return json({ coins: u?.coins ?? 0 });
    }
    return json({ error: 'Tidak ditemukan' }, 404);
  },
};

async function order(req, env, url) {
  const body = await req.json().catch(() => ({}));
  const pack = PACKS[body.pack];
  if (!/^\d{7}$/.test(body.id) || !pack) return json({ error: 'ID atau paket tidak valid' }, 400);
  const orderId = 'ST-' + crypto.randomUUID();
  await env.DB.prepare('INSERT INTO orders (id,user_id,price,coins) VALUES (?,?,?,?)')
    .bind(orderId, body.id, pack.price, pack.coins).run();
  const host = env.MIDTRANS_PROD === 'true' ? 'app.midtrans.com' : 'app.sandbox.midtrans.com';
  const r = await fetch(`https://${host}/snap/v1/transactions`, {
    method: 'POST',
    headers: { authorization: 'Basic ' + btoa(env.MIDTRANS_SERVER_KEY + ':'), 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ transaction_details: { order_id: orderId, gross_amount: pack.price }, callbacks: { finish: url.origin } }),
  });
  const d = await r.json().catch(() => ({}));
  return d.redirect_url ? json({ url: d.redirect_url }) : json({ error: 'Pembayaran belum bisa dibuat. Coba lagi.' }, 502);
}

async function notify(req, env) {
  const n = await req.json().catch(() => ({}));
  const raw = `${n.order_id}${n.status_code}${n.gross_amount}${env.MIDTRANS_SERVER_KEY}`;
  const hash = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(raw));
  const sign = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!env.MIDTRANS_SERVER_KEY || sign !== n.signature_key) return json({ error: 'Tanda tangan salah' }, 403);

  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(n.order_id).first();
  if (!o || Number(n.gross_amount) !== o.price) return json({ ok: true });
  const paid = n.transaction_status === 'settlement' || (n.transaction_status === 'capture' && n.fraud_status === 'accept');
  if (paid) {
    // batch D1 = satu transaksi, jadi koin hanya masuk sekali
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').bind(o.user_id),
      env.DB.prepare("UPDATE users SET coins=coins+? WHERE id=? AND EXISTS (SELECT 1 FROM orders WHERE id=? AND status!='PAID')").bind(o.coins, o.user_id, o.id),
      env.DB.prepare("UPDATE orders SET status='PAID' WHERE id=?").bind(o.id),
    ]);
  } else if (['expire', 'cancel', 'deny'].includes(n.transaction_status)) {
    await env.DB.prepare("UPDATE orders SET status='FAILED' WHERE id=? AND status='PENDING'").bind(o.id).run();
  }
  return json({ ok: true });
}
