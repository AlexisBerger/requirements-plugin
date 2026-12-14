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

  test('traçabilité : output.xml lu en flux (morceaux arbitraires, fichier de plus de 50 Mo)', async () => {
    const { RobotOutputParser, parseRobotOutputFile } = require('../src/trace/tests');
    const xml = fs.readFileSync(path.join(TR, 'resultats', 'output.xml'), 'utf8');
    const ref = parseRobotOutput(xml).map(r => `${r.longname}=${r.verdict}`);
    for (const size of [1, 7, 64]) {
      const p = new RobotOutputParser();
      for (let i = 0; i < xml.length; i += size) p.push(xml.slice(i, i + size));
      assert.deepStrictEqual(p.end().map(r => `${r.longname}=${r.verdict}`), ref, `morceaux de ${size}`);
    }
    // Gros fichier : beaucoup de mots-clés et de messages, source et ligne des tests (Robot ≥ 4)
    const big = path.join(os.tmpdir(), `specnav-output-${process.pid}.xml`);
    const filler = `<kw name="Log"><msg time="2026-01-01T00:00:00" level="INFO">${'x'.repeat(2000)} &lt;test name="faux"&gt;</msg><status status="FAIL"/></kw>\n`;
    const out = fs.createWriteStream(big);
    const w = t => new Promise(r => out.write(t) ? r() : out.once('drain', r));
    await w('<?xml version="1.0" encoding="UTF-8"?>\n<robot generator="Robot 7.0">\n<suite id="s1" name="Gros" source="/x/gros.robot">\n');
    const N = 300;
    for (let i = 1; i <= N; i++) {
      await w(`<test id="s1-t${i}" name="TC-${String(i).padStart(3, '0')} Cas ${i}" line="${10 * i}">\n`);
      for (let k = 0; k < 90; k++) await w(filler);
      await w(`<status status="${i % 3 ? 'PASS' : 'FAIL'}" start="2026-01-01T00:00:00" elapsed="1"/>\n</test>\n`);
    }
    await w('<status status="FAIL"/>\n</suite>\n<statistics><total><stat pass="1" fail="1">All Tests</stat></total></statistics>\n</robot>\n');
    await new Promise(r => out.end(r));
    try {
      assert.ok(fs.statSync(big).size > 50 * 1024 * 1024, 'fichier de test > 50 Mo');
      const res = await parseRobotOutputFile(big);
      assert.strictEqual(res.length, N);
      assert.deepStrictEqual([res[0].name, res[0].verdict, res[0].line, res[0].source], ['TC-001 Cas 1', 'PASS', 10, '/x/gros.robot']);
      assert.strictEqual(res[2].verdict, 'FAIL');
      assert.strictEqual(res.filter(r => r.verdict === 'FAIL').length, N / 3);
      // Ouverture : au-delà de 50 Mo, le fichier est confié à l'éditeur (pas à openTextDocument)
      const { vs } = ctx();
      const opened = [];
      vs.__state.commands.set('vscode.open', u => { opened.push(u.fsPath); });
      const before = vs.__state.editors.length;
      await vs.__state.commands.get('specNav.trace.openSource')(big, 12);
      assert.deepStrictEqual(opened, [big]);
      assert.strictEqual(vs.__state.editors.length, before);
      vs.__state.commands.delete('vscode.open');
    } finally { fs.rmSync(big, { force: true }); }
  });

  test('traçabilité : export des cas de test Squash TM (onglets TEST_CASES et LINK_REQ_TC)', async () => {
    const { parseSquashTestCaseExport, squashRequirementRefs, squashPathParts } = require('../src/trace/tests');
    const F = path.join(__dirname, 'fixtures', 'squash');
    const tcFile = path.join(F, 'test-case-export-20261210_101500.xlsx'), reqFile = path.join(F, 'requirement-export-20261210_101500.xlsx');
    assert.deepStrictEqual(squashPathParts('/Navigation/Recette/Chiffrement \\/ stockage'), ['Navigation', 'Recette', 'Chiffrement / stockage']);
    // Sans export des exigences : identifiants lus dans le nom des exigences
    const a = parseSquashTestCaseExport(await readTable(tcFile), { file: tcFile }, idRe, testIdRe);
    const show = r => r.tests.map(t => `${t.id}:${t.reqs.map(q => q.id + '/' + q.version).join(',')}`);
    assert.deepStrictEqual(show(a), ['TC-101:SRS-NAV-001/2,SDD-NAV-001/1', 'TC-102:', 'TC-103:', 'TC-104:']);
    assert.deepStrictEqual(a.unresolved.sort(), ['/Navigation/SDD/Exigence inconnue', '/Navigation/SDD/Guidage vocal', '/Navigation/SDD/Stockage chiffré']);
    assert.ok(a.tests[0].reqs.every(q => q.squashVersion), 'numéro de version Squash non comparé à la version du document');
    assert.ok(!a.tests[0].reqs.some(q => q.id === 'SYS-999'), 'les pas de test ne sont pas des exigences');
    // Avec l'export des exigences : références REQ_VERSION_REFERENCE
    const refs = squashRequirementRefs(await readTable(reqFile));
    const b = parseSquashTestCaseExport(await readTable(tcFile), { file: tcFile }, idRe, testIdRe, refs);
    assert.deepStrictEqual(show(b), ['TC-101:SRS-NAV-001/2,SDD-NAV-001/1', 'TC-102:SDD-NAV-002/1', 'TC-103:SDD-NAV-004/3', 'TC-104:']);
    assert.deepStrictEqual(b.unresolved, ['/Navigation/SDD/Exigence inconnue']);
    // Chargement par la configuration (« tables » + « requirements »)
    const cfg = { levels: [], tests: { tables: [{ files: 'squash/test-case-*.xls', requirements: 'squash/requirement-*.xls' }] } };
    const root = path.join(__dirname, 'fixtures');
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const src = await loadSources(/** @type {any} */ (cfg), { root, idRe, findFiles: async g => walk(F).filter(f => g.some(x => matchesGlob(x, path.relative(root, f).split(path.sep).join('/')))), pdfLines: async () => [], pdfText: async () => '' });
    assert.deepStrictEqual(src.tests.map(t => `${t.id}:${t.reqs.map(q => q.id).join(',')}:${t.source}`), ['TC-101:SRS-NAV-001,SDD-NAV-001:Squash TM (export)', 'TC-102:SDD-NAV-002:Squash TM (export)', 'TC-103:SDD-NAV-004:Squash TM (export)', 'TC-104::Squash TM (export)']);
    assert.strictEqual(src.errors.length, 1);
    assert.ok(/1 exigence\(s\) Squash sans identifiant.*Exigence inconnue/.test(src.errors[0]), src.errors[0]);
  });

  test('tableaux : classeurs Excel 97-2003 (.xls)', async () => {
    const { readXls } = require('../src/trace/xls');
    // Comparaison avec xlrd : chaînes partagées coupées entre enregistrements CONTINUE, Unicode, nombres, formules
    const got = readXls(fs.readFileSync(path.join(__dirname, 'fixtures', 'xls', 'stress.xls')));
    const exp = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'xls', 'stress_expected.json'), 'utf8'));
    const trim = r => { r = r.slice(); while (r.length && r[r.length - 1] === '') r.pop(); return r; };
    assert.deepStrictEqual(got.map(s => s.name), exp.map(s => s.name));
    exp.forEach((sh, k) => assert.deepStrictEqual(got[k].rows.map(trim), sh.rows, sh.name));
    assert.ok(got[0].rows.some(r => /漢字/.test(r[1] || '')) && got[1].rows[1][1] === 'x-suffixe é');
    // Export Squash .xls = même contenu que .xlsx ; le contenu décide du format, pas l'extension
    const F = path.join(__dirname, 'fixtures', 'squash');
    const a = await readTable(path.join(F, 'test-case-export-20261210_101500.xls'));
    const b = await readTable(path.join(F, 'test-case-export-20261210_101500.xlsx'));
    const norm = sheets => sheets.map(s => ({ name: s.name, rows: s.rows.map(trim).filter(r => r.length) }));
    assert.deepStrictEqual(norm(a), norm(b));
    const tmp = path.join(os.tmpdir(), `specnav-${process.pid}.xls`);
    fs.copyFileSync(path.join(F, 'test-case-export-20261210_101500.xlsx'), tmp);
    try { assert.deepStrictEqual(norm(await readTable(tmp)), norm(b), 'classeur .xlsx nommé .xls'); } finally { fs.rmSync(tmp, { force: true }); }
    assert.throws(() => readXls(Buffer.from('pas un classeur')), /OLE2/);
  });

  test('traçabilité : export CSV d\'exécution de campagne Squash TM', async () => {
    const { parseCampaignExport, squashVerdict, isoDate } = require('../src/trace/tests');
    const { decodeText } = require('../src/trace/tables');
    // Exemple : Windows-1252, « ; », deux itérations
    const file = path.join(TR, 'squash', 'EXPORT_CPG_S_Navigation_10122026_101500.csv');
    const raw = fs.readFileSync(file);
    assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(raw), 'fichier de test en Windows-1252');
    const sheets = await readTable(file);
    assert.ok(sheets[0].rows.some(r => r.includes('Stockage sécurisé de l\'historique')), 'accents décodés');
    const { results, columns } = parseCampaignExport(sheets, {}, testIdRe);
    assert.deepStrictEqual([columns.ref, columns.verdict, columns.date, columns.tcId], ['TC_REF', 'EXEC_STATUS', 'EXEC_DATE', 'TC_ID']);
    assert.deepStrictEqual(results.map(r => `${r.id}=${r.verdict}@${r.iteration}#${r.executions}`),
      ['TC-001=PASS@1 Sprint 1#1', 'TC-002=PASS@2 Sprint 2#2', 'TC-010=BLOCKED@1 Sprint 1#2', 'TC-011=PASS@2 Sprint 2#1', 'TC-020=FAIL@2 Sprint 2#1']);
    assert.strictEqual(results[1].date, '2026-12-08T11:20:00');
    // Export complet (une ligne par pas), statuts en français, sans référence, BOM UTF-8
    const full = '﻿IT_NUM;IT_NAME;TC_ID;TC_NAME;TC_REF;EXEC_STATUS;EXEC_DATE;STEP_NUM;EXEC_STEP_STATUS\n' +
      '1;It 1;7;TC-030 Connexion;;Échec;2026-11-02 10:00:00;1;Succès\n1;It 1;7;TC-030 Connexion;;Échec;2026-11-02 10:00:00;2;Échec\n' +
      '2;It 2;7;TC-030 Connexion;;Succès;2026-11-20 09:00:00;1;Succès\n2;It 2;8;Déconnexion;;À exécuter;;1;\n';
    const r2 = parseCampaignExport(await (async () => require('../src/trace/tables').readCsv(decodeText(Buffer.from(full, 'utf8'))))(), {}, testIdRe).results;
    assert.deepStrictEqual(r2.map(r => `${r.id}=${r.verdict}#${r.executions}`), ['TC-030=PASS#2', 'Déconnexion=NOT_RUN#1']);
    // Export personnalisé (« TC - Reference », « EXEC - Status »)
    const custom = [{ name: 'F', rows: [['CPG - Name', 'TC - Reference', 'TC - Name', 'EXEC - Status', 'EXEC - Execution date'], ['C', 'TC-040', 'X', 'Blocked', '03/12/2026']] }];
    assert.deepStrictEqual(parseCampaignExport(custom, {}, testIdRe).results.map(r => `${r.id}=${r.verdict}`), ['TC-040=BLOCKED']);
    assert.throws(() => parseCampaignExport([{ name: 'F', rows: [['A', 'B'], ['1', '2']] }], {}, testIdRe), /EXEC_STATUS/);
    for (const [k, v] of Object.entries({ SUCCESS: 'PASS', FAILURE: 'FAIL', BLOCKED: 'BLOCKED', READY: 'NOT_RUN', UNTESTABLE: 'NA', 'Non testable': 'NA', 'En cours': 'NOT_RUN', Arbitré: 'NA', Bloqué: 'BLOCKED' })) assert.strictEqual(squashVerdict(k), v, k);
    assert.strictEqual(isoDate('5/1/2026 8:05'), '2026-01-05T08:05:00');
    // Chargement : rattaché par référence, dernière exécution toutes sources « Campagne » confondues
    const cfg = { levels: [], tests: { robot: [], campaigns: [{ files: 'squash/*.csv' }] } };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specnav-cpg-'));
    fs.mkdirSync(path.join(tmp, 'squash'));
    fs.copyFileSync(file, path.join(tmp, 'squash', 'a.csv'));
    fs.writeFileSync(path.join(tmp, 'squash', 'b.csv'), 'TC_REF;TC_NAME;EXEC_STATUS;EXEC_DATE\nTC-002;Guidage;FAILURE;09/12/2026 08:00\n');
    try {
      const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
      const src = await loadSources(/** @type {any} */ (cfg), { root: tmp, idRe, findFiles: async g => walk(tmp).filter(f => g.some(x => matchesGlob(x, path.relative(tmp, f).split(path.sep).join('/')))), pdfLines: async () => [], pdfText: async () => '' });
      assert.deepStrictEqual(src.errors, []);
      const m = new SpecModel(); m.options = { ...DEFAULT_OPTIONS }; m.rebuild();
      const r = buildTraceability({ model: m, levels: [], matrices: [], tests: src.tests });
      assert.strictEqual(r.tests.find(t => t.id === 'TC-002').verdict, 'FAIL', 'b.csv (09/12) plus récent que a.csv (08/12)');
      assert.strictEqual(r.tests.find(t => t.id === 'TC-001').verdict, 'PASS');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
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
    for (const f of [...fs.readdirSync(EX).filter(f => /\.(docx|pdf)$/.test(f)), 'tracabilite/specs/SRS_IHM_v1.0.docx']) m.setSpec(f, { name: path.basename(f), path: path.join(EX, f), text: await extractText(path.join(EX, f), { vendorDir: VENDOR, pdfEngine: 'pdfjs' }) });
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
    assert.deepStrictEqual(src.tests.map(t => `${t.id}:${t.results.map(r => r.verdict).join('+')}`), ['TC-001:PASS+PASS+PASS', 'TC-002:FAIL+PASS+FAIL', 'TC-003:PASS', 'TC-004:', 'TC-010:BLOCKED+BLOCKED', 'TC-011:PASS+PASS', 'TC-020:FAIL']);
    const r = buildTraceability({ model: m, levels: cfg.levels, matrices: src.matrices, tests: src.tests });
    TRACE = r;
    assert.deepStrictEqual(r.levels.map(l => `${l.name}:${l.docs.map(d => d.name).join(',')}`), ['Système:SYS_Spec_v1.0.docx', 'Logiciel:SRS_IHM_v1.0.docx,SRS_Navigation_v2.0.docx', 'Conception:SDD_Navigation_v1.0.pdf']);
    const st = Object.fromEntries([...r.reqs.values()].map(q => [q.id, q.isLeaf ? q.testStatus : q.status]));
    assert.deepStrictEqual(st, {
      'SYS-001': 'C', 'SYS-002': 'C', 'SYS-003': 'NONE', 'SYS-004': 'NC', 'SYS-005': 'NA', 'SYS-006': 'LINK',
      'SRS-IHM-001': 'NONE', 'SRS-IHM-002': 'NONE',
      'SRS-NAV-001': 'C', 'SRS-NAV-002': 'C', 'SRS-NAV-003': 'PC', 'SRS-NAV-010': 'NC', 'SRS-NAV-007': 'C', 'SRS-NAV-005': 'NA', 'SRS-NAV-008': 'NONE',
      'SDD-NAV-001': 'PASS', 'SDD-NAV-002': 'FAIL', 'SDD-NAV-003': 'UNTESTED', 'SDD-NAV-004': 'BLOCKED'
    });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    assert.strictEqual(get('SYS-006').applicable, false);
    // Applicabilité par document enfant
    const tg = id => Object.fromEntries(get(id).targets.map(t => [t.docName.replace(/_v.*$/, ''), `${t.applicable}:${t.status}`]));
    assert.deepStrictEqual(tg('SYS-001'), { SRS_IHM: 'true:C', SRS_Navigation: 'true:C' });
    assert.deepStrictEqual(tg('SYS-002'), { SRS_IHM: 'false:NA', SRS_Navigation: 'true:C' }, 'N/A dans la matrice IHM');
    assert.deepStrictEqual(tg('SYS-003'), { SRS_IHM: 'true:NONE', SRS_Navigation: 'true:PC' }, 'attribut « Navigation, IHM »');
    assert.deepStrictEqual(tg('SYS-004'), { SRS_IHM: 'false:NA', SRS_Navigation: 'true:NC' }, 'attribut « Navigation »');
    assert.deepStrictEqual(tg('SYS-005'), { SRS_IHM: 'false:NA', SRS_Navigation: 'false:NA' });
    assert.strictEqual(get('SYS-005').applicable, false, 'N/A pour tous les documents enfants');
    assert.ok(/attribut Applicabilité = Navigation/.test(get('SYS-004').targets.find(t => /IHM/.test(t.docName)).by));
    assert.ok(get('SRS-NAV-001').children.find(c => c.stale && c.citedVersion === '1'), 'SDD-NAV-001 cite une version obsolète');
    assert.ok(get('SRS-NAV-001').tests.find(t => t.id === 'TC-003' && t.stale));
    // Test réussi mais sur une version obsolète : avertissement (STALE), pas « réussi »
    assert.strictEqual(get('SRS-NAV-001').tests.find(t => t.id === 'TC-003').status, 'STALE');
    assert.strictEqual(get('SRS-NAV-001').tests.find(t => t.id === 'TC-001').status, 'PASS');
    assert.strictEqual(get('SRS-NAV-001').testStatus, 'STALE');
    assert.ok(get('SYS-002').matrix[0].stale);
    const types = {};
    for (const i of r.issues) types[i.type] = (types[i.type] || 0) + 1;
    assert.deepStrictEqual(types, {
      'matrix-unknown-parent': 1, 'test-unknown-req': 1, 'stale-coverage': 2, partial: 2, 'non-compliant': 2, 'status-contradiction': 3,
      applicability: 1, 'stale-test': 1, transferred: 1, uncovered: 4, 'matrix-missing': 2, 'test-failed': 2, untested: 1
    });
    const msg = type => r.issues.filter(i => i.type === type).map(i => i.message).join('\n');
    assert.ok(/SYS-002\/2 est déclarée N\/A dans .*Matrice_IHM_vs_SYS\.xlsx \(ligne 3\) mais est liée à SRS-IHM-002\./.test(msg('status-contradiction')), msg('status-contradiction'));
    assert.ok(/SYS-004\/1 est déclarée NC dans .*Matrice_SRS_vs_SYS\.xlsx \(ligne 7\) mais est liée à SRS-NAV-005\./.test(msg('status-contradiction')));
    assert.ok(/SYS-003\/1 n'est couverte par aucune exigence de SRS_IHM_v1\.0\.docx/.test(msg('uncovered')));
    assert.ok(/SYS-003\/1 est absente de la matrice .*Matrice_IHM_vs_SYS/.test(msg('matrix-missing')));
    assert.ok(!/SYS-004/.test(msg('matrix-missing')), 'SYS-004 non applicable à l\'IHM : absente de la matrice IHM sans incohérence');
    const sys = r.stats.find(s => s.docName === 'SYS_Spec_v1.0.docx');
    assert.deepStrictEqual([sys.total, sys.applicable, sys.notApplicable], [6, 4, 2]);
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
    assert.strictEqual([...r.reqs.values()].find(q => q.id === 'A-001').status, 'C', 'pas de matrice : compliance par traçabilité');
    // L'applicabilité par défaut vaut pour tous les niveaux : B-001 (sans Lot) n'a pas à être testée
    assert.strictEqual([...r.reqs.values()].find(q => q.id === 'B-001').applicable, false);
    assert.ok(!r.issues.some(i => i.type === 'untested'));
    const r2 = buildTraceability({ model: m, levels: [{ name: 'A', documents: ['A_*.docx'] }, { name: 'B', documents: ['B_*.docx'] }], matrices: [], tests: [] });
    assert.ok(r2.issues.some(i => i.type === 'untested' && /B-001/.test(i.message)));
    assert.ok(r2.issues.some(i => i.type === 'uncovered' && /A-002/.test(i.message)));
  });

  test('traçabilité : applicabilité par document enfant (matrice N/A, colonne enfant, attribut)', () => {
    const { attributeApplicability } = require('../src/trace/engine');
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    const reqTxt = (id, title, body, attrs = []) => `[${id}] (${title})\n${body}\n${attrs.map(([k, v]) => `${k}: ${v}`).join('\n')}\n[ReqEnd]`;
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: [
      reqTxt('P-001/1', 'Un', 'Texte.'), reqTxt('P-002/1', 'Deux', 'Texte.'), reqTxt('P-003/1', 'Trois', 'Texte.', [['Applicabilité', 'Bord']]),
      reqTxt('P-004/1', 'Quatre', 'Texte.', [['Applicabilité', 'Bord; Sol']]), reqTxt('P-005/1', 'Cinq', 'Texte.', [['Applicabilité', 'Bord, Lune']])].join('\n') });
    m.setSpec('a', { name: 'SSS_Bord_v1.docx', path: '/x/SSS_Bord_v1.docx', text: [reqTxt('B-001/1', 'B1', 'Couvre P-001/1.'), reqTxt('B-002/1', 'B2', 'Couvre P-004/1.')].join('\n') });
    m.setSpec('b', { name: 'SSS_Sol_v1.docx', path: '/x/SSS_Sol_v1.docx', text: [reqTxt('S-001/1', 'S1', 'Couvre P-002/1.'), reqTxt('S-002/1', 'S2', 'Couvre P-003/1.')].join('\n') });
    m.rebuild();
    const entry = (parentId, status, childIds = []) => ({ parentId, status, rawStatus: status === 'NA' ? 'N/A' : status, childIds: childIds.map(id => ({ id })), extra: {}, row: 1, sheet: 'F' });
    // Matrice commune aux deux documents enfants, avec colonne « exigence enfant »
    const matrix = { entries: [entry('P-001', 'C', ['B-001']), entry('P-002', 'NA'), entry('P-003', 'C', ['S-002']), entry('P-004', 'C', ['B-002'])], columns: {}, warnings: [] };
    const r = buildTraceability({
      model: m, applicabilityAttribute: 'Applicabilité',
      levels: [{ name: 'Système', documents: ['SYS_*.docx'] }, { name: 'Sous-système', documents: [{ files: 'SSS_Bord*.docx', alias: 'Bord' }, { files: 'SSS_Sol*.docx', alias: ['Sol', 'Segment sol'] }] }],
      matrices: [{ file: 'm.xlsx', name: 'm.xlsx', parent: 'SYS_*.docx', child: 'SSS_*.docx', matrix: /** @type {any} */ (matrix) }], tests: []
    });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    const tg = id => get(id).targets.map(t => `${t.docName.slice(4, 7)}=${t.applicable}:${t.status}`).join(' ');
    // P-001 : la colonne enfant ne cite que Bord → non applicable à Sol
    assert.strictEqual(tg('P-001'), 'Bor=true:C Sol=false:NA');
    assert.strictEqual(get('P-001').status, 'C');
    assert.ok(/cite des exigences d'un autre document/.test(get('P-001').targets[1].by));
    // P-002 : N/A pour toute la matrice, mais citée par S-001 → contradiction
    assert.strictEqual(get('P-002').applicable, false);
    assert.ok(get('P-002').issues.some(i => i.type === 'status-contradiction' && /déclarée N\/A dans m\.xlsx \(ligne 1\) mais est liée à S-001/.test(i.message)));
    // P-003 : attribut « Bord » mais la matrice la couvre par Sol → désaccord signalé, la matrice l'emporte
    assert.strictEqual(tg('P-003'), 'Bor=false:NA Sol=true:C');
    assert.strictEqual(get('P-003').issues.filter(i => i.type === 'applicability').length, 2, get('P-003').issues.map(i => i.message).join('\n'));
    // P-004 : attribut « Bord; Sol », matrice ne cite que Bord → Sol non applicable d'après la matrice, désaccord
    assert.strictEqual(tg('P-004'), 'Bor=true:C Sol=false:NA');
    assert.ok(get('P-004').issues.some(i => i.type === 'applicability' && /applicable à SSS_Sol/.test(i.message)));
    // P-005 : absente de la matrice ; « Lune » ne correspond à aucun document
    assert.strictEqual(tg('P-005'), 'Bor=true:NONE Sol=false:NA');
    assert.ok(get('P-005').issues.some(i => i.type === 'uncovered' && /SSS_Bord/.test(i.message)));
    assert.ok(get('P-005').issues.some(i => i.type === 'applicability' && /« Lune »/.test(i.message)));
    assert.ok(get('P-005').issues.some(i => i.type === 'matrix-missing'));
    // Valeurs Oui / Non de l'attribut
    const one = attrs => attributeApplicability(/** @type {any} */ ({ attributes: attrs }), 'applicabilite', []);
    assert.ok(one([{ key: 'Applicabilité', value: 'Oui' }]).all);
    assert.ok(one([{ key: 'Applicabilité', value: 'N/A' }]).none);
    assert.ok(one([{ key: 'Applicabilité', value: 'sans objet' }]).none);
    assert.strictEqual(one([{ key: 'Autre', value: 'Non' }]), null);
    // Sans aucune information : un seul document enfant suffit
    const r2 = buildTraceability({ model: m, levels: [{ name: 'Système', documents: ['SYS_*.docx'] }, { name: 'Sous-système', documents: ['SSS_*.docx'] }], matrices: [], tests: [] });
    const p1 = [...r2.reqs.values()].find(q => q.id === 'P-001');
    assert.deepStrictEqual([p1.status, p1.targets.map(t => t.applicable).join()], ['C', ',']);
    assert.ok(!p1.issues.some(i => i.type === 'uncovered'));
  });

  test('traçabilité : exigences parents, en-tête parent recopié dans le document enfant', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[P-001/2] (Un)\nTexte.\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\n[ReqEnd]' });
    // Le document enfant recopie l'exigence parent (même format d'en-tête) avant ses propres exigences
    m.setSpec('c', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: [
      '[P-001/2] (Un)', 'Rappel de l\'exigence système.', '[ReqEnd]',
      '[C-001/1] (Enfant)', 'Couvre P-001/2 et P-002/1.', '[ReqEnd]',
      '[C-002/1] (Autre)', 'Couvre P-001/1.', '[ReqEnd]'].join('\n') });
    m.rebuild();
    assert.ok(!(m.incoming.get([...m.byUid.values()].find(q => q.id === 'P-001' && q.specKey === 'p').uid) || []).length, 'le modèle résout vers la copie locale');
    const r = buildTraceability({ model: m, levels: [{ name: 'Système', documents: ['SYS_*.docx'] }, { name: 'Logiciel', documents: ['SRS_*.docx'] }], matrices: [], tests: [] });
    const get = (id, doc) => [...r.reqs.values()].find(q => q.id === id && q.docName === doc);
    assert.deepStrictEqual(get('P-001', 'SYS_v1.docx').children.map(c => m.byUid.get(c.uid).id).sort(), ['C-001', 'C-002']);
    assert.strictEqual(get('P-001', 'SYS_v1.docx').status, 'C');
    assert.ok(r.issues.some(i => i.type === 'duplicate-id' && /P-001 est défini à la fois dans SYS_v1\.docx/.test(i.message)));
    // Sens inverse : exigences parents
    assert.deepStrictEqual(get('C-001', 'SRS_v1.docx').parents.map(c => `${c.id}:${c.stale}`), ['P-001:false', 'P-002:false']);
    assert.deepStrictEqual(get('C-002', 'SRS_v1.docx').parents.map(c => `${c.id}:${c.stale}:${c.citedVersion}`), ['P-001:true:1']);
    assert.deepStrictEqual(get('P-001', 'SYS_v1.docx').parents, []);
  });

  test('traçabilité : trace directe en sautant un niveau (conception → système)', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('a', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[A-001/2] (Un)\nTexte.\n[ReqEnd]\n[A-002/1] (Deux)\nTexte.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: '[B-001/1] (B)\nCouvre A-002/1.\n[ReqEnd]' });
    m.setSpec('c', { name: 'SDD_v1.docx', path: '/x/SDD_v1.docx', text: '[C-001/1] (C)\nCouvre B-001/1 et directement A-001/1.\n[ReqEnd]\n[C-002/1] (C2)\nCouvre A-002.\n[ReqEnd]' });
    m.rebuild();
    const r = buildTraceability({ model: m, levels: [{ name: 'Système', documents: ['SYS_*'] }, { name: 'Logiciel', documents: ['SRS_*'] }, { name: 'Conception', documents: ['SDD_*'] }], matrices: [], tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    // A-001 : aucune exigence logicielle, mais tracée directement par C-001 → liée, pas « non couverte »
    assert.strictEqual(get('A-001').status, 'LINK');
    assert.deepStrictEqual(get('A-001').children.map(c => `${m.byUid.get(c.uid).id}:${c.skip}:${c.level}:${c.stale}`), ['C-001:true:2:true']);
    assert.ok(!get('A-001').issues.some(i => i.type === 'uncovered'));
    assert.ok(get('A-001').issues.some(i => i.type === 'skip-level' && /C-001 \(Conception\)/.test(i.message)));
    assert.ok(get('A-001').issues.some(i => i.type === 'stale-coverage' && /C-001 cite la version 1/.test(i.message)));
    // Colonne « Exigences parents » de C-001 : B-001 (niveau suivant) et A-001 (trace directe)
    assert.deepStrictEqual(get('C-001').parents.map(p => `${p.id}:${p.skip}`), ['B-001:false', 'A-001:true']);
    // A-002 : couverte par B-001 et aussi tracée directement par C-002
    assert.deepStrictEqual(get('A-002').children.map(c => `${m.byUid.get(c.uid).id}:${!!c.skip}`), ['B-001:false', 'C-002:true']);
    assert.deepStrictEqual(get('C-002').parents.map(p => p.id), ['A-002']);
    // Dernier niveau : test réussi sur version obsolète → STALE ; un échec reste plus grave
    const t = (id, req, v) => ({ key: id, id, name: id, source: 'S', reqs: [req], results: [{ verdict: v, raw: v, source: 'S' }] });
    const r2 = buildTraceability({ model: m, levels: [{ name: 'Système', documents: ['SYS_*'] }], matrices: [], tests: [t('T1', { id: 'A-001', version: '1' }, 'PASS'), t('T2', { id: 'A-002', version: '1' }, 'PASS'), t('T3', { id: 'A-002', version: '0' }, 'FAIL')] });
    const a1 = [...r2.reqs.values()].find(q => q.id === 'A-001'), a2 = [...r2.reqs.values()].find(q => q.id === 'A-002');
    assert.deepStrictEqual([a1.testStatus, a1.tests[0].status, a1.tests[0].verdict], ['STALE', 'STALE', 'PASS']);
    assert.strictEqual(a2.testStatus, 'FAIL');
    assert.ok(r2.stats[0].counts.STALE === 1);
  });

  test('filtre : « || » entre groupes de conditions', () => {
    const { parseFilter, matchesFilter, combineFilter } = require('../src/core/attrFilter');
    const r = (st, lot) => ({ id: 'X', title: 't', text: '', attributes: [{ key: 'Statut', value: st }, { key: 'Lot', value: lot }] });
    const f = parseFilter('Statut = NC || Statut = Validé | En revue; Lot = 1');
    assert.deepStrictEqual(f.groups.map(g => g.map(c => `${c.key}${c.op}${c.values.join('/')}`)), [['Statut=NC'], ['Statut=Validé/En revue', 'Lot=1']]);
    assert.strictEqual(f.conditions.length, 3);
    assert.deepStrictEqual([r('NC', '2'), r('Validé', '1'), r('En revue', '1'), r('Validé', '2'), r('Brouillon', '1')].map(x => matchesFilter(x, f)), [true, true, true, false, false]);
    assert.throws(() => parseFilter('Statut = NC ||'), /Groupe vide/);
    assert.throws(() => parseFilter('|| Lot = 1'), /Groupe vide/);
    assert.strictEqual(parseFilter('Statut = A | B').groups.length, 1, 'un seul « | » sépare des valeurs');
    assert.strictEqual(combineFilter('A = 1 || B = 2', 'C = 3'), 'A = 1; C = 3 || B = 2; C = 3');
    assert.strictEqual(combineFilter('A = 1', 'C = 3', 'or'), 'A = 1 || C = 3');
    assert.strictEqual(combineFilter('', 'C = 3'), 'C = 3');
    // Champs de traçabilité
    const { filterSubject } = require('../src/trace/traceIndex');
    const { LABELS } = require('../src/trace/engine');
    const q = [...TRACE.reqs.values()];
    const sel = expr => q.filter(i => matchesFilter(filterSubject({ id: i.id, version: i.version, title: i.title, text: '', attributes: [] }, i, LABELS), parseFilter(expr), i.docName)).map(i => i.id).sort();
    assert.deepStrictEqual(sel('Couverture ~ NC || Test ~ Échec'), ['SDD-NAV-002', 'SRS-NAV-010', 'SYS-004']);
  });

  test('attributs : clés avec parenthèses et « & # + », filtre d\'applicabilité', () => {
    const { parseRequirements } = require('../src/core/parser');
    const { LEGACY_DEFAULTS } = require('../src/core/defaults');
    const { resolveFileOptions } = require('../src/core/fileOverrides');
    const text = ['[A-001/1] (Un)', 'Le système doit X (voir note) : rapide.', 'Product Option(s): OPT1', 'Allocation (SW): BACK', 'R&D Owner: Bob', '[ReqEnd]',
      '[A-002/1] (Deux)', 'Texte.', 'Req Allocation: BACK, FRONT', '[ReqEnd]', '[A-003/1] (Trois)', 'Texte.', 'Allocation (SW): FRONT', '[ReqEnd]'].join('\n');
    const reqs = parseRequirements(text, compileOptions(DEFAULT_OPTIONS)).requirements;
    assert.deepStrictEqual(reqs[0].attributes.map(a => `${a.key}=${a.value}`), ['Product Option(s)=OPT1', 'Allocation (SW)=BACK', 'R&D Owner=Bob']);
    assert.strictEqual(reqs[0].text, 'Le système doit X (voir note) : rapide.');
    const { parseFilter, matchesFilter } = require('../src/core/attrFilter');
    const f = parseFilter('Allocation (SW) ~ BACK || Req Allocation ~ BACK');
    assert.deepStrictEqual(reqs.map(r => matchesFilter(r, f)), [true, true, false]);
    // Ancienne valeur par défaut recopiée dans les paramètres ou une règle de fichier
    const old = LEGACY_DEFAULTS.attributePattern[0];
    assert.notStrictEqual(old, DEFAULT_OPTIONS.attributePattern);
    const o = resolveFileOptions({ ...DEFAULT_OPTIONS, fileOverrides: [{ files: '*.docx', attributePattern: old }] }, 'a.docx').options;
    assert.strictEqual(o.attributePattern, DEFAULT_OPTIONS.attributePattern);
  });

  test('extraction : pages ignorées (PDF, Word, texte)', async () => {
    const { parsePageSpec, filterPages } = require('../src/core/pages');
    const sel = (spec, total) => [...Array(total)].map((_, i) => i + 1).filter(i => parsePageSpec(spec)(i, total)).join(',');
    assert.strictEqual(sel('1-2, -1', 10), '1,2,10');
    assert.strictEqual(sel('-2--1', 10), '9,10');
    assert.strictEqual(sel('-3..-1; 1', 10), '1,8,9,10');
    assert.strictEqual(sel('8-', 10), '8,9,10');
    assert.strictEqual(sel('', 10), '');
    assert.strictEqual(sel('12', 10), '', 'page inexistante');
    assert.throws(() => parsePageSpec('premières'), /n'est pas compris/);
    assert.throws(() => parsePageSpec('0'), /commence à 1/);
    assert.deepStrictEqual(filterPages(['a', 'b', 'c'], '-1'), { pages: ['a', 'b'], removed: [3] });
    // Word : pagination enregistrée par Word (w:lastRenderedPageBreak), sinon sauts explicites
    const { documentXmlToText, PAGE_MARK } = require('../src/extract/docx');
    const p = (body) => `<w:document><w:body>${body}</w:body></w:document>`;
    const para = (t, pre = '') => `<w:p>${pre}<w:r><w:t>${t}</w:t></w:r></w:p>`;
    const split = x => x.split('\n').join('/').split(PAGE_MARK).map(z => z.replace(/^\/|\/$/g, ''));
    const lrpb = '<w:r><w:lastRenderedPageBreak/></w:r>';
    assert.deepStrictEqual(split(documentXmlToText(p(para('A') + para('B', lrpb) + `<w:p><w:r><w:t>C1</w:t></w:r>${lrpb}<w:r><w:t>C2</w:t></w:r></w:p>` + para('D')), { pages: true })), ['A', 'B/C1C2', 'D'],
      'paragraphe à cheval : sur la page où il commence');
    const ppr = x => `<w:pPr>${x}</w:pPr>`;
    assert.deepStrictEqual(split(documentXmlToText(p(para('A') + para('B', ppr('<w:pageBreakBefore/>')) + para('C', ppr('<w:sectPr><w:type w:val="nextPage"/></w:sectPr>')) + para('D') +
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + para('E')), { pages: true })), ['A', 'B/C', 'D', '/E']);
    assert.strictEqual(documentXmlToText(p(para('A') + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + para('B'))), 'A\n\n\nB', 'sans « pages » : texte inchangé (saut = ligne vide)');
    // Extraction complète
    const docx = path.join(__dirname, 'fixtures', 'pages.docx');
    const ids = async (file, ignorePages) => parseRequirements(await extractText(file, { vendorDir: VENDOR, pdfEngine: 'pdfjs', ignorePages }), compileOptions(DEFAULT_OPTIONS)).requirements.map(r => r.id);
    const { parseRequirements } = require('../src/core/parser');
    assert.deepStrictEqual(await ids(docx, ''), ['SOM-001', 'PG-001', 'PG-002', 'ANX-001']);
    assert.deepStrictEqual(await ids(docx, '1-2, -1'), ['PG-001', 'PG-002']);
    const logs = [];
    await extractText(docx, { vendorDir: VENDOR, ignorePages: '1', log: m => logs.push(m) });
    assert.ok(logs.some(m => /page\(s\) 1 ignorée\(s\) sur 4 \(pagination Word non enregistrée/.test(m)), logs.join('\n'));
    await assert.rejects(extractText(docx, { vendorDir: VENDOR, ignorePages: 'fin' }), /pages à ignorer/);
    // PDF : pages réelles
    const pdf = path.join(__dirname, 'fixtures', 'header_footer.pdf');
    const pages = await pdfToPages(pdf, fs.readFileSync(pdf), { vendorDir: VENDOR, pdfEngine: 'pdfjs' });
    assert.ok(pages.length >= 2);
    const all = await extractText(pdf, { vendorDir: VENDOR, pdfEngine: 'pdfjs' });
    const noFirst = await extractText(pdf, { vendorDir: VENDOR, pdfEngine: 'pdfjs', ignorePages: '1' });
    for (const t of ['[PAG-001/1]', 'Document de test : en-têtes et pieds de page']) assert.ok(all.includes(t) && !noFirst.includes(t), t);
    assert.ok(noFirst.includes('[PAG-003/1]'));
    // En-têtes toujours détectés sur les pages restantes
    assert.ok(!noFirst.includes('Diffusion restreinte'));
    // Texte : pages séparées par « form feed »
    const txt = path.join(os.tmpdir(), `specnav-pages-${process.pid}.txt`);
    fs.writeFileSync(txt, 'garde\f[T-001/1] (Un)\nX\n[ReqEnd]\fannexe [T-009/1] (Neuf)\n[ReqEnd]');
    try { assert.deepStrictEqual(await ids(txt, '1, -1'), ['T-001']); } finally { fs.rmSync(txt, { force: true }); }
  });

  test('extension : pages ignorées par document (fileOverrides)', async () => {
    const { ext, vs } = ctx();
    const docx = path.join(__dirname, 'fixtures', 'pages.docx');
    vs.__state.files.push(docx);
    try {
      await ext.index.refresh();
      const spec = () => [...ext.index.model.specs.values()].find(s => s.name.endsWith('pages.docx'));
      assert.deepStrictEqual(spec().requirements.map(r => r.id), ['SOM-001', 'PG-001', 'PG-002', 'ANX-001']);
      vs.__state.config['specNav.requirement.fileOverrides'] = [{ name: 'Garde et annexe', files: 'pages.docx', ignorePages: '1-2, -1' }];
      ext.index.applyOptions(true);
      await ext.index.refresh({ force: true });
      assert.deepStrictEqual(spec().requirements.map(r => r.id), ['PG-001', 'PG-002']);
    } finally {
      delete vs.__state.config['specNav.requirement.fileOverrides'];
      vs.__state.files.pop();
      ext.index.applyOptions(true);
      await ext.index.refresh({ force: true });
    }
  });

  test('traçabilité : compliance par la traçabilité quand aucune matrice n\'est déclarée', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: ['[P-001/2] (Un)\nT.\n[ReqEnd]', '[P-002/2] (Deux)\nT.\n[ReqEnd]', '[P-003/1] (Trois)\nT.\n[ReqEnd]', '[P-004/1] (Quatre)\nT.\n[ReqEnd]'].join('\n') });
    m.setSpec('a', { name: 'SRS_Bord_v1.docx', path: '/x/SRS_Bord_v1.docx', text: '[B-001/1] (B1)\nCouvre P-001/2 et P-003.\n[ReqEnd]\n[B-002/1] (B2)\nCouvre P-002/1.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_Sol_v1.docx', path: '/x/SRS_Sol_v1.docx', text: '[S-001/1] (S1)\nCouvre P-001 et P-004.\n[ReqEnd]' });
    m.rebuild();
    const levels = [{ name: 'Système', documents: ['SYS_*.docx'] }, { name: 'Logiciel', documents: ['SRS_*.docx'] }];
    const tg = (r, id) => { const q = [...r.reqs.values()].find(x => x.id === id); return `${q.status}|` + q.targets.map(t => `${t.docName.slice(4, 7)}=${t.status}:${t.source}`).join(' '); };
    // Aucune matrice : citée (version courante) → C par traçabilité ; citée sur une version obsolète → lien
    const r = buildTraceability({ model: m, levels, matrices: [], tests: [] });
    assert.strictEqual(tg(r, 'P-001'), 'C|Bor=C:trace Sol=C:trace');
    assert.strictEqual(tg(r, 'P-002'), 'LINK|Bor=LINK:trace Sol=NONE:matrix');
    assert.ok([...r.reqs.values()].find(x => x.id === 'P-002').issues.some(i => i.type === 'stale-coverage'));
    assert.strictEqual(tg(r, 'P-003'), 'C|Bor=C:trace Sol=NONE:matrix', 'version non citée : pas de version à contrôler');
    // Matrice déclarée vers SRS_Sol seulement : Sol suit la matrice, Bord reste par traçabilité
    const matrix = { entries: [{ parentId: 'P-001', status: 'PC', rawStatus: 'PC', childIds: [], extra: {}, row: 2, sheet: 'F' }], columns: {}, warnings: [] };
    const r2 = buildTraceability({ model: m, levels, matrices: [{ file: 'm.xlsx', name: 'm.xlsx', parent: 'SYS_*.docx', child: 'SRS_Sol*.docx', matrix: /** @type {any} */ (matrix) }], tests: [] });
    assert.strictEqual(tg(r2, 'P-001'), 'PC|Bor=C:trace Sol=PC:matrix', 'la matrice rend P-001 applicable à Sol : le moins bon l\'emporte');
    assert.strictEqual(tg(r2, 'P-004'), 'LINK|Bor=NONE:matrix Sol=LINK:matrix', 'matrice déclarée mais exigence absente : simple lien');
    assert.ok([...r2.reqs.values()].find(x => x.id === 'P-004').issues.some(i => i.type === 'matrix-missing'));
    // Option désactivée : simple lien
    const r3 = buildTraceability({ model: m, levels, matrices: [], tests: [], complianceWithoutMatrix: false });
    assert.strictEqual(tg(r3, 'P-001'), 'LINK|Bor=LINK:matrix Sol=LINK:matrix');
  });

  test('traçabilité : attribut d\'applicabilité sans nom de document (« 1.0 ») ignoré', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.pdf', path: '/x/SYS_v1.pdf', text: ['[SYS-1/1] (Un)', 'Le système doit X.', 'Allocation : FRONT;', 'BACK;', 'Product Version Applicability : 1.0', '[ReqEnd]',
      '[SYS-2/1] (Deux)', 'Le système doit Y.', 'Allocation : FRONT;', 'Product Version Applicability : 1.0', '[ReqEnd]'].join('\n') });
    m.setSpec('c', { name: 'SOFT_v1.pdf', path: '/x/SOFT_v1.pdf', text: '[SOFT-1/1] (S)\nCouvre SYS-1 et SYS-2.\n[ReqEnd]' });
    m.rebuild();
    const r = buildTraceability({ model: m, applicabilityAttribute: 'Product Version Applicability',
      levels: [{ name: 'Système', documents: ['SYS_*'], applicability: 'Allocation ~ BACK || Req Allocation ~ BACK' }, { name: 'Logiciel', documents: ['SOFT_*'] }], matrices: [], tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    // « 1.0 » ne désigne aucun document : pas de « non applicable » à cause de l'attribut
    assert.deepStrictEqual([get('SYS-1').applicable, get('SYS-1').status, get('SYS-1').applicability], [true, 'C', '']);
    assert.ok(get('SYS-1').issues.some(i => i.type === 'applicability' && /ne désigne aucun document.*attribut ignoré/.test(i.message)));
    // Le filtre reste appliqué : SYS-2 (FRONT seulement) n'est pas applicable mais est citée
    assert.deepStrictEqual([get('SYS-2').applicable, get('SYS-2').applicability], [false, 'filtre Allocation ~ BACK || Req Allocation ~ BACK']);
    assert.ok(get('SYS-2').issues.some(i => /n'est pas applicable à SOFT_v1\.pdf \(filtre .*\) mais est citée par SOFT-1/.test(i.message)));
  });

  test('traçabilité : statut N/A, TR ou NC de matrice avec une exigence enfant liée → incohérence', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: ['P-001', 'P-002', 'P-003', 'P-004', 'P-005'].map(id => `[${id}/1] (T)\nTexte.\n[ReqEnd]`).join('\n') });
    m.setSpec('c', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: '[C-001/1] (A)\nCouvre P-001, P-002 et P-003.\n[ReqEnd]\n[C-002/1] (B)\nTexte.\n[ReqEnd]\n[C-003/1] (C)\nCouvre P-005.\n[ReqEnd]' });
    m.rebuild();
    const e = (parentId, status, childIds = [], row = 1) => ({ parentId, status, rawStatus: status === 'NA' ? 'N/A' : status, childIds: childIds.map(id => ({ id })), extra: {}, row, sheet: 'F' });
    const matrix = { entries: [e('P-001', 'NA', [], 2), e('P-002', 'TR', [], 3), e('P-003', 'NC', [], 4), e('P-004', 'TR', ['C-002'], 5), e('P-005', 'C', [], 6)], columns: {}, warnings: [] };
    const r = buildTraceability({ model: m, levels: [{ name: 'Système', documents: ['SYS_*'] }, { name: 'Logiciel', documents: ['SRS_*'] }], matrices: [{ file: 'm.xlsx', name: 'm.xlsx', child: 'SRS_*', matrix: /** @type {any} */ (matrix) }], tests: [] });
    const msgs = id => [...r.reqs.values()].find(q => q.id === id).issues.filter(i => i.type === 'status-contradiction').map(i => i.message);
    assert.deepStrictEqual(msgs('P-001'), ['P-001/1 est déclarée N/A dans m.xlsx (ligne 2) mais est liée à C-001.']);
    assert.deepStrictEqual(msgs('P-002'), ['P-002/1 est déclarée TR dans m.xlsx (ligne 3) mais est liée à C-001.']);
    assert.deepStrictEqual(msgs('P-003'), ['P-003/1 est déclarée NC dans m.xlsx (ligne 4) mais est liée à C-001.']);
    assert.deepStrictEqual(msgs('P-004'), ['P-004/1 est déclarée TR dans m.xlsx (ligne 5) mais est liée à C-002 (colonne enfant de la matrice).']);
    assert.deepStrictEqual(msgs('P-005'), [], 'C : pas d\'incohérence');
    assert.ok([...r.reqs.values()].find(q => q.id === 'P-002').issues.some(i => i.type === 'status-contradiction' && i.row === 3 && i.file === 'm.xlsx'), 'ouvre la ligne de la matrice');
  });

  test('traçabilité : le filtre d\'applicabilité ne s\'applique pas aux documents qui ont une matrice', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: ['[P-001/1] (Un)\nTexte.\nAllocation : FRONT\n[ReqEnd]', '[P-002/1] (Deux)\nTexte.\nAllocation : BACK\n[ReqEnd]'].join('\n') });
    m.setSpec('a', { name: 'SRS_Front_v1.docx', path: '/x/SRS_Front_v1.docx', text: '[F-001/1] (F)\nCouvre P-001.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_Back_v1.docx', path: '/x/SRS_Back_v1.docx', text: '[B-001/1] (B)\nCouvre P-001 et P-002.\n[ReqEnd]' });
    m.rebuild();
    const matrix = { entries: [{ parentId: 'P-001', status: 'C', rawStatus: 'C', childIds: [], extra: {}, row: 2, sheet: 'F' }], columns: {}, warnings: [] };
    const r = buildTraceability({ model: m, applicability: 'Allocation ~ BACK',
      levels: [{ name: 'Système', documents: ['SYS_*'] }, { name: 'Logiciel', documents: ['SRS_*'] }],
      matrices: [{ file: 'm.xlsx', name: 'm.xlsx', child: 'SRS_Front*', matrix: /** @type {any} */ (matrix) }], tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    const tg = id => get(id).targets.map(t => `${t.docName.slice(4, 8)}=${t.applicable}:${t.status}`).join(' ');
    // P-001 (FRONT) : exclue par le filtre côté Back (pas de matrice), mais Front a une matrice qui la déclare C
    assert.strictEqual(tg('P-001'), 'Back=false:NA Fron=true:C');
    assert.strictEqual(get('P-001').applicable, true);
    assert.strictEqual(get('P-001').status, 'C');
    const msgs = get('P-001').issues.map(i => i.message);
    assert.ok(!msgs.some(x => /Front/.test(x) && /filtre/.test(x)), msgs.join('\n'));
    assert.ok(msgs.some(x => /n'est pas applicable à SRS_Back_v1\.docx \(filtre Allocation ~ BACK\) mais est citée par B-001/.test(x)), 'filtre toujours actif sans matrice');
    // P-002 (BACK) : absente de la matrice Front → signalée ; Back sans matrice → par traçabilité
    assert.strictEqual(tg('P-002'), 'Back=null:C Fron=null:NONE');
    assert.ok(get('P-002').issues.some(i => i.type === 'matrix-missing'));
    // Sans matrice nulle part : le filtre s'applique partout
    const r2 = buildTraceability({ model: m, applicability: 'Allocation ~ BACK', levels: [{ name: 'Système', documents: ['SYS_*'] }, { name: 'Logiciel', documents: ['SRS_*'] }], matrices: [], tests: [] });
    assert.strictEqual([...r2.reqs.values()].find(q => q.id === 'P-001').applicable, false);
  });

  test('traçabilité : règles d\'applicabilité sans matrice (sans filtre : tout applicable ; avec filtre : hors filtre non applicable)', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[P-001/1] (Un)\nTexte.\nAllocation : FRONT\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\nAllocation : BACK\n[ReqEnd]\n[P-003/1] (Trois)\nTexte.\n[ReqEnd]' });
    m.setSpec('a', { name: 'SRS_A_v1.docx', path: '/x/SRS_A_v1.docx', text: '[A-001/1] (A)\nCouvre P-001.\nAllocation : BACK\n[ReqEnd]\n[A-002/1] (A2)\nTexte.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_B_v1.docx', path: '/x/SRS_B_v1.docx', text: '[B-001/1] (B)\nCouvre P-002.\n[ReqEnd]' });
    m.setSpec('t', { name: 'SDD_v1.docx', path: '/x/SDD_v1.docx', text: '[D-001/1] (D)\nCouvre A-001.\n[ReqEnd]' });
    m.rebuild();
    const L = [{ name: 'S', documents: ['SYS_*'] }, { name: 'L', documents: ['SRS_*'] }, { name: 'C', documents: ['SDD_*'] }];
    const appl = r => Object.fromEntries([...r.reqs.values()].map(q => [q.id, q.applicable]));
    // Ni matrice ni filtre : toutes les exigences sont applicables
    assert.ok(Object.values(appl(buildTraceability({ model: m, levels: L, matrices: [], tests: [] }))).every(Boolean));
    // Ni matrice, filtre par défaut : les exigences hors filtre ne sont pas applicables, à tous les niveaux
    assert.deepStrictEqual(appl(buildTraceability({ model: m, levels: L, applicability: 'Allocation ~ BACK', matrices: [], tests: [] })),
      { 'P-001': false, 'P-002': true, 'P-003': false, 'A-001': true, 'A-002': false, 'B-001': false, 'D-001': false });
    // Filtre déclaré sur un seul niveau : les autres niveaux restent entièrement applicables
    assert.deepStrictEqual(appl(buildTraceability({ model: m, levels: [{ ...L[0], applicability: 'Allocation ~ BACK' }, L[1], L[2]], matrices: [], tests: [] })),
      { 'P-001': false, 'P-002': true, 'P-003': false, 'A-001': true, 'A-002': true, 'B-001': true, 'D-001': true });
    // Raison affichée
    assert.strictEqual([...buildTraceability({ model: m, levels: L, applicability: 'Allocation ~ BACK', matrices: [], tests: [] }).reqs.values()].find(q => q.id === 'P-003').applicability, 'filtre Allocation ~ BACK');
  });

  test('traçabilité : filtre d\'applicabilité par document (sélection des exigences applicables)', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_Nav_v1.docx', path: '/x/SYS_Nav_v1.docx', text: '[P-001/1] (Un)\nTexte.\nAllocation : FRONT\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\nAllocation : FRONT;\nBACK;\n[ReqEnd]\n[P-003/1] (Trois)\nTexte.\n[ReqEnd]' });
    m.setSpec('q', { name: 'SYS_Ihm_v1.docx', path: '/x/SYS_Ihm_v1.docx', text: '[Q-001/1] (Un)\nTexte.\nAllocation : FRONT\n[ReqEnd]\n[Q-002/1] (Deux)\nTexte.\nAllocation : BACK\n[ReqEnd]' });
    m.setSpec('c', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: '[C-001/1] (C)\nCouvre P-001, P-002, Q-001.\n[ReqEnd]' });
    m.rebuild();
    const levels = [{ name: 'Système', documents: ['SYS_Nav*', { files: 'SYS_Ihm*', applicability: 'Allocation ~ FRONT' }], applicability: 'Allocation ~ BACK' }, { name: 'Logiciel', documents: ['SRS_*'] }];
    const r = buildTraceability({ model: m, levels, matrices: [], tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    const appl = Object.fromEntries([...r.reqs.values()].map(q => [q.id, q.applicable]));
    // Niveau : seules les exigences dont Allocation contient BACK ; document SYS_Ihm : surchargé (FRONT)
    assert.deepStrictEqual(appl, { 'P-001': false, 'P-002': true, 'P-003': false, 'Q-001': true, 'Q-002': false, 'C-001': true });
    assert.strictEqual(get('Q-002').applicability, 'filtre Allocation ~ FRONT (SYS_Ihm_v1.docx)');
    assert.strictEqual(get('P-003').applicability, 'filtre Allocation ~ BACK');
    // Chaîne vide au niveau du document : toutes applicables
    const r2 = buildTraceability({ model: m, levels: [{ ...levels[0], documents: ['SYS_Nav*', { files: 'SYS_Ihm*', applicability: '' }] }, levels[1]], matrices: [], tests: [] });
    assert.deepStrictEqual([...r2.reqs.values()].filter(q => q.id.startsWith('Q')).map(q => q.applicable), [true, true]);
    // Filtre de niveau : s'applique aussi aux documents reliés par une matrice (le filtre par défaut non)
    const matrix = { entries: [{ parentId: 'P-001', status: 'C', rawStatus: 'C', childIds: [], extra: {}, row: 2, sheet: 'F' }], columns: {}, warnings: [] };
    const mats = [{ file: 'm.xlsx', name: 'm.xlsx', parent: 'SYS_Nav*', child: 'SRS_*', matrix: /** @type {any} */ (matrix) }];
    const r3 = buildTraceability({ model: m, levels, matrices: mats, tests: [] });
    const p1 = [...r3.reqs.values()].find(q => q.id === 'P-001');
    assert.strictEqual(p1.applicable, false);
    assert.ok(p1.issues.some(i => i.type === 'applicability' && /n'est pas applicable \(filtre Allocation ~ BACK\) mais est déclarée C dans m\.xlsx/.test(i.message)));
    const r4 = buildTraceability({ model: m, levels: [{ ...levels[0], applicability: undefined }, levels[1]], applicability: 'Allocation ~ BACK', matrices: mats, tests: [] });
    assert.strictEqual([...r4.reqs.values()].find(q => q.id === 'P-001').applicable, true, 'filtre par défaut : la matrice décide');
  });

  test('traçabilité : N/A dans la matrice pour une exigence que le filtre rend applicable', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[P-001/1] (Un)\nTexte.\nAllocation : BACK\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\nAllocation : FRONT\n[ReqEnd]' });
    m.setSpec('c', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: '[C-001/1] (C)\nTexte.\n[ReqEnd]' });
    m.rebuild();
    const e = (id, st, row) => ({ parentId: id, status: st, rawStatus: st === 'NA' ? 'N/A' : st, childIds: [], extra: {}, row, sheet: 'F' });
    const mats = [{ file: 'm.xlsx', name: 'm.xlsx', child: 'SRS_*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'NA', 2), e('P-002', 'NA', 3)], columns: {}, warnings: [] }) }];
    for (const where of ['level', 'default']) {
      const levels = [{ name: 'S', documents: ['SYS_*'], ...(where === 'level' ? { applicability: 'Allocation ~ BACK' } : {}) }, { name: 'L', documents: ['SRS_*'] }];
      const r = buildTraceability({ model: m, levels, ...(where === 'default' ? { applicability: 'Allocation ~ BACK' } : {}), matrices: mats, tests: [] });
      const p1 = [...r.reqs.values()].find(q => q.id === 'P-001'), p2 = [...r.reqs.values()].find(q => q.id === 'P-002');
      assert.deepStrictEqual([p1.applicable, p1.status, p1.targets[0].status], [false, 'NA', 'NA'], where);
      assert.ok(p1.issues.some(i => i.type === 'applicability' && i.row === 2 && /applicable selon le filtre Allocation ~ BACK mais est déclarée N\/A pour SRS_v1\.docx dans m\.xlsx \(ligne 2\)/.test(i.message)), where);
      assert.ok(!p2.issues.some(i => /applicable selon le filtre/.test(i.message)), 'hors filtre et N/A : cohérent');
    }
  });

  test('extraction : en-têtes de page PDF dont le texte apparaît aussi dans le corps de quelques pages', async () => {
    const pdf = path.join(__dirname, 'fixtures', 'header_body.pdf');
    for (const ignorePages of ['', '1-2']) {
      const t = await extractText(pdf, { vendorDir: VENDOR, pdfEngine: 'pdfjs', ignorePages, ignoreHeadersFooters: true });
      const lines = t.split('\n').map(l => l.trim());
      assert.ok(!lines.some(l => /^Page : \d+\/40$/.test(l)), 'numéro de page « Page : n/N »');
      // « Monprojet » et « . » : en-tête sur 40 pages (paysage compris), dans le corps de 1 ou 2 pages seulement
      assert.ok(lines.filter(l => l === 'Monprojet').length <= 2 && lines.filter(l => l === '.').length <= 1, JSON.stringify(lines.filter(l => l === 'Monprojet' || l === '.')));
      const reqs = require('../src/core/parser').parseRequirements(t, compileOptions(DEFAULT_OPTIONS)).requirements;
      assert.ok(reqs.length > 100 && reqs.every(r => !/Monprojet|Page :/.test(r.text + r.attributes.map(a => a.value).join(' '))), 'aucun en-tête dans les exigences');
    }
  });

  test('traçabilité : TR dans la matrice → couverture non applicable pour ce document', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[P-001/1] (Un)\nTexte.\nAllocation : BACK\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\nAllocation : BACK\n[ReqEnd]' });
    m.setSpec('a', { name: 'SRS_A_v1.docx', path: '/x/SRS_A_v1.docx', text: '[A-001/1] (A)\nCouvre P-002.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_B_v1.docx', path: '/x/SRS_B_v1.docx', text: '[B-001/1] (B)\nCouvre P-002.\n[ReqEnd]' });
    m.rebuild();
    const e = (id, st, row) => ({ parentId: id, status: st, rawStatus: st, childIds: [], extra: {}, row, sheet: 'F' });
    const mats = [{ file: 'ma.xlsx', name: 'ma.xlsx', child: 'SRS_A*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'TR', 2), e('P-002', 'TR', 3)], columns: {}, warnings: [] }) },
      { file: 'mb.xlsx', name: 'mb.xlsx', child: 'SRS_B*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'TR', 2), e('P-002', 'C', 3)], columns: {}, warnings: [] }) }];
    const r = buildTraceability({ model: m, levels: [{ name: 'S', documents: ['SYS_*'], applicability: 'Allocation ~ BACK' }, { name: 'L', documents: ['SRS_*'] }], matrices: mats, tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    const tg = id => get(id).targets.map(t => `${t.docName.slice(4, 5)}=${t.applicable}:${t.status}`).join(' ');
    // P-001 : TR partout → non applicable (couverture N/A), sans incohérence « filtre / N/A »
    assert.deepStrictEqual([get('P-001').applicable, get('P-001').status, tg('P-001')], [false, 'NA', 'A=false:NA B=false:NA']);
    assert.ok(/TR \(transférée\) dans ma\.xlsx/.test(get('P-001').targets[0].by));
    assert.ok(!get('P-001').issues.some(i => /applicable selon le filtre/.test(i.message)));
    assert.ok(get('P-001').issues.some(i => i.type === 'transferred'));
    // P-002 : TR pour A (mais citée par A-001 → incohérence), C pour B → applicable, couverte
    assert.deepStrictEqual([get('P-002').applicable, get('P-002').status, tg('P-002')], [true, 'C', 'A=false:NA B=true:C']);
    assert.ok(get('P-002').issues.some(i => i.type === 'status-contradiction' && /déclarée TR dans ma\.xlsx \(ligne 3\) mais est liée à A-001/.test(i.message)));
  });

  test('traçabilité : TR sans autre statut → non applicable partout, aucune exigence enfant attendue', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[P-001/1] (Un)\nTexte.\n[ReqEnd]\n[P-002/1] (Deux)\nTexte.\n[ReqEnd]' });
    m.setSpec('a', { name: 'SRS_A_v1.docx', path: '/x/SRS_A_v1.docx', text: '[A-001/1] (A)\nT.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_B_v1.docx', path: '/x/SRS_B_v1.docx', text: '[B-001/1] (B)\nCouvre P-002.\n[ReqEnd]' });
    m.rebuild();
    const e = (id, st) => ({ parentId: id, status: st, rawStatus: st, childIds: [], extra: {}, row: 2, sheet: 'F' });
    const mats = [{ file: 'ma', name: 'ma', child: 'SRS_A*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'TR'), e('P-002', 'TR')], columns: {}, warnings: [] }) }];
    const r = buildTraceability({ model: m, levels: [{ name: 'S', documents: ['SYS_*'] }, { name: 'L', documents: ['SRS_*'] }], matrices: mats, tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    // P-001 : TR pour A, rien pour B → non applicable partout, pas « non couverte »
    assert.deepStrictEqual([get('P-001').applicable, get('P-001').status, get('P-001').targets.map(t => `${t.applicable}:${t.status}`).join(' ')], [false, 'NA', 'false:NA false:NA']);
    assert.ok(!get('P-001').issues.some(i => i.type === 'uncovered'));
    // P-002 : TR, mais citée par B-001 (document sans matrice) → non applicable, signalé
    assert.strictEqual(get('P-002').status, 'NA');
    assert.ok(get('P-002').issues.some(i => i.type === 'applicability' && /n'est pas applicable à SRS_B_v1\.docx \(matrice : TR \(transférée\) dans ma\) mais est citée par B-001/.test(i.message)), get('P-002').issues.map(i => i.message).join('\n'));
  });

  test('traçabilité : N/A dans une matrice, autre document enfant sans matrice → non applicable, statuts commentés', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: ['P-001', 'P-002', 'P-003'].map(id => `[${id}/1] (T)\nTexte.\n[ReqEnd]`).join('\n') });
    m.setSpec('a', { name: 'SRS_A_v1.docx', path: '/x/SRS_A_v1.docx', text: '[A-001/1] (A)\nCouvre P-003.\n[ReqEnd]' });
    m.setSpec('b', { name: 'SRS_B_v1.docx', path: '/x/SRS_B_v1.docx', text: '[B-001/1] (B)\nT.\n[ReqEnd]' });
    m.rebuild();
    const { normalizeStatus } = require('../src/trace/matrix');
    const e = (id, raw) => ({ parentId: id, status: normalizeStatus(raw), rawStatus: raw, childIds: [], extra: {}, row: 2, sheet: 'F' });
    const mats = [{ file: 'ma', name: 'ma', child: 'SRS_A*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'N/A (hors périmètre)'), e('P-002', 'N / A'), e('P-003', 'C')], columns: {}, warnings: [] }) }];
    const r = buildTraceability({ model: m, levels: [{ name: 'S', documents: ['SYS_*'] }, { name: 'L', documents: ['SRS_*'] }], matrices: mats, tests: [] });
    const get = id => [...r.reqs.values()].find(q => q.id === id);
    for (const id of ['P-001', 'P-002']) {
      assert.deepStrictEqual([get(id).applicable, get(id).status, get(id).targets.map(t => t.status).join()], [false, 'NA', 'NA,NA'], id);
      assert.ok(!get(id).issues.some(i => i.type === 'uncovered' || i.type === 'matrix-bad-status'), id);
    }
    assert.strictEqual(get('P-003').status, 'C');
    for (const [raw, st] of Object.entries({ 'N/A - hors périmètre': 'NA', 'NA*': 'NA', 'C : voir note': 'C', 'Conforme partiellement': 'PC', 'PC (lot 2)': 'PC', 'Conforme ?': null, 'peut-être': null })) assert.strictEqual(normalizeStatus(raw), st, raw);
  });

  test('traçabilité : C dans la matrice sans exigence enfant ni test → « déclarée sans lien »', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('s', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: '[S-001/1] (S)\nT.\n[ReqEnd]' });
    m.setSpec('p', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: ['P-001', 'P-002', 'P-003', 'P-004'].map(id => `[${id}/1] (T)\nCouvre S-001.\n[ReqEnd]`).join('\n') });
    m.setSpec('c', { name: 'SDD_v1.docx', path: '/x/SDD_v1.docx', text: '[C-001/1] (C)\nCouvre P-002.\n[ReqEnd]' });
    m.rebuild();
    const e = (id, st) => ({ parentId: id, status: st, rawStatus: st, childIds: [], extra: {}, row: 2, sheet: 'F' });
    const mats = [{ file: 'm.xlsx', name: 'm.xlsx', parent: 'SRS_*', child: 'SDD_*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'C'), e('P-002', 'C'), e('P-003', 'PC'), e('P-004', 'C')], columns: {}, warnings: [] }) }];
    const tests = [{ key: 't1', id: 'TC-1', name: 'TC-1', source: 'S', reqs: [{ id: 'P-004' }], results: [{ verdict: 'PASS', raw: 'PASS', source: 'S' }] }];
    const r = buildTraceability({ model: m, levels: [{ name: 'S', documents: ['SYS_*'] }, { name: 'L', documents: ['SRS_*'] }, { name: 'C', documents: ['SDD_*'] }], matrices: mats, tests: /** @type {any} */ (tests) });
    const st = Object.fromEntries([...r.reqs.values()].filter(q => q.id.startsWith('P')).map(q => [q.id, q.status]));
    // P-001 / P-003 : rien ne les couvre ; P-002 : exigence enfant ; P-004 : test
    assert.deepStrictEqual(st, { 'P-001': 'UNLINKED', 'P-002': 'C', 'P-003': 'UNLINKED', 'P-004': 'C' });
    const p1 = [...r.reqs.values()].find(q => q.id === 'P-001');
    assert.ok(p1.issues.some(i => i.type === 'declared-without-link' && i.severity === 'warning' && i.row === 2 && /déclarée C dans m\.xlsx mais aucune exigence de SDD_v1\.docx ne la cite et aucun test ne la vérifie/.test(i.message)));
    assert.ok(r.stats.find(x => x.docName === 'SRS_v1.docx').counts.UNLINKED === 2);
  });

  test('traçabilité : filtre de périmètre « filter » (Product Version < 3), par défaut / niveau / document', () => {
    const m = new SpecModel();
    m.options = { ...DEFAULT_OPTIONS };
    m.setSpec('p', { name: 'SYS_v1.docx', path: '/x/SYS_v1.docx', text: [['P-001', 'V2'], ['P-002', '3.1'], ['P-003', '2.0.1'], ['P-004', '']].map(([id, v]) => `[${id}/1] (T)\nTexte.\n${v ? `Product Version : ${v}\n` : ''}[ReqEnd]`).join('\n') });
    m.setSpec('c', { name: 'SRS_v1.docx', path: '/x/SRS_v1.docx', text: '[C-001/1] (C)\nCouvre P-001 et P-002.\nProduct Version : 2\n[ReqEnd]\n[C-002/1] (D)\nT.\nProduct Version : 5\n[ReqEnd]' });
    m.rebuild();
    const e = (id, st, kids = []) => ({ parentId: id, status: st, rawStatus: st, childIds: kids.map(k => ({ id: k })), extra: {}, row: 2, sheet: 'F' });
    const mats = [{ file: 'm', name: 'm', child: 'SRS_*', matrix: /** @type {any} */ ({ entries: [e('P-001', 'C', ['C-001']), e('P-002', 'C', ['C-002'])], columns: {}, warnings: [] }) }];
    const tests = [{ key: 't', id: 'TC-1', name: 'TC-1', source: 'S', reqs: [{ id: 'C-002' }, { id: 'P-002' }], results: [] }];
    const L = [{ name: 'S', documents: ['SYS_*'] }, { name: 'L', documents: ['SRS_*'] }];
    const r = buildTraceability({ model: m, levels: L, filter: 'Product Version < 3', matrices: mats, tests: /** @type {any} */ (tests) });
    const ids = [...r.reqs.values()].map(q => q.id).sort();
    // P-002 (3.1), P-004 (sans version) et C-002 (5) hors périmètre : absents, sans incohérence
    assert.deepStrictEqual(ids, ['C-001', 'P-001', 'P-003']);
    assert.ok(!r.issues.some(i => /P-002|P-004|C-002/.test(i.message)), r.issues.map(i => i.message).join('\n'));
    assert.deepStrictEqual(r.stats.map(x => `${x.docName}:${x.total}+${x.outOfScope}`), ['SYS_v1.docx:2+2', 'SRS_v1.docx:1+1']);
    // Surcharge par niveau puis par document
    const r2 = buildTraceability({ model: m, levels: [{ ...L[0], filter: 'Product Version >= 3' }, L[1]], filter: 'Product Version < 3', matrices: [], tests: [] });
    assert.deepStrictEqual([...r2.reqs.values()].map(q => q.id).sort(), ['C-001', 'P-002']);
    const r3 = buildTraceability({ model: m, levels: [{ name: 'S', documents: [{ files: 'SYS_*', filter: '' }] }, L[1]], filter: 'Product Version < 3', matrices: [], tests: [] });
    assert.deepStrictEqual([...r3.reqs.values()].map(q => q.id).sort(), ['C-001', 'P-001', 'P-002', 'P-003', 'P-004']);
    // Filtre invalide : signalé, sans exclusion
    const r4 = buildTraceability({ model: m, levels: L, filter: 'Product Version <', matrices: [], tests: [] });
    assert.ok(r4.issues.some(i => i.type === 'config' && /filtre « filter » invalide/.test(i.message)));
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
    assert.deepStrictEqual(sources, ['Campagne Squash (sans définition)', 'Robot Framework', 'Squash TM (export)']);
    // Incohérences
    const issues = vs.__state.treeViews.find(t => t.id === 'specNav.traceIssues');
    assert.ok(issues.badge && issues.badge.value === trace.result.issues.length, 'badge du nombre d\'incohérences');
    const groups = issues.treeDataProvider.getChildren();
    assert.ok(groups.length >= 10);
    // Chaque type d'incohérence est regroupé par document (ou matrice / source de test)
    const ip = issues.treeDataProvider;
    const stale = groups.find(g => g.type === 'stale-coverage');
    const sdocs = ip.getChildren(stale);
    assert.ok(sdocs.length >= 1 && sdocs.every(d => d.doc !== undefined));
    assert.deepStrictEqual(sdocs.map(d => ip.getTreeItem(d).label), [...sdocs.map(d => d.doc)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    const total = sdocs.reduce((a, d) => a + ip.getChildren(d).length, 0);
    assert.strictEqual(total, trace.result.issues.filter(i => i.type === 'stale-coverage').length);
    assert.strictEqual(ip.getTreeItem(sdocs[0]).description, String(ip.getChildren(sdocs[0]).length));
    const unk = groups.find(g => g.type === 'matrix-unknown-parent');
    assert.deepStrictEqual(ip.getChildren(unk).map(d => d.doc), ['Matrice_SRS_vs_SYS.xlsx'], 'incohérence de matrice : regroupée sous la matrice');
    const failed = groups.find(g => g.type === 'test-failed');
    assert.ok(ip.getChildren(failed).every(d => /\.(docx|pdf)$/.test(d.doc)), 'échec de test : sous le document de l\'exigence');
    // Filtre (colonne de matrice) appliqué à l'arbre
    trace.setFilter('Lot = Lot 1');
    const filtered = cov.getChildren(docs[0]).map(n => cov.getTreeItem(n).label.split(/[\s/]/)[0]);
    assert.ok(filtered.length > 0 && filtered.length < 6, filtered.join(','));
    trace.setFilter('Couverture ~ NC');
    assert.deepStrictEqual(cov.getChildren(docs[0]).map(n => cov.getTreeItem(n).label.split(/[\s/]/)[0]), ['SYS-004']);
    await vs.__state.commands.get('specNav.trace.clearFilter')();
    assert.strictEqual(trace.filter, null);
  });

  test('extension : une branche par document enfant (applicabilité)', async () => {
    const { ext, vs } = ctx();
    const trace = ext.trace;
    const ihm = path.join(TR, 'specs', 'SRS_IHM_v1.0.docx');
    vs.__state.files.push(ihm);
    try {
      await ext.index.refresh();
      await trace.reload(false);
      await waitTrace(trace);
      const cov = vs.__state.treeViews.find(t => t.id === 'specNav.traceCoverage').treeDataProvider;
      const top = cov.getChildren();
      assert.strictEqual(cov.getChildren(top[1]).length, 2, 'deux documents au niveau Logiciel');
      const sys2 = cov.getChildren(cov.getChildren(top[0])[0]).find(n => cov.getTreeItem(n).label.startsWith('SYS-002'));
      const kids = cov.getChildren(sys2);
      const tgs = kids.filter(n => n.k === 'target').map(n => cov.getTreeItem(n));
      assert.deepStrictEqual(tgs.map(i => i.label), ['→ SRS_IHM_v1.0.docx', '→ SRS_Navigation_v2.0.docx']);
      assert.ok(/^non applicable · matrice : N\/A/.test(tgs[0].description), tgs[0].description);
      assert.ok(/^C · applicable/.test(tgs[1].description), tgs[1].description);
      const ihmBranch = kids.filter(n => n.k === 'target')[0];
      assert.deepStrictEqual(cov.getChildren(ihmBranch).map(n => n.k).sort(), ['matrix', 'req']);
      // Filtre « Non applicable à »
      trace.setFilter('Non applicable à ~ IHM');
      assert.deepStrictEqual(cov.getChildren(cov.getChildren(top[0])[0]).map(n => cov.getTreeItem(n).label.split('/')[0]), ['SYS-002', 'SYS-004', 'SYS-005', 'SYS-006']);
      trace.setFilter('');
      // Tableau : colonne « Par document »
      await vs.__state.commands.get('specNav.trace.showDashboard')([...trace.index.model.specs.values()].find(s => /SYS_Spec/.test(s.name)).key);
      const panel = vs.__state.panels.filter(p => p.viewType === 'specNav.traceDashboard').pop();
      panel.receive({ type: 'ready' });
      const d = panel.posted.filter(m => m.type === 'data').pop();
      fs.writeFileSync(path.join(__dirname, 'out-trace-sys.json'), JSON.stringify(d));
      assert.deepStrictEqual(d.rows.find(r => r.id === 'SYS-003').targets.map(t => `${t.name}:${t.applicable}:${t.status}`), ['SRS_IHM_v1.0.docx:true:NONE', 'SRS_Navigation_v2.0.docx:true:PC']);
      assert.strictEqual(d.rows.find(r => r.id === 'SYS-003').applicability, 'Applicabilité = Navigation, IHM');
      panel.dispose();
    } finally {
      vs.__state.files.pop();
      await ext.index.refresh();
      await trace.reload(false);
      await waitTrace(trace);
    }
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
    assert.deepStrictEqual(r1.parents.map(c => `${c.id}/${c.version}:${c.doc}`), ['SYS-001/1:SYS_Spec_v1.0.docx']);
    assert.ok(data.rows.find(r => r.id === 'SRS-NAV-003').parents.some(c => c.id === 'SYS-002'));
    assert.ok(data.rows.find(r => r.id === 'SRS-NAV-008').parents.some(c => c.id === 'SYS-005'));
    panel.receive({ type: 'filter', expr: 'Parent = SYS-004' });
    await new Promise(r => setTimeout(r, 10));
    assert.deepStrictEqual(panel.posted.filter(m => m.type === 'filterResult').pop().uids.map(u => trace.index.model.byUid.get(u).id), ['SRS-NAV-005']);
    assert.strictEqual(data.levels.length, 3);
    assert.strictEqual(data.testsCount, 7);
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
      assert.deepStrictEqual(cfg.matrices.map(m => m.file), ['tracabilite/matrices/Matrice_IHM_vs_SYS.xlsx', 'tracabilite/matrices/Matrice_SDD_vs_SRS.pdf', 'tracabilite/matrices/Matrice_SRS_vs_SYS.xlsx']);
      assert.strictEqual(cfg.applicabilityAttribute, 'Applicabilité');
      assert.deepStrictEqual(cfg.tests.robot, ['**/*.robot']);
      assert.deepStrictEqual(cfg.tests.robotResults, ['**/output*.xml']);
      assert.deepStrictEqual(cfg.tests.reports.map(r => r.files), ['tracabilite/rapports/Rapport_essais_C3.pdf']);
      assert.deepStrictEqual(cfg.tests.tables.map(r => r.files), ['tracabilite/squash/export_squash_navigation.xlsx']);
      assert.deepStrictEqual(cfg.tests.campaigns, [{ files: 'tracabilite/squash/EXPORT_CPG_*.csv' }]);
      await waitTrace(ext.trace);
    } finally {
      delete vs.__state.config['specNav.traceability.configFile'];
      await ext.trace.reload(true);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    await waitTrace(ext.trace);
    assert.strictEqual(ext.trace.result.levels.length, 3);
  });

  test('traçabilité : motifs absolus et chemins Windows (hors de l\'espace de travail)', async () => {
    const { splitAbsolute, isAbsoluteGlob, relativeGlob, globMatchesDoc, walkGlob } = require('../src/trace/globs');
    assert.ok(isAbsoluteGlob('c:\\tests\\**\\*.robot') && isAbsoluteGlob('C:/tests/*.robot') && isAbsoluteGlob('/data/**/*.robot') && isAbsoluteGlob('\\\\srv\\partage\\*.robot'));
    assert.ok(!isAbsoluteGlob('tests\\**\\*.robot') && !isAbsoluteGlob('*.robot'));
    assert.deepStrictEqual(splitAbsolute('c:\\tests\\**\\*.robot'), { base: path.normalize('c:/tests'), pattern: '**/*.robot' });
    assert.deepStrictEqual(splitAbsolute('C:\\*.robot'), { base: path.normalize('C:/'), pattern: '*.robot' });
    assert.deepStrictEqual(splitAbsolute('/data/out/output.xml'), { base: path.normalize('/data/out/output.xml'), pattern: '' });
    assert.strictEqual(relativeGlob('tests\\**\\*.robot'), 'tests/**/*.robot');
    assert.strictEqual(relativeGlob('*.robot'), '**/*.robot');
    assert.ok(globMatchesDoc('C:\\Specs\\SYS_*.docx', 'SYS_v1.docx', 'c:\\specs\\SYS_v1.docx'));
    assert.ok(globMatchesDoc('specs\\SYS_*.docx', 'specs/SYS_v1.docx', '/w/specs/SYS_v1.docx'));
    // Fichiers Robot hors de l'espace de travail, motif avec « \ »
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specnav-robot-'));
    fs.mkdirSync(path.join(tmp, 'a', 'b'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'node_modules'));
    const robot = '*** Test Cases ***\r\nTC-901 Hors espace\r\n    [Documentation]    Vérifie SDD-NAV-003\r\n    No Operation\r\n';
    fs.writeFileSync(path.join(tmp, 'a', 'b', 'hors.robot'), robot);
    fs.writeFileSync(path.join(tmp, 'racine.robot'), robot.replace('TC-901', 'TC-902'));
    fs.writeFileSync(path.join(tmp, 'node_modules', 'x.robot'), robot);
    fs.writeFileSync(path.join(tmp, 'a', 'notes.txt'), '');
    try {
      assert.deepStrictEqual((await walkGlob(tmp, '**/*.robot')).map(f => path.relative(tmp, f).split(path.sep).join('/')).sort(), ['a/b/hors.robot', 'racine.robot']);
      assert.deepStrictEqual((await walkGlob(tmp, '*.robot')).map(f => path.basename(f)), ['racine.robot']);
      const { ext } = ctx();
      const trace = ext.trace;
      const win = tmp.split(path.sep).join('\\') + '\\**\\*.robot';
      assert.deepStrictEqual((await trace.findFiles([win])).map(f => path.basename(f)).sort(), ['hors.robot', 'racine.robot']);
      // Chaîne complète : le test hors espace de travail couvre SDD-NAV-003
      const cfg = trace.config;
      trace.config = { ...cfg, tests: { ...cfg.tests, robot: [...cfg.tests.robot, win] } };
      await trace.reload(false);
      await waitTrace(trace);
      const sdd3 = [...trace.result.reqs.values()].find(q => q.id === 'SDD-NAV-003');
      assert.deepStrictEqual(sdd3.tests.map(t => t.id).sort(), ['TC-901', 'TC-902']);
      trace.config = cfg;
      await trace.reload(false);
      await waitTrace(trace);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  test('traçabilité : configuration JSON avec des « \\ » non doublés', async () => {
    const { ext, vs } = ctx();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'specnav-cfg-'));
    const file = path.join(tmp, 'traceability.json');
    fs.writeFileSync(file, '{ "levels": [{ "name": "S", "documents": ["SYS_*.docx"] }], "tests": { "robot": ["c:\\tests\\**\\*.robot"] } }');
    vs.__state.config['specNav.traceability.configFile'] = file;
    try {
      await ext.trace.reload(true);
      assert.ok(/doublez les « \\ »/.test(ext.trace.configError || ''), ext.trace.configError);
    } finally {
      delete vs.__state.config['specNav.traceability.configFile'];
      await ext.trace.reload(true);
      await waitTrace(ext.trace);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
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
