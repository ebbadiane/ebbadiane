process.env.DB_PATH = ':memory:';
const test = require('node:test'), assert = require('node:assert');
const { server } = require('../server.js');
let base, tok;
const call = async (m, p, b, t = tok) => {
  const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { s: r.status, j: await r.json() };
};
test.before(async () => { await new Promise((r) => server.listen(0, r)); base = 'http://localhost:' + server.address().port; });
test.after(() => server.close());

test('flux complet : achat, vente FEFO, crédit, finances', async () => {
  assert.equal((await call('GET', '/api/produits', null, null)).s, 401);
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'x' })).s, 401);
  tok = (await call('POST', '/api/login', { username: 'admin', password: 'admin1234' })).j.token;
  const pid = (await call('POST', '/api/produits', { nom: 'Paracétamol 500mg', prix_vente: 100, stock_min: 5 })).j.id;
  const sid = (await call('POST', '/api/fournisseurs', { nom: 'Grossiste Nouakchott' })).j.id;
  const cid = (await call('POST', '/api/clients', { nom: 'Mohamed' })).j.id;
  const exp = (y) => `${new Date().getFullYear() + y}-06-30`;
  // 2 lots : le plus proche doit sortir en premier ; 100 payés sur 1000 → dette fournisseur 900
  let r = await call('POST', '/api/achats', { supplier_id: sid, paye: 100, mode: 'Espèces', items: [
    { product_id: pid, quantite: 10, prix_achat: 50, expiration: exp(2), numero_lot: 'B' },
    { product_id: pid, quantite: 10, prix_achat: 40, expiration: exp(1), numero_lot: 'A' }] });
  assert.equal(r.j.total, 900);
  assert.equal((await call('GET', '/api/fournisseurs')).j[0].solde, 800);
  // vente de 12 : 10 du lot A (40) + 2 du lot B (50) → coût 500
  r = await call('POST', '/api/ventes', { items: [{ product_id: pid, quantite: 12 }], paye: 1000, customer_id: cid, mode: 'Bankily' });
  assert.equal(r.j.total, 1200); assert.equal(r.j.reste, 200);
  assert.equal((await call('GET', '/api/clients')).j[0].solde, 200);
  assert.equal((await call('GET', '/api/produits')).j[0].stock, 8);
  assert.equal((await call('POST', '/api/ventes', { items: [{ product_id: pid, quantite: 9 }] })).s, 400); // stock insuffisant
  assert.equal((await call('POST', '/api/ventes', { items: [{ product_id: pid, quantite: 1 }], paye: 0 })).s, 400); // crédit sans client
  assert.equal((await call('POST', '/api/reglements', { type: 'client', id: cid, montant: 200, mode: 'Espèces' })).s, 200);
  assert.equal((await call('POST', '/api/reglements', { type: 'client', id: cid, montant: 1 })).s, 400);
  await call('POST', '/api/finance/mouvements', { type: 'depense', categorie: 'Loyer', montant: 150 });
  const rap = (await call('GET', '/api/finance/rapport')).j;
  assert.equal(rap.ventes.ca, 1200); assert.equal(rap.marge_brute, 700); assert.equal(rap.charges, 150); assert.equal(rap.resultat_net, 550);
  // trésorerie : +1000 +200 −100 −150
  assert.equal(rap.flux.net, 950);
  const dash = (await call('GET', '/api/dashboard')).j;
  assert.equal(dash.tresorerie, 950); assert.equal(dash.dettes, 800); assert.equal(dash.creances, 0);
});

test('droits du caissier', async () => {
  await call('POST', '/api/users', { username: 'caisse', nom: 'Caisse', role: 'caissier', password: 'secret1' });
  const t = (await call('POST', '/api/login', { username: 'caisse', password: 'secret1' })).j.token;
  assert.equal((await call('GET', '/api/finance/rapport', null, t)).s, 403);
  assert.equal((await call('GET', '/api/users', null, t)).s, 403);
  assert.equal((await call('GET', '/api/dashboard', null, t)).j.tresorerie, undefined);
});
