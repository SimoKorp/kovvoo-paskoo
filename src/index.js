// KOVVOO PASKOO (hupari.net/kovvoo/): oman porukan arvostelut peleistä, leffoista, sarjoista ja musasta.
// Asteikko 1–5: Ripulia, Dogshit, Perus paska, Kovvoo, KOVAA PASKAA. Sivu: repon kansio kovvoo/.
//
//   GET  /kovvoo/api/search?kind=movie|tv|game|music&q=   haku (TMDB, IGDB, Deezer), välimuistissa 1 vrk
//   GET  /kovvoo/api/feed?kind=&sort=new|long|best|worst&before=  arviot (new, long = vain pitkät jutut) tai nimikkeet keskiarvon mukaan:
//        best = keskiarvo pyöristettynä Kovvoo tai parempi (≥ 3,5), worst = Dogshit tai huonompi (< 2,5)
//   GET  /kovvoo/api/item/<id>                            nimike ja kaikki sen arviot
//   GET  /kovvoo/api/user/<nimi>                          käyttäjän arviot
//   GET  /kovvoo/api/me                                   kirjautunut käyttäjä (Authorization: Bearer <token>)
//   POST /kovvoo/api/join    {code, name}                 kutsukoodilla sisään -> {token, name}
//   POST /kovvoo/api/invite                               uusi kutsukoodi (kirjautuneille, max 20 per käyttäjä)
//   POST /kovvoo/api/relogin {code}                       kutsuja luo kutsumalleen kaverille uuden tunnuksen -> {token, name}
//   GET  /kovvoo/api/review/<id>                         yksi arvio kokonaan (myös pitkä juttu)
//   POST /kovvoo/api/review  {item:{id,kind,title,sub,year,cover}, score, text, headline, body}
//        text = lyhyt perustelu / ingressi (max 800), headline + body = vapaaehtoinen pitkä juttu (max 40 000)
//   POST /kovvoo/api/review/delete {item_id}
//
// D1 (KOVVOO): users, invites, items, reviews (kovvoo/schema.sql). Tunnus selaimessa, kannassa vain SHA-256-tiiviste.
// IGDB-avain: secretit IGDB_CLIENT_ID ja IGDB_CLIENT_SECRET; Twitchin pääsytunnus D1:n meta-taulussa (igdb_token).
//
// Oma worker `kovvoo`. hupari.net kuuluu NHL-workerille (custom domain), joka ohjaa /kovvoo/-polut tänne service bindingillä.

const KINDS = ['movie', 'tv', 'game', 'music'];
const json = (o, status = 200, maxAge = 0) => new Response(JSON.stringify(o), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store' },
});
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CODE_CH[b % CODE_CH.length]).join('');
const TEXT_MAX = 800, BODY_MAX = 40000;
const clipBody = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, BODY_MAX);
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);

export default {
  fetch(req, env, ctx) { return kovvoo(req, env, new URL(req.url), ctx); },
};

async function kovvoo(req, env, url, ctx) {
  if (!/^\/kovvoo(\/|$)/.test(url.pathname)) return Response.redirect(url.origin + '/kovvoo/', 302);
  if (url.pathname === '/kovvoo') return Response.redirect(url.origin + '/kovvoo/' + url.search, 301);
  const path = url.pathname.slice('/kovvoo'.length).replace(/\/{2,}/g, '/');
  if (!path.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    return env.ASSETS.fetch(new Request(new URL('/kovvoo' + path + url.search, url.origin), req));
  }
  if (!env.KOVVOO) return json({ error: 'tietokanta puuttuu' }, 500);
  try {
    await ensureSchema(env);
    return await api(req, env, url, path.slice(4), ctx);
  } catch (e) {
    return json({ error: 'virhe: ' + (e.message || e) }, 500);
  }
}

// Pitkät jutut (29.11.2026): sarakkeet headline ja body lisätään vanhaan kantaan itsestään ensimmäisellä pyynnöllä.
let schemaOk = false;
async function ensureSchema(env) {
  if (schemaOk) return;
  const cols = (await env.KOVVOO.prepare('PRAGMA table_info(reviews)').all()).results.map((c) => c.name);
  const add = [];
  if (!cols.includes('headline')) add.push(env.KOVVOO.prepare("ALTER TABLE reviews ADD COLUMN headline TEXT NOT NULL DEFAULT ''"));
  if (!cols.includes('body')) add.push(env.KOVVOO.prepare("ALTER TABLE reviews ADD COLUMN body TEXT NOT NULL DEFAULT ''"));
  add.push(env.KOVVOO.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)'));
  await env.KOVVOO.batch(add);
  schemaOk = true;
}

async function me(req, env) {
  const m = (req.headers.get('Authorization') || '').match(/^Bearer ([\w-]{20,80})$/);
  if (!m) return null;
  return env.KOVVOO.prepare('SELECT id, name FROM users WHERE token_hash = ?').bind(await sha(m[1])).first();
}

// Listoissa pitkästä jutusta vain otsikko ja pituus (merkkeinä), koko teksti /review/<id>.
const REVIEW_SELECT = `SELECT r.id, r.item_id, r.score, r.text, r.headline, length(r.body) AS body_len, r.created, r.updated, u.name AS user,
  i.kind, i.title, i.sub, i.year, i.cover FROM reviews r JOIN users u ON u.id = r.user_id JOIN items i ON i.id = r.item_id`;

async function api(req, env, url, path, ctx) {
  const db = env.KOVVOO;
  let m;
  if (req.method === 'GET') {
    if (path === '/search') return search(env, url, ctx);
    if (path === '/feed') {
      const kind = url.searchParams.get('kind');
      const k = KINDS.includes(kind) ? kind : null;
      const sort = url.searchParams.get('sort') || 'new';
      if (sort === 'best' || sort === 'worst') {
        const rows = await db.prepare(`SELECT i.id AS item_id, i.kind, i.title, i.sub, i.year, i.cover, AVG(r.score) AS avg, COUNT(*) AS n,
            MAX(r.updated) AS updated FROM items i JOIN reviews r ON r.item_id = i.id ${k ? 'WHERE i.kind = ?1' : ''}
            GROUP BY i.id HAVING ${sort === 'best' ? 'AVG(r.score) >= 3.5' : 'AVG(r.score) < 2.5'} ORDER BY avg ${sort === 'best' ? 'DESC' : 'ASC'}, n DESC, updated DESC LIMIT 60`)
          .bind(...(k ? [k] : [])).all();
        return json({ items: rows.results });
      }
      const before = Number(url.searchParams.get('before')) || 9e15;
      const long = sort === 'long' ? "AND r.body != ''" : '';
      const rows = await db.prepare(`${REVIEW_SELECT} WHERE r.updated < ?1 ${long} ${k ? 'AND i.kind = ?2' : ''} ORDER BY r.updated DESC LIMIT 30`)
        .bind(...(k ? [before, k] : [before])).all();
      return json({ reviews: rows.results });
    }
    if ((m = path.match(/^\/review\/(\d{1,12})$/))) {
      const r = await db.prepare(REVIEW_SELECT.replace('length(r.body) AS body_len', 'r.body') + ' WHERE r.id = ?').bind(Number(m[1])).first();
      return r ? json({ review: r }) : json({ error: 'Juttua ei löytynyt' }, 404);
    }
    if ((m = path.match(/^\/item\/((?:movie|tv|game|music):\d{1,12})$/))) {
      const item = await db.prepare('SELECT * FROM items WHERE id = ?').bind(m[1]).first();
      if (!item) return json({ error: 'Ei arvosteltu vielä' }, 404);
      const rows = await db.prepare(`${REVIEW_SELECT} WHERE r.item_id = ? ORDER BY r.updated DESC`).bind(m[1]).all();
      return json({ item, reviews: rows.results });
    }
    if ((m = path.match(/^\/user\/([^/]{1,24})$/))) {
      const u = await db.prepare('SELECT id, name, created FROM users WHERE name = ?').bind(decodeURIComponent(m[1])).first();
      if (!u) return json({ error: 'Käyttäjää ei löytynyt' }, 404);
      const rows = await db.prepare(`${REVIEW_SELECT} WHERE r.user_id = ? ORDER BY r.updated DESC LIMIT 200`).bind(u.id).all();
      return json({ user: { name: u.name, created: u.created }, reviews: rows.results });
    }
    if (path === '/me') {
      const u = await me(req, env);
      if (!u) return json({ user: null });
      const inv = await db.prepare('SELECT i.code, i.used_by IS NOT NULL AS used, x.name AS used_by_name FROM invites i LEFT JOIN users x ON x.id = i.used_by WHERE i.created_by = ? ORDER BY i.created DESC').bind(u.id).all();
      return json({ user: { name: u.name }, invites: inv.results });
    }
    return json({ error: 'not found' }, 404);
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  let b;
  try { b = await req.json(); } catch (e) { return json({ error: 'bad json' }, 400); }
  if (path === '/join') {
    const code = clip(b.code, 12).toUpperCase(), name = clip(b.name, 20);
    if (!/^[\p{L}\p{N}_ .-]{2,20}$/u.test(name)) return json({ error: 'Nimimerkki 2–20 merkkiä (kirjaimet, numerot, _ . -).' }, 400);
    const inv = await db.prepare('SELECT * FROM invites WHERE code = ?').bind(code).first();
    if (!inv) return json({ error: 'Kutsukoodia ei löydy. Tarkista koodi.' }, 400);
    if (inv.used_by) return json({ error: 'Tällä kutsukoodilla on jo liitytty. Jos se olit sinä, pyydä kutsujaa luomaan sinulle uusi kirjautumislinkki (Kutsut-valikosta).', used: true }, 400);
    if (await db.prepare('SELECT 1 FROM users WHERE name = ?').bind(name).first()) return json({ error: 'Nimimerkki on jo jollain muulla. Valitse toinen nimi, kutsukoodi on yhä voimassa.' }, 400);
    const token = rnd(40);
    const r = await db.prepare('INSERT INTO users (name, token_hash, invited_by, created) VALUES (?, ?, ?, ?)')
      .bind(name, await sha(token), inv.created_by, Date.now()).run();
    await db.prepare('UPDATE invites SET used_by = ?, used = ? WHERE code = ?').bind(r.meta.last_row_id, Date.now(), code).run();
    return json({ token, name });
  }
  const u = await me(req, env);
  if (!u) return json({ error: 'Kirjaudu kutsukoodilla.' }, 401);
  if (path === '/invite') {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM invites WHERE created_by = ?').bind(u.id).first();
    if (n.n >= 20) return json({ error: 'Kutsukoodien raja (20) täynnä.' }, 400);
    const code = rnd(8);
    await db.prepare('INSERT INTO invites (code, created_by, created) VALUES (?, ?, ?)').bind(code, u.id, Date.now()).run();
    return json({ code });
  }
  if (path === '/relogin') {
    // Kutsuja voi antaa kutsumalleen kaverille uuden kirjautumislinkin, jos kaverin tunnus on hukassa (esim. selain tyhjensi tiedot).
    // Vanha tunnus lakkaa toimimasta.
    const code = clip(b.code, 12).toUpperCase();
    const inv = await db.prepare('SELECT used_by FROM invites WHERE code = ? AND created_by = ?').bind(code, u.id).first();
    if (!inv || !inv.used_by) return json({ error: 'Kutsua ei löydy tai sillä ei ole vielä liitytty.' }, 400);
    const friend = await db.prepare('SELECT id, name FROM users WHERE id = ?').bind(inv.used_by).first();
    if (!friend) return json({ error: 'Käyttäjää ei löytynyt.' }, 404);
    const token = rnd(40);
    await db.prepare('UPDATE users SET token_hash = ? WHERE id = ?').bind(await sha(token), friend.id).run();
    return json({ token, name: friend.name });
  }
  if (path === '/review') {
    const it = b.item || {};
    if (!/^(movie|tv|game|music):\d{1,12}$/.test(it.id || '') || it.id.split(':')[0] !== it.kind) return json({ error: 'bad item' }, 400);
    const score = Number(b.score);
    if (![1, 2, 3, 4, 5].includes(score)) return json({ error: 'Valitse arvosana.' }, 400);
    const cover = /^https:\/\/(image\.tmdb\.org|images\.igdb\.com|[\w-]+\.dzcdn\.net|e-cdns-images\.dzcdn\.net)\//.test(it.cover || '') ? it.cover : null;
    const now = Date.now();
    await db.batch([
      db.prepare(`INSERT INTO items (id, kind, title, sub, year, cover, created) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, sub = excluded.sub, year = excluded.year, cover = COALESCE(excluded.cover, items.cover)`)
        .bind(it.id, it.kind, clip(it.title, 160) || '?', clip(it.sub, 120), clip(it.year, 4), cover, now),
      db.prepare(`INSERT INTO reviews (item_id, user_id, score, text, headline, body, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(item_id, user_id) DO UPDATE SET score = excluded.score, text = excluded.text, headline = excluded.headline,
          body = excluded.body, updated = excluded.updated`)
        .bind(it.id, u.id, score, clip(b.text, TEXT_MAX), clip(b.headline, 140), clipBody(b.body), now, now),
    ]);
    const r = await db.prepare('SELECT id FROM reviews WHERE item_id = ? AND user_id = ?').bind(it.id, u.id).first();
    return json({ ok: true, id: r?.id });
  }
  if (path === '/review/delete') {
    await db.prepare('DELETE FROM reviews WHERE item_id = ? AND user_id = ?').bind(String(b.item_id || ''), u.id).run();
    return json({ ok: true });
  }
  return json({ error: 'not found' }, 404);
}

// ---- Haku: elokuvat ja sarjat TMDB, pelit IGDB, musa Deezer ----
async function cached(ctx, key, ttl, make) {
  const k = new Request('https://hupari.net/kovvoo/__cache/' + encodeURIComponent(key));
  const hit = await caches.default.match(k);
  if (hit) return hit.json();
  const v = await make();
  ctx.waitUntil(caches.default.put(k, new Response(JSON.stringify(v), { headers: { 'Cache-Control': `public, max-age=${ttl}` } })));
  return v;
}
// Twitchin app-tunnus (client credentials) välimuistissa meta-taulussa. Uusitaan, kun vanhenee alle vuorokauden päästä
// tai kun IGDB hylkää sen (401: tunnus mitätöity esim. Client Secretin vaihdon jälkeen) – fresh = true ohittaa välimuistin.
async function igdbToken(env, fresh = false) {
  const row = fresh ? null : await env.KOVVOO.prepare("SELECT v FROM meta WHERE k = 'igdb_token'").first();
  const c = row ? JSON.parse(row.v) : null;
  if (c && c.exp > Date.now() + 86400e3) return c.token;
  const r = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST',
    body: new URLSearchParams({ client_id: env.IGDB_CLIENT_ID, client_secret: env.IGDB_CLIENT_SECRET, grant_type: 'client_credentials' }) });
  if (!r.ok) throw new Error('IGDB-kirjautuminen ' + r.status);
  const d = await r.json();
  await env.KOVVOO.prepare("INSERT INTO meta (k, v) VALUES ('igdb_token', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
    .bind(JSON.stringify({ token: d.access_token, exp: Date.now() + d.expires_in * 1000 })).run();
  return d.access_token;
}
async function search(env, url, ctx) {
  const kind = url.searchParams.get('kind'), q = clip(url.searchParams.get('q'), 80);
  if (!KINDS.includes(kind) || q.length < 2) return json({ results: [] });
  const results = await cached(ctx, `s2:${kind}:${q.toLowerCase()}`, 86400, async () => {
    if (kind === 'movie' || kind === 'tv') {
      const p = new URLSearchParams({ api_key: env.TMDB_KEY, query: q, language: 'fi-FI', include_adult: 'false' });
      const d = await (await fetch(`https://api.themoviedb.org/3/search/${kind}?${p}`)).json();
      return (d.results || []).slice(0, 12).map((r) => ({ id: `${kind}:${r.id}`, kind, title: r.title || r.name,
        sub: (r.original_title || r.original_name) !== (r.title || r.name) ? (r.original_title || r.original_name) : '',
        year: (r.release_date || r.first_air_date || '').slice(0, 4), cover: r.poster_path ? 'https://image.tmdb.org/t/p/w342' + r.poster_path : null }));
    }
    if (kind === 'game') {
      const body = `search "${q.replace(/["\\]/g, '')}"; fields name,first_release_date,cover.image_id,platforms.abbreviation,total_rating_count,hypes; where version_parent = null; limit 25;`;
      const ask = async (fresh) => fetch('https://api.igdb.com/v4/games', { method: 'POST', body,
        headers: { 'Client-ID': env.IGDB_CLIENT_ID, Authorization: 'Bearer ' + await igdbToken(env, fresh) } });
      let r = await ask(false);
      if (r.status === 401) r = await ask(true); // vanha tunnus hylätty: haetaan uusi ja yritetään kerran uudelleen
      if (r.status === 401) throw new Error('IGDB 401: tarkista secretit IGDB_CLIENT_ID ja IGDB_CLIENT_SECRET (sama Twitch-sovellus)');
      if (!r.ok) throw new Error('IGDB ' + r.status);
      // tunnetuimmat ensin (arvioiden ja odotusten määrä), ettei fanipelit ja kloonit nouse kärkeen
      const pop = (g) => (g.total_rating_count || 0) + (g.hypes || 0);
      return (await r.json()).sort((a, b) => pop(b) - pop(a)).slice(0, 12).map((g) => ({ id: `game:${g.id}`, kind, title: g.name,
        sub: (g.platforms || []).map((p) => p.abbreviation).filter(Boolean).slice(0, 4).join(', '),
        year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() + '' : '',
        cover: g.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : null }));
    }
    const d = await (await fetch(`https://api.deezer.com/search/album?limit=12&q=${encodeURIComponent(q)}`)).json();
    return (d.data || []).map((a) => ({ id: `music:${a.id}`, kind, title: a.title, sub: a.artist?.name || '', year: '',
      cover: a.cover_big || a.cover_medium || null }));
  });
  return json({ results }, 200, 3600);
}
