// Données de démonstration : node seed.js  (ne fait rien si des produits existent déjà)
const { db } = require('./server.js');
if (db.prepare('SELECT 1 FROM products').get()) { console.log('Produits déjà présents — rien à faire.'); process.exit(0); }
const P = [
  ['Doliprane', 'Paracétamol', 'Comprimé', '500 mg', 'Antalgique', 60, 100, 20, 0], ['Efferalgan', 'Paracétamol', 'Comprimé', '1 g', 'Antalgique', 90, 150, 20, 0],
  ['Amoxicilline', 'Amoxicilline', 'Gélule', '500 mg', 'Antibiotique', 150, 250, 15, 1], ['Augmentin', 'Amoxicilline + Ac. clavulanique', 'Comprimé', '1 g', 'Antibiotique', 600, 900, 10, 1],
  ['Coartem', 'Artéméther + Luméfantrine', 'Comprimé', '20/120 mg', 'Antipaludique', 250, 400, 20, 0], ['Artesunate', 'Artésunate', 'Solution injectable', '60 mg', 'Antipaludique', 300, 450, 10, 1],
  ['SRO', 'Sels de réhydratation orale', 'Sachet', '', 'Diarrhée', 20, 40, 30, 0], ['Ibuprofène', 'Ibuprofène', 'Comprimé', '400 mg', 'Anti-inflammatoire', 80, 140, 15, 0],
  ['Oméprazole', 'Oméprazole', 'Gélule', '20 mg', 'Gastro-entérologie', 100, 180, 10, 0], ['Metformine', 'Metformine', 'Comprimé', '850 mg', 'Antidiabétique', 90, 160, 15, 1],
  ['Amlodipine', 'Amlodipine', 'Comprimé', '5 mg', 'Cardiologie', 70, 130, 15, 1], ['Salbutamol', 'Salbutamol', 'Autre', '100 µg', 'Asthme', 400, 650, 5, 1],
];
const ins = db.prepare('INSERT INTO products(nom,dci,forme,dosage,categorie,prix_achat,prix_vente,stock_min,ordonnance) VALUES(?,?,?,?,?,?,?,?,?)');
const lot = db.prepare('INSERT INTO lots(product_id,numero,expiration,quantite,prix_achat,date_entree) VALUES(?,?,?,?,?,date(\'now\'))');
const y = new Date().getFullYear();
P.forEach((p, i) => { const id = Number(ins.run(...p).lastInsertRowid); lot.run(id, `L${i + 1}A`, `${y + 1}-${String((i % 12) + 1).padStart(2, '0')}-28`, 40 + i * 5, p[5]); });
db.prepare("INSERT INTO suppliers(nom,telephone,adresse) VALUES('Grossiste répartiteur Nouakchott','+222 00 00 00 00','Nouakchott')").run();
db.prepare("INSERT INTO customers(nom,telephone) VALUES('Client exemple','+222 00 00 00 01')").run();
console.log('Données de démonstration créées.');
