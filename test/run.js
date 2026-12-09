// Tests : node test/run.js   (aucune dépendance ; VS Code est simulé par test/mock-vscode.js)
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const Module = require('module');

// Redirige require('vscode') vers le simulateur
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'vscode') return path.join(__dirname, 'mock-vscode.js');
  return origResolve.call(this, request, ...rest);
};

const ROOT = path.join(__dirname, '..');
const EX = path.join(ROOT, 'examples');
const { parseRequirements } = require('../src/core/parser');
const { SpecModel } = require('../src/core/model');
const { compareSpecs, unifiedDiff, wordDiff } = require('../src/core/diff');
const { DEFAULT_OPTIONS } = require('../src/core/defaults');
const { extractText } = require('../src/extract');
const { documentXmlToText } = require('../src/extract/docx');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const VENDOR = path.join(ROOT, 'vendor', 'pdfjs');

test('PDF.js : ignore le worker d\'une autre extension (autre version de PDF.js)', async () => {
  // Simule une extension tierce ayant chargé une autre version de PDF.js dans le même processus
  const foreign = { WorkerMessageHandler: { setup() { throw new Error('worker étranger utilisé'); } }, marker: 'autre-extension' };
  globalThis.pdfjsWorker = foreign;
  const p = path.join(EX, 'TST_Navigation_v1.0.pdf');
  const t = await require('../src/extract/pdf').pdfjsToText(fs.readFileSync(p), VENDOR);
  assert.strictEqual(parseRequirements(t).requirements.length, 3);
  assert.strictEqual(globalThis.pdfjsWorker, foreign, 'la valeur de l\'autre extension doit être restaurée');
  delete globalThis.pdfjsWorker;
});

// ------------------------------------------------------------------ parseur
test('parseur : en-tête, texte, attributs, fin', () => {
  const r = parseRequirements([
    'Intro hors exigence',
    '[REQ-1/1] (Premier titre)',
    'Le système doit faire A.',
    'Voir REQ-2 et SYS-10.',
    'Priorité : Haute',
    'Statut: Validé',
    '[ReqEnd]',
    '[REQ-2/1] (Second)',
    'Texte',
    '[ReqEnd]'
  ].join('\n'));
  assert.strictEqual(r.requirements.length, 2);
  const [a] = r.requirements;
  assert.strictEqual(a.id, 'REQ-1');
  assert.strictEqual(a.title, 'Premier titre');
  assert.deepStrictEqual(a.textLines, ['Le système doit faire A.', 'Voir REQ-2 et SYS-10.']);
  assert.deepStrictEqual(a.attributes.map(x => [x.key, x.value]), [['Priorité', 'Haute'], ['Statut', 'Validé']]);
  assert.deepStrictEqual(a.occurrences.map(o => o.id), ['REQ-2', 'SYS-10']);
  assert.strictEqual(r.issues.length, 0);
});

test('attributs : texte sur plusieurs lignes', () => {
  const r = parseRequirements([
    '[R-1/1] (T)',
    'Le système doit :',
    '- démarrer en moins de 10 s ;',
    '- s\'arrêter proprement.',
    'Priorité: Haute',
    'Description: Le temps est mesuré',
    'depuis la mise sous tension',
    'jusqu\'à l\'affichage.',
    'Justification:',
    'Exigence contractuelle, voir SYS-001/2.',
    'Statut: Validé',
    '[ReqEnd]'
  ].join('\n')).requirements[0];
  assert.deepStrictEqual(r.textLines, ['Le système doit :', '- démarrer en moins de 10 s ;', '- s\'arrêter proprement.']);
  assert.deepStrictEqual(r.attributes.map(a => [a.key, a.value]), [
    ['Priorité', 'Haute'],
    ['Description', 'Le temps est mesuré\ndepuis la mise sous tension\njusqu\'à l\'affichage.'],
    ['Justification', 'Exigence contractuelle, voir SYS-001/2.'],
    ['Statut', 'Validé']
  ]);
  assert.deepStrictEqual(r.attributes[1].lines, [5, 6, 7]);
  // les références dans une ligne de continuation sont détectées
  assert.deepStrictEqual(r.occurrences.map(o => `${o.id}/${o.version}`), ['SYS-001/2']);
});

test('attributs sur plusieurs lignes : Word, tableau, PDF (PDF.js et pdftotext)', async () => {
  const expected = [
    ['MLA-001', [['Description', 'première ligne\ndeuxième ligne'], ['Statut', 'Validé']]],
    ['MLA-002', [['Description', 'première ligne\ndeuxième ligne'], ['Statut', 'Validé']]],
    ['MLA-003', [['Critère de validation', 'mesure au banc\nsur 3 essais'], ['Statut', 'Validé']]],
    ['MLA-004', [['Description', 'le seuil est fixé\nselon la règle suivante : 3 essais'], ['Statut', 'Validé']]],
    ['MLA-005', [['Description', 'première ligne\ndeuxième ligne'], ['Statut', 'Validé']]],
    ['MLA-006', [['Critères', 'les conditions suivantes\n- condition A\n- condition B'], ['Statut', 'Validé']]],
    ['MLA-007', [['Statut', 'Validé']]]
  ];
  const cases = [['attributes_multiline.docx', {}], ['attributes_multiline.pdf', { pdfEngine: 'pdfjs' }]];
  try { require('child_process').execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); cases.push(['attributes_multiline.pdf', { pdfEngine: 'pdftotext' }]); } catch { /* absent */ }
  for (const [f, o] of cases) {
    const reqs = parseRequirements(await extractText(path.join(__dirname, 'fixtures', f), { vendorDir: VENDOR, ...o })).requirements;
    assert.deepStrictEqual(reqs.map(r => [r.id, r.attributes.map(a => [a.key, a.value])]), expected, `${f} ${o.pdfEngine || ''}`);
    assert.deepStrictEqual(reqs[6].textLines, ['Texte.', 'Le système doit :', '- démarrer', '- s\'arrêter'], `${f} ${o.pdfEngine || ''}`);
  }
});

test('attributs : règles de reconnaissance', () => {
  const P = t => parseRequirements('[R-1/1] (T)\nTexte.\n' + t + '\n[ReqEnd]').requirements[0];
  // clé seule de 4 mots acceptée ; phrase d'introduction refusée
  assert.deepStrictEqual(P('Méthode de vérification retenue:\nTest au banc').attributes.map(a => a.key), ['Méthode de vérification retenue']);
  assert.deepStrictEqual(P('Il faut :\n- A\nStatut: Validé').attributes.map(a => a.key), ['Statut']);
  assert.deepStrictEqual(P('The system shall:\n- A\nStatut: Validé').attributes.map(a => a.key), ['Statut']);
  // suite de valeur commençant par une minuscule avec « : » ; nouvelle clé en majuscule
  assert.deepStrictEqual(P('Description: a\nvoir aussi : b\nStatut: Validé').attributes.map(a => [a.key, a.value]), [['Description', 'a\nvoir aussi : b'], ['Statut', 'Validé']]);
  // ligne de tableau à 3 colonnes : pas un attribut ; 2 colonnes (tabulation) : attribut
  assert.deepStrictEqual(P('Mode\tValeur\tUnité\nStatut\tValidé').attributes.map(a => a.key), ['Statut']);
  assert.ok(P('Mode\tValeur\tUnité\nStatut\tValidé').textLines.includes('Mode\tValeur\tUnité'));
});

test('attributs : liste de clés autorisées', () => {
  const t = '[R-1/1] (T)\nPremière ligne.\nRemarque : une phrase avec deux points.\nPriorité: Haute\n[ReqEnd]';
  assert.deepStrictEqual(parseRequirements(t).requirements[0].attributes.map(a => a.key), ['Remarque', 'Priorité']);
  const r = parseRequirements(t, { attributeKeys: ['priorité', 'Statut'] }).requirements[0];
  assert.deepStrictEqual(r.attributes.map(a => a.key), ['Priorité']);
  assert.deepStrictEqual(r.textLines, ['Première ligne.', 'Remarque : une phrase avec deux points.']);
});

test('attributs sur plusieurs lignes : comparaison', () => {
  const P = t => parseRequirements(t).requirements;
  const a = P('[R-1/1] (T)\nTexte.\nDescription: ligne un\nligne deux\nStatut: Validé\n[ReqEnd]');
  const b = P('[R-1/1] (T)\nTexte.\nDescription: ligne un ligne\ndeux\nStatut: Validé\n[ReqEnd]');
  const c = P('[R-1/2] (T)\nTexte.\nDescription: ligne un\nligne trois\nStatut: Validé\n[ReqEnd]');
  assert.strictEqual(compareSpecs(a, b).stats.unchanged, 1, 'retours à la ligne différents : identique');
  const res = compareSpecs(a, c);
  assert.deepStrictEqual(res.items[0].parts, ['version', 'attributs']);
  assert.ok(res.items[0].rows.some(r => r.type === 'add' && r.text === 'Description: ligne un ligne trois'));
});

test('notes « Note : <texte> » sur plusieurs lignes, distinctes des attributs', () => {
  const r = parseRequirements([
    '[R-1/1] (T)',
    'Le système doit démarrer.',
    'Note : la mesure exclut',
    'le temps d\'initialisation, voir SYS-001/2.',
    'Priorité: Haute',
    'NOTE: seconde note',
    'Statut: Validé',
    '[ReqEnd]'
  ].join('\n')).requirements[0];
  assert.deepStrictEqual(r.textLines, ['Le système doit démarrer.']);
  assert.deepStrictEqual(r.notes.map(n => [n.text, n.lines]), [
    ['la mesure exclut\nle temps d\'initialisation, voir SYS-001/2.', [2, 3]],
    ['seconde note', [5]]
  ]);
  assert.deepStrictEqual(r.attributes.map(a => [a.key, a.value]), [['Priorité', 'Haute'], ['Statut', 'Validé']]);
  assert.deepStrictEqual(r.occurrences.map(o => o.id), ['SYS-001']);
  // note juste après l'en-tête ; note avant le marqueur « Attributs : »
  const r2 = parseRequirements('[R-2/1] (T)\nNote : seule\nsur deux lignes.\n[ReqEnd]').requirements[0];
  assert.deepStrictEqual([r2.textLines, r2.notes.map(n => n.text)], [[], ['seule\nsur deux lignes.']]);
  const r3 = parseRequirements('[R-3/1] (T)\nTexte.\nNote : avant le marqueur\nAttributs :\nPriorité: Basse\n[ReqEnd]').requirements[0];
  assert.deepStrictEqual([r3.textLines, r3.notes.map(n => n.text), r3.attributes.map(a => a.key)], [['Texte.'], ['avant le marqueur'], ['Priorité']]);
  // désactivable : la note redevient un attribut « Note »
  const r4 = parseRequirements('[R-4/1] (T)\nTexte.\nNote : x\nPriorité: Basse\n[ReqEnd]', { notePattern: '' }).requirements[0];
  assert.deepStrictEqual([r4.notes, r4.attributes.map(a => a.key)], [[], ['Note', 'Priorité']]);
});

test('notes : comparaison', () => {
  const P = t => parseRequirements(t).requirements;
  const a = P('[R-1/1] (T)\nTexte.\nNote : une\nnote\nStatut: Validé\n[ReqEnd]');
  const b = P('[R-1/2] (T)\nTexte.\nNote : une note\nmodifiée\nStatut: Validé\n[ReqEnd]');
  const res = compareSpecs(a, b);
  assert.deepStrictEqual(res.items[0].parts, ['version', 'notes']);
  assert.ok(res.items[0].rows.some(r => r.type === 'add' && r.text === 'Note: une note modifiée'));
});

test('parseur : marqueur « Attributs : » et texte contenant « : »', () => {
  const r = parseRequirements('[A-1/1] (T)\nRemarque : le texte contient deux points.\nAttributs :\nPriorité : Basse\n[ReqEnd]');
  assert.deepStrictEqual(r.requirements[0].textLines, ['Remarque : le texte contient deux points.']);
  assert.deepStrictEqual(r.requirements[0].attributes.map(a => a.key), ['Priorité']);
});

test('parseur : fin manquante, fin orpheline, doublon', () => {
  const r = parseRequirements('[A-1/1] (Un)\ntexte\n[A-2/1] (Deux)\n[ReqEnd]\n[ReqEnd]\n[A-1/2] (Encore)\n[ReqEnd]');
  assert.strictEqual(r.requirements.length, 3);
  assert.deepStrictEqual(r.issues.map(i => i.code).sort(), ['duplicate', 'missing-end', 'orphan-end']);
});

test('parseur : regex personnalisées (format « REQ_12 - Titre » … « END »)', () => {
  const r = parseRequirements('REQ_12 - Mon titre\nTexte qui cite REQ_13.\n@prio: 1\nEND\n', {
    startPattern: '^(?<id>REQ_\\d+)\\s+-\\s+(?<title>.+)$',
    endPattern: '^END$',
    attributePattern: '^@(?<key>\\w+):\\s*(?<value>.+)$',
    referencePattern: '(?<id>REQ_\\d+)'
  });
  assert.strictEqual(r.requirements[0].id, 'REQ_12');
  assert.strictEqual(r.requirements[0].title, 'Mon titre');
  assert.deepStrictEqual(r.requirements[0].attributes.map(a => a.key), ['prio']);
  assert.deepStrictEqual(r.requirements[0].occurrences.map(o => o.id), ['REQ_13']);
});

test('parseur : regex invalide → erreur explicite', () => {
  assert.throws(() => parseRequirements('x', { startPattern: '([' }), /startPattern/);
});

test('parseur : identifiant coupé en fin de ligne (PDF)', () => {
  const r = parseRequirements('[T-1/1] (X)\nVérifie SRS-NAV-003 et SYS-\n002.\n[ReqEnd]');
  assert.deepStrictEqual(r.requirements[0].occurrences.map(o => o.id), ['SRS-NAV-003', 'SYS-002']);
});

test('defaults : package.json synchronisé avec src/configSchema.js', () => {
  const { SETTINGS } = require('../src/configSchema');
  const props = require('../package.json').contributes.configuration.properties;
  for (const s of SETTINGS) {
    assert.ok(props['specNav.' + s.key], 'manquant : ' + s.key);
    assert.deepStrictEqual(props['specNav.' + s.key].default, s.default, s.key);
    if (s.option) assert.deepStrictEqual(s.default, DEFAULT_OPTIONS[s.option], s.key);
  }
});

// ------------------------------------------------------------------ extraction
test('docx : paragraphes, tableaux, tabulations, texte supprimé ignoré', () => {
  const xml = '<w:document><w:body>' +
    '<w:p><w:r><w:t>[REQ-</w:t></w:r><w:r><w:t>1] Titre</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1"/></w:tabs></w:pPr><w:r><w:t>Clé</w:t></w:r><w:r><w:tab/><w:t>Valeur &amp; co</w:t></w:r></w:p>' +
    '<w:p><w:del><w:r><w:delText>supprimé</w:delText></w:r></w:del><w:r><w:t xml:space="preserve">gardé </w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Priorité</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Haute</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p/></w:body></w:document>';
  assert.deepStrictEqual(documentXmlToText(xml).split('\n'), ['[REQ-1] Titre', 'Clé\tValeur & co', 'gardé ', 'Priorité | Haute', '']);
});

const specs = {};
test('extraction des exemples Word et PDF (PDF.js)', async () => {
  for (const f of fs.readdirSync(EX).filter(f => /\.(docx|pdf)$/i.test(f))) {
    specs[f] = await extractText(path.join(EX, f), { vendorDir: VENDOR, pdfEngine: 'pdfjs' });
    assert.ok(specs[f].includes('[ReqEnd]'), f);
  }
  assert.ok(specs['SDD_Navigation_v1.0.pdf'].includes('[SDD-NAV-004/1] (Composant SecureStore)'));
});

test('extraction PDF via pdftotext (si installé)', async function () {
  try { require('child_process').execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { return 'ignoré (pdftotext absent)'; }
  const t = await extractText(path.join(EX, 'TST_Navigation_v1.0.pdf'), { vendorDir: VENDOR, pdfEngine: 'pdftotext' });
  assert.strictEqual(parseRequirements(t).requirements.length, 3);
  // pdftotext émet aussi des sauts de page : les en-têtes / pieds de page sont retirés de la même façon
  const h = await extractText(path.join(__dirname, 'fixtures', 'header_footer.pdf'), { vendorDir: VENDOR, pdfEngine: 'pdftotext' });
  assert.ok(!/DOC-SPEC-042/.test(h));
  assert.strictEqual(parseRequirements(h).requirements.length, 12);
});

test('en-têtes / pieds de page : lignes répétées retirées, marqueurs protégés', () => {
  const { removeHeadersFooters } = require('../src/extract/headersFooters');
  const page = (n, body) => `Spec XYZ — Réf. DOC-042\n${body}\n[ReqEnd]\nPage ${n} / 3`;
  const pages = [page(1, '[A-1/1] (T)\nLe système doit démarrer.'), page(2, '[A-2/1] (T)\nLe système doit s\'arrêter.'), page(3, '[A-3/1] (T)\nLe système doit redémarrer.')];
  const { compileOptions } = require('../src/core/parser');
  const rx = compileOptions({});
  const r = removeHeadersFooters(pages, { protect: [rx.start, rx.end] });
  assert.strictEqual(r.removed, 6);
  assert.strictEqual(r.pages[0], '[A-1/1] (T)\nLe système doit démarrer.\n[ReqEnd]');
  // Sans protection, « [ReqEnd] » (répété en bas de chaque page) serait retiré
  assert.ok(!removeHeadersFooters(pages).pages[0].includes('[ReqEnd]'));
  // Document d'une seule page : seul le numéro de page (« Page 1 / 3 ») est retiré, pas l'en-tête
  assert.deepStrictEqual(removeHeadersFooters([pages[0]]).removedLines, ['Page 1 / 3']);
});

test('en-têtes / pieds de page : PDF multi-pages (option activée / désactivée)', async () => {
  const f = path.join(__dirname, 'fixtures', 'header_footer.pdf');
  const { compileOptions } = require('../src/core/parser');
  const rx = compileOptions({});
  const on = parseRequirements(await extractText(f, { vendorDir: VENDOR, protectPatterns: [rx.start, rx.end] })).requirements;
  assert.strictEqual(on.length, 12);
  assert.ok(on.every(r => r.attributes.map(a => a.key).join() === 'Priorité,Statut'), 'attributs intacts');
  assert.ok(on.every(r => !/DOC-SPEC|Page \d/.test(r.text)));
  const off = parseRequirements(await extractText(f, { vendorDir: VENDOR, ignoreHeadersFooters: false })).requirements;
  assert.ok(off.some(r => /DOC-SPEC-042|Page \d/.test(r.text + r.attributes.map(a => a.value).join(' '))), 'sans l\'option, l\'en-tête / pied de page pollue une exigence');
});

test('en-têtes / pieds de page : PDF difficile (en-tête dessiné après le corps, 4 lignes, pages paires / impaires)', async () => {
  const f = path.join(__dirname, 'fixtures', 'header_footer_hard.pdf');
  const { compileOptions } = require('../src/core/parser');
  const rx = compileOptions({});
  const HF = /ACME|DOC-HARD|Diffusion restreinte|^Spécification difficile$|[Pp]age \d/;
  const engines = ['pdfjs'];
  try { require('child_process').execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); engines.push('pdftotext'); } catch { /* absent */ }
  for (const pdfEngine of engines) {
    const t = await extractText(f, { vendorDir: VENDOR, pdfEngine, protectPatterns: [rx.start, rx.end] });
    assert.deepStrictEqual(t.split('\n').filter(l => HF.test(l.trim())), [], `${pdfEngine} : en-têtes / pieds de page restants`);
    const reqs = parseRequirements(t).requirements;
    assert.strictEqual(reqs.length, 8, pdfEngine);
    for (const r of reqs) {
      assert.deepStrictEqual(r.attributes.map(a => a.key), ['Priorité', 'Description', 'Statut'], `${pdfEngine} ${r.id}`);
      assert.strictEqual(r.notes.length, 1, `${pdfEngine} ${r.id}`);
      assert.strictEqual(r.attributes[1].value.split('\n').length, 2, `${pdfEngine} ${r.id} : description sur 2 lignes`);
    }
  }
  // Une ligne du corps répétée à la même hauteur sur plusieurs pages n'est pas prise pour un pied de page
  const fs2 = path.join(__dirname, 'fixtures', 'header_footer.pdf');
  const count = t2 => t2.split('\n').filter(l => /^duplication\. Le logiciel doit traiter/.test(l)).length;
  const on = await extractText(fs2, { vendorDir: VENDOR, protectPatterns: [rx.start, rx.end] });
  const off = await extractText(fs2, { vendorDir: VENDOR, ignoreHeadersFooters: false });
  assert.strictEqual(count(on), count(off));
});

test('en-têtes / pieds de page : marges fixes en mm', async () => {
  const f = path.join(__dirname, 'fixtures', 'header_footer_hard.pdf');
  // détection automatique désactivée : seules les marges agissent (en-tête à ~14-24 mm du haut, pied à ~14 mm du bas)
  const t = await extractText(f, { vendorDir: VENDOR, ignoreHeadersFooters: false, headerMarginMm: 30, footerMarginMm: 20 });
  assert.ok(!/ACME|DOC-HARD|Page \d|page \d/.test(t));
  assert.strictEqual(parseRequirements(t).requirements.length, 8);
  const none = await extractText(f, { vendorDir: VENDOR, ignoreHeadersFooters: false });
  assert.ok(/ACME/.test(none), 'sans détection ni marges, l\'en-tête reste');
});

// ------------------------------------------------------------------ modèle / traçabilité
test('modèle : références croisées entre documents', () => {
  const m = new SpecModel();
  m.options = { ...DEFAULT_OPTIONS };
  for (const f of ['SYS_Spec_v1.0.docx', 'SRS_Navigation_v1.0.docx', 'SDD_Navigation_v1.0.pdf', 'TST_Navigation_v1.0.pdf']) m.setSpec(f, { name: f, path: f, text: specs[f] });
  m.rebuild();
  assert.strictEqual(m.allRequirements().length, 6 + 7 + 4 + 3);
  const tst2 = m.byId.get('TST-NAV-002')[0];
  assert.deepStrictEqual(m.outgoing.get(tst2.uid).map(o => o.id), ['SRS-NAV-003', 'SYS-002']);
  const sys1 = m.byId.get('SYS-001')[0];
  assert.deepStrictEqual(m.incoming.get(sys1.uid).map(r => r.id).sort(), ['SRS-NAV-001', 'SRS-NAV-002', 'SYS-002', 'TST-NAV-001']);
  // AES-256 ignoré (préfixe inconnu), SRS-NAV-099 signalé
  assert.deepStrictEqual([...m.unresolved.keys()], ['SRS-NAV-099']);
  const g = m.graphData();
  assert.strictEqual(g.nodes.length, 21);
  assert.ok(g.edges.length >= 20);
});

// ------------------------------------------------------------------ comparaison
test('diff : ajout, suppression, modification, renommage, déplacement', () => {
  const a = parseRequirements(specs['SRS_Navigation_v1.0.docx']).requirements;
  const b = parseRequirements(specs['SRS_Navigation_v2.0.docx']).requirements;
  const res = compareSpecs(a, b);
  assert.deepStrictEqual(res.stats, { added: 1, removed: 1, modified: 2, renamed: 1, unchanged: 3, moved: 1, versionWarnings: 1 });
  const by = Object.fromEntries(res.items.map(i => [i.id, i]));
  assert.strictEqual(by['SRS-NAV-008'].status, 'added');
  assert.strictEqual(by['SRS-NAV-006'].status, 'removed');
  assert.deepStrictEqual(by['SRS-NAV-001'].parts, ['version', 'texte']);
  assert.deepStrictEqual([by['SRS-NAV-001'].oldVersion, by['SRS-NAV-001'].version], ['1', '2']);
  assert.strictEqual(by['SRS-NAV-001'].versionWarning, undefined);
  assert.deepStrictEqual(by['SRS-NAV-003'].parts, ['attributs']);
  assert.strictEqual(by['SRS-NAV-003'].versionWarning, 'not-bumped');
  assert.strictEqual(by['SRS-NAV-010'].status, 'renamed');
  assert.strictEqual(by['SRS-NAV-010'].oldId, 'SRS-NAV-004');
  assert.ok(by['SRS-NAV-005'].moved);
  const ud = unifiedDiff(res, 'v1', 'v2', a, b);
  assert.ok(/^-Statut: En revue$/m.test(ud) && /^\+Statut: Validé$/m.test(ud));
  assert.ok(/^-\[SRS-NAV-001\/1\] Algorithme de routage$/m.test(ud) && /^\+\[SRS-NAV-001\/2\] Algorithme de routage$/m.test(ud));
  assert.ok(/^@@ .* MODIFIÉE SRS-NAV-001 v1 → v2$/m.test(ud));
  assert.ok(ud.includes('SRS-NAV-003 v1 ⚠ contenu modifié sans changement de version'));
  assert.ok(/^@@ -\d+,\d+ \+\d+,\d+ @@ AJOUTÉE SRS-NAV-008$/m.test(ud));
});

test('diff : seulement les exigences ayant changé de version', () => {
  const { onlyVersionChanges, versionChanged } = require('../src/core/diff');
  const a = parseRequirements(specs['SRS_Navigation_v1.0.docx']).requirements;
  const b = parseRequirements(specs['SRS_Navigation_v2.0.docx']).requirements;
  const res = compareSpecs(a, b);
  const by = Object.fromEntries(res.items.map(i => [i.id, i]));
  assert.ok(versionChanged(by['SRS-NAV-001']) && !versionChanged(by['SRS-NAV-003']));
  const f = onlyVersionChanges(res);
  // SRS-NAV-003 (attributs modifiés, version inchangée) et SRS-NAV-010 (renommée, même version) ignorées ;
  // SRS-NAV-001 (v1 → v2) conservée ; ajout / suppression conservés
  assert.strictEqual(f.ignored, 2);
  assert.deepStrictEqual({ added: f.stats.added, removed: f.stats.removed, modified: f.stats.modified, renamed: f.stats.renamed, versionWarnings: f.stats.versionWarnings },
    { added: 1, removed: 1, modified: 1, renamed: 0, versionWarnings: 0 });
  const ud = unifiedDiff(f, 'v1', 'v2', a, b);
  assert.ok(/MODIFIÉE SRS-NAV-001 v1 → v2/.test(ud) && !/SRS-NAV-003/.test(ud) && /AJOUTÉE SRS-NAV-008/.test(ud));
  assert.strictEqual(res.stats.modified, 2, 'résultat d\'origine intact');
});

test('diff : mode phrase insensible aux retours à la ligne', () => {
  const a = parseRequirements('[X-1/1] (T)\nLe système doit\nfaire A. Puis B.\n[ReqEnd]').requirements;
  const b = parseRequirements('[X-1/1] (T)\nLe système doit faire A.\nPuis B.\n[ReqEnd]').requirements;
  assert.strictEqual(compareSpecs(a, b).stats.unchanged, 1);
  assert.strictEqual(compareSpecs(a, b, { diffGranularity: 'line' }).stats.modified, 1);
});

test('diff : surlignage mot à mot', () => {
  const w = wordDiff('délai de 2 s maximum', 'délai de 1 s maximum');
  assert.deepStrictEqual(w.a.filter(s => s.h).map(s => s.t), ['2']);
  assert.deepStrictEqual(w.b.filter(s => s.h).map(s => s.t), ['1']);
});

test('version : en-tête strict « [id/version] (titre) »', () => {
  const r = parseRequirements([
    '[SYS-001/2] (Calcul d\'itinéraire)', 'Texte.', '[Text-test].', 'Suite [Text-test] du texte.', '[ReqEnd]',
    '[SYS-002 / 1.3a] (Positionnement (GNSS))', 'Texte.', '[ReqEnd]',
    '[SYS-003] Ancien format', 'Texte.',
    '[SYS-004/B] (a) et (b)', 'Texte.', '[ReqEnd]',
    '[SYS-005/1]', 'Titre sur la ligne suivante', 'Texte.', '[ReqEnd]'
  ].join('\n'));
  assert.deepStrictEqual(r.requirements.map(x => [x.id, x.version, x.title]), [
    ['SYS-001', '2', 'Calcul d\'itinéraire'],
    ['SYS-002', '1.3a', 'Positionnement (GNSS)'],
    ['SYS-004', 'B', '(a) et (b)'],
    ['SYS-005', '1', 'Titre sur la ligne suivante']
  ]);
  // « [Text-test]. » reste du texte de SYS-001 ; l'ancien format sans version n'est plus un en-tête
  assert.deepStrictEqual(r.requirements[0].textLines, ['Texte.', '[Text-test].', 'Suite [Text-test] du texte.']);
  assert.ok(!r.requirements.some(x => x.id === 'SYS-003'));
  assert.deepStrictEqual(r.issues, []);
  // l'ancien format reste possible avec la regex documentée dans le README
  const legacy = '^\\s*\\[(?<id>[A-Za-z][\\w.\\-]*?)(?:\\s*/\\s*(?<version>[^\\]\\s/]+))?\\]\\s*(?<title>.*?)\\s*$';
  assert.deepStrictEqual(parseRequirements('[SYS-003] Ancien format\nTexte.\n[ReqEnd]', { startPattern: legacy }).requirements.map(x => [x.id, x.title]), [['SYS-003', 'Ancien format']]);
});

test('regex ayant perdu leurs « \\ » : détection', () => {
  const { suspiciousPatterns, looksUnescaped } = require('../src/core/fileOverrides');
  assert.deepStrictEqual(suspiciousPatterns(DEFAULT_OPTIONS), [], 'aucun faux positif sur les valeurs par défaut');
  for (const k of ['startPattern', 'endPattern', 'attributePattern', 'notePattern', 'referencePattern']) {
    assert.ok(looksUnescaped(DEFAULT_OPTIONS[k].replace(/\\/g, '')), k);
  }
  const bad = suspiciousPatterns({ ...DEFAULT_OPTIONS, endPattern: '^s*[ReqEnd]s*$', fileOverrides: [{ name: 'X', files: '*', startPattern: '^(?<id>REQ_d+)s+-s+(?<title>.+)$' }] });
  assert.deepStrictEqual(bad.map(b => b.name), ['endPattern', 'fileOverrides (règle « X » (*)) › startPattern']);
});

test('version : références vers une version précise et liens obsolètes', () => {
  const m = new SpecModel();
  m.options = { ...DEFAULT_OPTIONS };
  m.setSpec('sys', { name: 'sys', path: 'sys.docx', text: '[SYS-001/2] (A)\nx\n[ReqEnd]\n[SYS-002/3] (B)\ny\n[ReqEnd]' });
  m.setSpec('srs', { name: 'srs', path: 'srs.docx', text: '[SRS-1/1] (C)\nCouvre SYS-001/1, SYS-002/V3, SYS-001 et SYS-002/4.\n[ReqEnd]' });
  m.rebuild();
  const r = m.byId.get('SRS-1')[0];
  assert.deepStrictEqual(r.occurrences.map(o => `${o.id}/${o.version || ''}`), ['SYS-001/1', 'SYS-002/V3', 'SYS-001/', 'SYS-002/4']);
  const issues = m.globalIssues('srs').filter(i => i.code === 'stale-reference');
  assert.strictEqual(issues.length, 2);
  assert.ok(/SYS-001\/1 obsolète.*version 2/.test(issues[0].message));
  assert.ok(/SYS-002\/4 : cette version n'existe pas encore/.test(issues[1].message));
  assert.deepStrictEqual(m.staleCitations(r.uid, m.byId.get('SYS-001')[0]), ['1']);
  assert.strictEqual(m.staleCount(r.uid), 2);
  assert.ok(m.graphData().edges.every(e => e[2] === 1));
  m.reparseAll({ ...DEFAULT_OPTIONS, checkReferenceVersions: false });
  assert.strictEqual(m.globalIssues('srs').filter(i => i.code === 'stale-reference').length, 0);
});

test('version : cohérence version / contenu dans la comparaison', () => {
  const P = t => parseRequirements(t).requirements;
  const a = P('[A-1/1] (T)\nx\n[ReqEnd]\n[A-2/3] (T)\nx\n[ReqEnd]\n[A-3/2] (T)\nx\n[ReqEnd]\n[A-4/1] (T)\nx\n[ReqEnd]');
  const b = P('[A-1/2] (T)\ny\n[ReqEnd]\n[A-2/3] (T)\ny\n[ReqEnd]\n[A-3/1] (T)\nx\n[ReqEnd]\n[A-4/2] (T)\nx\n[ReqEnd]');
  const res = compareSpecs(a, b);
  assert.deepStrictEqual(res.items.map(i => [i.id, i.status, i.versionWarning]), [
    ['A-1', 'modified', undefined], ['A-2', 'modified', 'not-bumped'], ['A-3', 'modified', 'downgraded'], ['A-4', 'modified', 'bumped-unchanged']
  ]);
  assert.strictEqual(res.stats.versionWarnings, 2);
});

test('regex par fichier : motifs glob', () => {
  const { matchesGlob } = require('../src/core/fileOverrides');
  assert.ok(matchesGlob('SRS_*.docx', 'specs/v2/SRS_Nav.docx'));      // sans « / » : nom seul
  assert.ok(matchesGlob('specs/**/*.pdf', 'specs/a/b/x.PDF'));         // insensible à la casse
  assert.ok(matchesGlob('specs/**', 'specs/x.pdf'));
  assert.ok(matchesGlob('**/*.{docx,pdf}', 'x.pdf'));
  assert.ok(!matchesGlob('specs/*.pdf', 'specs/a/x.pdf'));
  assert.ok(!matchesGlob('SRS_*.docx', 'SYS_Spec.docx'));
});

test('regex par fichier : règles appliquées dans l\'ordre, validation', () => {
  const m = new SpecModel();
  m.options = { ...DEFAULT_OPTIONS, fileOverrides: [
    { name: 'Client X', files: 'clientX/**', startPattern: '^(?<id>REQ_\\d+)\\s+-\\s+(?<title>.+)$', endPattern: '^END$', attributePattern: '^@(?<key>\\w+):\\s*(?<value>.+)$' },
    { files: ['*.md'], endPattern: '^FIN$' }
  ] };
  m.setSpec('a', { name: 'clientX/cdc.txt', path: 'cdc.txt', text: 'REQ_1 - Titre\nTexte\n@prio: haute\nEND' });
  m.setSpec('b', { name: 'sys.docx', path: 'sys.docx', text: '[SYS-1/2] (T)\nTexte\n[ReqEnd]' });
  m.setSpec('c', { name: 'clientX/notes.md', path: 'notes.md', text: 'REQ_2 - Titre\nTexte\nFIN' });
  m.rebuild();
  assert.deepStrictEqual(m.specs.get('a').requirements.map(r => [r.id, r.title, r.attributes[0].key]), [['REQ_1', 'Titre', 'prio']]);
  assert.deepStrictEqual(m.specs.get('b').requirements.map(r => [r.id, r.version]), [['SYS-1', '2']]);
  assert.deepStrictEqual(m.specs.get('c').requirements.map(r => [r.id, r.closed]), [['REQ_2', true]], 'deux règles cumulées');
  assert.strictEqual(m.specs.get('a').rules.length, 1);
  assert.strictEqual(m.specs.get('c').rules.length, 2);
  assert.throws(() => SpecModel.validate({ ...DEFAULT_OPTIONS, fileOverrides: [{ name: 'KO', files: 'x', endPattern: '([' }] }), /endPattern.*règle « KO »/);
  assert.throws(() => SpecModel.validate({ ...DEFAULT_OPTIONS, fileOverrides: [{ endPattern: 'x' }] }), /doit définir « files »/);
});

test('filtre par attributs : syntaxe et évaluation', () => {
  const { parseFilter, matchesFilter, attributeInventory } = require('../src/core/attrFilter');
  const reqs = parseRequirements([
    '[A-1/1] (Routage)', 'Texte capteur.', 'Note : provisoire', 'Priorité: Haute', 'Statut: Validé', '[ReqEnd]',
    '[A-2/3] (Journal)', 'Texte.', 'Priorité: Basse', 'Statut: En revue', 'Justification: contrat', '[ReqEnd]',
    '[A-3/2] (Autre)', 'Texte.', 'Priorite: haute', '[ReqEnd]'
  ].join('\n')).requirements;
  const ids = e => reqs.filter(r => matchesFilter(r, parseFilter(e), 'SRS.docx')).map(r => r.id).join(',');
  assert.strictEqual(ids('Statut = Validé'), 'A-1');
  assert.strictEqual(ids('statut=VALIDE | en revue'), 'A-1,A-2', 'casse, accents, alternatives');
  assert.strictEqual(ids('Priorité != Basse'), 'A-1,A-3');
  assert.strictEqual(ids('Justification'), 'A-2');
  assert.strictEqual(ids('!Justification'), 'A-1,A-3');
  assert.strictEqual(ids('version >= 2'), 'A-2,A-3');
  assert.strictEqual(ids('texte ~ capteur; note ~ provisoire'), 'A-1');
  assert.strictEqual(ids('Statut = Validé && Priorité = Basse'), '');
  assert.strictEqual(ids('document ~ srs; id !~ A-1'), 'A-2,A-3');
  assert.strictEqual(ids(''), 'A-1,A-2,A-3');
  assert.throws(() => parseFilter('Priorité ='), /Valeur manquante/);
  const inv = attributeInventory(reqs);
  assert.deepStrictEqual(inv.map(k => [k.key, k.count]), [['Priorité', 3], ['Statut', 2], ['Justification', 1]]);
  assert.deepStrictEqual(inv[0].values, [{ value: 'Haute', count: 2 }, { value: 'Basse', count: 1 }]);
});

test('coloration : rôles des parties d\'une exigence', () => {
  const { highlightSpans } = require('../src/core/highlight');
  const { compileOptions } = require('../src/core/parser');
  const text = 'Intro hors exigence\n[SYS-002/2] (Positionnement (GNSS))\nLe système doit, voir SYS-001/1 et XYZ-9.\nNote : la précision est mesurée\nen roulage.\nPriorité: Haute\nDescription: ligne un\nligne deux\n[ReqEnd]';
  const p = parseRequirements(text);
  const spans = highlightSpans(p, compileOptions({}), (r, o) => o.id === 'XYZ-9' ? 'unresolved' : o.version === '1' ? 'stale' : 'ok');
  const got = spans.map(x => `${x.role}:${p.lines[x.line].slice(x.start, x.end)}`);
  for (const e of ['id:SYS-002', 'version:2', 'title:Positionnement (GNSS)', 'marker:[ReqEnd]', 'attrKey:Priorité', 'attrValue:Haute',
    'attrKey:Description', 'attrValue:ligne deux', 'noteLabel:Note : ', 'note:la précision est mesurée', 'note:en roulage.',
    'refStale:SYS-001/1', 'refUnresolved:XYZ-9', 'outside:Intro hors exigence']) assert.ok(got.includes(e), e + ' ∉ ' + got.join(' | '));
  // le texte de l'exigence garde la couleur par défaut
  assert.ok(!spans.some(x => x.line === 2 && x.start === 0));
  // regex personnalisée sans groupe « version » : pas d'erreur
  const q = parseRequirements('REQ_1 - Titre\nTexte\nEND', { startPattern: '^(?<id>REQ_\\d+)\\s+-\\s+(?<title>.+)$', endPattern: '^END$' });
  const s2 = highlightSpans(q, compileOptions({ startPattern: '^(?<id>REQ_\\d+)\\s+-\\s+(?<title>.+)$', endPattern: '^END$' }));
  assert.deepStrictEqual(s2.filter(x => x.line === 0).map(x => `${x.role}:${q.lines[0].slice(x.start, x.end)}`), ['id:REQ_1', 'marker: - ', 'title:Titre']);
});

// ------------------------------------------------------------------ extension (VS Code simulé)
let ext, vs;
test('extension : activation et indexation', async () => {
  vs = require('vscode');
  vs.__state.files = fs.readdirSync(EX).filter(f => /\.(docx|pdf)$/i.test(f)).map(f => path.join(EX, f));
  const context = { subscriptions: [], secrets: vs.__secrets(), extensionPath: ROOT, extensionUri: vs.Uri.file(ROOT), workspaceState: { get: (k, d) => d, update: async () => {} } };
  ext = require('../src/extension').activate(context);
  await ext.index.ready;
  const m = ext.index.model;
  assert.strictEqual(m.specs.size, 5);
  assert.strictEqual(m.allRequirements().length, 6 + 7 + 7 + 4 + 3);
  assert.ok(vs.__state.diagnostics.size >= 1, 'diagnostics attendus');
  const tree = vs.__state.treeViews[0].treeDataProvider;
  const roots = tree.getChildren();
  assert.strictEqual(roots.length, 5);
  const items = roots.map(r => tree.getTreeItem(r));
  assert.ok(items.every(i => /exigence/.test(i.description)));
  const reqNode = tree.getChildren(roots.find(r => r.key.includes('SDD')))[0];
  const groups = tree.getChildren(reqNode);
  assert.deepStrictEqual(groups.map(g => g.group), ['attrs', 'out', 'in']);
});

test('extension : survol, définition, références, plan, CodeLens', async () => {
  const m = ext.index.model;
  const sdd = [...m.specs.values()].find(s => s.name.startsWith('SDD'));
  const { viewUri } = require('../src/providers');
  const doc = await vs.workspace.openTextDocument(viewUri(sdd));
  const line = doc.getText().split('\n').findIndex(l => l.includes('décrit par SRS-NAV-001'));
  const col = doc.lineAt(line).text.indexOf('SRS-NAV-001') + 3;
  const pos = new vs.Position(line, col);
  const hover = vs.__state.providers.hover.provideHover(doc, pos);
  assert.ok(hover.contents.value.includes('Algorithme de routage'));
  const sys2 = m.byId.get('SYS-002')[0];
  assert.deepStrictEqual(sys2.notes.map(n => n.text), ['la précision est mesurée en roulage,\nhors tunnels et parkings souterrains (voir SYS-001/1).']);
  assert.ok(m.outgoing.get(sys2.uid).some(o => o.id === 'SYS-001'), 'référence dans une note');
  const defs = vs.__state.providers.definition.provideDefinition(doc, pos);
  assert.strictEqual(defs.length, 2, 'défini dans SRS v1 et v2');
  const refs = vs.__state.providers.references.provideReferences(doc, pos, { includeDeclaration: false });
  assert.ok(refs.length >= 4);
  const syms = vs.__state.providers.symbols.provideDocumentSymbols(doc);
  assert.deepStrictEqual(syms.map(s => s.name), ['SDD-NAV-001/1', 'SDD-NAV-002/1', 'SDD-NAV-003/1', 'SDD-NAV-004/1']);
  const lenses = vs.__state.providers.codeLens.provideCodeLenses(doc);
  assert.strictEqual(lenses.length, 12);
  assert.ok(lenses.some(l => /introuvable/.test(l.command.title)));
  assert.ok(lenses.some(l => /1 vers une ancienne version/.test(l.command.title)));
  const ws = vs.__state.providers.workspaceSymbols.provideWorkspaceSymbols('kalman');
  assert.ok(ws.length === 0 || ws.every(s => /SRS/.test(s.name)));
  assert.strictEqual(vs.__state.providers.workspaceSymbols.provideWorkspaceSymbols('SYS-00').length, 6);
  // Les références pointent vers la dernière version (SRS v2) uniquement
  const sdd1 = m.byId.get('SDD-NAV-001')[0];
  const t = m.outgoing.get(sdd1.uid).find(o => o.id === 'SRS-NAV-001').targets;
  assert.deepStrictEqual(t.map(x => m.specs.get(x.specKey).name), ['SRS_Navigation_v2.0.docx']);
  const diags = vs.__state.diagnostics.get(viewUri(sdd).toString());
  assert.ok(diags.some(d => /SRS-NAV-099/.test(d.message)));
  assert.ok(diags.some(d => d.code === 'stale-reference' && /SRS-NAV-001\/1 obsolète.*version 2/.test(d.message)));
});

test('extension : panneau de comparaison + export .diff', async () => {
  const a = vs.Uri.file(path.join(EX, 'SRS_Navigation_v2.0.docx'));
  const b = vs.Uri.file(path.join(EX, 'SRS_Navigation_v1.0.docx'));
  await vs.__state.commands.get('specNav.compareSelected')(a, [a, b]);
  const panel = vs.__state.panels.find(p => p.viewType === 'specNav.diff');
  assert.ok(panel.webview.html.includes('diff.js'));
  panel.receive({ type: 'ready' });
  const data = panel.posted.find(m => m.type === 'data');
  assert.ok(data.a.name.includes('v1.0'), 'v1 doit être l\'ancienne version');
  assert.strictEqual(data.stats.added, 1);
  fs.writeFileSync(path.join(__dirname, 'out-diff.json'), JSON.stringify(data));
  panel.receive({ type: 'exportDiff' });
  await new Promise(r => setTimeout(r, 50));
  const d = vs.__state.opened.find(x => x.languageId === 'diff');
  assert.ok(d && d.getText().includes('diff --spec'));
  assert.ok(data.items.find(i => i.id === 'SRS-NAV-001').versionChanged);
  assert.ok(!data.items.find(i => i.id === 'SRS-NAV-003').versionChanged);
  panel.receive({ type: 'exportDiff', onlyVersionChanged: true });
  await new Promise(r => setTimeout(r, 50));
  const d2 = vs.__state.opened.filter(x => x.languageId === 'diff').pop();
  assert.ok(/^# Seulement les exigences ayant changé de version \(2 /m.test(d2.getText()) && !/SRS-NAV-003/.test(d2.getText()));
});

test('extension : graphe', async () => {
  await vs.__state.commands.get('specNav.showGraph')();
  const panel = vs.__state.panels.find(p => p.viewType === 'specNav.graph');
  panel.receive({ type: 'ready' });
  const data = panel.posted.find(m => m.type === 'data');
  assert.strictEqual(data.data.specs.length, 5);
  fs.writeFileSync(path.join(__dirname, 'out-graph.json'), JSON.stringify(data));
  await vs.__state.commands.get('specNav.showInGraph')(ext.index.model.byId.get('SRS-NAV-003')[0].uid);
  assert.ok(panel.posted.some(m => m.type === 'focus'));
  panel.receive({ type: 'open', uid: ext.index.model.byId.get('SYS-002')[0].uid });
  await new Promise(r => setTimeout(r, 50));
  const ed = vs.window.activeTextEditor;
  assert.ok(ed.document.uri.path.includes('SYS_Spec'));
  assert.ok(ed.document.lineAt(ed.revealed.start.line).text.startsWith('[SYS-002/2] (Positionnement)'));
});

test('extension : regex propres à un fichier (fileOverrides)', async () => {
  const f = path.join(__dirname, 'fixtures', 'clientX', 'CDC_clientX.txt');
  vs.__state.files.push(f);
  vs.__state.config['specNav.requirement.fileOverrides'] = [{
    name: 'Client X', files: '**/clientX/*.txt',
    startPattern: '^(?<id>REQ_\\d{4})\\s+-\\s+(?<title>.+)$', endPattern: '^END$',
    attributePattern: '^@(?<key>\\w+):\\s*(?<value>.+)$', referencePattern: '\\b(?<id>(?:REQ_\\d{4}|[A-Z]+-\\d+))(?:/(?<version>\\d+))?\\b'
  }];
  ext.index.applyOptions(true);
  await ext.index.refresh();
  const m = ext.index.model;
  const spec = [...m.specs.values()].find(s => s.path === f);
  assert.ok(spec, 'document indexé');
  assert.deepStrictEqual(spec.requirements.map(r => [r.id, r.title, r.attributes.map(a => a.value).join()]),
    [['REQ_0001', 'Interface de supervision', 'haute'], ['REQ_0002', 'Journal d\'audit', 'moyenne']]);
  // références vers ce document et depuis ce document vers les specs au format par défaut
  const r1 = spec.requirements[0];
  assert.deepStrictEqual(m.outgoing.get(r1.uid).map(o => [o.id, o.targets.length]), [['REQ_0002', 1], ['SYS-001', 1]]);
  // les autres documents gardent les regex globales
  assert.strictEqual(m.allRequirements().length, 27 + 2);
  const tree = vs.__state.treeViews[0].treeDataProvider;
  assert.ok(/regex dédiées/.test(tree.getTreeItem({ kind: 'spec', key: spec.key }).description));
  // le survol dans ce document utilise sa propre regex de références
  const { viewUri } = require('../src/providers');
  const doc = await vs.workspace.openTextDocument(viewUri(spec));
  const line = doc.getText().split('\n').findIndex(l => l.includes('Voir aussi REQ_0002'));
  const hover = vs.__state.providers.hover.provideHover(doc, new vs.Position(line, doc.lineAt(line).text.indexOf('REQ_0002') + 2));
  assert.ok(hover.contents.value.includes('Journal d'));
  // regex invalide dans une règle : message explicite, configuration précédente conservée
  vs.__state.config['specNav.requirement.fileOverrides'] = [{ name: 'Cassée', files: '*.txt', startPattern: '([' }];
  assert.strictEqual(ext.index.applyOptions(true), false);
  assert.ok(vs.__state.messages.some(x => x[0] === 'error' && /règle « Cassée »/.test(x[1])));
  vs.__state.messages.length = 0;
  delete vs.__state.config['specNav.requirement.fileOverrides'];
  vs.__state.files.pop();
  ext.index.applyOptions(true);
  await ext.index.refresh();
});

test('extension : marges d\'en-tête / pied de page propres à un fichier (fileOverrides)', async () => {
  const f = path.join(__dirname, 'fixtures', 'header_footer_hard.pdf');
  vs.__state.files.push(f);
  vs.__state.config['specNav.extraction.ignoreHeadersFooters'] = false;
  vs.__state.config['specNav.requirement.fileOverrides'] = [{ name: 'PDF difficile', files: '**/header_footer_hard.pdf', headerMarginMm: 30, footerMarginMm: 20 }];
  ext.index.applyOptions(false);
  await ext.index.refresh({ force: true });
  const spec = [...ext.index.model.specs.values()].find(s => s.path === f);
  assert.ok(spec && !/ACME|DOC-HARD/.test(spec.text), 'marges du fichier appliquées');
  assert.strictEqual(spec.requirements.length, 8);
  delete vs.__state.config['specNav.extraction.ignoreHeadersFooters'];
  delete vs.__state.config['specNav.requirement.fileOverrides'];
  vs.__state.files.pop();
  ext.index.applyOptions(false);
  await ext.index.refresh({ force: true });
});

test('extension : regex sans « \\ » signalée, commande d\'écriture des regex par défaut', async () => {
  vs.__state.messages.length = 0;
  vs.__state.config['specNav.requirement.endPattern'] = '^s*[ReqEnd]s*$';
  ext.index.applyOptions(true);
  assert.ok(vs.__state.messages.some(m => m[0] === 'warn' && /endPattern semble avoir perdu ses « \\ »/.test(m[1])));
  await vs.__state.commands.get('specNav.writeDefaultRegexes')();
  const written = Object.fromEntries(vs.__state.updates.map(([k, v]) => [k, v]));
  assert.strictEqual(written['requirement.endPattern'], DEFAULT_OPTIONS.endPattern);
  assert.strictEqual(written['requirement.startPattern'], DEFAULT_OPTIONS.startPattern);
  assert.deepStrictEqual(written['extraction.ignoreLinePatterns'], DEFAULT_OPTIONS.ignoreLinePatterns);
  for (const k of Object.keys(written)) delete vs.__state.config['specNav.' + k];
  ext.index.applyOptions(true);
  assert.strictEqual(ext.index.model.allRequirements().length, 27);
});

test('extension : filtre par attributs (arbre, assistant, graphe, comparaison)', async () => {
  const idx = ext.index, tree = vs.__state.treeViews[0].treeDataProvider;
  // Assistant : attribut « Statut », valeur « En revue »
  vs.__state.quickPick = (items, o) => {
    if (/Filtrer par attributs/.test(o.title)) return items.find(i => i.key === 'Statut');
    if (/Statut : valeur/.test(o.title)) return items.filter(i => i.value === 'En revue');
    return items[0];
  };
  await vs.__state.commands.get('specNav.filterByAttributes')();
  delete vs.__state.quickPick;
  assert.strictEqual(idx.attrFilter.expr, 'Statut = En revue');
  const kept = idx.model.allRequirements().filter(r => idx.passes(r)).map(r => r.id).sort();
  assert.deepStrictEqual(kept, ['SDD-NAV-003', 'SRS-NAV-003', 'SYS-004']);
  const roots = tree.getChildren();
  assert.strictEqual(roots.length, 3, 'seuls les documents ayant des exigences retenues');
  const sdd = roots.find(r => r.key.includes('SDD'));
  assert.deepStrictEqual(tree.getChildren(sdd).map(n => idx.model.byUid.get(n.uid).id), ['SDD-NAV-003']);
  assert.ok(/^1\/4 exigence/.test(tree.getTreeItem(sdd).description));
  assert.ok(/Filtre : Statut = En revue — 3 exigence/.test(vs.__state.treeViews[0].message));
  // Graphe : la liste des exigences retenues est transmise
  const gp = vs.__state.panels.find(p => p.viewType === 'specNav.graph');
  require('../src/ui/graphPanel').GraphPanel.current.sendData();
  const last = gp.posted.filter(m => m.type === 'data').pop();
  assert.strictEqual(last.filter.expr, 'Statut = En revue');
  assert.strictEqual(last.filter.uids.length, 3);
  // Saisie libre invalide refusée par la validation
  vs.__state.inputBox = o => { assert.ok(/Valeur manquante/.test(o.validateInput('Statut ='))); return 'Priorité = Haute; Statut = Validé'; };
  vs.__state.quickPick = items => items.find(i => i.act === 'edit');
  await vs.__state.commands.get('specNav.filterByAttributes')();
  delete vs.__state.quickPick; delete vs.__state.inputBox;
  assert.strictEqual(idx.attrFilter.expr, 'Priorité = Haute; Statut = Validé');
  // Comparaison : rapport initialisé avec le filtre, puis filtre propre au rapport
  const a = vs.Uri.file(path.join(EX, 'SRS_Navigation_v1.0.docx')), b = vs.Uri.file(path.join(EX, 'SRS_Navigation_v2.0.docx'));
  const n0 = vs.__state.panels.length;
  await vs.__state.commands.get('specNav.compareSelected')(a, [a, b]);
  const dp = vs.__state.panels[n0];
  dp.receive({ type: 'ready' });
  const data = dp.posted.find(m => m.type === 'data');
  assert.strictEqual(data.attrFilter.expr, 'Priorité = Haute; Statut = Validé');
  const idsOf = ix => ix.map(i => data.items[i].id);
  assert.ok(!idsOf(data.attrFilter.indices).includes('SRS-NAV-006'), 'SRS-NAV-006 est de priorité basse');
  dp.receive({ type: 'attrFilter', expr: 'Statut = Brouillon' });
  await new Promise(r => setTimeout(r, 20));
  const res = dp.posted.filter(m => m.type === 'attrFilterResult').pop();
  assert.deepStrictEqual(idsOf(res.indices).sort(), ['SRS-NAV-006', 'SRS-NAV-008']);
  dp.receive({ type: 'exportDiff' });
  await new Promise(r => setTimeout(r, 50));
  const d = vs.__state.opened.filter(x => x.languageId === 'diff').pop().getText();
  assert.ok(/^# Filtre par attributs : Statut = Brouillon/m.test(d) && /SRS-NAV-008/.test(d) && !/SRS-NAV-001/.test(d));
  dp.receive({ type: 'attrFilter', expr: 'Statut =' });
  await new Promise(r => setTimeout(r, 20));
  assert.ok(/Valeur manquante/.test(dp.posted.filter(m => m.type === 'attrFilterResult').pop().error));
  // Effacement
  await vs.__state.commands.get('specNav.clearAttributeFilter')();
  assert.strictEqual(idx.attrFilter, null);
  assert.strictEqual(tree.getChildren().length, 5);
});

test('extension : coloration du texte extrait (couleurs du thème)', async () => {
  const sys = ext.index.model.byId.get('SYS-002')[0];
  const { revealRequirement } = require('../src/providers');
  await revealRequirement(ext.index, sys);
  const ed = vs.window.activeTextEditor;
  vs.window.visibleTextEditors.push(ed);
  await ext.index.setAttrFilter('');               // déclenche une mise à jour
  await new Promise(r => setTimeout(r, 200));
  const byColor = {};
  for (const [type, ranges] of ed.decorations) if (type.o.color) byColor[type.o.color.id] = ranges.map(r => ed.document.lineAt(r.start.line).text.slice(r.start.character, r.end.character));
  assert.ok(byColor['specNav.id'].includes('SYS-002'));
  assert.ok(byColor['specNav.version'].includes('2'));
  assert.ok(byColor['specNav.title'].includes('Positionnement'));
  assert.ok(byColor['specNav.noteLabel'].some(t => /^Note :/.test(t)));
  assert.ok(byColor['specNav.attributeKey'].includes('Priorité'));
  assert.ok(byColor['specNav.reference'].includes('SYS-001/1'));
  // espace de 6 px entre la barre verticale et le texte, sur chaque ligne de l'exigence
  const sp = [...ed.decorations].find(([t]) => t.o.before && /px$/.test(t.o.before.margin || ''));
  assert.ok(sp && sp[0].o.before.margin === '0 0 0 6px');
  assert.ok(sp[1].length > 0 && sp[1].every(r => r.start.character === 0 && r.end.character === 0));
  assert.ok(sp[1].some(r => ed.document.lineAt(r.start.line).text.startsWith('[SYS-002/2]')));
  // toutes les couleurs utilisées sont déclarées dans package.json
  const declared = new Set(require('../package.json').contributes.colors.map(c => c.id));
  for (const id of Object.keys(byColor)) assert.ok(declared.has(id), id);
  // désactivation
  vs.__state.config['specNav.display.highlight'] = false;
  await ext.index.setAttrFilter('');
  await new Promise(r => setTimeout(r, 200));
  assert.ok([...ed.decorations].filter(([t]) => t.o.color && /^specNav\./.test(t.o.color.id)).every(([, r]) => r.length === 0));
  delete vs.__state.config['specNav.display.highlight'];
  vs.window.visibleTextEditors.length = 0;
});

test('extension : changement de regex → ré-analyse sans ré-extraction', async () => {
  const before = ext.index.model.allRequirements().length;
  vs.__state.config['specNav.requirement.startPattern'] = '^\\s*\\[(?<id>SYS-\\d+)(?:/(?<version>[^\\]]+))?\\]\\s*(?<title>.*)$';
  ext.index.applyOptions(true);
  assert.strictEqual(ext.index.model.allRequirements().length, 6);
  delete vs.__state.config['specNav.requirement.startPattern'];
  ext.index.applyOptions(true);
  assert.strictEqual(ext.index.model.allRequirements().length, before);
  const errors = vs.__state.messages.filter(m => m[0] === 'error');
  assert.deepStrictEqual(errors, []);
});

require('./trace-tests')(test, { ROOT, EX, VENDOR, ctx: () => ({ ext, vs }) });

(async () => {
  let ok = 0, ko = 0;
  for (const t of tests) {
    try {
      const r = await t.fn();
      console.log(`  ✔ ${t.name}${typeof r === 'string' ? ` (${r})` : ''}`);
      ok++;
    } catch (e) {
      console.log(`  ✘ ${t.name}\n    ${(e.stack || e).toString().split("\n").slice(0, 14).join("\n    ")}`);
      ko++;
    }
  }
  console.log(`\n${ok} réussi(s), ${ko} échec(s)`);
  process.exit(ko ? 1 : 0);
})();
