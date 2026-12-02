'use strict';
// Pharmacie d'Aleg — serveur (Node 22+, aucune dépendance externe)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'pharmacie.db');
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, nom TEXT NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, actif INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, nom TEXT NOT NULL, dci TEXT, forme TEXT, dosage TEXT, categorie TEXT, prix_achat REAL DEFAULT 0, prix_vente REAL DEFAULT 0, stock_min INTEGER DEFAULT 5, ordonnance INTEGER DEFAULT 0, actif INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS lots(id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), numero TEXT, expiration TEXT NOT NULL, quantite INTEGER NOT NULL, prix_achat REAL DEFAULT 0, date_entree TEXT);
CREATE TABLE IF NOT EXISTS suppliers(id INTEGER PRIMARY KEY, nom TEXT NOT NULL, telephone TEXT, adresse TEXT, solde REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY, nom TEXT NOT NULL, telephone TEXT, assurance TEXT, solde REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS purchases(id INTEGER PRIMARY KEY, supplier_id INTEGER REFERENCES suppliers(id), date TEXT NOT NULL, reference TEXT, total REAL NOT NULL, paye REAL NOT NULL, user_id INTEGER);
CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY, date TEXT NOT NULL, heure TEXT, customer_id INTEGER REFERENCES customers(id), sous_total REAL, remise REAL DEFAULT 0, total REAL NOT NULL, paye REAL NOT NULL, mode TEXT, cout REAL DEFAULT 0, user_id INTEGER);
CREATE TABLE IF NOT EXISTS sale_items(id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id), product_id INTEGER NOT NULL, lot_id INTEGER, quantite INTEGER NOT NULL, prix_unitaire REAL NOT NULL, cout_unitaire REAL NOT NULL);
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, date TEXT NOT NULL, sens TEXT NOT NULL CHECK(sens IN('in','out')), ref_type TEXT NOT NULL, categorie TEXT, montant REAL NOT NULL CHECK(montant>0), mode TEXT, ref_id INTEGER, description TEXT, user_id INTEGER);
CREATE TABLE IF NOT EXISTS pertes(id INTEGER PRIMARY KEY, date TEXT NOT NULL, product_id INTEGER, lot_id INTEGER, quantite INTEGER, cout REAL, motif TEXT, user_id INTEGER);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date);
CREATE INDEX IF NOT EXISTS idx_ledger_date ON ledger(date);
CREATE INDEX IF NOT EXISTS idx_lots_prod ON lots(product_id, expiration);
`);

const MODES = ['Espèces', 'Bankily', 'Masrvi', 'Sedad', 'Virement/Chèque'];
const ROLES = ['admin', 'pharmacien', 'caissier'];
const today = () => new Date().toISOString().slice(0, 10);
const nowTime = () => new Date().toISOString().slice(11, 16);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => { throw new HttpError(400, msg); };
const num = (v, name, { min = 0, int = false } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) bad(`${name} invalide`);
  if (int && !Number.isInteger(n)) bad(`${name} doit être un entier`);
  return n;
};
const dateStr = (v, name = 'date') => {
  if (v == null || v === '') return today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) bad(`${name} invalide`);
  return v;
};
const str = (v) => (v == null ? null : String(v).trim() || null);
const need = (v, name) => { const s = str(v); if (!s) bad(`${name} requis`); return s; };

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

// ---------- Authentification ----------
const hashPwd = (pwd, salt) => crypto.scryptSync(pwd, salt, 32).toString('hex');
function createUser(username, nom, role, pwd) {
  if (!ROLES.includes(role)) bad('Rôle invalide');
  if (String(pwd || '').length < 6) bad('Mot de passe : 6 caractères minimum');
  const salt = crypto.randomBytes(16).toString('hex');
  return run('INSERT INTO users(username,nom,role,salt,hash) VALUES(?,?,?,?,?)', username, nom, role, salt, hashPwd(pwd, salt)).lastInsertRowid;
}
if (!get('SELECT 1 FROM users')) createUser('admin', 'Administrateur', 'admin', 'admin1234');

// ---------- Stock (FEFO : premier périmé, premier sorti) ----------
function consumeStock(productId, qty) {
  const lots = all('SELECT * FROM lots WHERE product_id=? AND quantite>0 AND expiration>=? ORDER BY expiration, id', productId, today());
  const available = lots.reduce((s, l) => s + l.quantite, 0);
  if (available < qty) {
    const p = get('SELECT nom FROM products WHERE id=?', productId);
    bad(`Stock insuffisant pour « ${p ? p.nom : productId} » (disponible : ${available})`);
  }
  const out = []; let left = qty;
  for (const l of lots) {
    if (!left) break;
    const take = Math.min(left, l.quantite);
    run('UPDATE lots SET quantite=quantite-? WHERE id=?', take, l.id);
    out.push({ lot_id: l.id, quantite: take, cout: l.prix_achat });
    left -= take;
  }
  return out;
}

const ledgerAdd = (o) => run('INSERT INTO ledger(date,sens,ref_type,categorie,montant,mode,ref_id,description,user_id) VALUES(?,?,?,?,?,?,?,?,?)',
  o.date, o.sens, o.ref_type, o.categorie || null, r2(o.montant), o.mode || null, o.ref_id || null, o.description || null, o.user_id || null).lastInsertRowid;
const checkMode = (m) => { if (!MODES.includes(m)) bad('Mode de paiement invalide'); return m; };

// ---------- Routes ----------
const routes = [];
const route = (method, pattern, roles, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, roles, handler });
};
const PUBLIC = false, ALL = null, GEST = ['admin', 'pharmacien'], ADMIN = ['admin'];

route('POST', '/api/login', PUBLIC, ({ body }) => {
  const u = get('SELECT * FROM users WHERE username=? AND actif=1', String(body.username || '').trim());
  if (!u || hashPwd(String(body.password || ''), u.salt) !== u.hash) throw new HttpError(401, 'Identifiants incorrects');
  const token = crypto.randomBytes(24).toString('hex');
  run('INSERT INTO sessions(token,user_id) VALUES(?,?)', token, u.id);
  return { token, user: { id: u.id, nom: u.nom, username: u.username, role: u.role } };
});
route('POST', '/api/logout', PUBLIC, ({ token }) => { run('DELETE FROM sessions WHERE token=?', token); return { ok: true }; });
route('GET', '/api/me', ALL, ({ user }) => user);
route('POST', '/api/password', ALL, ({ user, body }) => {
  const u = get('SELECT * FROM users WHERE id=?', user.id);
  if (hashPwd(String(body.ancien || ''), u.salt) !== u.hash) bad('Ancien mot de passe incorrect');
  if (String(body.nouveau || '').length < 6) bad('Mot de passe : 6 caractères minimum');
  const salt = crypto.randomBytes(16).toString('hex');
  run('UPDATE users SET salt=?, hash=? WHERE id=?', salt, hashPwd(body.nouveau, salt), user.id);
  return { ok: true };
});
route('GET', '/api/config', PUBLIC, () => ({ modes: MODES, roles: ROLES, devise: 'MRU', pharmacie: 'Pharmacie d\'Aleg' }));

// Utilisateurs
route('GET', '/api/users', ADMIN, () => all('SELECT id,username,nom,role,actif FROM users ORDER BY id'));
route('POST', '/api/users', ADMIN, ({ body }) => {
  const username = need(body.username, 'Identifiant');
  if (get('SELECT 1 FROM users WHERE username=?', username)) bad('Identifiant déjà utilisé');
  return { id: Number(createUser(username, need(body.nom, 'Nom'), body.role, body.password)) };
});
route('PUT', '/api/users/:id', ADMIN, ({ params, body, user }) => {
  const id = Number(params.id);
  if (id === user.id && (body.actif === 0 || (body.role && body.role !== 'admin'))) bad('Vous ne pouvez pas retirer vos propres droits');
  if (body.role && !ROLES.includes(body.role)) bad('Rôle invalide');
  if (body.role) run('UPDATE users SET role=? WHERE id=?', body.role, id);
  if (body.actif != null) run('UPDATE users SET actif=? WHERE id=?', body.actif ? 1 : 0, id);
  if (body.password) {
    if (String(body.password).length < 6) bad('Mot de passe : 6 caractères minimum');
    const salt = crypto.randomBytes(16).toString('hex');
    run('UPDATE users SET salt=?, hash=? WHERE id=?', salt, hashPwd(body.password, salt), id);
  }
  return { ok: true };
});

// Produits
const PRODUCT_SQL = `SELECT p.*,
  COALESCE((SELECT SUM(quantite) FROM lots l WHERE l.product_id=p.id AND l.expiration>=date('now')),0) AS stock,
  COALESCE((SELECT SUM(quantite) FROM lots l WHERE l.product_id=p.id AND l.expiration<date('now')),0) AS stock_perime,
  (SELECT MIN(expiration) FROM lots l WHERE l.product_id=p.id AND l.quantite>0 AND l.expiration>=date('now')) AS prochaine_exp
  FROM products p WHERE p.actif=1`;
route('GET', '/api/produits', ALL, ({ query }) => {
  const q = `%${(query.q || '').trim()}%`;
  let rows = all(`${PRODUCT_SQL} AND (p.nom LIKE ? OR p.dci LIKE ? OR p.categorie LIKE ?) ORDER BY p.nom LIMIT 1000`, q, q, q);
  const limit = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  if (query.filtre === 'bas') rows = rows.filter((p) => p.stock <= p.stock_min);
  if (query.filtre === 'exp') rows = rows.filter((p) => p.stock_perime > 0 || (p.prochaine_exp && p.prochaine_exp <= limit));
  return rows;
});
function productFields(b) {
  const prix_achat = num(b.prix_achat ?? 0, 'Prix d\'achat'), prix_vente = num(b.prix_vente, 'Prix de vente');
  return [need(b.nom, 'Nom'), str(b.dci), str(b.forme), str(b.dosage), str(b.categorie), prix_achat, prix_vente,
    num(b.stock_min ?? 5, 'Stock minimum', { int: true }), b.ordonnance ? 1 : 0];
}
route('POST', '/api/produits', GEST, ({ body }) => ({ id: Number(run('INSERT INTO products(nom,dci,forme,dosage,categorie,prix_achat,prix_vente,stock_min,ordonnance) VALUES(?,?,?,?,?,?,?,?,?)', ...productFields(body)).lastInsertRowid) }));
route('PUT', '/api/produits/:id', GEST, ({ params, body }) => {
  run('UPDATE products SET nom=?,dci=?,forme=?,dosage=?,categorie=?,prix_achat=?,prix_vente=?,stock_min=?,ordonnance=? WHERE id=?', ...productFields(body), Number(params.id));
  return { ok: true };
});
route('DELETE', '/api/produits/:id', GEST, ({ params }) => { run('UPDATE products SET actif=0 WHERE id=?', Number(params.id)); return { ok: true }; });
route('GET', '/api/produits/:id/lots', ALL, ({ params }) => all('SELECT * FROM lots WHERE product_id=? AND quantite>0 ORDER BY expiration', Number(params.id)));
route('POST', '/api/lots/:id/perte', GEST, ({ params, body, user }) => tx(() => {
  const l = get('SELECT * FROM lots WHERE id=?', Number(params.id));
  if (!l) throw new HttpError(404, 'Lot introuvable');
  const q = num(body.quantite, 'Quantité', { min: 1, int: true });
  if (q > l.quantite) bad('Quantité supérieure au stock du lot');
  run('UPDATE lots SET quantite=quantite-? WHERE id=?', q, l.id);
  run('INSERT INTO pertes(date,product_id,lot_id,quantite,cout,motif,user_id) VALUES(?,?,?,?,?,?,?)', today(), l.product_id, l.id, q, r2(q * l.prix_achat), str(body.motif) || 'Casse / péremption', user.id);
  return { ok: true };
}));

// Fournisseurs / clients
for (const [name, table, extra] of [['fournisseurs', 'suppliers', 'adresse'], ['clients', 'customers', 'assurance']]) {
  route('GET', `/api/${name}`, ALL, ({ query }) => all(`SELECT * FROM ${table} WHERE nom LIKE ? ORDER BY nom`, `%${(query.q || '').trim()}%`));
  route('POST', `/api/${name}`, name === 'clients' ? ALL : GEST, ({ body }) => ({ id: Number(run(`INSERT INTO ${table}(nom,telephone,${extra}) VALUES(?,?,?)`, need(body.nom, 'Nom'), str(body.telephone), str(body[extra])).lastInsertRowid) }));
  route('PUT', `/api/${name}/:id`, GEST, ({ params, body }) => { run(`UPDATE ${table} SET nom=?,telephone=?,${extra}=? WHERE id=?`, need(body.nom, 'Nom'), str(body.telephone), str(body[extra]), Number(params.id)); return { ok: true }; });
}

// Ventes
route('POST', '/api/ventes', ALL, ({ body, user }) => tx(() => {
  if (!Array.isArray(body.items) || !body.items.length) bad('Panier vide');
  const merged = new Map();
  for (const it of body.items) {
    const q = num(it.quantite, 'Quantité', { min: 1, int: true });
    merged.set(it.product_id, (merged.get(it.product_id) || 0) + q);
  }
  const lines = []; let sous_total = 0, cout = 0;
  const priced = new Map(body.items.map((i) => [i.product_id, i.prix_unitaire]));
  for (const [pid, q] of merged) {
    const p = get('SELECT * FROM products WHERE id=? AND actif=1', pid);
    if (!p) bad('Produit introuvable');
    let prix = p.prix_vente;
    if (priced.get(pid) != null && user.role !== 'caissier') prix = num(priced.get(pid), 'Prix', { min: 0 });
    for (const a of consumeStock(pid, q)) {
      lines.push({ pid, lot_id: a.lot_id, q: a.quantite, prix, cout: a.cout });
      cout += a.quantite * a.cout;
    }
    sous_total += q * prix;
  }
  const remise = Math.min(num(body.remise ?? 0, 'Remise'), sous_total);
  const total = r2(sous_total - remise);
  const paye = r2(Math.min(num(body.paye ?? total, 'Montant payé'), total));
  const reste = r2(total - paye);
  const cid = body.customer_id ? Number(body.customer_id) : null;
  if (reste > 0 && !cid) bad('Un client est requis pour une vente à crédit');
  if (cid && !get('SELECT 1 FROM customers WHERE id=?', cid)) bad('Client introuvable');
  const mode = paye > 0 ? checkMode(body.mode || 'Espèces') : null;
  const id = Number(run('INSERT INTO sales(date,heure,customer_id,sous_total,remise,total,paye,mode,cout,user_id) VALUES(?,?,?,?,?,?,?,?,?,?)', today(), nowTime(), cid, r2(sous_total), r2(remise), total, paye, mode, r2(cout), user.id).lastInsertRowid);
  for (const l of lines) run('INSERT INTO sale_items(sale_id,product_id,lot_id,quantite,prix_unitaire,cout_unitaire) VALUES(?,?,?,?,?,?)', id, l.pid, l.lot_id, l.q, l.prix, l.cout);
  if (paye > 0) ledgerAdd({ date: today(), sens: 'in', ref_type: 'vente', categorie: 'Vente', montant: paye, mode, ref_id: id, description: `Vente n°${id}`, user_id: user.id });
  if (reste > 0) run('UPDATE customers SET solde=solde+? WHERE id=?', reste, cid);
  return { id, total, paye, reste };
}));
route('GET', '/api/ventes', ALL, ({ query }) => {
  const from = dateStr(query.from || today(), 'from'), to = dateStr(query.to || today(), 'to');
  return all(`SELECT s.*, c.nom AS client, u.nom AS vendeur FROM sales s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.user_id WHERE s.date BETWEEN ? AND ? ORDER BY s.id DESC LIMIT 500`, from, to);
});
route('GET', '/api/ventes/:id', ALL, ({ params }) => {
  const s = get('SELECT s.*, c.nom AS client, u.nom AS vendeur FROM sales s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.user_id WHERE s.id=?', Number(params.id));
  if (!s) throw new HttpError(404, 'Vente introuvable');
  s.items = all('SELECT i.product_id, p.nom, SUM(i.quantite) AS quantite, i.prix_unitaire FROM sale_items i JOIN products p ON p.id=i.product_id WHERE i.sale_id=? GROUP BY i.product_id, i.prix_unitaire', s.id);
  return s;
});

// Achats (approvisionnements)
route('POST', '/api/achats', GEST, ({ body, user }) => tx(() => {
  if (!Array.isArray(body.items) || !body.items.length) bad('Aucune ligne');
  const sid = Number(body.supplier_id);
  if (!get('SELECT 1 FROM suppliers WHERE id=?', sid)) bad('Fournisseur requis');
  const date = dateStr(body.date); let total = 0;
  const pid = Number(run('INSERT INTO purchases(supplier_id,date,reference,total,paye,user_id) VALUES(?,?,?,0,0,?)', sid, date, str(body.reference), user.id).lastInsertRowid);
  for (const it of body.items) {
    const p = get('SELECT id FROM products WHERE id=? AND actif=1', it.product_id);
    if (!p) bad('Produit introuvable');
    const q = num(it.quantite, 'Quantité', { min: 1, int: true }), pa = num(it.prix_achat, 'Prix d\'achat');
    const exp = dateStr(it.expiration, 'Date d\'expiration');
    if (!it.expiration) bad('Date d\'expiration requise');
    run('INSERT INTO lots(product_id,numero,expiration,quantite,prix_achat,date_entree) VALUES(?,?,?,?,?,?)', p.id, str(it.numero_lot), exp, q, pa, date);
    run('UPDATE products SET prix_achat=?' + (it.prix_vente ? ', prix_vente=?' : '') + ' WHERE id=?', ...(it.prix_vente ? [pa, num(it.prix_vente, 'Prix de vente'), p.id] : [pa, p.id]));
    total += q * pa;
  }
  total = r2(total);
  const paye = r2(Math.min(num(body.paye ?? total, 'Montant payé'), total));
  const mode = paye > 0 ? checkMode(body.mode || 'Espèces') : null;
  run('UPDATE purchases SET total=?, paye=? WHERE id=?', total, paye, pid);
  if (paye > 0) ledgerAdd({ date, sens: 'out', ref_type: 'achat', categorie: 'Achat marchandises', montant: paye, mode, ref_id: pid, description: `Achat n°${pid}`, user_id: user.id });
  if (total > paye) run('UPDATE suppliers SET solde=solde+? WHERE id=?', r2(total - paye), sid);
  return { id: pid, total, paye };
}));
route('GET', '/api/achats', GEST, () => all('SELECT p.*, s.nom AS fournisseur FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id ORDER BY p.id DESC LIMIT 300'));

// Règlements de dettes (clients / fournisseurs)
route('POST', '/api/reglements', ALL, ({ body, user }) => tx(() => {
  const client = body.type === 'client';
  if (!client && body.type !== 'fournisseur') bad('Type invalide');
  if (!client && user.role === 'caissier') throw new HttpError(403, 'Accès refusé');
  const table = client ? 'customers' : 'suppliers';
  const e = get(`SELECT * FROM ${table} WHERE id=?`, Number(body.id));
  if (!e) throw new HttpError(404, 'Introuvable');
  const m = num(body.montant, 'Montant', { min: 0.01 });
  if (m > e.solde + 1e-9) bad(`Montant supérieur au solde dû (${e.solde})`);
  const mode = checkMode(body.mode || 'Espèces');
  run(`UPDATE ${table} SET solde=ROUND(solde-?,2) WHERE id=?`, m, e.id);
  ledgerAdd({ date: today(), sens: client ? 'in' : 'out', ref_type: client ? 'reglement_client' : 'reglement_fournisseur', categorie: client ? 'Règlement client' : 'Règlement fournisseur', montant: m, mode, ref_id: e.id, description: e.nom, user_id: user.id });
  return { ok: true };
}));

// Finances : mouvements de trésorerie
const CATS_DEPENSE = ['Loyer', 'Salaires', 'Électricité / Eau', 'Transport', 'Télécom / Internet', 'Taxes et impôts', 'Entretien', 'Autres charges'];
route('GET', '/api/finance/categories', GEST, () => ({ depenses: CATS_DEPENSE }));
route('POST', '/api/finance/mouvements', GEST, ({ body, user }) => {
  const type = body.type;
  if (!['depense', 'apport', 'retrait'].includes(type)) bad('Type invalide');
  const cat = type === 'depense' ? (CATS_DEPENSE.includes(body.categorie) ? body.categorie : bad('Catégorie invalide')) : (type === 'apport' ? 'Apport / capital' : 'Prélèvement');
  const id = ledgerAdd({ date: dateStr(body.date), sens: type === 'apport' ? 'in' : 'out', ref_type: type, categorie: cat, montant: num(body.montant, 'Montant', { min: 0.01 }), mode: checkMode(body.mode || 'Espèces'), description: str(body.description), user_id: user.id });
  return { id: Number(id) };
});
route('GET', '/api/finance/journal', GEST, ({ query }) => {
  const from = dateStr(query.from || today().slice(0, 8) + '01', 'from'), to = dateStr(query.to || today(), 'to');
  return all('SELECT l.*, u.nom AS utilisateur FROM ledger l LEFT JOIN users u ON u.id=l.user_id WHERE l.date BETWEEN ? AND ? ORDER BY l.date DESC, l.id DESC LIMIT 1000', from, to);
});
route('DELETE', '/api/finance/mouvements/:id', ADMIN, ({ params }) => {
  const l = get('SELECT * FROM ledger WHERE id=?', Number(params.id));
  if (!l) throw new HttpError(404, 'Introuvable');
  if (!['depense', 'apport', 'retrait'].includes(l.ref_type)) bad('Seuls les mouvements manuels peuvent être supprimés');
  run('DELETE FROM ledger WHERE id=?', l.id);
  return { ok: true };
});

route('GET', '/api/finance/rapport', GEST, ({ query }) => {
  const from = dateStr(query.from || today().slice(0, 8) + '01', 'from'), to = dateStr(query.to || today(), 'to');
  const v = get('SELECT COUNT(*) AS nb, COALESCE(SUM(sous_total),0) AS brut, COALESCE(SUM(remise),0) AS remises, COALESCE(SUM(total),0) AS ca, COALESCE(SUM(cout),0) AS cout FROM sales WHERE date BETWEEN ? AND ?', from, to);
  const depenses = all("SELECT categorie, SUM(montant) AS montant FROM ledger WHERE ref_type='depense' AND date BETWEEN ? AND ? GROUP BY categorie ORDER BY montant DESC", from, to);
  const charges = depenses.reduce((s, d) => s + d.montant, 0);
  const pertes = get('SELECT COALESCE(SUM(cout),0) AS c FROM pertes WHERE date BETWEEN ? AND ?', from, to).c;
  const marge = v.ca - v.cout;
  const flux = all("SELECT sens, ref_type, SUM(montant) AS montant FROM ledger WHERE date BETWEEN ? AND ? GROUP BY sens, ref_type", from, to);
  const entrees = flux.filter((f) => f.sens === 'in').reduce((s, f) => s + f.montant, 0);
  const sorties = flux.filter((f) => f.sens === 'out').reduce((s, f) => s + f.montant, 0);
  const parMode = all("SELECT mode, SUM(CASE WHEN sens='in' THEN montant ELSE -montant END) AS solde FROM ledger GROUP BY mode ORDER BY solde DESC");
  const parJour = all('SELECT date, COUNT(*) AS nb, SUM(total) AS ca, SUM(total-cout) AS marge FROM sales WHERE date BETWEEN ? AND ? GROUP BY date ORDER BY date', from, to);
  return {
    from, to, ventes: v, marge_brute: r2(marge), taux_marge: v.ca ? r2((marge / v.ca) * 100) : 0,
    depenses, charges: r2(charges), pertes: r2(pertes), resultat_net: r2(marge - charges - pertes),
    flux: { entrees: r2(entrees), sorties: r2(sorties), net: r2(entrees - sorties), detail: flux },
    tresorerie_par_mode: parMode.map((m) => ({ mode: m.mode, solde: r2(m.solde) })), par_jour: parJour,
  };
});

route('GET', '/api/dashboard', ALL, ({ user }) => {
  const d = today(), m = d.slice(0, 8) + '01';
  const in90 = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  const day = get('SELECT COUNT(*) AS nb, COALESCE(SUM(total),0) AS ca FROM sales WHERE date=?', d);
  const out = {
    ventes_jour: { nb: day.nb, ca: r2(day.ca) },
    rupture: get(`SELECT COUNT(*) AS n FROM (${PRODUCT_SQL}) WHERE stock<=stock_min`).n,
    a_expirer: get('SELECT COUNT(DISTINCT product_id) AS n FROM lots WHERE quantite>0 AND expiration>=? AND expiration<=?', d, in90).n,
    perimes: get('SELECT COUNT(*) AS n FROM lots WHERE quantite>0 AND expiration<?', d).n,
    creances: r2(get('SELECT COALESCE(SUM(solde),0) AS s FROM customers').s),
    ventes_14j: all('SELECT date, SUM(total) AS ca FROM sales WHERE date>=date(?, \'-13 days\') GROUP BY date ORDER BY date', d),
    top_produits: all('SELECT p.nom, SUM(i.quantite) AS qte, SUM(i.quantite*i.prix_unitaire) AS ca FROM sale_items i JOIN sales s ON s.id=i.sale_id JOIN products p ON p.id=i.product_id WHERE s.date>=date(?, \'-29 days\') GROUP BY p.id ORDER BY qte DESC LIMIT 5', d),
  };
  if (user.role !== 'caissier') {
    const mois = get('SELECT COALESCE(SUM(total),0) AS ca, COALESCE(SUM(cout),0) AS cout FROM sales WHERE date>=?', m);
    const ch = get("SELECT COALESCE(SUM(montant),0) AS c FROM ledger WHERE ref_type='depense' AND date>=?", m).c;
    const pe = get('SELECT COALESCE(SUM(cout),0) AS c FROM pertes WHERE date>=?', m).c;
    out.mois = { ca: r2(mois.ca), marge: r2(mois.ca - mois.cout), charges: r2(ch), resultat: r2(mois.ca - mois.cout - ch - pe) };
    out.dettes = r2(get('SELECT COALESCE(SUM(solde),0) AS s FROM suppliers').s);
    out.tresorerie = r2(get("SELECT COALESCE(SUM(CASE WHEN sens='in' THEN montant ELSE -montant END),0) AS t FROM ledger").t);
    out.valeur_stock = r2(get('SELECT COALESCE(SUM(quantite*prix_achat),0) AS v FROM lots WHERE quantite>0').v);
  }
  return out;
});

// ---------- HTTP ----------
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (c) => { s += c; if (s.length > 2e6) { reject(new HttpError(413, 'Requête trop volumineuse')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new HttpError(400, 'JSON invalide')); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    if (url.pathname.startsWith('/api/')) {
      const r = routes.map((x) => ({ x, m: x.re.exec(url.pathname) })).find((o) => o.m && o.x.method === req.method);
      if (!r) return send(404, { error: 'Route inconnue' });
      const params = Object.fromEntries(r.x.keys.map((k, i) => [k, decodeURIComponent(r.m[i + 1])]));
      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      let user = null;
      if (r.x.roles !== false) {
        user = token && get('SELECT u.id,u.nom,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND u.actif=1', token);
        if (!user) throw new HttpError(401, 'Non authentifié');
        if (r.x.roles && !r.x.roles.includes(user.role)) throw new HttpError(403, 'Accès refusé');
      }
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
      return send(200, await r.x.handler({ params, query: Object.fromEntries(url.searchParams), body, user, token }));
    }
    let file = path.normalize(path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUB, 'index.html');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: e.message });
    console.error(e); send(500, { error: 'Erreur interne du serveur' });
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`Pharmacie d'Aleg → http://localhost:${PORT}  (admin / admin1234)`));
module.exports = { server, db };
