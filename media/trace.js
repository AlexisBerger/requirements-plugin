// Tableau de couverture — webview
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const saved = vscode.getState() || {};
  let D = null;
  let statusFilter = new Set(saved.statusFilter || []);   // vide = tous
  // Zone des documents (chaîne des niveaux) : hauteur choisie par l'utilisateur (null = automatique), repliée ou non
  let ovHeight = typeof saved.ovHeight === 'number' ? saved.ovHeight : null;
  let ovCollapsed = !!saved.ovCollapsed;
  // Filtre par type d'incohérence : '' (toutes les exigences), '*' (avec incohérence), '-' (sans), ou un type
  let issueFilter = typeof saved.issueFilter === 'string' ? saved.issueFilter : '';
  let query = '';
  let filterUids = null, filterError = '', expr = '';

  const ORDER_COV = ['C', 'PC', 'TR', 'LINK', 'UNLINKED', 'NC', 'NA', 'NONE'];
  const ORDER_TEST = ['PASS', 'STALE', 'FAIL', 'BLOCKED', 'NOT_RUN', 'UNTESTED', 'NA_TEST'];
  const SHORT = { C: 'C', PC: 'PC', NC: 'NC', NA: 'N/A', TR: 'TR', LINK: 'Liée', UNLINKED: 'Sans lien', NONE: 'Non couverte', PASS: 'Réussi', STALE: 'Réussi (version obsolète)', FAIL: 'Échec', BLOCKED: 'Bloqué', NOT_RUN: 'Non exécuté', UNTESTED: 'Non testée', NA_TEST: 'N/A' };
  const VERDICT_ICON = { PASS: '✔', STALE: '⚠', FAIL: '✘', BLOCKED: '⏸', NOT_RUN: '○', NA: '⊘' };

  /** Condition de filtre pour une cellule : égalité pour une valeur courte, « contient » pour un texte long. */
  const condFor = (col, value) => {
    const v = String(value).split(' | ')[0].replace(/[;|]/g, ' ').replace(/\s+/g, ' ').trim();
    if (v.length <= 30) return `${col} = ${v}`;
    const cut = v.slice(0, 30);
    return `${col} ~ ${cut.slice(0, cut.lastIndexOf(' ') > 10 ? cut.lastIndexOf(' ') : 30)}`;
  };
  /** Nom court d'un document (sans extension ni version). */
  const shortDoc = n => n.replace(/\.[^.]+$/, '').replace(/[_ -]?v?\d+(?:[._]\d+)*$/i, '');
  /** Statut affiché d'une ligne (non applicable → N/A). */
  const keyOf = r => r.applicable ? r.status : (r.isLeaf ? 'NA_TEST' : 'NA');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const persist = () => vscode.setState({ statusFilter: [...statusFilter], ovHeight, ovCollapsed, issueFilter });

  window.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'empty') { app.innerHTML = `<div class="empty">${esc(m.message)}</div>`; return; }
    if (m.type === 'filterResult') {
      filterUids = m.uids ? new Set(m.uids) : null; filterError = m.error || '';
      const f = document.activeElement && document.activeElement.id === 'expr';
      const pos = f ? document.activeElement.selectionStart : 0;
      render();
      if (f) { const x = document.getElementById('expr'); x.focus(); x.setSelectionRange(pos, pos); }
      return;
    }
    if (m.type !== 'data') return;
    D = m;
    expr = m.filter.expr || '';
    filterUids = m.filter.uids ? new Set(m.filter.uids) : null;
    filterError = m.filter.error || '';
    render();
  });

  /** Barre empilée des statuts d'un document. */
  function bar(counts, order, total) {
    if (!total) return '<div class="bar empty"></div>';
    return `<div class="bar">${order.filter(k => counts[k]).map(k =>
      `<span class="seg s-${k}" style="width:${(100 * counts[k] / total).toFixed(2)}%" title="${esc(D.labels[k] || k)} : ${counts[k]}"></span>`).join('')}</div>`;
  }

  function overview() {
    const cols = D.levels.map((lv, i) => {
      const docs = lv.docs.map(d => {
        const st = D.stats.find(s => s.doc === d.key) || { counts: {}, applicable: 0, notApplicable: 0, total: 0 };
        const leaf = i === D.levels.length - 1;
        const order = leaf ? ORDER_TEST : ORDER_COV;
        const ok = ['C', 'PC', 'TR', 'LINK', 'PASS'].reduce((a, k) => a + (st.counts[k] || 0), 0);
        const den = st.applicable - (st.counts.NA || 0) - (st.counts.NA_TEST || 0);
        const pct = den > 0 ? Math.round(100 * ok / den) : 0;
        return `<button class="doc${d.key === D.selected ? ' sel' : ''}" data-doc="${esc(d.key)}" title="${esc(d.name)}">
          <span class="dname">${esc(d.name.split(/[\\/]/).pop())}</span>
          <span class="dpct">${pct} %</span>
          ${bar(st.counts, order, st.applicable)}
          <span class="dsub">${st.total} exig.${st.notApplicable ? ` · ${st.notApplicable} non applic.` : ''}${st.outOfScope ? ` · <span title="Exclues par le filtre ${esc(st.scopeFilter)}">${st.outOfScope} hors périmètre</span>` : ''}</span>
        </button>`;
      }).join('');
      return `<div class="lvl"><div class="lname">${i + 1}. ${esc(lv.name)}</div>${docs || '<div class="muted">aucun document</div>'}</div>`;
    });
    const vt = D.verdicts || {};
    cols.push(`<div class="lvl tests"><div class="lname">${D.levels.length + 1}. ${esc(D.testsName)}</div>
      <div class="doc static"><span class="dname">${D.testsCount} test(s)</span>${bar(vt, ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN', 'NA'], D.testsCount)}
      <span class="dsub">${['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN'].filter(k => vt[k]).map(k => `${SHORT[k]} ${vt[k]}`).join(' · ')}</span></div></div>`);
    return `<div class="chain">${cols.join('<div class="arrow">→</div>')}</div>`;
  }

  function legend(order) {
    return order.map(k => `<button class="chip f-${k}${statusFilter.has(k) ? ' on' : ''}" data-status="${k}" title="${esc(D.labels[k] || k)}"><span class="sw s-${k}"></span>${esc(SHORT[k])} <b>${D.rows.filter(r => keyOf(r) === k).length}</b></button>`).join('');
  }

  /** Liste déroulante des types d'incohérence présents dans le document (avec leur nombre d'exigences). */
  function issueSelect() {
    const n = {};
    for (const r of D.rows) for (const t of new Set(r.issues.map(i => i.type))) n[t] = (n[t] || 0) + 1;
    const order = Object.keys(D.issueTypes || {});
    const types = Object.keys(n).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (issueFilter && !['*', '-'].includes(issueFilter) && !n[issueFilter]) types.push(issueFilter);
    const withIssue = D.rows.filter(r => r.issues.length).length;
    const opt = (v, label) => `<option value="${esc(v)}"${v === issueFilter ? ' selected' : ''}>${esc(label)}</option>`;
    return `<select id="issueType" title="Filtrer les exigences par type d'incohérence"${issueFilter ? ' class="on"' : ''}>
      ${opt('', 'Incohérences : toutes les exigences')}
      ${opt('*', `Avec incohérence (${withIssue})`)}
      ${opt('-', `Sans incohérence (${D.rows.length - withIssue})`)}
      ${types.length ? '<option disabled>──────────</option>' : ''}
      ${types.map(t => opt(t, `${(D.issueTypes || {})[t] || t} (${n[t] || 0})`)).join('')}
    </select>`;
  }

  const visible = r => {
    if (issueFilter === '*' && !r.issues.length) return false;
    if (issueFilter === '-' && r.issues.length) return false;
    if (issueFilter && !['*', '-'].includes(issueFilter) && !r.issues.some(i => i.type === issueFilter)) return false;
    const st = keyOf(r);
    if (statusFilter.size && !statusFilter.has(st)) return false;
    if (filterUids && !filterUids.has(r.uid)) return false;
    if (query) {
      const hay = [r.id, r.title, ...r.parents.map(c => c.id), ...Object.values(r.extra), ...r.children.map(c => c.id), ...r.tests.map(t => t.id + ' ' + t.name), ...r.issues.map(i => i.message)].join(' ').toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  };

  function table() {
    const leaf = D.rows.length && D.rows[0].isLeaf;
    const perDoc = !leaf && D.rows.some(r => r.targets.length > 1);
    const withParents = D.rows.some(r => r.parents.length);
    const rows = D.rows.filter(visible);
    const head = `<tr><th>Exigence</th><th>Titre</th>${withParents ? '<th>Exigences parents</th>' : ''}<th>${leaf ? 'Tests' : 'Couverture'}</th>${perDoc ? '<th>Par document</th>' : ''}${leaf ? '' : '<th>Statut(s) matrice</th>'}
      ${D.columns.map(c => `<th class="xcol">${esc(c)}</th>`).join('')}${leaf ? '' : '<th>Exigences enfants</th>'}<th>Tests</th><th>⚠</th></tr>`;
    const body = rows.map(r => {
      const st = keyOf(r);
      // Info-bulle : libellé complet du statut et règle d'applicabilité (filtre, attribut) ; clic = ajouter au filtre
      const tip = [D.labels[st] || SHORT[st], r.applicability ? `Applicabilité : ${r.applicability}` : '', 'Clic : filtrer sur ce statut'].filter(Boolean).join('\n');
      const chip = `<span class="pill s-${st}${r.applicability ? ' has-appl' : ''}" title="${esc(tip)}" data-cond="${leaf ? 'Test' : 'Couverture'} ~ ${esc(st)}">${esc(r.applicable ? SHORT[st] : 'Non applicable')}</span>`;
      const td = perDoc ? `<td>${r.targets.map(t => `<span class="tgt" title="${esc(t.name)} — ${t.applicable === false ? 'non applicable' : t.applicable ? 'applicable' : 'applicabilité non précisée'}${t.by ? ' (' + esc(t.by) + ')' : ''}"><span class="tname">${esc(shortDoc(t.name))}</span> <span class="pill s-${t.status}${t.applicable === true ? ' req' : ''}" data-cond="${t.applicable === false ? 'Non applicable à' : 'Applicable à'} ~ ${esc(t.name)}">${esc(t.applicable === false ? 'N/A' : SHORT[t.status])}</span></span>`).join('')}</td>` : '';
      const par = withParents ? `<td>${r.parents.map(c => `<a href="#" class="req par${c.stale ? ' stale' : ''}${c.skip ? ' skip' : ''}" data-uid="${esc(c.uid)}" title="${esc(c.doc)}${c.skip ? ` — niveau ${esc(c.level)}, trace directe (niveau intermédiaire sauté)` : ''} — ${c.via.includes('matrix') ? 'matrice' : ''}${c.via.length > 1 ? ' + ' : ''}${c.via.includes('reference') ? 'référence' : ''}${c.status ? ' — couverture ' + esc(SHORT[c.status] || c.status) : ''}${c.stale ? ` — cite la version ${esc(c.citedVersion)}, version courante ${esc(c.version)}` : ''}">${esc(c.id)}${c.version ? `<span class="ver">/${esc(c.version)}</span>` : ''}${c.stale ? ' ⚠' : ''}</a>`).join(' ') || '<span class="muted" title="Aucune exigence du niveau supérieur ne cite cette exigence">—</span>'}</td>` : '';
      const viaTrace = r.targets.filter(t => t.source === 'trace');
      const traceNote = viaTrace.length ? `<span class="muted via" title="Pas de matrice déclarée vers ${esc(viaTrace.map(t => t.name).join(', '))} : compliance déduite de la traçabilité des exigences enfants">traçabilité${perDoc ? ' (' + esc(viaTrace.map(t => shortDoc(t.name)).join(', ')) + ')' : ''}</span>` : '';
      const mx = traceNote + r.matrix.map(m => `<a href="#" class="mx${m.stale ? ' stale' : ''}" data-file="${esc(m.file)}" data-row="${m.row}" title="${esc(m.name)}, ligne ${m.row}${m.parentVersion ? ` — version couverte ${m.parentVersion}` : ''}">${esc(m.raw || '(vide)')}${m.stale ? ` ⚠ v${esc(m.parentVersion)}` : ''}</a>`).join(' ');
      const kids = r.children.map(c => `<a href="#" class="req${c.stale ? ' stale' : ''}${c.skip ? ' skip' : ''}" data-uid="${esc(c.uid)}" title="${c.skip ? `niveau ${esc(c.level)}, trace directe — ` : ''}${c.via.includes('matrix') ? 'matrice' : ''}${c.via.length > 1 ? ' + ' : ''}${c.via.includes('reference') ? 'référence' : ''}${c.stale ? ` — cite la version ${c.citedVersion}` : ''}">${esc(c.id)}${c.stale ? ' ⚠' : ''}</a>`).join(' ');
      const tests = r.tests.map(t => { const v = t.status === 'STALE' ? 'STALE' : t.verdict; return `<a href="#" class="test v-${v || 'NONE'}${t.stale ? ' stale' : ''}" data-test="${esc(t.key)}" title="${esc(t.name)} — ${esc(t.source)}${t.verdict ? ' — ' + t.verdict : ' — pas de résultat'}${t.stale ? ` — porte sur la version ${t.citedVersion} (version courante ${r.version}) : à revoir` : ''}">${VERDICT_ICON[v] || '○'} ${esc(t.id)}${t.stale && v !== 'STALE' ? ' ⚠' : ''}</a>`; }).join(' ');
      const extra = D.columns.map(c => `<td class="xcol">${r.extra[c] ? `<span class="cell" data-cond="${esc(condFor(c, r.extra[c]))}">${esc(r.extra[c])}</span>` : ''}</td>`).join('');
      const iss = r.issues.length ? `<span class="iss" title="${esc(r.issues.map(i => '• ' + i.message).join('\n'))}">${r.issues.length}</span>` : '';
      return `<tr class="${r.applicable ? '' : 'na'}">
        <td class="id"><a href="#" class="req" data-uid="${esc(r.uid)}">${esc(r.id)}${r.version ? `<span class="ver">/${esc(r.version)}</span>` : ''}</a></td>
        <td class="title">${esc(r.title)}</td>${par}<td>${chip}</td>${td}${leaf ? '' : `<td>${mx}</td>`}${extra}${leaf ? '' : `<td>${kids}</td>`}<td>${tests}</td><td>${iss}</td></tr>`;
    }).join('');
    return `<table class="grid"><thead>${head}</thead><tbody>${body || `<tr><td colspan="99" class="empty">Aucune exigence ne correspond aux filtres.</td></tr>`}</tbody></table>
      <div class="muted count">${rows.length} / ${D.rows.length} exigence(s) affichée(s)</div>`;
  }

  function render() {
    if (!D) return;
    const leaf = D.rows.length && D.rows[0].isLeaf;
    const sel = D.levels.flatMap(l => l.docs).find(d => d.key === D.selected);
    const scroll = document.getElementById('tablewrap')?.scrollTop || 0;
    const ovScroll = document.getElementById('ov')?.scrollTop || 0;
    const docCount = D.levels.reduce((a, l) => a + l.docs.length, 0);
    app.innerHTML = `
      <div id="ov" class="ov${ovCollapsed ? ' collapsed' : ''}" style="${ovCollapsed ? '' : ovHeight !== null ? `height:${ovHeight}px` : 'max-height:38vh'}">
        ${overview()}
      </div>
      <div id="splitter" class="splitter${ovCollapsed ? ' collapsed' : ''}" title="Glisser pour redimensionner la zone des documents · double-clic : taille automatique">
        <button id="fold" class="fold" title="${ovCollapsed ? 'Afficher' : 'Replier'} la zone des documents">${ovCollapsed ? '▼' : '▲'} Documents (${docCount})</button>
        <span class="grip"></span>
      </div>
      <header>
        <div class="toolbar">
          <span class="seltitle">${esc(sel ? sel.name : '')}</span>
          ${legend(leaf ? ORDER_TEST : ORDER_COV)}
        </div>
        <div class="toolbar">
          <input type="search" id="q" placeholder="Rechercher (id, titre, colonnes, tests…)" value="${esc(query)}">
          <input type="search" id="expr" placeholder="Filtre : Lot = Lot 1; Responsable ~ Martin; Couverture ~ NC; Priorité = Haute" value="${esc(expr)}"
            title="Même syntaxe que le filtre par attributs (« ; » = et, « a | b » = l'une des valeurs, « || » = ou entre groupes). Champs : attributs de l'exigence, colonnes des matrices, Couverture, Statut matrice, Parent, Test, Applicable, Applicable à, Non applicable à, Niveau, Incohérences. Cliquez une cellule pour ajouter une condition.">
          ${filterError ? `<span class="error">${esc(filterError)}</span>` : ''}
          ${issueSelect()}
          <button id="toTree" title="Appliquer ce filtre à l'arbre de couverture">Filtrer l'arbre</button>
          <button id="csv">Exporter CSV</button>
          ${D.loading ? '<span class="muted">mise à jour…</span>' : ''}
        </div>
      </header>
      <div id="tablewrap">${table()}</div>`;
    document.getElementById('tablewrap').scrollTop = scroll;
    document.getElementById('ov').scrollTop = ovScroll;
    bind();
    bindSplitter();
  }

  function sendExpr() { vscode.postMessage({ type: 'filter', expr }); }

  /** Séparateur entre la zone des documents et le tableau : glisser, double-clic, bouton replier. */
  function bindSplitter() {
    const ov = document.getElementById('ov'), sp = document.getElementById('splitter');
    document.getElementById('fold').addEventListener('click', e => { e.stopPropagation(); ovCollapsed = !ovCollapsed; persist(); render(); });
    sp.addEventListener('dblclick', e => { if (e.target.id === 'fold') return; ovHeight = null; ovCollapsed = false; persist(); render(); });
    sp.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.id === 'fold') return;
      e.preventDefault();
      if (ovCollapsed) { ovCollapsed = false; ov.classList.remove('collapsed'); ov.style.height = '0px'; }
      const y0 = e.clientY, h0 = ov.getBoundingClientRect().height;
      const max = Math.max(80, window.innerHeight - 160);
      ov.style.maxHeight = 'none';
      document.body.classList.add('resizing');
      const move = ev => { ovHeight = Math.round(Math.min(max, Math.max(0, h0 + ev.clientY - y0))); ov.style.height = ovHeight + 'px'; };
      const up = () => {
        document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
        document.body.classList.remove('resizing');
        if (ovHeight !== null && ovHeight < 24) { ovCollapsed = true; ovHeight = null; }
        persist(); render();
      };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    });
  }

  function bind() {
    app.querySelectorAll('[data-doc]').forEach(b => b.addEventListener('click', () => { statusFilter.clear(); persist(); vscode.postMessage({ type: 'select', doc: b.getAttribute('data-doc') }); }));
    app.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => {
      const s = b.getAttribute('data-status');
      if (statusFilter.has(s)) statusFilter.delete(s); else statusFilter.add(s);
      persist(); render();
    }));
    const q = document.getElementById('q');
    q.addEventListener('input', () => { query = q.value.trim().toLowerCase(); const p = q.selectionStart; render(); const n = document.getElementById('q'); n.focus(); n.setSelectionRange(p, p); });
    let t = 0;
    document.getElementById('expr').addEventListener('input', ev => { expr = ev.target.value; clearTimeout(t); t = setTimeout(sendExpr, 250); });
    app.querySelectorAll('[data-cond]').forEach(c => c.addEventListener('click', () => {
      const cond = c.getAttribute('data-cond');
      // « et » : la condition s'ajoute à chaque groupe « || »
      expr = expr.trim() ? expr.split('||').map(g => g.trim() ? `${g.trim()}; ${cond}` : cond).join(' || ') : cond;
      sendExpr();
    }));
    app.querySelectorAll('a[data-uid]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); vscode.postMessage({ type: 'reveal', uid: a.getAttribute('data-uid') }); }));
    app.querySelectorAll('a[data-file]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); vscode.postMessage({ type: 'openSource', file: a.getAttribute('data-file'), row: Number(a.getAttribute('data-row')) }); }));
    app.querySelectorAll('a[data-test]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); vscode.postMessage({ type: 'openTest', key: a.getAttribute('data-test') }); }));
    document.getElementById('csv').addEventListener('click', () => vscode.postMessage({ type: 'exportCsv', uids: D.rows.filter(visible).map(r => r.uid) }));
    document.getElementById('toTree').addEventListener('click', () => vscode.postMessage({ type: 'applyToTree' }));
    document.getElementById('issueType').addEventListener('change', ev => { issueFilter = ev.target.value; persist(); render(); });
  }

  vscode.postMessage({ type: 'ready' });
})();
