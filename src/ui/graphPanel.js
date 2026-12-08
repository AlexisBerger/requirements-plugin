// @ts-check
'use strict';

const vscode = require('vscode');
const { webviewHtml } = require('./webview');
const { revealRequirement } = require('../providers');
const { setting } = require('../config');

/** @typedef {import('../specIndex').SpecIndex} SpecIndex */

/** Panneau « Graphe de traçabilité » (une seule instance). */
class GraphPanel {
  /** @type {GraphPanel | undefined} */
  static current;

  /**
   * Ouvre (ou réaffiche) le graphe, éventuellement centré sur une exigence ou un document.
   * @param {vscode.ExtensionContext} context @param {SpecIndex} index
   * @param {{ uid?: string, specKey?: string }} [focus]
   */
  static show(context, index, focus) {
    if (GraphPanel.current) {
      GraphPanel.current.panel.reveal(undefined, false);
    } else {
      GraphPanel.current = new GraphPanel(context, index);
    }
    if (focus) GraphPanel.current.focus(focus);
  }

  constructor(/** @type {vscode.ExtensionContext} */ context, /** @type {SpecIndex} */ index) {
    this.index = index;
    this.ready = false;
    /** @type {any} */
    this.pendingFocus = null;
    this.panel = vscode.window.createWebviewPanel('specNav.graph', 'Graphe de traçabilité', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
    });
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.svg');
    this.panel.webview.html = webviewHtml(this.panel.webview, context.extensionUri, {
      title: 'Graphe de traçabilité',
      css: ['common.css', 'graph.css'],
      js: ['graph.js'],
      body: GRAPH_BODY
    });
    /** @type {vscode.Disposable[]} */
    this.disposables = [];
    this.panel.onDidDispose(() => { GraphPanel.current = undefined; vscode.Disposable.from(...this.disposables).dispose(); }, null, this.disposables);
    this.panel.webview.onDidReceiveMessage(msg => this.onMessage(msg), null, this.disposables);
    let t = /** @type {NodeJS.Timeout | undefined} */ (undefined);
    index.onDidChange(() => { clearTimeout(t); t = setTimeout(() => this.sendData(), 300); }, null, this.disposables);
  }

  sendData() {
    if (!this.ready) return;
    const data = this.index.model.graphData();
    this.panel.webview.postMessage({
      type: 'data',
      data,
      indexing: this.index.indexing,
      showUnresolved: !!setting('graph.showUnresolved'),
      // Filtre par attributs actif : identifiants (uid) des exigences retenues
      filter: this.index.attrFilter ? { expr: this.index.attrFilter.expr, uids: this.index.model.allRequirements().filter(r => this.index.passes(r)).map(r => r.uid) } : null
    });
  }

  focus(/** @type {{ uid?: string, specKey?: string }} */ f) {
    if (!this.ready) { this.pendingFocus = f; return; }
    this.panel.webview.postMessage({ type: 'focus', ...f });
  }

  async onMessage(/** @type {any} */ msg) {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.sendData();
        if (this.pendingFocus) { this.focus(this.pendingFocus); this.pendingFocus = null; }
        break;
      case 'open': {
        const r = this.index.model.byUid.get(msg.uid);
        if (r) await revealRequirement(this.index, r, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !!msg.preserveFocus });
        break;
      }
      case 'openSpec':
        await vscode.commands.executeCommand('specNav.openSpec', vscode.Uri.parse(msg.key));
        break;
      case 'compare':
        await vscode.commands.executeCommand('specNav.compareWith', vscode.Uri.parse(msg.key));
        break;
      case 'export': {
        const target = await vscode.window.showSaveDialog({
          filters: msg.format === 'svg' ? { SVG: ['svg'] } : { PNG: ['png'] },
          defaultUri: vscode.Uri.file(`tracabilite.${msg.format}`)
        });
        if (!target) return;
        const bytes = msg.format === 'svg' ? Buffer.from(msg.content, 'utf8') : Buffer.from(String(msg.content).split(',')[1], 'base64');
        await vscode.workspace.fs.writeFile(target, bytes);
        vscode.window.showInformationMessage(`Graphe exporté : ${target.fsPath}`);
        break;
      }
      case 'filterAttributes':
        await vscode.commands.executeCommand('specNav.filterByAttributes');
        break;
      case 'clearFilter':
        await this.index.setAttrFilter('');
        break;
      case 'refresh':
        await this.index.refresh({ notify: true });
        break;
    }
  }
}

const GRAPH_BODY = `
<div id="toolbar">
  <div class="group">
    <select id="mode" title="Niveau de détail">
      <option value="req">Exigences</option>
      <option value="doc">Documents</option>
    </select>
    <input id="search" type="search" placeholder="Rechercher un identifiant ou un titre…" list="ids" autocomplete="off">
    <datalist id="ids"></datalist>
  </div>
  <div class="group" id="focusGroup">
    <label title="N'afficher que le voisinage de l'exigence sélectionnée"><input type="checkbox" id="focusMode"> Voisinage</label>
    <label>prof. <input type="number" id="depth" min="1" max="10" value="2"></label>
    <select id="direction" title="Sens des références">
      <option value="both">⇄ deux sens</option>
      <option value="out">→ références</option>
      <option value="in">← citée par</option>
    </select>
  </div>
  <div class="group">
    <label><input type="checkbox" id="showUnresolved"> Introuvables</label>
    <label><input type="checkbox" id="hideIsolated"> Masquer isolées</label>
    <label title="Afficher les identifiants"><input type="checkbox" id="labels" checked> Libellés</label>
  </div>
  <div class="group">
    <button id="filterBtn" title="Filtrer les exigences par attributs (Statut, Priorité…)">⛃ Filtrer…</button>
    <span id="filterChip" hidden></span>
  </div>
  <div class="group right">
    <button id="fit" title="Recadrer (F)">⤢</button>
    <button id="relayout" title="Relancer la disposition">↻</button>
    <button id="exportSvg" title="Exporter en SVG">SVG</button>
    <button id="exportPng" title="Exporter en PNG">PNG</button>
  </div>
</div>
<div id="main">
  <div id="canvasWrap">
    <canvas id="canvas"></canvas>
    <div id="legend"></div>
    <div id="status"></div>
    <div id="tooltip" hidden></div>
  </div>
  <aside id="details">
    <div class="placeholder">
      <p><b>Cliquez</b> sur un nœud pour voir l'exigence, <b>double-cliquez</b> pour l'ouvrir dans le document.</p>
      <p>Glisser le fond : déplacer · Molette : zoom · Glisser un nœud : le repositionner.</p>
      <p>Les flèches vont de l'exigence qui <i>cite</i> vers l'exigence <i>citée</i>. Les liens entre documents sont plus épais. Un lien <span class="warn">orange en tirets</span> cite une ancienne version de l'exigence (ex. <code>SYS-001/1</code> alors qu'elle est en version 2).</p>
    </div>
  </aside>
</div>`;

module.exports = { GraphPanel };
