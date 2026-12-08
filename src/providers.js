// @ts-check
'use strict';

const vscode = require('vscode');
const { compileOptions } = require('./core/parser');
const { setting } = require('./config');
const { sameVersion } = require('./core/model');
const { highlightSpans } = require('./core/highlight');

/**
 * @typedef {import('./core/model').Spec} Spec
 * @typedef {import('./core/parser').Requirement} Requirement
 * @typedef {import('./specIndex').SpecIndex} SpecIndex
 */

const SCHEME = 'specnav';

/** URI du « texte extrait » (document virtuel en lecture seule) d'une spécification. */
function viewUri(/** @type {{ key: string, name: string }} */ spec) {
  return vscode.Uri.from({ scheme: SCHEME, path: '/' + spec.name.replace(/\\/g, '/') + '.txt', query: encodeURIComponent(spec.key) });
}

function keyFromViewUri(/** @type {vscode.Uri} */ uri) {
  return decodeURIComponent(uri.query);
}

/** Spécification correspondant à un document ouvert (virtuel), ou undefined. */
function specOfDocument(/** @type {SpecIndex} */ index, /** @type {vscode.TextDocument} */ doc) {
  if (doc.uri.scheme !== SCHEME) return undefined;
  return index.specByKey(keyFromViewUri(doc.uri));
}

function cmdLink(/** @type {string} */ cmd, /** @type {any[]} */ args) {
  return `command:${cmd}?${encodeURIComponent(JSON.stringify(args))}`;
}

function esc(/** @type {string} */ s) {
  return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

/** Libellé court d'une exigence pour les listes. */
function reqLabel(/** @type {Requirement} */ r) {
  const id = r.version ? `${r.id}/${r.version}` : r.id;
  return r.title ? `${id} — ${r.title}` : id;
}

// ---------------------------------------------------------------------------
// Repérage d'un identifiant sous le curseur
// ---------------------------------------------------------------------------

class IdFinder {
  constructor(/** @type {SpecIndex} */ index) {
    this.index = index;
    /** @type {Map<string, RegExp[]> | null} */
    this.regs = null;
    index.onDidChange(() => { this.regs = null; });
  }

  /** Regex de références applicables à un document : celles de son fichier (règles fileOverrides incluses) + identifiants connus. */
  regexes(/** @type {vscode.TextDocument} */ doc) {
    const spec = specOfDocument(this.index, doc);
    const key = spec ? 'spec:' + spec.name : '*';
    if (!this.regs) this.regs = new Map();
    let regs = this.regs.get(key);
    if (!regs) {
      regs = [];
      try {
        const rx = spec ? this.index.model.parseOptionsFor(spec.name, spec.path).rx : compileOptions(this.index.model.options);
        if (rx.ref) regs.push(rx.ref);
      } catch { /* regex invalide : signalée ailleurs */ }
      if (this.index.model.byId.size) regs.push(this.index.model.knownIdRegex());
      this.regs.set(key, regs);
    }
    return regs;
  }

  /** @returns {{ id: string, range: vscode.Range } | undefined} */
  at(/** @type {vscode.TextDocument} */ doc, /** @type {vscode.Position} */ pos) {
    const text = doc.lineAt(pos.line).text;
    for (const re of this.regexes(doc)) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (m[0] === '') { re.lastIndex++; continue; }
        const id = (m.groups && m.groups.id) || m[0];
        const start = m.index + Math.max(0, m[0].indexOf(id));
        if (pos.character >= start && pos.character <= start + id.length) {
          return { id, range: new vscode.Range(pos.line, start, pos.line, start + id.length) };
        }
        if (m.index > pos.character) break;
      }
    }
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

const flashDecoration = vscode.window.createTextEditorDecorationType({
  backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
  isWholeLine: true
});

/** Ouvre le texte extrait d'une spécification et sélectionne une exigence. */
async function revealRequirement(/** @type {SpecIndex} */ index, /** @type {Requirement} */ req, opts = {}) {
  const spec = index.specByKey(/** @type {string} */ (req.specKey));
  if (!spec) return;
  const doc = await vscode.workspace.openTextDocument(viewUri(spec));
  const editor = await vscode.window.showTextDocument(doc, { preview: true, ...opts });
  const end = Math.min(req.endLine, doc.lineCount - 1);
  const range = new vscode.Range(req.headerLine, 0, end, doc.lineAt(end).text.length);
  editor.selection = new vscode.Selection(range.start, range.start);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  editor.setDecorations(flashDecoration, [range]);
  setTimeout(() => editor.setDecorations(flashDecoration, []), 1500);
}

async function openSpecView(/** @type {Spec} */ spec, opts = {}) {
  const doc = await vscode.workspace.openTextDocument(viewUri(spec));
  return vscode.window.showTextDocument(doc, { preview: false, ...opts });
}

function headerRange(/** @type {Requirement} */ r) {
  return new vscode.Range(r.headerLine, 0, r.headerLine, 10000);
}

/** Localisations des occurrences d'un identifiant dans les exigences qui le citent. */
function incomingLocations(/** @type {SpecIndex} */ index, /** @type {string} */ id) {
  /** @type {vscode.Location[]} */ const locs = [];
  for (const s of index.model.specs.values()) {
    for (const r of s.requirements) {
      for (const o of r.occurrences) {
        if (o.id === id) locs.push(new vscode.Location(viewUri(s), new vscode.Range(o.line, o.col, o.line, o.col + o.len)));
      }
    }
  }
  return locs;
}

// ---------------------------------------------------------------------------
// Enregistrement des fournisseurs de langage
// ---------------------------------------------------------------------------

/**
 * @param {vscode.ExtensionContext} context
 * @param {SpecIndex} index
 */
function registerProviders(context, index) {
  const finder = new IdFinder(index);
  const specSelector = { scheme: SCHEME };
  const anySelector = [{ scheme: SCHEME }, { scheme: 'file' }, { scheme: 'untitled' }, { scheme: 'vscode-remote' }];
  const inScope = (/** @type {vscode.TextDocument} */ doc) => doc.uri.scheme === SCHEME || !!setting('navigation.enableInAllFiles');

  // --- Document virtuel : texte extrait --------------------------------------
  const changeEmitter = new vscode.EventEmitter();
  context.subscriptions.push(changeEmitter, vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
    onDidChange: changeEmitter.event,
    async provideTextDocumentContent(uri) {
      const key = keyFromViewUri(uri);
      await index.ready;
      let spec = index.specByKey(key);
      if (!spec) {
        try { spec = await index.getSpec(vscode.Uri.parse(key)); } catch (e) { return `Impossible de lire ce document : ${/** @type {Error} */ (e).message}`; }
      }
      if (spec.error) return `Impossible de lire ce document : ${spec.error}`;
      return spec.text;
    }
  }));
  index.onDidChange(() => {
    for (const d of vscode.workspace.textDocuments) if (d.uri.scheme === SCHEME) changeEmitter.fire(d.uri);
  });

  // --- Survol -----------------------------------------------------------------
  context.subscriptions.push(vscode.languages.registerHoverProvider(anySelector, {
    provideHover(doc, pos) {
      if (!inScope(doc)) return;
      const hit = finder.at(doc, pos);
      if (!hit) return;
      const defs = index.model.byId.get(hit.id) || [];
      if (!defs.length) {
        if (doc.uri.scheme !== SCHEME) return;
        return new vscode.Hover(new vscode.MarkdownString(`$(warning) **${esc(hit.id)}** : exigence introuvable dans les spécifications indexées.`, true), hit.range);
      }
      const md = new vscode.MarkdownString('', true);
      md.isTrusted = { enabledCommands: ['specNav.revealRequirement', 'specNav.showInGraph', 'specNav.showReferences'] };
      md.supportHtml = true; // <br> des valeurs d'attribut sur plusieurs lignes (texte échappé)
      defs.forEach((r, k) => {
        const spec = index.model.specs.get(/** @type {string} */ (r.specKey));
        if (k) md.appendMarkdown('\n\n---\n\n');
        md.appendMarkdown(`**${esc(r.id)}**${r.version ? ` · version **${esc(r.version)}**` : ''} — ${esc(r.title || '')}  \n$(file) *${esc(spec?.name || '')}*\n\n`);
        // Si l'identifiant survolé cite une version précise, la comparer à la version courante
        const citedVer = /^\/([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)/.exec(doc.lineAt(pos.line).text.slice(hit.range.end.character, hit.range.end.character + 24));
        if (citedVer && r.version && !sameVersion(citedVer[1], r.version)) {
          md.appendMarkdown(`$(warning) Version citée : **${esc(citedVer[1])}**, version courante : **${esc(r.version)}**\n\n`);
        }
        const text = r.text.length > 900 ? r.text.slice(0, 900) + '…' : r.text;
        if (text) md.appendMarkdown(text.split('\n').map(esc).join('  \n') + '\n\n');
        for (const nt of r.notes || []) md.appendMarkdown('> $(note) **Note :** ' + nt.text.split('\n').map(esc).join('  \n> ') + '\n\n');
        if (r.attributes.length) {
          md.appendMarkdown('| Attribut | Valeur |\n|---|---|\n');
          for (const a of r.attributes) md.appendMarkdown(`| ${esc(a.key)} | ${a.value.split('\n').map(esc).join('<br>')} |\n`);
          md.appendMarkdown('\n');
        }
        const out = (index.model.outgoing.get(/** @type {string} */ (r.uid)) || []).length;
        const inc = new Set((index.model.incoming.get(/** @type {string} */ (r.uid)) || []).map(x => x.uid)).size;
        md.appendMarkdown(`[$(go-to-file) Ouvrir](${cmdLink('specNav.revealRequirement', [r.uid])}) · ` +
          `[$(arrow-right) ${out} référence(s)](${cmdLink('specNav.showReferences', [r.uid, 'out'])}) · ` +
          `[$(arrow-left) citée par ${inc}](${cmdLink('specNav.showReferences', [r.uid, 'in'])}) · ` +
          `[$(type-hierarchy) Graphe](${cmdLink('specNav.showInGraph', [r.uid])})`);
      });
      return new vscode.Hover(md, hit.range);
    }
  }));

  // --- Atteindre la définition (F12 / Ctrl+clic) -------------------------------
  context.subscriptions.push(vscode.languages.registerDefinitionProvider(anySelector, {
    provideDefinition(doc, pos) {
      if (!inScope(doc)) return;
      const hit = finder.at(doc, pos);
      if (!hit) return;
      const defs = index.model.byId.get(hit.id) || [];
      return defs.map(r => {
        const spec = /** @type {Spec} */ (index.model.specs.get(/** @type {string} */ (r.specKey)));
        return /** @type {vscode.LocationLink} */ ({
          originSelectionRange: hit.range,
          targetUri: viewUri(spec),
          targetRange: new vscode.Range(r.headerLine, 0, r.endLine, 10000),
          targetSelectionRange: headerRange(r)
        });
      });
    }
  }));

  // --- Toutes les références (Maj+F12) -----------------------------------------
  context.subscriptions.push(vscode.languages.registerReferenceProvider(anySelector, {
    provideReferences(doc, pos, ctx) {
      if (!inScope(doc)) return;
      const hit = finder.at(doc, pos);
      if (!hit) return;
      const locs = incomingLocations(index, hit.id);
      if (ctx.includeDeclaration) {
        for (const r of index.model.byId.get(hit.id) || []) {
          const spec = /** @type {Spec} */ (index.model.specs.get(/** @type {string} */ (r.specKey)));
          locs.unshift(new vscode.Location(viewUri(spec), headerRange(r)));
        }
      }
      return locs;
    }
  }));

  // --- Plan (Outline), fil d'Ariane, Ctrl+Maj+O ---------------------------------
  context.subscriptions.push(vscode.languages.registerDocumentSymbolProvider(specSelector, {
    provideDocumentSymbols(doc) {
      const spec = specOfDocument(index, doc);
      if (!spec) return [];
      return spec.requirements.map(r => {
        const end = Math.min(r.endLine, doc.lineCount - 1);
        const sym = new vscode.DocumentSymbol(r.version ? `${r.id}/${r.version}` : r.id, r.title, vscode.SymbolKind.Key,
          new vscode.Range(r.headerLine, 0, end, doc.lineAt(end).text.length), doc.lineAt(r.headerLine).range);
        sym.children = (r.notes || []).map(nt => {
          const last = Math.min(nt.lines.slice(-1)[0], doc.lineCount - 1);
          return new vscode.DocumentSymbol('Note', nt.text.replace(/\n/g, ' '), vscode.SymbolKind.String,
            new vscode.Range(nt.line, 0, last, doc.lineAt(last).text.length), doc.lineAt(nt.line).range);
        });
        sym.children.push(...r.attributes.map(a => {
          const last = Math.min((a.lines || [a.line]).slice(-1)[0], doc.lineCount - 1);
          return new vscode.DocumentSymbol(a.key, a.value.replace(/\n/g, ' '), vscode.SymbolKind.Property,
            new vscode.Range(a.line, 0, last, doc.lineAt(last).text.length), doc.lineAt(a.line).range);
        }));
        return sym;
      });
    }
  }, { label: 'Exigences' }));

  // --- Recherche globale (Ctrl+T) -----------------------------------------------
  context.subscriptions.push(vscode.languages.registerWorkspaceSymbolProvider({
    provideWorkspaceSymbols(query) {
      const q = query.toLowerCase();
      /** @type {vscode.SymbolInformation[]} */ const out = [];
      for (const s of index.model.specs.values()) {
        for (const r of s.requirements) {
          if (q && !r.id.toLowerCase().includes(q) && !r.title.toLowerCase().includes(q)) continue;
          out.push(new vscode.SymbolInformation(`${r.id}${r.version ? '/' + r.version : ''} ${r.title}`, vscode.SymbolKind.Key, s.name, new vscode.Location(viewUri(s), headerRange(r))));
          if (out.length >= 1000) return out;
        }
      }
      return out;
    }
  }));

  // --- CodeLens au-dessus de chaque exigence -------------------------------------
  const lensEmitter = new vscode.EventEmitter();
  index.onDidChange(() => lensEmitter.fire(undefined));
  context.subscriptions.push(lensEmitter, vscode.languages.registerCodeLensProvider(specSelector, {
    onDidChangeCodeLenses: lensEmitter.event,
    provideCodeLenses(doc) {
      const spec = specOfDocument(index, doc);
      if (!spec) return [];
      /** @type {vscode.CodeLens[]} */ const lenses = [];
      for (const r of spec.requirements) {
        const range = doc.lineAt(r.headerLine).range;
        const outs = index.model.outgoing.get(/** @type {string} */ (r.uid)) || [];
        const ins = new Set((index.model.incoming.get(/** @type {string} */ (r.uid)) || []).map(x => x.uid));
        const broken = outs.filter(o => !o.targets.length).length;
        const stale = index.model.staleCount(/** @type {string} */ (r.uid));
        const problems = [broken ? `${broken} introuvable(s)` : '', stale ? `${stale} vers une ancienne version` : ''].filter(Boolean).join(', ');
        lenses.push(new vscode.CodeLens(range, {
          title: `$(arrow-right) ${outs.length} référence(s)${problems ? ` dont ${problems}` : ''}`,
          command: 'specNav.showReferences', arguments: [r.uid, 'out']
        }));
        lenses.push(new vscode.CodeLens(range, {
          title: `$(arrow-left) citée par ${ins.size}`,
          command: 'specNav.showReferences', arguments: [r.uid, 'in']
        }));
        lenses.push(new vscode.CodeLens(range, { title: '$(type-hierarchy) Graphe', command: 'specNav.showInGraph', arguments: [r.uid] }));
      }
      return lenses;
    }
  }));

  // --- Coloration du texte extrait selon le rôle de chaque partie de l'exigence ----------
  // Couleurs déclarées dans package.json (contributes.colors) : personnalisables via workbench.colorCustomizations
  const color = (/** @type {string} */ id) => new vscode.ThemeColor('specNav.' + id);
  /** @type {Record<string, vscode.TextEditorDecorationType>} */
  const deco = {
    id: vscode.window.createTextEditorDecorationType({
      color: color('id'), fontWeight: 'bold',
      overviewRulerColor: color('id'), overviewRulerLane: vscode.OverviewRulerLane.Left
    }),
    version: vscode.window.createTextEditorDecorationType({ color: color('version'), fontWeight: 'bold' }),
    title: vscode.window.createTextEditorDecorationType({ color: color('title'), fontWeight: 'bold' }),
    marker: vscode.window.createTextEditorDecorationType({ color: color('marker') }),
    attrKey: vscode.window.createTextEditorDecorationType({ color: color('attributeKey'), fontWeight: 'bold' }),
    attrSep: vscode.window.createTextEditorDecorationType({ color: color('marker') }),
    attrValue: vscode.window.createTextEditorDecorationType({ color: color('attributeValue') }),
    noteLabel: vscode.window.createTextEditorDecorationType({ color: color('noteLabel'), fontWeight: 'bold' }),
    note: vscode.window.createTextEditorDecorationType({ color: color('note'), fontStyle: 'italic' }),
    ref: vscode.window.createTextEditorDecorationType({ color: color('reference'), textDecoration: 'underline' }),
    refStale: vscode.window.createTextEditorDecorationType({ color: color('referenceStale'), textDecoration: 'underline wavy' }),
    refUnresolved: vscode.window.createTextEditorDecorationType({ color: color('referenceUnresolved'), textDecoration: 'underline dotted' }),
    outside: vscode.window.createTextEditorDecorationType({ opacity: '0.5' }),
    body: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderWidth: '0 0 0 2px', borderStyle: 'solid',
      borderColor: color('requirementBorder')
    })
  };
  context.subscriptions.push(...Object.values(deco));

  // Espace entre la barre verticale de l'exigence et le texte : élément vide inséré en début de ligne
  // (une bordure de ligne entière ne peut pas avoir de marge intérieure)
  /** @type {{ px: number, type: vscode.TextEditorDecorationType } | null} */
  let spacer = null;
  const spacerType = () => {
    const px = Math.max(0, Math.min(40, Number(setting('display.barSpacing')) || 0));
    if (!spacer || spacer.px !== px) {
      spacer?.type.dispose();
      spacer = { px, type: vscode.window.createTextEditorDecorationType({ before: { contentText: '\u200b', margin: `0 0 0 ${px}px` } }) };
    }
    return spacer.type;
  };
  context.subscriptions.push({ dispose: () => spacer?.type.dispose() });

  /** État d'une référence : connue, vers une ancienne version, ou introuvable. */
  const refState = (/** @type {Requirement} */ r, /** @type {any} */ o) => {
    const out = (index.model.outgoing.get(/** @type {string} */ (r.uid)) || []).find(x => x.id === o.id);
    if (!out || !out.targets.length) return index.model.byId.has(o.id) ? 'ok' : 'unresolved';
    if (o.version && index.model.options.checkReferenceVersions !== false && out.targets.some(t => t.version && !sameVersion(o.version, /** @type {string} */ (t.version)))) return 'stale';
    return 'ok';
  };

  const decorate = (/** @type {vscode.TextEditor} */ ed) => {
    const spec = specOfDocument(index, ed.document);
    if (!spec) return;
    /** @type {Record<string, vscode.Range[]>} */
    const r = Object.fromEntries(Object.keys(deco).map(k => [k, []]));
    if (setting('display.highlight')) {
      try {
        const { rx } = index.model.parseOptionsFor(spec.name, spec.path);
        for (const sp of highlightSpans(spec, rx, refState)) {
          if (sp.line < ed.document.lineCount && r[sp.role]) r[sp.role].push(new vscode.Range(sp.line, sp.start, sp.line, sp.end));
        }
      } catch { /* regex invalide : signalée ailleurs */ }
      for (const q of spec.requirements) {
        for (let n = q.headerLine; n <= q.endLine && n < ed.document.lineCount; n++) r.body.push(ed.document.lineAt(n).range);
      }
    }
    for (const k of Object.keys(deco)) ed.setDecorations(deco[k], r[k]);
    // Décalage du texte des lignes bordées par la barre
    const sp = spacerType();
    if (spacer && spacer.px > 0) ed.setDecorations(sp, r.body.map(l => new vscode.Range(l.start.line, 0, l.start.line, 0)));
    else ed.setDecorations(sp, []);
  };
  const decorateAll = () => vscode.window.visibleTextEditors.forEach(decorate);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('specNav.display')) decorateAll(); }),
    vscode.window.onDidChangeVisibleTextEditors(decorateAll),
    vscode.workspace.onDidChangeTextDocument(e => { if (e.document.uri.scheme === SCHEME) setTimeout(decorateAll, 50); })
  );
  index.onDidChange(() => setTimeout(decorateAll, 100));

  // --- Diagnostics (onglet Problèmes) -------------------------------------------------
  const diagnostics = vscode.languages.createDiagnosticCollection('specNav');
  context.subscriptions.push(diagnostics);
  const SEV = { error: vscode.DiagnosticSeverity.Error, warning: vscode.DiagnosticSeverity.Warning, information: vscode.DiagnosticSeverity.Information, hint: vscode.DiagnosticSeverity.Hint };
  const refreshDiagnostics = () => {
    diagnostics.clear();
    const unresolvedSev = /** @type {string} */ (setting('diagnostics.unresolvedReferences'));
    const staleSev = /** @type {string} */ (setting('diagnostics.staleReferences'));
    for (const spec of index.model.specs.values()) {
      if (spec.error) continue;
      /** @type {vscode.Diagnostic[]} */ const list = [];
      for (const is of [...spec.issues, ...index.model.globalIssues(spec.key)]) {
        let sev = SEV[is.severity];
        if (is.code === 'unresolved') { if (unresolvedSev === 'off') continue; sev = SEV[unresolvedSev] ?? sev; }
        if (is.code === 'stale-reference') { if (staleSev === 'off') continue; sev = SEV[staleSev] ?? sev; }
        const text = spec.lines[is.line] ?? '';
        const anyIs = /** @type {any} */ (is);
        const range = anyIs.col !== undefined ? new vscode.Range(is.line, anyIs.col, is.line, anyIs.col + anyIs.len) : new vscode.Range(is.line, 0, is.line, text.length);
        const d = new vscode.Diagnostic(range, is.message, sev);
        d.source = 'Spec Navigator'; d.code = is.code;
        list.push(d);
      }
      if (list.length) diagnostics.set(viewUri(spec), list);
    }
  };
  index.onDidChange(refreshDiagnostics);
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('specNav.diagnostics')) refreshDiagnostics(); }));

  return { finder };
}

module.exports = { registerProviders, revealRequirement, openSpecView, viewUri, keyFromViewUri, specOfDocument, incomingLocations, headerRange, reqLabel, SCHEME };
