'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(Number(n) || 0) + ' MRU';
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';
let S = { token: localStorage.tok || '', user: null, cfg: null, cart: [] };

async function api(method, url, body) {
  const r = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && S.user) { logout(true); throw new Error('Session expirée'); }
  if (!r.ok) throw new Error(j.error || 'Erreur');
  return j;
}
const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { alert(e.message); } };

// ---- Formulaire modal : fields = [{k,label,type,value,options,req}] ----
function form(title, fields, onOk, okLabel = 'Enregistrer') {
  const d = $('#dlg');
  d.innerHTML = `<h3>${esc(title)}</h3><form method="dialog">${fields.map((f) => `<label>${esc(f.label)}</label>` + (f.type === 'select'
    ? `<select name="${f.k}" style="width:100%">${f.options.map((o) => `<option value="${esc(o[0] ?? o)}" ${(o[0] ?? o) == f.value ? 'selected' : ''}>${esc(o[1] ?? o)}</option>`).join('')}</select>`
    : f.type === 'check' ? `<input type="checkbox" name="${f.k}" ${f.value ? 'checked' : ''}>`
    : `<input name="${f.k}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.step ? `step="${f.step}"` : ''} style="width:100%">`)).join('')}
    <p class="err" id="fe"></p><div class="row" style="justify-content:flex-end"><button class="btn s" value="x" formnovalidate>Annuler</button><button class="btn" id="fo">${okLabel}</button></div></form>`;
  $('#fo').onclick = async (e) => {
    e.preventDefault();
    const v = {};
    fields.forEach((f) => { const el = d.querySelector(`[name="${f.k}"]`); v[f.k] = f.type === 'check' ? el.checked : el.value; });
    try { await onOk(v); d.close(); } catch (er) { $('#fe').textContent = er.message; }
  };
  d.showModal();
}

// ---- Authentification ----
async function boot() {
  try { S.cfg = await api('GET', '/config'); S.user = S.token ? await api('GET', '/me') : null; } catch { S.user = null; }
  if (!S.user) { $('#app').style.display = 'none'; $('#login').style.display = ''; return; }
  $('#login').style.display = 'none'; $('#app').style.display = 'block';
  S.cfg.cats = []; renderNav(); route();
}
$('#lb').onclick = async () => {
  try { const r = await api('POST', '/login', { username: $('#lu').value, password: $('#lp').value }); S.token = localStorage.tok = r.token; boot(); }
  catch (e) { $('#le').textContent = e.message; }
};
$('#lp').onkeydown = (e) => e.key === 'Enter' && $('#lb').click();
function logout(silent) { if (!silent) api('POST', '/logout').catch(() => {}); S.token = localStorage.tok = ''; S.user = null; S.cart = []; boot(); }

// ---- Navigation ----
const PAGES = {
  dashboard: ['Tableau de bord', null, pDashboard], caisse: ['Caisse', null, pCaisse], produits: ['Stock', null, pProduits],
  achats: ['Approvisionnement', ['admin', 'pharmacien'], pAchats], tiers: ['Clients / Fournisseurs', null, pTiers],
  finances: ['Finances', ['admin', 'pharmacien'], pFinances], users: ['Utilisateurs', ['admin'], pUsers],
};
function renderNav() {
  const cur = location.hash.slice(1) || 'dashboard';
  $('#nav').innerHTML = '<b>🏥 Pharmacie d\'Aleg</b>' + Object.entries(PAGES).filter(([, p]) => !p[1] || p[1].includes(S.user.role))
    .map(([k, p]) => `<a href="#${k}" class="${k === cur ? 'on' : ''}">${p[0]}</a>`).join('') +
    `<span class="sp"></span><a href="#" id="pw">${esc(S.user.nom)} (${S.user.role})</a><a href="#" id="lo">Déconnexion</a>`;
  $('#lo').onclick = (e) => { e.preventDefault(); logout(); };
  $('#pw').onclick = (e) => { e.preventDefault(); form('Changer le mot de passe', [{ k: 'ancien', label: 'Ancien mot de passe', type: 'password' }, { k: 'nouveau', label: 'Nouveau (6 car. min.)', type: 'password' }],
    async (v) => { await api('POST', '/password', v); alert('Mot de passe modifié'); }); };
}
async function route() {
  if (!S.user) return;
  renderNav();
  const p = PAGES[location.hash.slice(1) || 'dashboard'] || PAGES.dashboard;
  if (p[1] && !p[1].includes(S.user.role)) { location.hash = 'dashboard'; return; }
  $('#main').innerHTML = '<p class="muted">Chargement…</p>';
  try { await p[2]($('#main')); } catch (e) { $('#main').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
window.onhashchange = route;

const table = (head, rows, cls = []) => `<div class="tw"><table><tr>${head.map((h, i) => `<th class="${cls[i] || ''}">${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${cls[i] || ''}">${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}" class="muted">Aucune donnée</td></tr>`}</table></div>`;
const kpi = (l, v, c = '') => `<div class="kpi ${c}"><small>${l}</small><div>${v}</div></div>`;

// ---- Tableau de bord ----
async function pDashboard(el) {
  const d = await api('GET', '/dashboard'), g = S.user.role !== 'caissier';
  const max = Math.max(1, ...d.ventes_14j.map((v) => v.ca));
  el.innerHTML = `<h2>Tableau de bord</h2><div class="grid">
    ${kpi('Ventes du jour', fmt(d.ventes_jour.ca) + ` <small>(${d.ventes_jour.nb} ventes)</small>`)}
    ${g ? kpi('Chiffre d\'affaires du mois', fmt(d.mois.ca)) + kpi('Marge brute du mois', fmt(d.mois.marge)) + kpi('Résultat net du mois', fmt(d.mois.resultat), d.mois.resultat < 0 ? 'warn' : 'ok') + kpi('Trésorerie', fmt(d.tresorerie), d.tresorerie < 0 ? 'warn' : 'ok') + kpi('Valeur du stock (achat)', fmt(d.valeur_stock)) + kpi('Dettes fournisseurs', fmt(d.dettes), d.dettes ? 'warn' : '') : ''}
    ${kpi('Créances clients', fmt(d.creances), d.creances ? 'warn' : '')}
    ${kpi('Produits en rupture / stock bas', d.rupture, d.rupture ? 'warn' : '')}
    ${kpi('Expirent sous 90 jours', d.a_expirer, d.a_expirer ? 'warn' : '')}
    ${kpi('Lots périmés en stock', d.perimes, d.perimes ? 'warn' : '')}</div>
  <div class="card"><h3>Ventes des 14 derniers jours</h3><div class="bars" style="margin-bottom:26px">${d.ventes_14j.map((v) => `<div style="height:${(v.ca / max) * 100}%" title="${v.date} : ${fmt(v.ca)}"><span>${v.date.slice(8)}</span></div>`).join('') || '<span class="muted">Pas encore de ventes</span>'}</div></div>
  <div class="card"><h3>Top produits (30 jours)</h3>${table(['Produit', 'Qté vendue', 'CA'], d.top_produits.map((p) => [esc(p.nom), p.qte, fmt(p.ca)]), ['', 'n', 'n'])}</div>`;
}

// ---- Caisse ----
async function pCaisse(el) {
  const clients = await api('GET', '/clients');
  el.innerHTML = `<h2>Caisse</h2><div class="pos"><div class="card"><input id="q" placeholder="Rechercher un médicament (nom, DCI)…" style="width:100%" autofocus><div id="res" style="margin-top:10px"></div></div>
  <div class="card"><h3>Panier</h3><div id="cart"></div>
  <label>Client (obligatoire pour un crédit)</label><div class="row"><select id="cl"><option value="">— Client de passage —</option>${clients.map((c) => `<option value="${c.id}">${esc(c.nom)}${c.solde ? ' (doit ' + fmt(c.solde) + ')' : ''}</option>`).join('')}</select><button class="btn s" id="ncl">+</button></div>
  <div class="row"><div><label>Remise (MRU)</label><input id="rm" type="number" min="0" value="0"></div><div><label>Mode</label><select id="md">${S.cfg.modes.map((m) => `<option>${m}</option>`).join('')}</select></div></div>
  <label>Montant encaissé (moins que le total = crédit)</label><input id="pa" type="number" min="0" style="width:100%">
  <p class="big" id="tot"></p><p class="err" id="ce"></p><button class="btn" id="ok" style="width:100%">Valider la vente</button></div></div>`;
  const drawCart = () => {
    const sub = S.cart.reduce((s, i) => s + i.q * i.prix, 0), rem = Math.min(+$('#rm').value || 0, sub);
    $('#cart').innerHTML = table(['Produit', 'Qté', 'Total', ''], S.cart.map((i, n) => [esc(i.nom), `<input type="number" min="1" max="${i.stock}" value="${i.q}" style="width:60px" data-q="${n}">`, fmt(i.q * i.prix), `<button class="btn d" data-x="${n}">×</button>`]), ['', '', 'n', '']);
    $('#tot').textContent = 'Total : ' + fmt(sub - rem); $('#pa').placeholder = sub - rem;
    $('#cart').querySelectorAll('[data-q]').forEach((e) => e.onchange = () => { S.cart[e.dataset.q].q = Math.max(1, Math.min(+e.value || 1, S.cart[e.dataset.q].stock)); drawCart(); });
    $('#cart').querySelectorAll('[data-x]').forEach((e) => e.onclick = () => { S.cart.splice(e.dataset.x, 1); drawCart(); });
  };
  let t, found = [];
  const search = safe(async () => {
    found = await api('GET', '/produits?q=' + encodeURIComponent($('#q').value));
    $('#res').innerHTML = table(['Produit', 'Stock', 'Prix', ''], found.slice(0, 30).map((p, n) => [`${esc(p.nom)} <small class="muted">${esc(p.dosage || '')} ${esc(p.forme || '')}</small>${p.ordonnance ? ' <span class="tag o">ordonnance</span>' : ''}`, p.stock, fmt(p.prix_vente), p.stock > 0 ? `<button class="btn s" data-a="${n}">Ajouter</button>` : '<span class="tag r">rupture</span>']), ['', 'n', 'n', '']);
    $('#res').querySelectorAll('[data-a]').forEach((b) => b.onclick = () => { const p = found[b.dataset.a], l = S.cart.find((i) => i.id === p.id); if (l) l.q = Math.min(l.q + 1, p.stock); else S.cart.push({ id: p.id, nom: p.nom, prix: p.prix_vente, q: 1, stock: p.stock }); drawCart(); });
  });
  $('#q').oninput = () => { clearTimeout(t); t = setTimeout(search, 200); };
  $('#rm').oninput = drawCart;
  $('#ncl').onclick = () => form('Nouveau client', [{ k: 'nom', label: 'Nom' }, { k: 'telephone', label: 'Téléphone' }, { k: 'assurance', label: 'Assurance (optionnel)' }], async (v) => { await api('POST', '/clients', v); pCaisse(el); });
  $('#ok').onclick = safe(async () => {
    $('#ce').textContent = '';
    try {
      const r = await api('POST', '/ventes', { items: S.cart.map((i) => ({ product_id: i.id, quantite: i.q })), customer_id: $('#cl').value || null, remise: +$('#rm').value || 0, mode: $('#md').value, paye: $('#pa').value === '' ? undefined : +$('#pa').value });
      S.cart = []; printTicket(await api('GET', '/ventes/' + r.id)); pCaisse(el);
    } catch (e) { $('#ce').textContent = e.message; }
  });
  drawCart(); search();
}
function printTicket(s) {
  $('#ticket').innerHTML = `<div style="text-align:center"><b>PHARMACIE D'ALEG</b><br>Aleg, Mauritanie<br>Ticket n°${s.id} — ${s.date} ${s.heure || ''}</div><hr>
  ${s.items.map((i) => `${esc(i.nom)}<br>&nbsp;&nbsp;${i.quantite} x ${i.prix_unitaire} = ${i.quantite * i.prix_unitaire}`).join('<br>')}<hr>
  ${s.remise ? `Remise : ${s.remise}<br>` : ''}<b>TOTAL : ${fmt(s.total)}</b><br>Payé (${esc(s.mode || '-')}) : ${fmt(s.paye)}<br>${s.total > s.paye ? `Reste dû : ${fmt(s.total - s.paye)}<br>` : ''}<div style="text-align:center">Merci de votre visite</div>`;
  setTimeout(() => window.print(), 100);
}

// ---- Stock ----
const FORMES = ['Comprimé', 'Gélule', 'Sirop', 'Solution injectable', 'Pommade / Crème', 'Suppositoire', 'Collyre', 'Sachet', 'Autre'];
async function pProduits(el) {
  const g = S.user.role !== 'caissier';
  el.innerHTML = `<h2>Stock</h2><div class="card"><div class="row"><input id="q" placeholder="Rechercher…"><select id="f"><option value="">Tous les produits</option><option value="bas">Stock bas / rupture</option><option value="exp">Péremption proche / périmés</option></select>${g ? '<button class="btn" id="np">+ Nouveau produit</button>' : ''}</div></div><div class="card" id="list"></div>`;
  const edit = (p = {}) => form(p.id ? 'Modifier le produit' : 'Nouveau produit', [
    { k: 'nom', label: 'Nom commercial', value: p.nom }, { k: 'dci', label: 'DCI (principe actif)', value: p.dci }, { k: 'forme', label: 'Forme', type: 'select', options: FORMES, value: p.forme },
    { k: 'dosage', label: 'Dosage', value: p.dosage }, { k: 'categorie', label: 'Catégorie (antibiotique, antalgique…)', value: p.categorie },
    { k: 'prix_achat', label: 'Prix d\'achat (MRU)', type: 'number', value: p.prix_achat ?? 0 }, { k: 'prix_vente', label: 'Prix de vente (MRU)', type: 'number', value: p.prix_vente },
    { k: 'stock_min', label: 'Seuil d\'alerte', type: 'number', value: p.stock_min ?? 5 }, { k: 'ordonnance', label: 'Sur ordonnance', type: 'check', value: p.ordonnance }],
    async (v) => { await api(p.id ? 'PUT' : 'POST', '/produits' + (p.id ? '/' + p.id : ''), v); load(); });
  const load = safe(async () => {
    const rows = await api('GET', `/produits?q=${encodeURIComponent($('#q').value)}&filtre=${$('#f').value}`), lim = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
    $('#list').innerHTML = table(['Produit', 'Forme', 'Stock', 'Prochaine exp.', g ? 'Achat' : '', 'Vente', ''], rows.map((p) => [
      `${esc(p.nom)} <small class="muted">${esc(p.dosage || '')}</small>${p.dci ? `<br><small class="muted">${esc(p.dci)}</small>` : ''}`, esc(p.forme || ''),
      `<span class="tag ${p.stock <= 0 ? 'r' : p.stock <= p.stock_min ? 'o' : ''}">${p.stock}</span>${p.stock_perime ? ` <span class="tag r">${p.stock_perime} périmés</span>` : ''}`,
      p.prochaine_exp ? `<span class="${p.prochaine_exp <= lim ? 'tag o' : ''}">${p.prochaine_exp}</span>` : '—', g ? fmt(p.prix_achat) : '', fmt(p.prix_vente),
      `<button class="btn s" data-l="${p.id}">Lots</button>${g ? ` <button class="btn s" data-e="${p.id}">✎</button>` : ''}`]), ['', '', 'n', '', 'n', 'n', '']);
    $('#list').querySelectorAll('[data-e]').forEach((b) => b.onclick = () => edit(rows.find((p) => p.id == b.dataset.e)));
    $('#list').querySelectorAll('[data-l]').forEach((b) => b.onclick = safe(async () => {
      const lots = await api('GET', `/produits/${b.dataset.l}/lots`), d = $('#dlg'), now = today();
      d.innerHTML = `<h3>Lots en stock</h3>${table(['N° lot', 'Expiration', 'Qté', ''], lots.map((l) => [esc(l.numero || '—'), `<span class="${l.expiration < now ? 'tag r' : ''}">${l.expiration}</span>`, l.quantite, g ? `<button class="btn d" data-p="${l.id}">Retirer</button>` : '']), ['', '', 'n', ''])}<p class="muted">« Retirer » enregistre une perte (casse / péremption) dans le compte de résultat.</p><button class="btn s" onclick="$('#dlg').close()">Fermer</button>`;
      d.querySelectorAll('[data-p]').forEach((x) => x.onclick = () => { const l = lots.find((o) => o.id == x.dataset.p); d.close(); form('Retirer du stock', [{ k: 'quantite', label: 'Quantité (max ' + l.quantite + ')', type: 'number', value: l.quantite }, { k: 'motif', label: 'Motif', value: l.expiration < now ? 'Péremption' : 'Casse' }], async (v) => { await api('POST', `/lots/${l.id}/perte`, v); load(); }); });
      d.showModal();
    }));
  });
  $('#q').oninput = load; $('#f').onchange = load; if (g) $('#np').onclick = () => edit(); load();
}

// ---- Approvisionnement ----
async function pAchats(el) {
  const [fr, prods, achats] = await Promise.all([api('GET', '/fournisseurs'), api('GET', '/produits'), api('GET', '/achats')]);
  let lines = [];
  el.innerHTML = `<h2>Approvisionnement</h2><div class="card"><h3>Nouvelle réception</h3><div class="row"><div><label>Fournisseur</label><select id="fs">${fr.map((f) => `<option value="${f.id}">${esc(f.nom)}</option>`).join('')}</select></div><div><label>N° facture / BL</label><input id="ref"></div><div><label>Date</label><input id="dt" type="date" value="${today()}"></div></div>
  <label>Ajouter un produit</label><div class="row"><select id="ap">${prods.map((p) => `<option value="${p.id}">${esc(p.nom)} ${esc(p.dosage || '')}</option>`).join('')}</select>
  <input id="aq" type="number" min="1" placeholder="Quantité"><input id="apa" type="number" min="0" placeholder="Prix d'achat unitaire"><input id="apv" type="number" min="0" placeholder="Nouveau prix de vente (opt.)"><input id="al" placeholder="N° de lot"><input id="ae" type="date" title="Expiration"><button class="btn s" id="aa">Ajouter</button></div>
  <div id="ls" style="margin-top:10px"></div><div class="row"><div><label>Montant payé maintenant (le reste = dette fournisseur)</label><input id="pp" type="number" min="0"></div><div><label>Mode</label><select id="pm">${S.cfg.modes.map((m) => `<option>${m}</option>`).join('')}</select></div><button class="btn" id="sv">Enregistrer</button></div><p class="err" id="ae2"></p></div>
  <div class="card"><h3>Historique</h3>${table(['N°', 'Date', 'Fournisseur', 'Réf.', 'Total', 'Payé'], achats.map((a) => [a.id, a.date, esc(a.fournisseur), esc(a.reference || ''), fmt(a.total), fmt(a.paye)]), ['', '', '', '', 'n', 'n'])}</div>`;
  const draw = () => { const t = lines.reduce((s, l) => s + l.quantite * l.prix_achat, 0); $('#ls').innerHTML = table(['Produit', 'Lot', 'Exp.', 'Qté', 'PU', 'Total', ''], lines.map((l, n) => [esc(l.nom), esc(l.numero_lot), l.expiration, l.quantite, l.prix_achat, fmt(l.quantite * l.prix_achat), `<button class="btn d" data-x="${n}">×</button>`]), ['', '', '', 'n', 'n', 'n', '']) + `<p class="big">Total : ${fmt(t)}</p>`; $('#pp').placeholder = t; $('#ls').querySelectorAll('[data-x]').forEach((b) => b.onclick = () => { lines.splice(b.dataset.x, 1); draw(); }); };
  $('#aa').onclick = () => { const q = +$('#aq').value, pa = $('#apa').value; if (!q || pa === '' || !$('#ae').value) return ($('#ae2').textContent = 'Quantité, prix d\'achat et expiration requis'); $('#ae2').textContent = ''; lines.push({ product_id: +$('#ap').value, nom: $('#ap').selectedOptions[0].text, quantite: q, prix_achat: +pa, prix_vente: +$('#apv').value || undefined, numero_lot: $('#al').value, expiration: $('#ae').value }); ['aq', 'apa', 'apv', 'al'].forEach((i) => $('#' + i).value = ''); draw(); };
  $('#sv').onclick = safe(async () => { try { await api('POST', '/achats', { supplier_id: +$('#fs').value, reference: $('#ref').value, date: $('#dt').value, items: lines, paye: $('#pp').value === '' ? undefined : +$('#pp').value, mode: $('#pm').value }); pAchats(el); } catch (e) { $('#ae2').textContent = e.message; } });
  draw();
}

// ---- Clients / Fournisseurs ----
async function pTiers(el) {
  const g = S.user.role !== 'caissier';
  const [cl, fr] = await Promise.all([api('GET', '/clients'), g ? api('GET', '/fournisseurs') : []]);
  const pay = (type, e) => form(`Règlement — ${e.nom}`, [{ k: 'montant', label: `Montant (dû : ${e.solde})`, type: 'number', value: e.solde }, { k: 'mode', label: 'Mode', type: 'select', options: S.cfg.modes }], async (v) => { await api('POST', '/reglements', { type, id: e.id, montant: +v.montant, mode: v.mode }); pTiers(el); });
  const block = (title, type, rows, extra) => `<div class="card"><div class="row"><h3 style="flex:1">${title}</h3>${type === 'fournisseur' && !g ? '' : `<button class="btn" data-n="${type}">+ Ajouter</button>`}</div>${table(['Nom', 'Téléphone', extra, 'Solde dû', ''], rows.map((e) => [esc(e.nom), esc(e.telephone || ''), esc(e.assurance || e.adresse || ''), `<span class="${e.solde ? 'tag r' : ''}">${fmt(e.solde)}</span>`, e.solde > 0 ? `<button class="btn s" data-p="${type}:${e.id}">Régler</button>` : '']), ['', '', '', 'n', ''])}</div>`;
  el.innerHTML = '<h2>Clients et fournisseurs</h2>' + block('Clients', 'client', cl, 'Assurance') + (g ? block('Fournisseurs', 'fournisseur', fr, 'Adresse') : '');
  el.querySelectorAll('[data-n]').forEach((b) => b.onclick = () => { const c = b.dataset.n === 'client', x = c ? 'assurance' : 'adresse'; form(c ? 'Nouveau client' : 'Nouveau fournisseur', [{ k: 'nom', label: 'Nom' }, { k: 'telephone', label: 'Téléphone' }, { k: x, label: c ? 'Assurance' : 'Adresse' }], async (v) => { await api('POST', c ? '/clients' : '/fournisseurs', v); pTiers(el); }); });
  el.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => { const [t, id] = b.dataset.p.split(':'); pay(t, (t === 'client' ? cl : fr).find((e) => e.id == id)); });
}

// ---- Finances ----
async function pFinances(el) {
  const cats = (await api('GET', '/finance/categories')).depenses;
  el.innerHTML = `<h2>Finances</h2><div class="card"><div class="row"><div><label>Du</label><input id="fd" type="date" value="${monthStart()}"></div><div><label>Au</label><input id="ft" type="date" value="${today()}"></div><button class="btn s" id="go">Actualiser</button>
  <button class="btn" id="dep">+ Dépense</button><button class="btn s" id="apt">+ Apport</button><button class="btn s" id="ret">+ Prélèvement</button></div></div><div id="rep"></div>`;
  const load = safe(async () => {
    const q = `from=${$('#fd').value}&to=${$('#ft').value}`, [r, j] = await Promise.all([api('GET', '/finance/rapport?' + q), api('GET', '/finance/journal?' + q)]);
    $('#rep').innerHTML = `<div class="grid">${kpi('Chiffre d\'affaires', fmt(r.ventes.ca))}${kpi('Marge brute', fmt(r.marge_brute) + ` <small>(${r.taux_marge}%)</small>`)}${kpi('Charges', fmt(r.charges))}${kpi('Pertes (casse/péremption)', fmt(r.pertes))}${kpi('Résultat net', fmt(r.resultat_net), r.resultat_net < 0 ? 'warn' : 'ok')}${kpi('Flux net de trésorerie', fmt(r.flux.net), r.flux.net < 0 ? 'warn' : 'ok')}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))"><div class="card"><h3>Compte de résultat</h3>${table(['Poste', 'Montant'], [['Ventes brutes', fmt(r.ventes.brut)], ['− Remises', fmt(r.ventes.remises)], ['= Chiffre d\'affaires', `<b>${fmt(r.ventes.ca)}</b>`], ['− Coût d\'achat des marchandises vendues', fmt(r.ventes.cout)], ['= Marge brute', `<b>${fmt(r.marge_brute)}</b>`], ...r.depenses.map((d) => ['− ' + esc(d.categorie), fmt(d.montant)]), ['− Pertes de stock', fmt(r.pertes)], ['= Résultat net', `<b>${fmt(r.resultat_net)}</b>`]], ['', 'n'])}</div>
    <div class="card"><h3>Trésorerie par mode (cumul total)</h3>${table(['Mode', 'Solde'], r.tresorerie_par_mode.map((m) => [esc(m.mode || '—'), fmt(m.solde)]), ['', 'n'])}<p class="muted">Entrées : ${fmt(r.flux.entrees)} — Sorties : ${fmt(r.flux.sorties)} (période)</p></div></div>
    <div class="card"><h3>Journal de caisse</h3>${table(['Date', 'Type', 'Libellé', 'Mode', 'Entrée', 'Sortie', ''], j.map((l) => [l.date, esc(l.categorie || l.ref_type), esc(l.description || ''), esc(l.mode || ''), l.sens === 'in' ? fmt(l.montant) : '', l.sens === 'out' ? fmt(l.montant) : '', S.user.role === 'admin' && ['depense', 'apport', 'retrait'].includes(l.ref_type) ? `<button class="btn d" data-d="${l.id}">×</button>` : '']), ['', '', '', '', 'n', 'n', ''])}</div>`;
    $('#rep').querySelectorAll('[data-d]').forEach((b) => b.onclick = safe(async () => { if (confirm('Supprimer ce mouvement ?')) { await api('DELETE', '/finance/mouvements/' + b.dataset.d); load(); } }));
  });
  const mv = (type, title, withCat) => () => form(title, [...(withCat ? [{ k: 'categorie', label: 'Catégorie', type: 'select', options: cats }] : []), { k: 'montant', label: 'Montant (MRU)', type: 'number' }, { k: 'mode', label: 'Mode', type: 'select', options: S.cfg.modes }, { k: 'date', label: 'Date', type: 'date', value: today() }, { k: 'description', label: 'Description' }], async (v) => { await api('POST', '/finance/mouvements', { ...v, type, montant: +v.montant }); load(); });
  $('#go').onclick = load; $('#dep').onclick = mv('depense', 'Nouvelle dépense', true); $('#apt').onclick = mv('apport', 'Apport de fonds / capital'); $('#ret').onclick = mv('retrait', 'Prélèvement du propriétaire'); load();
}

// ---- Utilisateurs ----
async function pUsers(el) {
  const us = await api('GET', '/users');
  el.innerHTML = `<h2>Utilisateurs</h2><div class="card"><div class="row"><h3 style="flex:1">Comptes</h3><button class="btn" id="nu">+ Nouvel utilisateur</button></div>${table(['Identifiant', 'Nom', 'Rôle', 'État', ''], us.map((u) => [esc(u.username), esc(u.nom), u.role, u.actif ? 'Actif' : '<span class="tag r">Désactivé</span>', `<button class="btn s" data-r="${u.id}">Mot de passe</button> <button class="btn s" data-a="${u.id}">${u.actif ? 'Désactiver' : 'Activer'}</button>`]))}</div>
  <p class="muted">Rôles : <b>admin</b> (tout), <b>pharmacien</b> (stock, achats, finances), <b>caissier</b> (caisse, consultation du stock, clients).</p>`;
  $('#nu').onclick = () => form('Nouvel utilisateur', [{ k: 'username', label: 'Identifiant' }, { k: 'nom', label: 'Nom complet' }, { k: 'role', label: 'Rôle', type: 'select', options: S.cfg.roles, value: 'caissier' }, { k: 'password', label: 'Mot de passe (6 car. min.)', type: 'password' }], async (v) => { await api('POST', '/users', v); pUsers(el); });
  el.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => form('Nouveau mot de passe', [{ k: 'password', label: 'Mot de passe', type: 'password' }], async (v) => { await api('PUT', '/users/' + b.dataset.r, v); alert('Modifié'); }));
  el.querySelectorAll('[data-a]').forEach((b) => b.onclick = safe(async () => { await api('PUT', '/users/' + b.dataset.a, { actif: us.find((u) => u.id == b.dataset.a).actif ? 0 : 1 }); pUsers(el); }));
}
boot();
