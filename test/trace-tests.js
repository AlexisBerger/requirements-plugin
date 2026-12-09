// Tests du mode traçabilité (matrices, tests, moteur, vues).
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * @param {(name: string, fn: () => any) => void} test
 * @param {{ ROOT: string, EX: string, VENDOR: string, ctx: () => { ext: any, vs: any } }} env
 */
module.exports = (test, { ROOT, EX, VENDOR, ctx }) => {
  const { readCsv, readXlsx, readTable } = require('../src/trace/tables');
  const { parseMatrix, normalizeStatus, extractIds, pdfMatrixPredicates } = require('../src/trace/matrix');
  const { parseRobot, parseRobotOutput, parseReport, normalizeVerdict, fetchSquash, testIdOf, DEFAULT_TEST_ID, DEFAULT_VERDICT } = require('../src/trace/tests');
  const { loadSources } = require('../src/trace/loader');
  const { buildTraceability } = require('../src/trace/engine');
  const { SpecModel } = require('../src/core/model');
  const { DEFAULT_OPTIONS } = require('../src/core/defaults');
  const { compileOptions } = require('../src/core/parser');
  const { matchesGlob } = require('../src/core/fileOverrides');
  const { extractText } = require('../src/extract');
  const { pdfToPages } = require('../src/extract/pdf');
  const TR = path.join(EX, 'tracabilite');
  const idRe = /** @type {RegExp} */ (compileOptions({}).ref);
  const testIdRe = new RegExp(DEFAULT_TEST_ID);

  test('traçabilité : statuts de couverture et verdicts', () => {
    const cases = { C: 'C', 'Compliant': 'C', 'conforme': 'C', 'PC': 'PC', 'Partiellement conforme': 'PC', 'partially compliant': 'PC', 'NC': 'NC', 'Non conforme': 'NC',
      'N/A': 'NA', 'NA': 'NA', 'Sans objet': 'NA', 'not applicable': 'NA', 'TR': 'TR', 'Transféré': 'TR', 'transfert': 'TR' };
    for (const [k, v] of Object.entries(cases)) assert.strictEqual(normalizeStatus(k), v, k);
    assert.strictEqual(normalizeStatus('peut-être'), null);
    assert.strictEqual(normalizeStatus(''), null);
    for (const [k, v] of Object.entries({ PASS: 'PASS', OK: 'PASS', 'Réussi': 'PASS', FAIL: 'FAIL', KO: 'FAIL', 'Échec': 'FAIL', 'Bloqué': 'BLOCKED', 'Non exécuté': 'NOT_RUN', SKIP: 'NOT_RUN' })) assert.strictEqual(normalizeVerdict(k), v, k);
    assert.deepStrictEqual(extractIds('Couvre SYS-001/2 et SRS-NAV-003, voir SYS-001/2', idRe).map(x => `${x.id}/${x.version || ''}`), ['SYS-001/2', 'SRS-NAV-003/']);
    assert.strictEqual(testIdOf('TC-012 Calcul de route', testIdRe), 'TC-012');
  });

  test('traçabilité : lecture de tableaux CSV et Excel', () => {
    const csv = readCsv('Exigence;Statut;Commentaire\nSYS-001;C;"ok; vu"\n"SYS-002";PC;"ligne 1\nligne 2"\n');
    assert.deepStrictEqual(csv[0].rows, [['Exigence', 'Statut', 'Commentaire'], ['SYS-001', 'C', 'ok; vu'], ['SYS-002', 'PC', 'ligne 1\nligne 2']]);
    const x = readXlsx(fs.readFileSync(path.join(TR, 'matrices', 'Matrice_SRS_vs_SYS.xlsx')));
    assert.ok(x.length >= 1);
    const head = x[0].rows.find(r => r.some(c => /Exigence parent/.test(c)));
    assert.ok(head, 'ligne d\'en-tête trouvée');
    assert.ok(head.includes('Statut de conformité') && head.includes('Lot'));
  });

  test('traçabilité : matrice Excel (colonnes détectées, exigences enfants, colonnes d\'information)', async () => {
    const sheets = await readTable(path.join(TR, 'matrices', 'Matrice_SRS_vs_SYS.xlsx'));
    const m = parseMatrix(sheets, {}, idRe);
    assert.deepStrictEqual([m.columns.parentId, m.columns.status, m.columns.childId, m.columns.parentVersion], ['Exigence parent', 'Statut de conformité', 'Exigences SRS', 'Version']);
    assert.deepStrictEqual(m.columns.extra, ['Commentaire', 'Responsable', 'Lot']);
    assert.deepStrictEqual(m.entries.map(e => `${e.parentId}/${e.parentVersion}=${e.status}`), ['SYS-001/1=C', 'SYS-002/1=C', 'SYS-003/1=PC', 'SYS-004/1=NC', 'SYS-005/1=NA', 'SYS-099/1=TR']);
    assert.deepStrictEqual(m.entries[0].childIds.map(c => c.id), ['SRS-NAV-001', 'SRS-NAV-002']);
    assert.ok(m.entries[0].extra.Lot);
    // Colonnes imposées (texte et regex)
    const m2 = parseMatrix(sheets, { columns: { parentId: '/^exigence p/', status: 'statut de conformite' } }, idRe);
    assert.strictEqual(m2.columns.status, 'Statut de conformité');
    assert.strictEqual(m2.entries.length, 6);
    // Colonne absente → avertissement
    const m3 = parseMatrix([{ name: 'F', rows: [['Réf', 'Avis'], ['SYS-001', 'ok']] }], { columns: { status: 'Inexistante' } }, idRe);
    assert.ok(m3.warnings.length || !m3.entries.length);
  });

  test('traçabilité : matrice PDF (tableau reconstruit d\'après les colonnes)', async () => {
    const file = path.join(TR, 'matrices', 'Matrice_SDD_vs_SRS.pdf');
    const lines = (await pdfToPages(file, fs.readFileSync(file), { vendorDir: VENDOR, pdfEngine: 'pdfjs' })).flatMap(p => p.lines);
    const sheets = await readTable(file, { pdfLines: async () => lines, ...pdfMatrixPredicates({}, idRe) });
    const m = parseMatrix(sheets, {}, idRe);
    assert.deepStrictEqual(m.entries.map(e => `${e.parentId}/${e.parentVersion}=${e.status}`), ['SRS-NAV-001/2=C', 'SRS-NAV-002/1=C', 'SRS-NAV-003/1=PC', 'SRS-NAV-005/1=TR', 'SRS-NAV-007/1=C', 'SRS-NAV-010/1=NC']);
    assert.deepStrictEqual(m.columns.extra, ['Justification', 'Lot']);
    assert.ok(m.entries.every(e => e.extra.Lot), 'colonne Lot remplie');
  });

  test('traçabilité : Robot Framework (exigences dans la documentation, résultats output.xml)', () => {
    const robot = [
      '*** Settings ***', 'Documentation    Suite', 'Force Tags    SYS-001', '',
      '*** Test Cases ***',
      'TC-001 Calcul de route', '    [Documentation]    Vérifie SRS-NAV-001/2', '    ...    et SDD-NAV-001', '    [Tags]    smoke', '    Log    SRS-NAV-999',
      'TC-002 Sans exigence', '    [Tags]    SDD-NAV-002    nightly', '    No Operation', '',
      '*** Keywords ***', 'Mon mot-clé', '    [Documentation]    SDD-NAV-004'
    ].join('\n');
    const tcs = parseRobot(robot, 'suite.robot', { idRe, testIdRe });
    assert.deepStrictEqual(tcs.map(t => t.id), ['TC-001', 'TC-002']);
    assert.deepStrictEqual(tcs[0].reqs.map(r => r.id + (r.version ? '/' + r.version : '')).sort(), ['SDD-NAV-001', 'SRS-NAV-001/2', 'SYS-001']);
    assert.ok(!tcs[0].reqs.some(r => r.id === 'SRS-NAV-999'), 'les mots-clés exécutés ne sont pas des exigences');
    assert.deepStrictEqual(tcs[1].reqs.map(r => r.id).sort(), ['SDD-NAV-002', 'SYS-001']);
    assert.strictEqual(tcs[0].line, 5);
    const out = parseRobotOutput(fs.readFileSync(path.join(TR, 'resultats', 'output.xml'), 'utf8'));
    assert.deepStrictEqual(out.map(o => `${o.name.split(' ')[0]}=${o.verdict}`), ['TC-001=PASS', 'TC-002=FAIL']);
  });

  test('traçabilité : rapport de test PDF (identifiant + verdict)', () => {
    const tp = /\b(?<id>[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*[-_.]\d+)\b/, vp = new RegExp(DEFAULT_VERDICT, 'i');
    const r = parseReport('Rapport\nTC-001  Calcul de route  OK\nTC-002 Guidage .... KO\nTC-003 : Réussi\nTC-004 Écran : Échec\nTC-005 Bloqué\nTC-777 sans verdict (Okapi)\nRésumé : 3 tests', { testPattern: tp, verdictPattern: vp, file: 'r.pdf' });
    assert.deepStrictEqual(r.map(x => `${x.id}=${x.verdict}`), ['TC-001=PASS', 'TC-002=FAIL', 'TC-003=PASS', 'TC-004=FAIL', 'TC-005=BLOCKED']);
    const r2 = parseReport('Essai E12 → verdict : conforme', { testPattern: /(?<id>E\d+)/, verdictPattern: /verdict : (?<verdict>\w+)/i, file: 'r.txt' });
    assert.deepStrictEqual(r2.map(x => `${x.id}=${x.verdict}`), ['E12=PASS']);
  });

  test('traçabilité : API REST Squash TM (fetch simulé)', async () => {
    const calls = [];
    const data = {
      '/projects?projectName=Nav': { id: 7 },
      '/projects/7/test-cases': { _embedded: { 'test-cases': [
        { id: 101, name: 'Calcul de route', reference: 'TC-101', verified_requirements: [{ id: 5 }] },
        { id: 102, name: 'TC-102 Guidage', reference: '', verified_requirements: [{ id: 6 }, { id: 9 }] }] }, page: { totalPages: 1 } },
      '/requirement-versions/5': { reference: 'SRS-NAV-001', name: 'Calcul', version_number: 2 },
      '/requirement-versions/6': { reference: '', name: 'SDD-NAV-002/1 Guidage', version_number: 3 },
      '/requirement-versions/9': { reference: 'XYZ', name: 'Libre' },
      '/projects/7/campaigns': { _embedded: { campaigns: [{ id: 1 }] }, page: { totalPages: 1 } },
      '/campaigns/1/iterations': { _embedded: { iterations: [{ id: 11 }] }, page: { totalPages: 1 } },
      '/iterations/11/test-plan': { _embedded: { 'test-plan': [{ referenced_test_case: { id: 101 }, execution_status: 'SUCCESS' }, { referenced_test_case: { id: 102 }, execution_status: 'FAILURE' }] }, page: { totalPages: 1 } }
    };
    const fetchFn = async (url, init) => {
      calls.push([url, init.headers.Authorization]);
      const p = url.replace('https://sq.local/squash/api/rest/latest', '').replace(/[?&]page=\d+&size=\d+$/, '').replace(/\?fields=.*$/, '');
      if (!(p in data)) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => data[p] };
    };
    const r = await fetchSquash({ url: 'https://sq.local/squash/', projectName: 'Nav' }, { token: 'abc' }, idRe, testIdRe, fetchFn);
    assert.ok(calls.every(c => c[1] === 'Bearer abc'));
    assert.deepStrictEqual(r.tests.map(t => t.id), ['TC-101', 'TC-102']);
    assert.deepStrictEqual(r.tests[0].reqs, [{ id: 'SRS-NAV-001', version: '2', squashVersion: true }]);
    assert.deepStrictEqual(r.tests[1].reqs.map(q => `${q.id}/${q.version}`), ['SDD-NAV-002/1']);
    assert.deepStrictEqual(r.tests.map(t => t.results[0].verdict), ['PASS', 'FAIL']);
    assert.ok(/test-case\/detail\/101/.test(r.tests[0].url));
    assert.ok(r.warnings.some(w => /XYZ/.test(w)));
    // Authentification par identifiant / mot de passe, refus
    await assert.rejects(fetchSquash({ url: 'https://sq.local/squash', projectId: 7 }, { username: 'u', password: 'p' }, idRe, testIdRe,
      async (u, i) => { assert.strictEqual(i.headers.Authorization, 'Basic ' + Buffer.from('u:p').toString('base64')); return { ok: false, status: 401 }; }), /accès refusé/);
  });

  /** Modèle et sources des exemples, résultat du moteur. */
  let TRACE;
  test('traçabilité : chaîne complète sur les exemples (Système → Logiciel → Conception → Tests)', async () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    for (const f of fs.readdirSync(EX).filter(f => /\.(docx|pdf)$/.test(f))) m.setSpec(f, { name: f, path: path.join(EX, f), text: await extractText(path.join(EX, f), { vendorDir: VENDOR, pdfEngine: 'pdfjs' }) });
    m.rebuild();
    const cfg = JSON.parse(fs.readFileSync(path.join(EX, '.specnav', 'traceability.json'), 'utf8'));
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const all = walk(EX).map(f => path.relative(EX, f).split(path.sep).join('/'));
    const src = await loadSources(cfg, {
      root: EX, idRe,
      findFiles: async globs => all.filter(f => globs.some(g => matchesGlob(g, f))).map(f => path.join(EX, f)),
      pdfLines: async f => (await pdfToPages(f, fs.readFileSync(f), { vendorDir: VENDOR, pdfEngine: 'pdfjs' })).flatMap(p => p.lines),
      pdfText: f => extractText(f, { vendorDir: VENDOR, pdfEngine: 'pdfjs' })
    });
    assert.deepStrictEqual(src.errors, []);
    assert.deepStrictEqual(src.tests.map(t => `${t.id}:${t.results.map(r => r.verdict).join('+')}`), ['TC-001:PASS+PASS', 'TC-002:FAIL+FAIL', 'TC-003:PASS', 'TC-004:', 'TC-010:BLOCKED', 'TC-011:PASS']);
    const r = buildTraceability({ model: m, levels: cfg.levels, matrices: src.matrices, tests: src.tests });
    TRACE = r;
    assert.deepStrictEqual(r.levels.map(l => `${l.name}:${l.docs.map(d => d.name).join(',')}`), ['Système:SYS_Spec_v1.0.docx', 'Logiciel:SRS_Navigation_v2.0.docx', 'Conception:SDD_Navigation_v1.0.pdf']);
    const st = Object.fromEntries([...r.reqs.values()].map(q => [q.id, q.isLeaf ? q.testStatus : q.status]));
    assert.deepStrictEqual(st, {
      'SYS-001': 'C', 'SYS-002': 'C', 'SYS-003': 'PC', 'SYS-004': 'NC', 'SYS-005': 'NA', 'SYS-006': 'LINK',
      'SRS-NAV-001': 'C', 'SRS-NAV-002': 'C', 'SRS-NAV-003': 'PC', 'SRS-NAV-010': 'NC', 'SRS-NAV-007': 'C', 'SRS-NAV-005': 'TR', 'SRS-NAV-008': 'NONE',
      'SDD-NAV-001': 'PASS', 'SDD-NAV-002': 'FAIL', 'SDD-NAV-003': 'UNTESTED', 'SDD-NAV-004': 'BLOCKED'
    });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    assert.strictEqual(get('SYS-006').applicable, false);
    assert.ok(get('SRS-NAV-001').children.find(c => c.stale && c.citedVersion === '1'), 'SDD-NAV-001 cite une version obsolète');
    assert.ok(get('SRS-NAV-001').tests.find(t => t.id === 'TC-003' && t.stale));
    assert.ok(get('SYS-002').matrix[0].stale);
    const types = {};
    for (const i of r.issues) types[i.type] = (types[i.type] || 0) + 1;
    assert.deepStrictEqual(types, {
      'matrix-unknown-parent': 1, 'test-unknown-req': 1, 'stale-coverage': 2, partial: 2, 'non-compliant': 2, 'status-contradiction': 2,
      applicability: 2, 'stale-test': 1, transferred: 1, uncovered: 1, 'matrix-missing': 1, 'test-failed': 2, untested: 1
    });
    const sys = r.stats.find(s => s.docName === 'SYS_Spec_v1.0.docx');
    assert.deepStrictEqual([sys.total, sys.applicable, sys.notApplicable], [6, 5, 1]);
  });

  test('traçabilité : toutes les versions d\'un niveau et applicabilité par défaut', () => {
    assert.ok(TRACE, 'test précédent requis');
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('a', { name: 'A_v1.docx', path: '/x/A_v1.docx', text: '[A-001/1] (Un)\nTexte.\nLot: 1\n[ReqEnd]\n[A-002/1] (Deux)\nTexte.\nLot: 2\n[ReqEnd]' });
    m.setSpec('b', { name: 'B_v1.docx', path: '/x/B_v1.docx', text: '[B-001/1] (Un)\nCouvre A-001/1.\n[ReqEnd]' });
    m.rebuild();
    const r = buildTraceability({ model: m, levels: [{ name: 'A', documents: ['A_*.docx'] }, { name: 'B', documents: ['B_*.docx'] }], applicability: 'Lot = 1', matrices: [], tests: [] });
    const a2 = [...r.reqs.values()].find(q => q.id === 'A-002');
    assert.strictEqual(a2.applicable, false);
    assert.ok(!r.issues.some(i => i.type === 'uncovered' && /A-002/.test(i.message)), 'non applicable : pas besoin de couverture');
    assert.strictEqual([...r.reqs.values()].find(q => q.id === 'A-001').status, 'LINK');
    // L'applicabilité par défaut vaut pour tous les niveaux : B-001 (sans Lot) n'a pas à être testée
    assert.strictEqual([...r.reqs.values()].find(q => q.id === 'B-001').applicable, false);
    assert.ok(!r.issues.some(i => i.type === 'untested'));
    const r2 = buildTraceability({ model: m, levels: [{ name: 'A', documents: ['A_*.docx'] }, { name: 'B', documents: ['B_*.docx'] }], matrices: [], tests: [] });
    assert.ok(r2.issues.some(i => i.type === 'untested' && /B-001/.test(i.message)));
    assert.ok(r2.issues.some(i => i.type === 'uncovered' && /A-002/.test(i.message)));
  });

  // ----------------------------------------------------------------- vues dans VS Code (simulé)
  const waitTrace = async trace => {
    for (let i = 0; i < 400 && (!trace.result || trace.loading); i++) await new Promise(r => setTimeout(r, 25));
    assert.ok(trace.result, trace.configError || 'résultat de traçabilité attendu');
  };

  test('extension : vues Couverture et Incohérences de la barre d\'activité', async () => {
    const { ext, vs } = ctx();
    const pkg = require('../package.json');
    assert.ok(pkg.contributes.viewsContainers.activitybar.some(c => c.id === 'specNavTrace'));
    assert.deepStrictEqual(pkg.contributes.views.specNavTrace.map(v => v.id), ['specNav.traceCoverage', 'specNav.traceIssues']);
    for (const c of pkg.contributes.commands.filter(c => c.command.startsWith('specNav.trace.'))) assert.ok(vs.__state.commands.has(c.command), c.command);
    const trace = ext.trace;
    await waitTrace(trace);
    // Les matrices et rapports PDF ne sont pas indexés comme spécifications
    assert.ok(trace.index.excluded.size >= 3);
    const cov = vs.__state.treeViews.find(t => t.id === 'specNav.traceCoverage').treeDataProvider;
    const top = cov.getChildren();
    assert.deepStrictEqual(top.map(n => cov.getTreeItem(n).label), ['1. Système', '2. Logiciel', '3. Conception', '4. Tests']);
    const docs = cov.getChildren(top[0]);
    assert.strictEqual(docs.length, 1);
    const reqs = cov.getChildren(docs[0]);
    assert.strictEqual(reqs.length, 6);
    // Chaîne : SYS-001 → SRS-NAV-001 → SDD-NAV-001 → tests
    const sys1 = reqs.find(n => cov.getTreeItem(n).label.startsWith('SYS-001'));
    const srs1 = cov.getChildren(sys1).find(n => n.k === 'req' && /SRS-NAV-001/.test(cov.getTreeItem(n).label));
    assert.ok(srs1, 'enfant SRS-NAV-001');
    const sdd1 = cov.getChildren(srs1).find(n => n.k === 'req');
    assert.ok(/SDD-NAV-001/.test(cov.getTreeItem(sdd1).label));
    const testsOf = cov.getChildren(sdd1).find(n => n.k === 'testsOf');
    assert.deepStrictEqual(cov.getChildren(testsOf).map(n => trace.result.tests.find(t => t.key === n.key).id).sort(), ['TC-001', 'TC-011']);
    // Tests par source
    const sources = cov.getChildren(top[3]).map(n => cov.getTreeItem(n).label);
    assert.deepStrictEqual(sources, ['Robot Framework', 'Squash TM (export)']);
    // Incohérences
    const issues = vs.__state.treeViews.find(t => t.id === 'specNav.traceIssues');
    assert.ok(issues.badge && issues.badge.value === TRACE.issues.length, 'badge du nombre d\'incohérences');
    const groups = issues.treeDataProvider.getChildren();
    assert.ok(groups.length >= 10);
    // Filtre (colonne de matrice) appliqué à l'arbre
    trace.setFilter('Lot = Lot 1');
    const filtered = cov.getChildren(docs[0]).map(n => cov.getTreeItem(n).label.split(/[\s/]/)[0]);
    assert.ok(filtered.length > 0 && filtered.length < 6, filtered.join(','));
    trace.setFilter('Couverture ~ NC');
    assert.deepStrictEqual(cov.getChildren(docs[0]).map(n => cov.getTreeItem(n).label.split(/[\s/]/)[0]), ['SYS-004']);
    await vs.__state.commands.get('specNav.trace.clearFilter')();
    assert.strictEqual(trace.filter, null);
  });

  test('extension : tableau de couverture (colonnes de matrice, filtre, ouverture des sources)', async () => {
    const { ext, vs } = ctx();
    const trace = ext.trace;
    await waitTrace(trace);
    const srs = [...trace.index.model.specs.values()].find(s => s.name === 'SRS_Navigation_v2.0.docx');
    await vs.__state.commands.get('specNav.trace.showDashboard')(srs.key);
    const panel = vs.__state.panels.filter(p => p.viewType === 'specNav.traceDashboard').pop();
    assert.ok(panel && /trace\.js/.test(panel.webview.html));
    panel.receive({ type: 'ready' });
    const data = panel.posted.filter(m => m.type === 'data').pop();
    fs.writeFileSync(path.join(__dirname, 'out-trace.json'), JSON.stringify(data));
    assert.strictEqual(data.selected, srs.key);
    assert.deepStrictEqual(data.columns, ['Justification', 'Lot']);
    assert.strictEqual(data.rows.length, 7);
    const r1 = data.rows.find(r => r.id === 'SRS-NAV-001');
    assert.ok(r1.extra.Lot && r1.matrix[0].raw === 'C');
    assert.ok(r1.children[0].stale && r1.tests.some(t => t.id === 'TC-003' && t.stale));
    assert.strictEqual(data.levels.length, 3);
    assert.strictEqual(data.testsCount, 6);
    // Filtre évalué par l'extension
    panel.receive({ type: 'filter', expr: 'Statut matrice = PC' });
    await new Promise(r => setTimeout(r, 10));
    let fr = panel.posted.filter(m => m.type === 'filterResult').pop();
    assert.deepStrictEqual(fr.uids.map(u => trace.index.model.byUid.get(u).id), ['SRS-NAV-003']);
    panel.receive({ type: 'filter', expr: 'Lot =' });
    await new Promise(r => setTimeout(r, 10));
    fr = panel.posted.filter(m => m.type === 'filterResult').pop();
    assert.ok(fr.error);
    // Sélection d'un autre document
    const sdd = [...trace.index.model.specs.values()].find(s => s.name === 'SDD_Navigation_v1.0.pdf');
    panel.receive({ type: 'select', doc: sdd.key });
    await new Promise(r => setTimeout(r, 10));
    const d2 = panel.posted.filter(m => m.type === 'data').pop();
    assert.ok(d2.rows.every(r => r.isLeaf));
    assert.strictEqual(d2.rows.find(r => r.id === 'SDD-NAV-002').status, 'FAIL');
    // Ouverture d'un test Robot à sa ligne, d'une matrice dans l'application associée
    const before = vs.__state.editors.length;
    await vs.__state.commands.get('specNav.trace.openTest')(trace.result.tests.find(t => t.id === 'TC-002').key);
    const ed = vs.__state.editors[before];
    assert.ok(/navigation\.robot$/.test(ed.document.uri.fsPath));
    assert.ok(/^TC-002/.test(ed.document.lineAt(ed.selection.start.line).text));
    await vs.__state.commands.get('specNav.trace.openSource')(path.join(TR, 'matrices', 'Matrice_SRS_vs_SYS.xlsx'), 3);
    assert.ok(vs.__state.messages.some(m => m[0] === 'openExternal' && /Matrice_SRS_vs_SYS\.xlsx$/.test(m[1])));
    panel.dispose();
  });

  test('extension : création de la configuration de traçabilité (niveaux déduits des références)', async () => {
    const { ext, vs } = ctx();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specnav-trace-'));
    const file = path.join(tmp, 'traceability.json');
    vs.__state.config['specNav.traceability.configFile'] = file;
    try {
      await vs.__state.commands.get('specNav.trace.init')();
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepStrictEqual(cfg.levels.map(l => l.documents.join(',')), ['SYS_Spec*.docx', 'SRS_Navigation*.docx', 'SDD_Navigation*.pdf,TST_Navigation*.pdf']);
      assert.deepStrictEqual(cfg.matrices.map(m => m.file), ['tracabilite/matrices/Matrice_SDD_vs_SRS.pdf', 'tracabilite/matrices/Matrice_SRS_vs_SYS.xlsx']);
      assert.deepStrictEqual(cfg.tests.robot, ['**/*.robot']);
      assert.deepStrictEqual(cfg.tests.robotResults, ['**/output*.xml']);
      assert.deepStrictEqual(cfg.tests.reports.map(r => r.files), ['tracabilite/rapports/Rapport_essais_C3.pdf']);
      assert.deepStrictEqual(cfg.tests.tables.map(r => r.files), ['tracabilite/squash/export_squash_navigation.xlsx']);
      await waitTrace(ext.trace);
    } finally {
      delete vs.__state.config['specNav.traceability.configFile'];
      await ext.trace.reload(true);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    await waitTrace(ext.trace);
    assert.strictEqual(ext.trace.result.levels.length, 3);
  });

  test('extension : jeton Squash TM stocké dans le trousseau', async () => {
    const { ext, vs } = ctx();
    vs.__state.inputBox = () => 'secret-123';
    await vs.__state.commands.get('specNav.trace.setSquashToken')();
    assert.strictEqual(await ext.trace.context.secrets.get('specNav.squash.token'), 'secret-123');
    vs.__state.inputBox = () => '';
    await vs.__state.commands.get('specNav.trace.setSquashToken')();
    assert.strictEqual(await ext.trace.context.secrets.get('specNav.squash.token'), undefined);
    delete vs.__state.inputBox;
  });
};
