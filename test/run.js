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
    '[REQ-1] Premier titre',
    'Le système doit faire A.',
    'Voir REQ-2 et SYS-10.',
    'Priorité : Haute',
    'Statut = Validé',
    '[ReqEnd]',
    '[REQ-2] Second',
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

test('parseur : marqueur « Attributs : » et texte contenant « : »', () => {
  const r = parseRequirements('[A-1] T\nNote : le texte contient deux points.\nAttributs :\nPriorité : Basse\n[ReqEnd]');
  assert.deepStrictEqual(r.requirements[0].textLines, ['Note : le texte contient deux points.']);
  assert.deepStrictEqual(r.requirements[0].attributes.map(a => a.key), ['Priorité']);
});

test('parseur : fin manquante, fin orpheline, doublon', () => {
  const r = parseRequirements('[A-1] Un\ntexte\n[A-2] Deux\n[ReqEnd]\n[ReqEnd]\n[A-1] Encore\n[ReqEnd]');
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
  const r = parseRequirements('[T-1] X\nVérifie SRS-NAV-003 et SYS-\n002.\n[ReqEnd]');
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
  for (const f of fs.readdirSync(EX)) {
    specs[f] = await extractText(path.join(EX, f), { vendorDir: VENDOR, pdfEngine: 'pdfjs' });
    assert.ok(specs[f].includes('[ReqEnd]'), f);
  }
  assert.ok(specs['SDD_Navigation_v1.0.pdf'].includes('[SDD-NAV-004] Composant SecureStore'));
});

test('extraction PDF via pdftotext (si installé)', async function () {
  try { require('child_process').execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { return 'ignoré (pdftotext absent)'; }
  const t = await extractText(path.join(EX, 'TST_Navigation_v1.0.pdf'), { vendorDir: VENDOR, pdfEngine: 'pdftotext' });
  assert.strictEqual(parseRequirements(t).requirements.length, 3);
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
  assert.deepStrictEqual(m.incoming.get(sys1.uid).map(r => r.id).sort(), ['SRS-NAV-001', 'SRS-NAV-002', 'TST-NAV-001']);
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
  assert.deepStrictEqual(res.stats, { added: 1, removed: 1, modified: 2, renamed: 1, unchanged: 3, moved: 1 });
  const by = Object.fromEntries(res.items.map(i => [i.id, i]));
  assert.strictEqual(by['SRS-NAV-008'].status, 'added');
  assert.strictEqual(by['SRS-NAV-006'].status, 'removed');
  assert.deepStrictEqual(by['SRS-NAV-001'].parts, ['texte']);
  assert.deepStrictEqual(by['SRS-NAV-003'].parts, ['attributs']);
  assert.strictEqual(by['SRS-NAV-010'].status, 'renamed');
  assert.strictEqual(by['SRS-NAV-010'].oldId, 'SRS-NAV-004');
  assert.ok(by['SRS-NAV-005'].moved);
  const ud = unifiedDiff(res, 'v1', 'v2', a, b);
  assert.ok(ud.includes('-Statut: En revue\n+Statut: Validé'));
  assert.ok(/^@@ -\d+,\d+ \+\d+,\d+ @@ AJOUTÉE SRS-NAV-008$/m.test(ud));
});

test('diff : mode phrase insensible aux retours à la ligne', () => {
  const a = parseRequirements('[X-1] T\nLe système doit\nfaire A. Puis B.\n[ReqEnd]').requirements;
  const b = parseRequirements('[X-1] T\nLe système doit faire A.\nPuis B.\n[ReqEnd]').requirements;
  assert.strictEqual(compareSpecs(a, b).stats.unchanged, 1);
  assert.strictEqual(compareSpecs(a, b, { diffGranularity: 'line' }).stats.modified, 1);
});

test('diff : surlignage mot à mot', () => {
  const w = wordDiff('délai de 2 s maximum', 'délai de 1 s maximum');
  assert.deepStrictEqual(w.a.filter(s => s.h).map(s => s.t), ['2']);
  assert.deepStrictEqual(w.b.filter(s => s.h).map(s => s.t), ['1']);
});

// ------------------------------------------------------------------ extension (VS Code simulé)
let ext, vs;
test('extension : activation et indexation', async () => {
  vs = require('vscode');
  vs.__state.files = fs.readdirSync(EX).map(f => path.join(EX, f));
  const context = { subscriptions: [], extensionPath: ROOT, extensionUri: vs.Uri.file(ROOT), workspaceState: { get: (k, d) => d, update: async () => {} } };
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
  const defs = vs.__state.providers.definition.provideDefinition(doc, pos);
  assert.strictEqual(defs.length, 2, 'défini dans SRS v1 et v2');
  const refs = vs.__state.providers.references.provideReferences(doc, pos, { includeDeclaration: false });
  assert.ok(refs.length >= 4);
  const syms = vs.__state.providers.symbols.provideDocumentSymbols(doc);
  assert.deepStrictEqual(syms.map(s => s.name), ['SDD-NAV-001', 'SDD-NAV-002', 'SDD-NAV-003', 'SDD-NAV-004']);
  const lenses = vs.__state.providers.codeLens.provideCodeLenses(doc);
  assert.strictEqual(lenses.length, 12);
  assert.ok(lenses.some(l => /introuvable/.test(l.command.title)));
  const ws = vs.__state.providers.workspaceSymbols.provideWorkspaceSymbols('kalman');
  assert.ok(ws.length === 0 || ws.every(s => /SRS/.test(s.name)));
  assert.strictEqual(vs.__state.providers.workspaceSymbols.provideWorkspaceSymbols('SYS-00').length, 6);
  // Les références pointent vers la dernière version (SRS v2) uniquement
  const sdd1 = m.byId.get('SDD-NAV-001')[0];
  const t = m.outgoing.get(sdd1.uid).find(o => o.id === 'SRS-NAV-001').targets;
  assert.deepStrictEqual(t.map(x => m.specs.get(x.specKey).name), ['SRS_Navigation_v2.0.docx']);
  const diags = vs.__state.diagnostics.get(viewUri(sdd).toString());
  assert.ok(diags.some(d => /SRS-NAV-099/.test(d.message)));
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
  assert.ok(ed.document.lineAt(ed.revealed.start.line).text.startsWith('[SYS-002]'));
});

test('extension : changement de regex → ré-analyse sans ré-extraction', async () => {
  const before = ext.index.model.allRequirements().length;
  vs.__state.config['specNav.requirement.startPattern'] = '^\\s*\\[(?<id>SYS-\\d+)\\]\\s*(?<title>.*)$';
  ext.index.applyOptions(true);
  assert.strictEqual(ext.index.model.allRequirements().length, 6);
  delete vs.__state.config['specNav.requirement.startPattern'];
  ext.index.applyOptions(true);
  assert.strictEqual(ext.index.model.allRequirements().length, before);
  const errors = vs.__state.messages.filter(m => m[0] === 'error');
  assert.deepStrictEqual(errors, []);
});

(async () => {
  let ok = 0, ko = 0;
  for (const t of tests) {
    try {
      const r = await t.fn();
      console.log(`  ✔ ${t.name}${typeof r === 'string' ? ` (${r})` : ''}`);
      ok++;
    } catch (e) {
      console.log(`  ✘ ${t.name}\n    ${(e.stack || e).toString().split('\n').slice(0, 4).join('\n    ')}`);
      ko++;
    }
  }
  console.log(`\n${ok} réussi(s), ${ko} échec(s)`);
  process.exit(ko ? 1 : 0);
})();
