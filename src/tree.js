// @ts-check
'use strict';

const vscode = require('vscode');
const path = require('path');

/**
 * @typedef {import('./specIndex').SpecIndex} SpecIndex
 * @typedef {import('./core/parser').Requirement} Requirement
 * @typedef {{ kind: 'spec', key: string }
 *   | { kind: 'req', uid: string }
 *   | { kind: 'group', uid: string, group: 'notes'|'attrs'|'out'|'in' }
 *   | { kind: 'note', uid: string, i: number }
 *   | { kind: 'attr', uid: string, i: number }
 *   | { kind: 'ref', from: string, target?: string, id: string, dir: 'out'|'in' }
 *   | { kind: 'issue', key: string, i: number }} Node
 */

/** Arbre « Exigences » : documents → exigences → attributs / références sortantes / entrantes. */
class SpecTreeProvider {
  constructor(/** @type {SpecIndex} */ index) {
    this.index = index;
    /** @type {vscode.EventEmitter<Node | undefined>} */
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChange.event;
    index.onDidChange(() => this._onDidChange.fire(undefined));
  }

  get model() { return this.index.model; }

  /** @param {Node} [node] @returns {Node[]} */
  getChildren(node) {
    const m = this.model;
    if (!node) {
      return [...m.specs.values()]
        // Filtre par attributs actif : seuls les documents ayant au moins une exigence retenue
        .filter(s => !this.index.attrFilter || s.requirements.some(r => this.index.passes(r)))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
        .map(s => ({ kind: 'spec', key: s.key }));
    }
    if (node.kind === 'spec') {
      const s = m.specs.get(node.key);
      if (!s) return [];
      /** @type {Node[]} */
      const issues = s.issues.filter(i => i.severity === 'error' || i.code === 'missing-end').map((_, i) => ({ kind: 'issue', key: s.key, i }));
      return [...(this.index.attrFilter ? [] : issues), ...s.requirements.filter(r => this.index.passes(r)).map(r => /** @type {Node} */ ({ kind: 'req', uid: /** @type {string} */ (r.uid) }))];
    }
    if (node.kind === 'req') {
      const r = m.byUid.get(node.uid);
      if (!r) return [];
      /** @type {Node[]} */ const out = [];
      if (r.notes?.length) out.push({ kind: 'group', uid: node.uid, group: 'notes' });
      if (r.attributes.length) out.push({ kind: 'group', uid: node.uid, group: 'attrs' });
      if ((m.outgoing.get(node.uid) || []).length) out.push({ kind: 'group', uid: node.uid, group: 'out' });
      if ((m.incoming.get(node.uid) || []).length) out.push({ kind: 'group', uid: node.uid, group: 'in' });
      return out;
    }
    if (node.kind === 'group') {
      const r = m.byUid.get(node.uid);
      if (!r) return [];
      if (node.group === 'notes') return (r.notes || []).map((_, i) => ({ kind: 'note', uid: node.uid, i }));
      if (node.group === 'attrs') return r.attributes.map((_, i) => ({ kind: 'attr', uid: node.uid, i }));
      if (node.group === 'out') {
        return (m.outgoing.get(node.uid) || []).flatMap(o => o.targets.length
          ? o.targets.map(t => /** @type {Node} */ ({ kind: 'ref', from: node.uid, target: t.uid, id: o.id, dir: 'out' }))
          : [/** @type {Node} */ ({ kind: 'ref', from: node.uid, id: o.id, dir: 'out' })]);
      }
      const seen = new Set();
      return (m.incoming.get(node.uid) || []).filter(x => !seen.has(x.uid) && seen.add(x.uid))
        .map(x => ({ kind: 'ref', from: node.uid, target: x.uid, id: x.id, dir: 'in' }));
    }
    return [];
  }

  /** @param {Node} node @returns {vscode.TreeItem} */
  getTreeItem(node) {
    const m = this.model;
    const None = vscode.TreeItemCollapsibleState.None, Collapsed = vscode.TreeItemCollapsibleState.Collapsed;
    switch (node.kind) {
      case 'spec': {
        const s = m.specs.get(node.key);
        if (!s) return new vscode.TreeItem('?');
        const item = new vscode.TreeItem(path.basename(s.path), s.requirements.length ? Collapsed : None);
        item.id = 'spec:' + s.key;
        item.resourceUri = vscode.Uri.parse(s.key);
        const warn = s.issues.length + m.globalIssues(s.key).filter(i => i.code === 'unresolved').length;
        if (s.error) {
          item.description = 'illisible';
          item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
          item.tooltip = s.error;
        } else {
          const kept = this.index.attrFilter ? s.requirements.filter(r => this.index.passes(r)).length : -1;
          item.description = `${kept >= 0 ? `${kept}/` : ''}${s.requirements.length} exigence(s)${warn ? ` · ${warn} ⚠` : ''}${s.external ? ' · externe' : ''}`;
          item.iconPath = new vscode.ThemeIcon(/\.pdf$/i.test(s.path) ? 'file-pdf' : 'file-text');
          item.tooltip = new vscode.MarkdownString(`**${s.name}**\n\n${s.path}\n\n${s.requirements.length} exigence(s), ${warn} avertissement(s)\n\n` +
            (s.rules?.length ? `Regex : ${s.rules.join(' + ')}` : 'Regex : paramètres globaux'));
          if (s.rules?.length) item.description += ' · regex dédiées';
        }
        item.contextValue = s.external ? 'spec-external' : 'spec';
        item.command = { command: 'specNav.openSpec', title: 'Ouvrir', arguments: [vscode.Uri.parse(s.key)] };
        return item;
      }
      case 'issue': {
        const s = m.specs.get(node.key);
        const is = s?.issues.filter(i => i.severity === 'error' || i.code === 'missing-end')[node.i];
        const item = new vscode.TreeItem(is?.message || '', None);
        item.iconPath = new vscode.ThemeIcon(is?.severity === 'error' ? 'error' : 'warning');
        if (s && is) {
          const req = s.requirements.find(r => r.headerLine === is.line);
          if (req) item.command = { command: 'specNav.revealRequirement', title: 'Afficher', arguments: [req.uid] };
        }
        return item;
      }
      case 'req': {
        const r = /** @type {Requirement} */ (m.byUid.get(node.uid));
        const hasChildren = r.attributes.length || r.notes?.length || (m.outgoing.get(node.uid) || []).length || (m.incoming.get(node.uid) || []).length;
        const item = new vscode.TreeItem(r.version ? `${r.id}/${r.version}` : r.id, hasChildren ? Collapsed : None);
        item.id = 'req:' + node.uid;
        item.description = r.title;
        const broken = (m.outgoing.get(node.uid) || []).some(o => !o.targets.length) || m.staleCount(node.uid) > 0;
        item.iconPath = new vscode.ThemeIcon(broken ? 'warning' : 'symbol-key', broken ? new vscode.ThemeColor('list.warningForeground') : undefined);
        const md = new vscode.MarkdownString();
        md.appendMarkdown(`**${r.id}**${r.version ? ` · version ${r.version}` : ''} — ${r.title}\n\n`);
        md.appendText(r.text.length > 600 ? r.text.slice(0, 600) + '…' : r.text);
        for (const nt of r.notes || []) md.appendMarkdown('\n\n> **Note :** ').appendText(nt.text.replace(/\n/g, ' '));
        if (r.attributes.length) md.appendMarkdown('\n\n' + r.attributes.map(a => `- *${a.key}* : ${a.value.replace(/\n/g, '  \n  ')}`).join('\n'));
        item.tooltip = md;
        item.contextValue = 'req';
        item.command = { command: 'specNav.revealRequirement', title: 'Afficher', arguments: [node.uid] };
        return item;
      }
      case 'group': {
        const label = { notes: 'Notes', attrs: 'Attributs', out: 'Références', in: 'Citée par' }[node.group];
        const n = node.group === 'notes' ? m.byUid.get(node.uid)?.notes?.length : node.group === 'attrs' ? m.byUid.get(node.uid)?.attributes.length
          : node.group === 'out' ? (m.outgoing.get(node.uid) || []).length
            : new Set((m.incoming.get(node.uid) || []).map(x => x.uid)).size;
        const item = new vscode.TreeItem(label, node.group === 'attrs' || node.group === 'notes' ? Collapsed : vscode.TreeItemCollapsibleState.Expanded);
        item.id = `grp:${node.group}:${node.uid}`;
        item.description = String(n);
        item.iconPath = new vscode.ThemeIcon(node.group === 'notes' ? 'note' : node.group === 'attrs' ? 'symbol-property' : node.group === 'out' ? 'arrow-right' : 'arrow-left');
        return item;
      }
      case 'note': {
        const nt = /** @type {any} */ (m.byUid.get(node.uid)).notes[node.i];
        const item = new vscode.TreeItem(nt.text.replace(/\n/g, ' ') || '(vide)', None);
        item.tooltip = new vscode.MarkdownString().appendText(nt.text);
        item.iconPath = new vscode.ThemeIcon('note');
        return item;
      }
      case 'attr': {
        const a = /** @type {Requirement} */ (m.byUid.get(node.uid)).attributes[node.i];
        const item = new vscode.TreeItem(a.key, None);
        item.description = a.value.replace(/\n/g, ' ');
        item.tooltip = `${a.key} : ${a.value}`;
        item.iconPath = new vscode.ThemeIcon('symbol-field');
        return item;
      }
      case 'ref': {
        const t = node.target ? m.byUid.get(node.target) : undefined;
        const item = new vscode.TreeItem(t ? (t.version ? `${t.id}/${t.version}` : t.id) : node.id, None);
        if (t) {
          const spec = m.specs.get(/** @type {string} */ (t.specKey));
          const from = m.byUid.get(node.from);
          // Référence vers une ancienne version : out = cette exigence cite t ; in = t cite cette exigence
          const cited = /** @type {import('./core/model').Requirement | undefined} */ (node.dir === 'out' ? t : from);
          const citing = node.dir === 'out' ? node.from : /** @type {string} */ (t.uid);
          const stale = cited ? m.staleCitations(citing, cited) : [];
          item.description = `${stale.length ? `⚠ cite v${stale.join(', v')} · ` : ''}${t.title}${spec && spec.key !== from?.specKey ? ` · ${path.basename(spec.path)}` : ''}`;
          if (stale.length) item.tooltip = `Référence vers ${cited?.id} version ${stale.join(', ')} ; version courante : ${cited?.version}`;
          item.iconPath = stale.length ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
            : new vscode.ThemeIcon(node.dir === 'out' ? 'arrow-small-right' : 'arrow-small-left');
          item.command = { command: 'specNav.revealRequirement', title: 'Afficher', arguments: [t.uid] };
          item.contextValue = 'req-ref';
        } else {
          item.description = 'introuvable';
          item.iconPath = new vscode.ThemeIcon('question', new vscode.ThemeColor('list.warningForeground'));
        }
        return item;
      }
    }
    return new vscode.TreeItem('?');
  }

  /** @param {Node} node @returns {Node | undefined} */
  getParent(node) {
    const m = this.model;
    if (node.kind === 'req') {
      const r = m.byUid.get(node.uid);
      return r ? { kind: 'spec', key: /** @type {string} */ (r.specKey) } : undefined;
    }
    if (node.kind === 'group') return { kind: 'req', uid: node.uid };
    if (node.kind === 'attr') return { kind: 'group', uid: node.uid, group: 'attrs' };
    if (node.kind === 'note') return { kind: 'group', uid: node.uid, group: 'notes' };
    if (node.kind === 'ref') return { kind: 'group', uid: node.from, group: node.dir };
    if (node.kind === 'issue') return { kind: 'spec', key: node.key };
    return undefined;
  }
}

module.exports = { SpecTreeProvider };
