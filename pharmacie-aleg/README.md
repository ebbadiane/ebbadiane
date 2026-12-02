# Pharmacie d'Aleg — application de gestion

Application web de gestion d'une pharmacie à Aleg (Mauritanie), en français, devise **MRU** (ouguiya).
Sans dépendance externe : Node.js ≥ 22.13 + SQLite intégré. Fonctionne sur un simple PC en local (réseau local), sans Internet.

## Démarrage
```
npm run seed    # (optionnel) médicaments de démonstration
npm start       # http://localhost:3000
```
Connexion initiale : `admin` / `admin1234` — **à changer immédiatement** (clic sur votre nom en haut à droite).
Les données sont dans `data/pharmacie.db` : sauvegardez régulièrement ce fichier.

## Fonctions
- **Caisse** : recherche rapide, panier, remise, paiement Espèces / Bankily / Masrvi / Sedad / Virement, **vente à crédit** (dette client), ticket imprimable.
- **Stock** : produits (DCI, forme, dosage, ordonnance), **lots avec date de péremption**, sortie **FEFO** (le lot qui expire en premier part en premier), alertes stock bas / péremption à 90 jours, retrait des périmés (enregistré en perte).
- **Approvisionnement** : réception de commandes par lot, paiement partiel → **dette fournisseur**.
- **Finances** : journal de caisse, dépenses par catégorie (loyer, salaires…), apports et prélèvements, règlement des dettes clients/fournisseurs, **compte de résultat** (CA, marge brute, charges, pertes, résultat net), trésorerie par mode de paiement, tableau de bord.
- **Utilisateurs et rôles** : `admin`, `pharmacien`, `caissier` (le caissier ne voit ni les finances, ni les prix d'achat, et ne peut pas modifier les prix de vente).

## Tests
`npm test`

## Limites / à valider localement
Les règles fiscales (TVA, impôts) et la réglementation pharmaceutique mauritanienne (registre des stupéfiants, etc.) ne sont pas gérées : à faire valider par le pharmacien et l'expert-comptable.
