// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');
const { SpecIndex } = require('./specIndex');
const { SpecTreeProvider } = require('./tree');
const { registerProviders, revealRequirement, openSpecView, viewUri, keyFromViewUri, specOfDocument, incomingLocations, SCHEME } = require('./providers');
const { GraphPanel } = require('./ui/graphPanel');
const { DiffPanel, registerDiffContentProvider } = require('./ui/diffPanel');
const { setting } = require('./config');
const { SETTINGS } = require('./configSchema');
const { parseFilter, attributeInventory, quoteValue, combineFilter } = require('./core/attrFilter');
const { specFamily } = require('./core/model');
const { registerTraceability } = require('./trace/register');

/**
 * @typedef {import('./core/model').Spec} Spec
 * @typedef {import('./core/parser').Requirement} Requirement
 */

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const log = vscode.window.createOutputChannel('Spec Navigator');
  const index = new SpecIndex(context, log);
  context.subscriptions.push(log, index);

  const { finder } = registerProviders(context, index);
  registerDiffContentProvider(context);

  // --- Arbre des exigences ------------------------------------------------------
  const tree = new SpecTreeProvider(index);
  const treeView = vscode.window.createTreeView('specNav.tree', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(treeView);

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'specNav.goToRequirement';
  status.tooltip = 'Spec Navigator : aller à une exigence…';
  context.subscriptions.push(status);

  index.onDidChange(() => {
    const n = index.model.allRequirements().length;
    const docs = [...index.model.specs.values()].filter(s => !s.error).length;
    const kept = index.attrFilter ? index.model.allRequirements().filter(r => index.passes(r)).length : 0;
    treeView.message = index.indexing ? 'Indexation des spécifications…'
      : index.attrFilter ? `Filtre : ${index.attrFilter.expr} — ${kept} exigence(s) sur ${n}` : undefined;
    treeView.description = docs ? `${n} exigence(s) · ${docs} doc.` : undefined;
    status.text = index.indexing ? '$(sync~spin) Exigences' : `$(checklist) ${n}`;
    if (n || index.indexing) status.show(); else status.hide();
  });

  // Synchronise la sélection de l'arbre avec le curseur dans le texte extrait
  let selTimer = /** @type {NodeJS.Timeout | undefined} */ (undefined);
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(e => {
    if (e.textEditor.document.uri.scheme !== SCHEME || !treeView.visible) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const r = reqAtCursor(e.textEditor);
      if (r && index.model.byUid.has(/** @type {string} */ (r.uid))) {
        treeView.reveal({ kind: 'req', uid: /** @type {string} */ (r.uid) }, { select: true, focus: false, expand: false }).then(undefined, () => undefined);
      }
    }, 250);
  }));

  // --- Utilitaires ---------------------------------------------------------------
  /** Exigence sous le curseur : celle qui contient la ligne (texte extrait) ou l'identifiant pointé. */
  function reqAtCursor(/** @type {vscode.TextEditor | undefined} */ ed) {
    if (!ed) return undefined;
    const pos = ed.selection.active;
    const hit = finder.at(ed.document, pos);
    if (hit) {
      const defs = index.model.byId.get(hit.id);
      if (defs?.length) return defs[0];
    }
    const spec = specOfDocument(index, ed.document);
    return spec?.requirements.find(r => pos.line >= r.headerLine && pos.line <= r.endLine);
  }

  /** Résout l'argument d'une commande (Uri, nœud d'arbre, document actif) en Uri de fichier. */
  function uriFromArg(/** @type {any} */ arg) {
    if (arg instanceof vscode.Uri) return arg.scheme === SCHEME ? vscode.Uri.parse(keyFromViewUri(arg)) : arg;
    if (arg && arg.kind === 'spec') return vscode.Uri.parse(arg.key);
    if (typeof arg === 'string') return vscode.Uri.parse(arg);
    const doc = vscode.window.activeTextEditor?.document;
    if (doc?.uri.scheme === SCHEME) return vscode.Uri.parse(keyFromViewUri(doc.uri));
    return undefined;
  }

  function findReq(/** @type {any} */ arg) {
    if (!arg) return reqAtCursor(vscode.window.activeTextEditor);
    if (typeof arg === 'string') {
      return index.model.byUid.get(arg)
        || [...index.standalone.values()].flatMap(s => s.requirements).find(r => r.uid === arg)
        || index.model.byId.get(arg)?.[0];
    }
    if (arg.kind === 'req' || arg.kind === 'ref') return index.model.byUid.get(arg.uid || arg.target);
    if (arg.id && arg.specKey) return arg;
    return undefined;
  }

  const baseName = (/** @type {string} */ p) => path.basename(p).replace(/\.[^.]+$/, '');
  /** Nom sans numéro de version, pour proposer en priorité les autres versions du même document. */
  const family = specFamily;

  /**
   * Choix d'un document (index ou « Parcourir… »).
   * @param {string} title @param {vscode.Uri} [other] document déjà choisi
   */
  async function pickSpec(title, other) {
    await index.ready;
    const fam = other ? family(other.fsPath) : '';
    const specs = [...index.model.specs.values()].filter(s => !s.error && s.key !== other?.toString());
    specs.sort((a, b) => {
      const fa = fam && family(a.path) === fam ? 0 : 1, fb = fam && family(b.path) === fam ? 0 : 1;
      return fa - fb || a.name.localeCompare(b.name, undefined, { numeric: true });
    });
    /** @type {(vscode.QuickPickItem & { uri?: vscode.Uri })[]} */
    const items = specs.map(s => ({
      label: `$(${/\.pdf$/i.test(s.path) ? 'file-pdf' : 'file-text'}) ${path.basename(s.path)}`,
      description: `${s.requirements.length} exigence(s)${fam && family(s.path) === fam ? ' · même document' : ''}`,
      detail: path.dirname(s.name) !== '.' ? path.dirname(s.name) : undefined,
      uri: vscode.Uri.parse(s.key)
    }));
    items.push({ label: '$(folder-opened) Parcourir…', description: 'Choisir un fichier Word ou PDF hors de l\'index' });
    const pick = await vscode.window.showQuickPick(items, { title, placeHolder: 'Spécification', matchOnDescription: true, matchOnDetail: true });
    if (!pick) return undefined;
    if (pick.uri) return pick.uri;
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, title, filters: { 'Spécifications': ['docx', 'docm', 'pdf', 'txt', 'md', 'doc', 'odt', 'rtf'] } });
    return files?.[0];
  }

  /** Ordonne deux versions : la plus « ancienne » selon le nom (v1 < v2), sinon la date de modification. */
  async function orderVersions(/** @type {vscode.Uri} */ a, /** @type {vscode.Uri} */ b) {
    const c = baseName(a.fsPath).localeCompare(baseName(b.fsPath), undefined, { numeric: true });
    if (c !== 0 && family(a.fsPath) === family(b.fsPath)) return c < 0 ? [a, b] : [b, a];
    try {
      const [sa, sb] = await Promise.all([vscode.workspace.fs.stat(a), vscode.workspace.fs.stat(b)]);
      return sa.mtime <= sb.mtime ? [a, b] : [b, a];
    } catch { return [a, b]; }
  }

  const cmd = (/** @type {string} */ id, /** @type {(...args: any[]) => any} */ fn) => context.subscriptions.push(vscode.commands.registerCommand(id, async (...args) => {
    try { return await fn(...args); } catch (e) {
      log.appendLine(`[${id}] ${/** @type {Error} */ (e).stack || e}`);
      vscode.window.showErrorMessage(`Spec Navigator : ${/** @type {Error} */ (e).message || e}`);
    }
  }));

  // --- Commandes -----------------------------------------------------------------
  cmd('specNav.refresh', () => index.refresh({ force: true, notify: true }));

  cmd('specNav.addFiles', async () => {
    const files = await vscode.window.showOpenDialog({
      canSelectMany: true, title: 'Ajouter des spécifications',
      filters: { 'Spécifications': ['docx', 'docm', 'pdf', 'txt', 'md', 'doc', 'odt', 'rtf'] }
    });
    if (files?.length) await index.addFiles(files);
  });

  cmd('specNav.removeFile', async (/** @type {any} */ node) => {
    const uri = uriFromArg(node);
    if (uri) await index.removeFile(uri.toString());
  });

  cmd('specNav.openSpec', async (/** @type {any} */ arg) => {
    let uri = uriFromArg(arg);
    if (!uri) uri = await pickSpec('Ouvrir le texte extrait d\'une spécification');
    if (!uri) return;
    const spec = await index.getSpec(uri);
    await openSpecView(spec);
  });

  cmd('specNav.openOriginal', async (/** @type {any} */ arg) => {
    const uri = uriFromArg(arg);
    if (uri) await vscode.env.openExternal(uri);
  });

  cmd('specNav.compare', async () => {
    const a = await pickSpec('Comparer : ancienne version (1/2)');
    if (!a) return;
    const b = await pickSpec(`Comparer ${path.basename(a.fsPath)} avec : nouvelle version (2/2)`, a);
    if (!b) return;
    await DiffPanel.open(context, index, a, b);
  });

  cmd('specNav.compareWith', async (/** @type {any} */ arg) => {
    const a = uriFromArg(arg) || await pickSpec('Comparer : première version');
    if (!a) return;
    const b = await pickSpec(`Comparer ${path.basename(a.fsPath)} avec…`, a);
    if (!b) return;
    const [x, y] = await orderVersions(a, b);
    await DiffPanel.open(context, index, x, y);
  });

  cmd('specNav.compareSelected', async (/** @type {vscode.Uri} */ uri, /** @type {vscode.Uri[]} */ uris) => {
    const list = (uris && uris.length ? uris : [uri]).filter(Boolean);
    if (list.length !== 2) {
      vscode.window.showWarningMessage('Sélectionnez exactement deux spécifications dans l\'explorateur.');
      return;
    }
    const [x, y] = await orderVersions(list[0], list[1]);
    await DiffPanel.open(context, index, x, y);
  });

  cmd('specNav.showGraph', async (/** @type {any} */ arg) => {
    const uri = arg ? uriFromArg(arg) : undefined;
    GraphPanel.show(context, index, uri ? { specKey: uri.toString() } : undefined);
  });

  cmd('specNav.showInGraph', async (/** @type {any} */ arg) => {
    const r = findReq(arg);
    if (!r) { vscode.window.showInformationMessage('Placez le curseur sur une exigence ou un identifiant.'); return; }
    if (!index.model.byUid.has(/** @type {string} */ (r.uid))) { vscode.window.showInformationMessage(`${r.id} n'appartient pas aux spécifications indexées.`); return; }
    GraphPanel.show(context, index, { uid: r.uid });
  });

  cmd('specNav.revealRequirement', async (/** @type {any} */ arg) => {
    const r = findReq(arg);
    if (r) await revealRequirement(index, r);
    else vscode.window.showWarningMessage(`Exigence introuvable : ${typeof arg === 'string' ? arg : ''}`);
  });

  cmd('specNav.showReferences', async (/** @type {any} */ arg, /** @type {'in'|'out'} */ dir = 'out') => {
    const r = findReq(arg);
    if (!r) return;
    const spec = index.specByKey(/** @type {string} */ (r.specKey));
    if (!spec) return;
    /** @type {vscode.Location[]} */
    let locs;
    if (dir === 'out') {
      locs = (index.model.outgoing.get(/** @type {string} */ (r.uid)) || []).flatMap(o => o.targets.map(t => {
        const s = /** @type {Spec} */ (index.model.specs.get(/** @type {string} */ (t.specKey)));
        return new vscode.Location(viewUri(s), new vscode.Range(t.headerLine, 0, t.endLine, 10000));
      }));
    } else {
      const from = new Set((index.model.incoming.get(/** @type {string} */ (r.uid)) || []).map(x => x.uid));
      locs = incomingLocations(index, r.id).filter(l => {
        const s = index.model.specs.get(keyFromViewUri(l.uri));
        return s?.requirements.some(q => from.has(q.uid) && l.range.start.line >= q.headerLine && l.range.start.line <= q.endLine);
      });
    }
    if (!locs.length) {
      vscode.window.showInformationMessage(dir === 'out' ? `${r.id} ne référence aucune exigence connue.` : `${r.id} n'est citée par aucune exigence.`);
      return;
    }
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.toString() !== viewUri(spec).toString()) await revealRequirement(index, r);
    await vscode.commands.executeCommand('editor.action.showReferences', viewUri(spec), new vscode.Position(r.headerLine, 0), locs);
  });

  cmd('specNav.goToRequirement', async () => {
    await index.ready;
    /** @type {(vscode.QuickPickItem & { req: Requirement })[]} */
    const items = [];
    for (const s of index.model.specs.values()) {
      for (const r of s.requirements) {
        if (!index.passes(r)) continue;
        items.push({ label: r.version ? `${r.id}/${r.version}` : r.id, description: r.title, detail: `${s.name} — ${r.text.replace(/\s+/g, ' ').slice(0, 160)}`, req: r });
      }
    }
    if (!items.length) { vscode.window.showInformationMessage('Aucune exigence indexée.'); return; }
    const pick = await vscode.window.showQuickPick(items, { title: `Aller à une exigence (${items.length})${index.attrFilter ? ` — filtre : ${index.attrFilter.expr}` : ''}`, placeHolder: 'Identifiant, titre ou texte…', matchOnDescription: true, matchOnDetail: true });
    if (pick) await revealRequirement(index, pick.req, { preview: false });
  });

  cmd('specNav.writeDefaultRegexes', async () => {
    // Écrites via l'API de configuration : VS Code double lui-même les « \\ » dans settings.json
    const KEYS = ['requirement.startPattern', 'requirement.endPattern', 'requirement.attributePattern', 'requirement.attributesStartPattern',
      'requirement.notePattern', 'requirement.referencePattern', 'extraction.ignoreLinePatterns'];
    const hasWs = !!vscode.workspace.workspaceFolders?.length;
    /** @type {(vscode.QuickPickItem & { target: vscode.ConfigurationTarget })[]} */
    const targets = [
      ...(hasWs ? [{ label: '$(folder) Espace de travail', description: '.vscode/settings.json', target: vscode.ConfigurationTarget.Workspace }] : []),
      { label: '$(account) Utilisateur', description: 'tous les projets', target: vscode.ConfigurationTarget.Global }
    ];
    const pick = targets.length > 1 ? await vscode.window.showQuickPick(targets, { title: 'Écrire les regex par défaut (avec les « \\ » correctement doublés)', placeHolder: 'Où écrire les regex ?' }) : targets[0];
    if (!pick) return;
    const cfg = vscode.workspace.getConfiguration('specNav');
    for (const k of KEYS) {
      const def = SETTINGS.find(s => s.key === k);
      if (def) await cfg.update(k, def.default, pick.target);
    }
    await vscode.commands.executeCommand(pick.target === vscode.ConfigurationTarget.Workspace ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson');
    vscode.window.showInformationMessage(`Regex par défaut écrites (${KEYS.length} paramètres) : modifiez-les à partir de là, en gardant les « \\ » doublés.`);
  });

  // --- Filtre par attributs ------------------------------------------------------
  /** Saisie libre d'une expression de filtre, validée à la frappe. */
  async function editFilterExpression(/** @type {string} */ initial) {
    const expr = await vscode.window.showInputBox({
      title: 'Filtrer les exigences par attributs',
      value: initial,
      placeHolder: 'Statut = Validé; Priorité != Basse; Description ~ capteur',
      prompt: 'Conditions séparées par « ; ». Opérateurs : =  !=  ~ (contient)  !~  >  >=  <  <=  ; « Clé » seule = présent, « !Clé » = absent ; « a | b » = l\'une des valeurs ; « A; B || C » = (A et B) ou C. Champs : id, version, titre, texte, note, document.',
      validateInput: v => { try { parseFilter(v); return undefined; } catch (e) { return /** @type {Error} */ (e).message; } }
    });
    return expr;
  }

  cmd('specNav.filterByAttributes', async () => {
    await index.ready;
    const inv = attributeInventory(index.model.allRequirements());
    const current = index.attrFilter?.expr || '';
    /** @type {(vscode.QuickPickItem & { act?: string, key?: string })[]} */
    const items = [
      { label: '$(edit) Saisir une expression…', description: current ? `actuelle : ${current}` : 'ex. Statut = Validé; Priorité != Basse', act: 'edit' },
      ...(current ? [{ label: '$(clear-all) Effacer le filtre', description: current, act: 'clear' }] : []),
      { label: 'Attributs', kind: vscode.QuickPickItemKind.Separator },
      ...inv.map(k => ({
        label: `$(symbol-field) ${k.key}`, key: k.key,
        description: `${k.count} exigence(s) · ${k.values.length} valeur(s)`,
        detail: k.values.slice(0, 6).map(v => `${v.value.length > 30 ? v.value.slice(0, 30) + '…' : v.value} (${v.count})`).join(' · ')
      }))
    ];
    const pick = await vscode.window.showQuickPick(items, { title: `Filtrer par attributs${current ? ` — filtre actuel : ${current}` : ''}`, placeHolder: 'Choisissez un attribut, ou saisissez une expression', matchOnDetail: true });
    if (!pick) return;
    if (pick.act === 'clear') return index.setAttrFilter('');
    if (pick.act === 'edit') {
      const expr = await editFilterExpression(current);
      if (expr !== undefined) await index.setAttrFilter(expr);
      return;
    }
    const k = /** @type {any} */ (inv.find(x => x.key === pick.key));
    /** @type {(vscode.QuickPickItem & { cond?: string })[]} */
    const values = [
      { label: '$(check) (attribut présent)', cond: quoteValue(k.key), description: `${k.count} exigence(s)` },
      { label: '$(circle-slash) (attribut absent)', cond: '!' + quoteValue(k.key) },
      { label: 'Valeurs', kind: vscode.QuickPickItemKind.Separator },
      ...k.values.map((/** @type {any} */ v) => ({ label: v.value.length > 80 ? v.value.slice(0, 80) + '…' : v.value, description: `${v.count} exigence(s)`, value: v.value }))
    ];
    const chosen = await vscode.window.showQuickPick(values, { title: `${k.key} : valeur(s) à retenir`, canPickMany: true, placeHolder: 'Cochez une ou plusieurs valeurs (OU), ou présent / absent' });
    if (!chosen || !chosen.length) return;
    const special = chosen.find(c => c.cond);
    const cond = special ? /** @type {string} */ (special.cond)
      : `${quoteValue(k.key)} = ${chosen.map(c => quoteValue(/** @type {any} */ (c).value)).join(' | ')}`;
    let expr = cond;
    if (current) {
      const how = await vscode.window.showQuickPick([
        { label: '$(add) Ajouter au filtre actuel (ET)', description: combineFilter(current, cond), v: combineFilter(current, cond) },
        { label: '$(split-horizontal) Ajouter comme alternative (OU, « || »)', description: combineFilter(current, cond, 'or'), v: combineFilter(current, cond, 'or') },
        { label: '$(replace) Remplacer le filtre actuel', description: cond, v: cond }
      ], { title: 'Filtre par attributs' });
      if (!how) return;
      expr = how.v;
    }
    await index.setAttrFilter(expr);
  });

  cmd('specNav.clearAttributeFilter', () => index.setAttrFilter(''));

  cmd('specNav.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'specNav.'));
  cmd('specNav.showLog', () => log.show());

  // --- Mode traçabilité (conteneur « Traçabilité » de la barre d'activité) ----------
  const trace = registerTraceability(context, index, log);

  // --- Démarrage ------------------------------------------------------------------
  index.watch();
  vscode.commands.executeCommand('setContext', 'specNav.attrFilterActive', !!index.attrFilter);
  if (setting('files.indexOnStartup')) index.refresh();

  return { index, trace };
}

function deactivate() { /* rien */ }

module.exports = { activate, deactivate };
