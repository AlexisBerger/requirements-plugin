// Rapport de comparaison de deux versions d'une spécification — webview
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  let D = null;
  let filters = null;              // statuts affichés
  let showMoved = saved.showMoved ?? true;
  let onlyVersionWarnings = false;
  // Filtre par attributs (évalué par l'extension) : indices retenus, ou null
  let attrIdx = null, attrExpr = '', attrError = '';
  // Case « Seulement les exigences ayant changé de version »
  let onlyVersionChanged = !!saved.onlyVersionChanged;
  /** Modifiée / renommée sans changement de numéro de version : ignorée quand la case est cochée. */
  const ignoredByAttr = it => !!attrIdx && !attrIdx.has(D.items.indexOf(it));
  const ignoredBySameVersion = it => ignoredByAttr(it) || onlyVersionChanged && (it.status === 'modified' || it.status === 'renamed') && !it.versionChanged;
  /** Statut pris en compte : une exigence ignorée compte comme inchangée. */
  const statusOf = it => ignoredBySameVersion(it) ? 'unchanged' : it.status;
  let layout = saved.layout || 'unified';
  let query = '';
  const collapsed = new Set();

  const LABEL = { added: 'Ajoutée', removed: 'Supprimée', modified: 'Modifiée', renamed: 'Renommée', unchanged: 'Inchangée' };
  const PLURAL = { added: 'ajoutée(s)', modified: 'modifiée(s)', removed: 'supprimée(s)', renamed: 'renommée(s)', unchanged: 'inchangée(s)' };
  const LETTER = { added: 'A', removed: 'D', modified: 'M', renamed: 'R', unchanged: '=' };
  const ORDER = ['added', 'modified', 'removed', 'renamed', 'unchanged'];

  window.addEventListener('message', e => {
    if (e.data.type === 'attrFilterResult') {
      attrIdx = e.data.indices ? new Set(e.data.indices) : null; attrError = e.data.error || '';
      const focused = document.activeElement && document.activeElement.id === 'attrFilter';
      const pos = focused ? document.activeElement.selectionStart : 0;
      render();
      if (focused) { const f = document.getElementById('attrFilter'); f.focus(); f.setSelectionRange(pos, pos); }
      return;
    }
    if (e.data.type !== 'data') return;
    D = e.data;
    if (D.attrFilter) { attrExpr = D.attrFilter.expr || ''; attrIdx = D.attrFilter.indices ? new Set(D.attrFilter.indices) : null; attrError = D.attrFilter.error || ''; }
    if (!filters) filters = new Set(saved.filters || ORDER.filter(s => s !== 'unchanged' || D.showUnchanged));
    render();
  });

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function persist() { vscode.setState({ filters: [...filters], showMoved, layout, onlyVersionChanged }); }

  const isVersionAlert = it => !!it.versionWarning && it.versionWarning !== 'bumped-unchanged';
  const visible = it => !ignoredByAttr(it) && (!onlyVersionWarnings || isVersionAlert(it)) &&
    (filters.has(statusOf(it)) || (showMoved && it.moved && !ignoredBySameVersion(it)) || (onlyVersionWarnings && isVersionAlert(it))) &&
    (!query || (it.id + ' ' + (it.oldId || '') + ' ' + it.title + ' ' + it.rows.map(r => r.text).join(' ')).toLowerCase().includes(query));

  function lineHtml(r) {
    if (!r.segs) return esc(r.text) || '&nbsp;';
    return r.segs.map(s => s.h ? `<mark>${esc(s.t)}</mark>` : esc(s.t)).join('');
  }

  function unifiedRows(it) {
    return it.rows.map(r => {
      const cls = r.type === 'add' ? 'add' : r.type === 'del' ? 'del' : 'ctx';
      const sign = r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' ';
      return `<tr class="${cls}"><td class="num">${r.a ?? ''}</td><td class="num">${r.b ?? ''}</td><td class="sign">${sign}</td><td class="code">${lineHtml(r)}</td></tr>`;
    }).join('');
  }

  function splitRows(it) {
    const out = [];
    const rows = it.rows;
    let k = 0;
    while (k < rows.length) {
      if (rows[k].type === 'ctx') { out.push([rows[k], rows[k]]); k++; continue; }
      const dels = [], adds = [];
      while (k < rows.length && rows[k].type === 'del') dels.push(rows[k++]);
      while (k < rows.length && rows[k].type === 'add') adds.push(rows[k++]);
      for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push([dels[i] || null, adds[i] || null]);
    }
    const cell = (r, side) => {
      if (!r) return `<td class="num empty"></td><td class="code empty"></td>`;
      const cls = r.type === 'ctx' ? 'ctx' : r.type;
      return `<td class="num ${cls}">${(side === 'a' ? r.a : r.b) ?? ''}</td><td class="code ${cls}">${lineHtml(r)}</td>`;
    };
    return out.map(([l, r]) => `<tr>${cell(l, 'a')}${cell(r, 'b')}</tr>`).join('');
  }

  function itemHtml(it, i) {
    const adds = it.rows.filter(r => r.type === 'add').length, dels = it.rows.filter(r => r.type === 'del').length;
    const idHtml = it.status === 'renamed' ? `<span class="old-id">${esc(it.oldId)}</span> → <b>${esc(it.id)}</b>` : `<b>${esc(it.id)}</b>`;
    const vChanged = (it.oldVersion || '') !== (it.version || '') && it.status !== 'added' && it.status !== 'removed';
    const shownVersion = it.status === 'removed' ? it.oldVersion : it.version;
    const versionHtml = vChanged
      ? `<span class="ver"><span class="old-ver">${it.oldVersion ? 'v' + esc(it.oldVersion) : 'sans version'}</span> → <b>${it.version ? 'v' + esc(it.version) : 'sans version'}</b></span>`
      : shownVersion ? `<span class="ver">v${esc(shownVersion)}</span>` : '';
    const vwarn = it.versionWarning
      ? `<span class="chip vwarn ${it.versionWarning === 'bumped-unchanged' ? 'info' : ''}" title="Cohérence entre le contenu et le numéro de version">⚠ ${esc(it.versionWarningText)}</span>` : '';
    const title = it.oldTitle !== undefined && it.oldTitle !== null && it.status === 'modified'
      ? `<span class="old-title">${esc(it.oldTitle)}</span> → ${esc(it.title)}` : esc(it.title);
    const parts = it.parts.map(p => `<span class="chip part">${esc(p)}</span>`).join('');
    const moved = it.moved ? '<span class="chip moved" title="Position différente dans le document">déplacée</span>' : '';
    const links = [
      it.hasA ? `<a href="#" data-open="a" data-id="${esc(it.idA)}" title="Ouvrir dans l'ancienne version">ancienne</a>` : '',
      it.hasB ? `<a href="#" data-open="b" data-id="${esc(it.idB)}" title="Ouvrir dans la nouvelle version">nouvelle</a>` : ''
    ].filter(Boolean).join(' · ');
    const isCollapsed = collapsed.has(i) || (statusOf(it) === 'unchanged' && !collapsed.has(-1 - i));
    return `<section class="item ${statusOf(it)}${isCollapsed ? ' collapsed' : ''}" id="item-${i}" data-i="${i}">
      <div class="item-header">
        <span class="twisty">▾</span>
        <span class="badge ${statusOf(it)}" title="${LABEL[statusOf(it)]}${ignoredBySameVersion(it) ? ' (modification ignorée : version inchangée)' : ''}">${LETTER[statusOf(it)]}</span>
        <span class="rid">${idHtml}</span>
        ${versionHtml}
        <span class="rtitle">${title}</span>
        ${parts}${moved}${vwarn}
        <span class="spacer"></span>
        ${adds || dels ? `<span class="counts"><span class="plus">+${adds}</span> <span class="minus">−${dels}</span></span>` : ''}
        <span class="links">${links}</span>
      </div>
      <div class="item-body">
        <table class="diff ${layout}">${layout === 'split' ? splitRows(it) : unifiedRows(it)}</table>
      </div>
    </section>`;
  }

  function render() {
    if (!D) return;
    // Compteurs recalculés selon la case « seulement les exigences ayant changé de version »
    const s = { ...D.stats, added: 0, removed: 0, modified: 0, renamed: 0, unchanged: 0, moved: 0 };
    for (const it of D.items) { if (ignoredByAttr(it)) continue; s[statusOf(it)]++; if (it.moved && !ignoredBySameVersion(it)) s.moved++; }
    const ignored = D.items.filter(it => !ignoredByAttr(it) && ignoredBySameVersion(it)).length;
    const outOfFilter = D.items.filter(ignoredByAttr).length;
    const shown = D.items.map((it, i) => [it, i]).filter(([it]) => visible(it));
    const chip = st => `<button class="chip filter ${st}${filters.has(st) ? ' on' : ''}" data-filter="${st}"><span class="badge ${st}">${LETTER[st]}</span>${s[st]} ${PLURAL[st]}</button>`;
    const changed = D.items.filter(it => !ignoredByAttr(it) && statusOf(it) !== 'unchanged');
    const scroll = document.getElementById('list')?.scrollTop || 0;
    app.innerHTML = `
      <header class="top">
        <div class="files">
          <span class="file old" title="${esc(D.a.path)}">− ${esc(D.a.name)} <span class="muted">(${D.a.count})</span></span>
          <span class="arrow">→</span>
          <span class="file new" title="${esc(D.b.path)}">+ ${esc(D.b.name)} <span class="muted">(${D.b.count})</span></span>
          <button id="swap" title="Inverser ancienne / nouvelle version">⇄ Inverser</button>
        </div>
        <div class="row">
          ${ORDER.map(chip).join('')}
          <button class="chip filter moved${showMoved ? ' on' : ''}" data-filter="moved">↕ ${s.moved} déplacée(s)</button>
          ${s.versionWarnings ? `<button class="chip filter vwarn${onlyVersionWarnings ? ' on' : ''}" data-filter="vwarn" title="N'afficher que les exigences dont le numéro de version est incohérent avec les changements">⚠ ${s.versionWarnings} incohérence(s) de version</button>` : ''}
        </div>
        <div class="row">
          <span class="attr-filter">
            <input type="search" id="attrFilter" placeholder="Filtrer par attributs : Statut = Validé; Priorité != Basse" value="${esc(attrExpr)}"
              title="Conditions séparées par « ; ». Opérateurs : =  !=  ~ (contient)  !~  >  >=  <  <= ; « Clé » seule = présent, « !Clé » = absent ; « a | b » = l'une des valeurs ; « A; B || C » = (A et B) ou C. Champs : id, version, titre, texte, note, document. Une exigence est retenue si son ancienne OU sa nouvelle version satisfait le filtre. Appliqué aussi aux exports .diff et CSV.">
            ${attrError ? `<span class="error">${esc(attrError)}</span>` : attrIdx ? `<span class="muted">${D.items.length - outOfFilter} exigence(s) retenue(s)</span>` : ''}
          </span>
          <label class="check" title="Ne tenir compte que des changements des exigences dont le numéro de version a changé (les ajouts et suppressions restent affichés). Les exigences modifiées sans changement de version sont comptées comme inchangées, y compris dans les exports .diff et CSV.">
            <input type="checkbox" id="onlyVersionChanged" ${onlyVersionChanged ? 'checked' : ''}> Seulement les exigences ayant changé de version
            ${onlyVersionChanged && ignored ? `<span class="muted">(${ignored} modification(s) sans changement de version ignorée(s))</span>` : ''}
          </label>
        </div>
        <div class="row">
          <input type="search" id="q" placeholder="Filtrer (identifiant, texte)…" value="${esc(query)}">
          <span class="seg">
            <button data-layout="unified" class="${layout === 'unified' ? 'active' : ''}">Unifié</button><button data-layout="split" class="${layout === 'split' ? 'active' : ''}">Côte à côte</button>
          </span>
          <button id="expand">Tout déplier</button><button id="collapse">Tout replier</button>
          <span class="spacer"></span>
          <button id="nativeDiff" title="Ouvrir les deux versions normalisées dans l'éditeur de diff de VS Code">Diff VS Code</button>
          <button id="exportDiff" title="Ouvrir le diff unifié (format git) dans un éditeur">Ouvrir en .diff</button>
          <button id="exportCsv" title="Exporter la liste des changements (Excel)">Exporter CSV</button>
        </div>
        ${D.duplicates[0] || D.duplicates[1] ? `<div class="warn">⚠ Identifiants en double ignorés : ${D.duplicates[0]} dans l'ancienne version, ${D.duplicates[1]} dans la nouvelle (seule la première occurrence est comparée).</div>` : ''}
      </header>
      <div class="body">
        <nav class="toc">
          <div class="toc-title">${changed.length} changement(s)</div>
          ${shown.map(([it, i]) => `<a href="#item-${i}" class="toc-item ${statusOf(it)}"><span class="badge ${statusOf(it)}">${LETTER[statusOf(it)]}</span>${esc(it.id)}${it.moved ? ' <span class="muted">↕</span>' : ''}${isVersionAlert(it) ? ' <span class="warn">⚠</span>' : ''}</a>`).join('')}
        </nav>
        <div id="list">
          ${shown.length ? shown.map(([it, i]) => itemHtml(it, i)).join('') : `<div class="empty-state">${changed.length ? 'Aucune exigence ne correspond aux filtres.' : '✔ Aucune différence entre les deux versions.'}</div>`}
        </div>
      </div>`;
    document.getElementById('list').scrollTop = scroll;
    bind();
  }

  function bind() {
    app.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
      const f = b.getAttribute('data-filter');
      if (f === 'moved') showMoved = !showMoved;
      else if (f === 'vwarn') onlyVersionWarnings = !onlyVersionWarnings;
      else if (filters.has(f)) filters.delete(f); else filters.add(f);
      persist(); render();
    }));
    app.querySelectorAll('[data-layout]').forEach(b => b.addEventListener('click', () => { layout = b.getAttribute('data-layout'); persist(); render(); }));
    const q = document.getElementById('q');
    q.addEventListener('input', () => {
      query = q.value.trim().toLowerCase();
      const pos = q.selectionStart;
      render();
      const nq = document.getElementById('q'); nq.focus(); nq.setSelectionRange(pos, pos);
    });
    app.querySelectorAll('.item-header').forEach(h => h.addEventListener('click', ev => {
      if (ev.target.closest('a')) return;
      const sec = h.parentElement, i = +sec.getAttribute('data-i');
      const nowCollapsed = !sec.classList.contains('collapsed');
      sec.classList.toggle('collapsed', nowCollapsed);
      if (nowCollapsed) { collapsed.add(i); collapsed.delete(-1 - i); } else { collapsed.delete(i); collapsed.add(-1 - i); }
    }));
    app.querySelectorAll('[data-open]').forEach(a => a.addEventListener('click', ev => {
      ev.preventDefault();
      vscode.postMessage({ type: 'open', side: a.getAttribute('data-open'), id: a.getAttribute('data-id') });
    }));
    document.getElementById('expand').addEventListener('click', () => {
      collapsed.clear(); D.items.forEach((_, i) => collapsed.add(-1 - i)); render();
    });
    document.getElementById('collapse').addEventListener('click', () => {
      collapsed.clear(); D.items.forEach((_, i) => collapsed.add(i)); render();
    });
    document.getElementById('swap').addEventListener('click', () => vscode.postMessage({ type: 'swap' }));
    let attrTimer = 0;
    document.getElementById('attrFilter').addEventListener('input', ev => {
      attrExpr = ev.target.value;
      clearTimeout(attrTimer);
      attrTimer = setTimeout(() => vscode.postMessage({ type: 'attrFilter', expr: attrExpr }), 250);
    });
    document.getElementById('onlyVersionChanged').addEventListener('change', ev => {
      onlyVersionChanged = ev.target.checked; persist(); render();
    });
    document.getElementById('exportDiff').addEventListener('click', () => vscode.postMessage({ type: 'exportDiff', onlyVersionChanged }));
    document.getElementById('nativeDiff').addEventListener('click', () => vscode.postMessage({ type: 'nativeDiff' }));
    document.getElementById('exportCsv').addEventListener('click', () => vscode.postMessage({ type: 'exportCsv', onlyVersionChanged }));
    app.querySelectorAll('.toc-item').forEach(a => a.addEventListener('click', ev => {
      ev.preventDefault();
      const el = document.querySelector(a.getAttribute('href'));
      if (el) { el.classList.remove('collapsed'); el.scrollIntoView({ block: 'start' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 900); }
    }));
  }

  vscode.postMessage({ type: 'ready' });
})();
