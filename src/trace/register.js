// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { TraceIndex } = require('./traceIndex');
const { CoverageTreeProvider, IssuesTreeProvider } = require('./traceTree');
const { TraceDashboard } = require('./dashboardPanel');
const { specFamily } = require('../core/model');
const { parseFilter } = require('../core/attrFilter');

/** Taille au-delà de laquelle VS Code ne transmet plus un fichier aux extensions (50 Mo). */
const LARGE_FILE = 50 * 1024 * 1024;

/**
 * Mode traçabilité : conteneur « Traçabilité » de la barre d'activité (couverture, incohérences),
 * tableau de couverture et commandes.
 * @param {vscode.ExtensionContext} context
 * @param {import('../specIndex').SpecIndex} index
 * @param {vscode.OutputChannel} log
 */
function registerTraceability(context, index, log) {
  const trace = new TraceIndex(context, index, log);
  context.subscriptions.push(trace);

  const coverage = vscode.window.createTreeView('specNav.traceCoverage', { treeDataProvider: new CoverageTreeProvider(trace), showCollapseAll: true });
  const issues = vscode.window.createTreeView('specNav.traceIssues', { treeDataProvider: new IssuesTreeProvider(trace), showCollapseAll: true });
  context.subscriptions.push(coverage, issues);
  trace.onDidChange(() => {
    const r = trace.result;
    vscode.commands.executeCommand('setContext', 'specNav.traceConfigured', !!trace.config || !!trace.configError);
    vscode.commands.executeCommand('setContext', 'specNav.traceFilterActive', !!trace.filter);
    coverage.message = trace.loading ? 'Calcul de la couverture…' : trace.filter ? `Filtre : ${trace.filter.expr}` : undefined;
    issues.badge = r && r.issues.length ? { value: r.issues.length, tooltip: `${r.issues.length} incohérence(s)` } : undefined;
    issues.description = r ? `${r.issues.filter(i => i.severity !== 'info').length} à traiter` : undefined;
  });

  const cmd = (/** @type {string} */ id, /** @type {(...a: any[]) => any} */ fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...a) => {
    try { return await fn(...a); } catch (e) {
      log.appendLine(`[${id}] ${/** @type {Error} */ (e).stack || e}`);
      vscode.window.showErrorMessage(`Traçabilité : ${/** @type {Error} */ (e).message || e}`);
    }
  }));

  cmd('specNav.trace.refresh', async () => { trace.cache = new (require('./loader').FileCache)(); trace.squash = null; await trace.reload(true); });
  cmd('specNav.trace.refreshSquash', async () => { await trace.loadSquash(true); await trace.reload(false); });
  cmd('specNav.trace.setSquashToken', () => trace.setSquashToken());
  cmd('specNav.trace.showDashboard', (/** @type {any} */ arg) => TraceDashboard.show(context, trace, typeof arg === 'string' ? arg : arg?.key));
  cmd('specNav.trace.openConfig', async () => {
    const uri = trace.configLocation();
    if (!uri) return;
    if (!fs.existsSync(uri.fsPath)) return vscode.commands.executeCommand('specNav.trace.init');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  });
  cmd('specNav.trace.filter', async () => {
    const expr = await vscode.window.showInputBox({
      title: 'Filtrer la traçabilité',
      value: trace.filter?.expr || '',
      placeHolder: 'Lot = Lot 1; Couverture ~ NC; Priorité = Haute',
      prompt: 'Même syntaxe que le filtre par attributs (« ; » = et, « a | b » = l\'une des valeurs, « || » = ou entre groupes). Champs : attributs de l\'exigence, colonnes des matrices, Couverture, Statut matrice, Parent, Test, Applicable, Applicable à, Non applicable à, Niveau, Incohérences.',
      validateInput: v => { try { parseFilter(v); return undefined; } catch (e) { return /** @type {Error} */ (e).message; } }
    });
    if (expr !== undefined) trace.setFilter(expr);
  });
  cmd('specNav.trace.clearFilter', () => trace.setFilter(''));

  /** Ouvre une source : texte dans l'éditeur (à la ligne), sinon dans l'application associée (Excel, PDF). */
  cmd('specNav.trace.openSource', async (/** @type {string} */ file, /** @type {number} */ row) => {
    if (!file) return;
    const uri = vscode.Uri.file(file);
    if (/\.(robot|resource|xml|csv|txt|json|md)$/i.test(file)) {
      // VS Code refuse de transmettre aux extensions un fichier de plus de 50 Mo (output.xml volumineux) :
      // il est alors ouvert directement par l'éditeur, sans positionnement sur la ligne.
      const size = await fs.promises.stat(file).then(st => st.size, () => 0);
      if (size > LARGE_FILE) return vscode.commands.executeCommand('vscode.open', uri, { preview: true });
      let doc;
      try { doc = await vscode.workspace.openTextDocument(uri); } catch (e) {
        log.appendLine(`[openSource] ${file} : ${/** @type {Error} */ (e).message}`);
        return vscode.commands.executeCommand('vscode.open', uri, { preview: true });
      }
      const ed = await vscode.window.showTextDocument(doc, { preview: true });
      if (row) {
        const line = Math.max(0, Math.min(ed.document.lineCount - 1, row - 1));
        ed.selection = new vscode.Selection(line, 0, line, 0);
        ed.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
      }
    } else await vscode.env.openExternal(uri);
  });
  cmd('specNav.trace.openTest', async (/** @type {string} */ key) => {
    const t = trace.result?.tests.find(x => x.key === key);
    if (!t) return;
    if (t.url) return vscode.env.openExternal(vscode.Uri.parse(t.url));
    if (t.file) return vscode.commands.executeCommand('specNav.trace.openSource', t.file, /\.robot$/i.test(t.file) ? (t.line ?? 0) + 1 : t.line);
  });

  cmd('specNav.trace.init', async () => {
    const uri = trace.configLocation();
    if (!uri) { vscode.window.showWarningMessage('Ouvrez un dossier pour configurer la traçabilité.'); return; }
    if (fs.existsSync(uri.fsPath)) {
      const a = await vscode.window.showWarningMessage(`${path.basename(uri.fsPath)} existe déjà.`, 'Ouvrir', 'Remplacer');
      if (a === 'Ouvrir') return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
      if (a !== 'Remplacer') return;
    }
    await index.ready;
    const cfg = await scaffold(trace, index);
    await fs.promises.mkdir(path.dirname(uri.fsPath), { recursive: true });
    await fs.promises.writeFile(uri.fsPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    vscode.window.showInformationMessage('Configuration de traçabilité créée à partir des documents trouvés : vérifiez l\'ordre des niveaux et les matrices.');
    await trace.reload(true);
  });

  trace.reload(true).catch(e => log.appendLine(`[traçabilité] ${e.stack || e}`));
  return trace;
}

/**
 * Configuration initiale déduite de l'espace de travail : niveaux ordonnés d'après les références entre
 * familles de documents (un document qui cite l'autre est en dessous), matrices, tests et rapports trouvés.
 * @param {TraceIndex} trace @param {import('../specIndex').SpecIndex} index
 */
async function scaffold(trace, index) {
  const model = index.model;
  const root = trace.root();
  const specs = [...model.specs.values()].filter(s => !s.error && s.requirements.length);
  /** @type {Map<string, import('../core/model').Spec[]>} */ const fam = new Map();
  for (const s of specs) { const f = specFamily(s.path); if (!fam.has(f)) fam.set(f, []); /** @type {any} */ (fam.get(f)).push(s); }
  const famOf = new Map(specs.map(s => [s.key, specFamily(s.path)]));
  // Arêtes enfant → parent (une famille cite une autre)
  /** @type {Map<string, Set<string>>} */ const parents = new Map([...fam.keys()].map(f => [f, new Set()]));
  for (const s of specs) for (const r of s.requirements) for (const o of model.outgoing.get(/** @type {string} */ (r.uid)) || []) {
    for (const t of o.targets) { const a = famOf.get(s.key), b = famOf.get(/** @type {string} */ (t.specKey)); if (a && b && a !== b) /** @type {Set<string>} */ (parents.get(a)).add(b); }
  }
  const depth = new Map();
  const d = (/** @type {string} */ f, /** @type {Set<string>} */ seen = new Set()) => {
    if (depth.has(f)) return depth.get(f);
    if (seen.has(f)) return 0;
    seen.add(f);
    const ps = [...(parents.get(f) || [])];
    const v = ps.length ? 1 + Math.max(...ps.map(p => d(p, seen))) : 0;
    depth.set(f, v);
    return v;
  };
  for (const f of fam.keys()) d(f);
  /** @type {Map<number, string[]>} */ const byDepth = new Map();
  for (const [f, v] of depth) { if (!byDepth.has(v)) byDepth.set(v, []); /** @type {string[]} */ (byDepth.get(v)).push(f); }
  const globOf = (/** @type {string} */ f) => {
    const s = /** @type {any} */ (fam.get(f))[0];
    const base = path.basename(s.path), ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    return stem.toLowerCase().startsWith(f) && f.length ? `${stem.slice(0, f.length)}*${ext}` : base;
  };
  const NAMES = ['Système', 'Logiciel', 'Conception', 'Composant', 'Niveau 5', 'Niveau 6'];
  const levels = [...byDepth.keys()].sort((a, b) => a - b).map((k, i) => ({
    name: NAMES[i] || `Niveau ${i + 1}`,
    documents: /** @type {string[]} */ (byDepth.get(k)).sort().map(globOf)
  }));
  const rel = (/** @type {vscode.Uri} */ u) => path.relative(root, u.fsPath).split(path.sep).join('/');
  const folder = vscode.workspace.workspaceFolders?.[0];
  const find = async (/** @type {string} */ g) => folder ? (await vscode.workspace.findFiles(new vscode.RelativePattern(folder, g), '**/node_modules/**')).map(rel).sort() : [];
  const sheets = await find('**/*.{xlsx,xlsm,xls,csv,pdf}');
  const matrices = sheets.filter(f => /matri|compliance|conformit|tra[cç]abilit|rtm/i.test(path.basename(f))).map(file => ({ file }));
  const robot = (await find('**/*.robot')).length ? ['**/*.robot'] : [];
  const outputs = (await find('**/output*.xml')).length ? ['**/output*.xml'] : [];
  const reports = sheets.filter(f => /\.pdf$/i.test(f) && /rapport|report|r[ée]sultat|essai|pv[_ -]/i.test(path.basename(f))).map(files => ({ files }));
  const isCampaign = (/** @type {string} */ f) => /^EXPORT_CPG_|campagne|campaign/i.test(path.basename(f));
  const tables = sheets.filter(f => /\.(xlsx|xlsm|xls|csv)$/i.test(f) && !isCampaign(f) && !/^requirement[-_]export|export[-_ ]?exigences?/i.test(path.basename(f)) && /squash|test[-_]case[-_]export|cas[_ -]?de[_ -]?test|test[_ -]?cases?/i.test(path.basename(f))).map(files => ({ files, source: 'Squash TM (export)' }));
  // Export des exigences Squash (pour les références des exigences liées aux cas de test)
  const reqExport = sheets.filter(f => /\.(xlsx|xls)$/i.test(f) && /^requirement[-_]export|export[-_ ]?exigences?/i.test(path.basename(f)));
  if (reqExport.length) for (const t of tables) /** @type {any} */ (t).requirements = reqExport.length === 1 ? reqExport[0] : reqExport;
  // Exports d'exécution de campagne Squash (EXPORT_CPG_<format>_<campagne>_<date>_<heure>.csv) : un motif par dossier
  const campaigns = [...new Set(sheets.filter(f => /\.(csv|xlsx|xls)$/i.test(f) && isCampaign(f)).map(f => (path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f) + '/') + (/^EXPORT_CPG_/i.test(path.basename(f)) ? 'EXPORT_CPG_*' + path.extname(f) : path.basename(f))))].map(files => ({ files }));
  // Attribut d'applicabilité : premier attribut des exigences dont le nom évoque l'applicabilité
  // Seulement si ses valeurs sont des Oui / Non ou des noms de documents (pas « Product Version Applicability = 1.0 »)
  const famWords = [...fam.keys()].flatMap(f => f.split(/[^a-z0-9]+/i)).filter(w => w.length >= 2).map(w => w.toLowerCase());
  const looksLikeApplicability = (/** @type {string} */ v) => {
    const t = v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[;,.]+\s*$/, '').trim();
    return /^(oui|non|yes|no|n\/?a|tous|toutes|all|aucun|none|x|sans objet)$/.test(t) || t.split(/[\s,;\/|+]+/).some(w => famWords.includes(w));
  };
  /** @type {Map<string, { n: number, ok: number }>} */ const keyStats = new Map();
  for (const sp of specs) for (const r of sp.requirements) for (const a of r.attributes) if (/applicab/i.test(a.key)) {
    const st = keyStats.get(a.key) || { n: 0, ok: 0 };
    st.n++; if (looksLikeApplicability(a.value)) st.ok++;
    keyStats.set(a.key, st);
  }
  const applicabilityKey = [...keyStats.entries()].filter(([, st]) => st.ok * 2 >= st.n).sort((a, b) => b[1].n - a[1].n)[0]?.[0] || '';
  return {
    levels: levels.length ? levels : [{ name: 'Système', documents: ['SYS_*.docx'] }],
    applicabilityAttribute: applicabilityKey,
    matrices,
    tests: {
      name: 'Tests',
      robot, robotResults: outputs, reports, tables, campaigns,
      squash: { enabled: false, url: 'https://squash.exemple.fr/squash', projectName: 'Mon projet' }
    }
  };
}

module.exports = { registerTraceability };
