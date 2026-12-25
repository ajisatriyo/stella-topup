// Ubah paket dan harga di sini
const PACKS = [
  { price: 16000, coins: 3500000 },
  { price: 80000, coins: 17500000 },
  { price: 160000, coins: 35000000 },
];
const json = (d, status = 200) => Response.json(d, { status });
const rp = (n) => 'Rp' + n.toLocaleString('id-ID');
const html = (body) => new Response(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Top up Stella</title>
<style>body{margin:auto;max-width:420px;padding:20px 16px;background:#17123a;color:#f4f1ff;font:16px system-ui}input,select,button{box-sizing:border-box;width:100%;padding:13px;margin:6px 0;border-radius:10px;border:1px solid #6d63b8;background:#221b52;color:inherit;font:inherit}button{background:#ffd76a;color:#17123a;border:0;font-weight:700}img{width:100%;background:#fff;border-radius:10px}section{border-bottom:1px solid #3a3175;padding:10px 0}</style>${body}</html>`, { headers: { 'content-type': 'text/html;charset=utf-8' } });

const home = () => html(`<h1>Top up koin Stella</h1><form id="f">
<input name="id" placeholder="ID akun (7 angka)" inputmode="numeric" pattern="[0-9]{7}" required>
<select name="pack">${PACKS.map((p, i) => `<option value="${i}">${p.coins.toLocaleString('id-ID')} koin, ${rp(p.price)}</option>`).join('')}</select>
<button>Buat pesanan</button></form><div id="out" role="status"></div>
<p><small>Koin hanya untuk dipakai di dalam aplikasi dan tidak bisa diuangkan.</small></p>
<script>
f.onsubmit = async (e) => {
  e.preventDefault(); out.textContent = 'Memproses...';
  try {
    const d = await (await fetch('/api/order', { method: 'POST', body: JSON.stringify({ id: f.elements.id.value, pack: +f.elements.pack.value }) })).json();
    out.innerHTML = d.error || '<h2>Bayar tepat Rp' + d.total.toLocaleString('id-ID') + '</h2><img src="/qris.png" alt="Kode QRIS"><p>Kode pesanan: <b>' + d.code + '</b></p><p>Koin masuk setelah admin mengecek pembayaran.</p>';
  } catch { out.textContent = 'Koneksi gagal. Coba lagi.'; }
};
</script>`);

const admin = () => html(`<h1>Konfirmasi top up</h1><input id="key" type="password" placeholder="Kata sandi admin"><button id="load">Lihat pesanan</button><div id="list"></div>
<script>
const call = async (path, body) => (await fetch(path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + key.value }, body: body && JSON.stringify(body) })).json();
async function show() {
  const d = await call('/api/admin/orders');
  if (d.error) { list.textContent = d.error; return; }
  list.textContent = d.length ? '' : 'Tidak ada pesanan menunggu.';
  for (const o of d) {
    const s = document.createElement('section');
    s.textContent = o.id + ' | ID ' + o.user_id + ' | Rp' + o.price.toLocaleString('id-ID');
    for (const [label, ok] of [['Setujui', true], ['Tolak', false]]) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = async () => { b.disabled = true; await call('/api/admin/decide', { id: o.id, ok }); show(); };
      s.append(b);
    }
    list.append(s);
  }
}
load.onclick = show;
</script>`);

async function order(req, env) {
  const body = await req.json().catch(() => ({}));
  const pack = PACKS[body.pack];
  if (!/^\d{7}$/.test(body.id) || !pack) return json({ error: 'ID atau paket tidak valid' }, 400);
  const old = await env.DB.prepare("SELECT id, price FROM orders WHERE user_id=? AND status='PENDING'").bind(body.id).first();
  if (old) return json({ code: old.id, total: old.price });
  // angka unik supaya pembayaran gampang dicocokkan di mutasi
  for (let i = 0; i < 20; i++) {
    const total = pack.price + 1 + Math.floor(Math.random() * 999);
    if (await env.DB.prepare("SELECT 1 FROM orders WHERE price=? AND status='PENDING'").bind(total).first()) continue;
    const code = 'ST-' + crypto.randomUUID().slice(0, 8).toUpperCase();
    await env.DB.prepare('INSERT INTO orders (id,user_id,price,coins) VALUES (?,?,?,?)').bind(code, body.id, total, pack.coins).run();
    return json({ code, total });
  }
  return json({ error: 'Sedang ramai, coba lagi.' }, 503);
}

async function decide(req, env) {
  const { id, ok } = await req.json().catch(() => ({}));
  const o = await env.DB.prepare("SELECT * FROM orders WHERE id=? AND status='PENDING'").bind(id ?? '').first();
  if (!o) return json({ error: 'Pesanan sudah diproses' }, 409);
  if (ok !== true) {
    await env.DB.prepare("UPDATE orders SET status='FAILED' WHERE id=? AND status='PENDING'").bind(id).run();
  } else {
    // satu transaksi: koin hanya masuk sekali
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').bind(o.user_id),
      env.DB.prepare("UPDATE users SET coins=coins+? WHERE id=? AND EXISTS (SELECT 1 FROM orders WHERE id=? AND status='PENDING')").bind(o.coins, o.user_id, id),
      env.DB.prepare("UPDATE orders SET status='PAID' WHERE id=? AND status='PENDING'").bind(id),
    ]);
  }
  return json({ ok: true });
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === '/') return home();
if (pathname === '/api/order') return json({ error: 'Top up ditutup sementara' }, 503); // TUTUP
    if (pathname === '/api/gift' && req.method === 'POST') {
      const q = new URL(req.url).searchParams;
      const price = { mawar: 10000, hati: 100000, mahkota: 1000000 }[q.get('gift')];
      if (!price) return json({ error: 'Gift tidak ada' }, 400);
      const u = await env.DB.prepare('UPDATE users SET coins=coins-?1 WHERE id=?2 AND coins>=?1 RETURNING coins').bind(price, q.get('id')).first();
      return u ? json(u) : json({ error: 'Koin tidak cukup' }, 402);
    }
    if (pathname === '/api/koin') {
      const u = await env.DB.prepare('SELECT coins FROM users WHERE id=?').bind(new URL(req.url).searchParams.get('id')).first();
      return json({ coins: u?.coins ?? 0 });
    }
    if (pathname === '/admin') return admin();
    if (pathname === '/api/order' && req.method === 'POST') return order(req, env);
    if (pathname.startsWith('/api/admin/')) {
      if (!env.ADMIN_KEY || req.headers.get('authorization') !== `Bearer ${env.ADMIN_KEY}`) return json({ error: 'Kata sandi salah' }, 401);
      if (pathname === '/api/admin/decide' && req.method === 'POST') return decide(req, env);
      const r = await env.DB.prepare("SELECT * FROM orders WHERE status='PENDING' ORDER BY created LIMIT 100").all();
      return json(r.results);
    }
    return json({ error: 'Tidak ditemukan' }, 404);
  },
};
