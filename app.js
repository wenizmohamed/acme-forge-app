/**
 * Decisions Layer & Command Center - CSP-Pure Vanilla UI Controller.
 * Zero eval(), zero inline scripts/styles, zero innerHTML XSS.
 */
(function (global) {
  'use strict';

  var bridge = global.DecisionsBridge;
  var state = {
    activeTab: 'queue',
    filter: 'all',
    search: '',
    loading: false,
    busyCardId: null,
    seeding: false,
    mode: bridge ? bridge.mode : 'PREVIEW_SANDBOX',
    siteUrl: '',
    surface: '',
    emptyWorkspace: false,
    emptyMessage: '',
    jiraError: null,
    confluenceError: null,
    signals: {},
    brief: null,
    cards: [],
    projects: [],
    spaces: [],
    pages: [],
    auditLog: [],
    workspaceConfig: {},
    forgeScopes: (bridge && bridge.forgeScopes) || [],
    rationales: {}
  };

  var toastTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function showToast(msg) {
    var t = $('toast');
    if (!t) return;
    t.textContent = String(msg || '');
    t.classList.remove('dl-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      t.classList.add('dl-hidden');
    }, 3600);
  }

  function makeLink(label, url, className) {
    var a = el('a', className || 'dl-source-link', label);
    a.href = url || '#';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.addEventListener('click', function (ev) {
      ev.preventDefault();
      if (!url || String(url).indexOf('#preview-') === 0) {
        showToast('Preview link - install in Jira/Confluence to open live Atlassian pages.');
        return;
      }
      bridge.openExternal(url);
    });
    return a;
  }

  function chipToneClass(tone) {
    if (tone === 'danger') return 'dl-chip dl-chip-danger';
    if (tone === 'warn') return 'dl-chip dl-chip-warn';
    if (tone === 'ok') return 'dl-chip dl-chip-ok';
    if (tone === 'info') return 'dl-chip dl-chip-info';
    if (tone === 'purple') return 'dl-chip dl-chip-purple';
    return 'dl-chip';
  }

  function cardToneClass(card) {
    if (card.status === 'APPROVED') return 'tone-ok';
    if (card.category === 'blocked') return 'tone-danger';
    if (card.category === 'overdue') return 'tone-warn';
    if (card.source === 'confluence') return 'tone-purple';
    return '';
  }

  function renderHeader() {
    var badge = $('runtime-badge');
    var badgeText = $('runtime-badge-text');
    badge.className = 'dl-badge ' + (state.mode === 'FORGE_LIVE' ? 'dl-badge-live' : 'dl-badge-preview');
    if (state.mode === 'FORGE_LIVE') {
      var host = state.siteUrl ? state.siteUrl.replace(/^https?:\/\//, '') : 'Atlassian Cloud';
      badgeText.textContent = 'FORGE LIVE · ' + host + (state.surface ? ' (' + state.surface + ')' : '');
    } else {
      badgeText.textContent = 'INTERACTIVE PREVIEW · INSTALL IN FORGE FOR LIVE WRITES';
    }

    var seedBtn = $('btn-seed');
    seedBtn.disabled = state.seeding || state.loading;
    seedBtn.textContent = state.seeding ? 'Seeding…' : 'Seed Sample Data';

    var banner = $('notice-banner');
    var nTitle = $('notice-title');
    var nText = $('notice-text');
    var nActions = $('notice-actions');
    clearNode(nActions);

    if (state.emptyWorkspace && state.mode === 'FORGE_LIVE') {
      banner.classList.remove('dl-hidden');
      nTitle.textContent = 'Empty Jira site detected';
      nText.textContent = state.emptyMessage || 'Click "Seed Sample Data" to create 4 real multi-market launch Jira issues and 2 Confluence decision briefs on this site.';
      var btn = el('button', 'dl-btn dl-btn-primary', state.seeding ? 'Seeding…' : 'Seed Live Sample Project');
      btn.type = 'button';
      btn.disabled = state.seeding;
      btn.addEventListener('click', runSeed);
      nActions.appendChild(btn);
    } else if (state.jiraError || state.confluenceError) {
      banner.classList.remove('dl-hidden');
      nTitle.textContent = 'Workspace API notice';
      nText.textContent = [state.jiraError ? 'Jira: ' + state.jiraError : '', state.confluenceError ? 'Confluence: ' + state.confluenceError : ''].filter(Boolean).join(' | ');
    } else if (state.mode !== 'FORGE_LIVE') {
      banner.classList.remove('dl-hidden');
      nTitle.textContent = 'Interactive GitHub Pages Preview';
      nText.textContent = 'Try Approve, Hold, Context Graph, Audit Ledger, and MCP Schema Guard with localStorage persistence. Install the Forge app in Jira & Confluence for live REST v3 / v2 writes and Rovo Agent actions.';
    } else {
      banner.classList.add('dl-hidden');
    }

    var realCards = state.cards.filter(function (c) { return !c.preview; });
    $('tab-count-queue').textContent = String(realCards.length);
    $('tab-count-graph').textContent = String(realCards.filter(function (c) { return c.source === 'jira'; }).length);
    $('tab-count-audit').textContent = String(state.auditLog.length);
  }

  function renderKpis() {
    var grid = $('kpi-grid');
    clearNode(grid);
    var sig = state.signals || {};
    var realCards = state.cards.filter(function (c) { return !c.preview; });
    var blockedOrOverdue = (sig.blockedCount || 0) + (sig.overdueCount || 0);
    var kpis = [
      {
        label: 'Active Jira Issues',
        value: String(sig.openIssueCount != null ? sig.openIssueCount : realCards.filter(function (c) { return c.source === 'jira'; }).length),
        sub: (sig.highPriorityCount || 0) + ' high priority · ' + (sig.issueCount || 0) + ' total'
      },
      {
        label: 'Blocked / Overdue',
        value: String(blockedOrOverdue),
        sub: (sig.blockedCount || 0) + ' blocked · ' + (sig.overdueCount || 0) + ' past due'
      },
      {
        label: 'Confluence Context',
        value: String(sig.pageCount || state.pages.length || 0),
        sub: (sig.decisionRecordCount || 0) + ' decision records · ' + (sig.correlatedCount || 0) + ' correlated'
      },
      {
        label: 'Forge KVS Audit Log',
        value: String(state.auditLog.length),
        sub: state.auditLog.filter(function (e) { return e.status === 'APPROVED'; }).length + ' approved · ' + state.auditLog.filter(function (e) { return e.status === 'HELD'; }).length + ' held'
      }
    ];

    kpis.forEach(function (k) {
      var card = el('div', 'dl-kpi-card');
      card.appendChild(el('div', 'dl-kpi-label', k.label));
      card.appendChild(el('div', 'dl-kpi-value', k.value));
      card.appendChild(el('div', 'dl-kpi-sub', k.sub));
      grid.appendChild(card);
    });

    var briefText = (state.brief && state.brief.text) || sig.summary || 'Workspace signals loaded.';
    $('risk-brief-text').textContent = briefText;
    var srcLabel = state.brief && state.brief.source === 'llm'
      ? ('LLM · ' + (state.brief.model || state.brief.provider))
      : 'Deterministic Jira + Confluence Graph';
    $('brief-source-pill').textContent = srcLabel;
  }

  function filteredCards() {
    var q = state.search.trim().toLowerCase();
    return state.cards.filter(function (c) {
      if (state.filter === 'blocked' && c.category !== 'blocked') return false;
      if (state.filter === 'overdue' && c.category !== 'overdue') return false;
      if (state.filter === 'jira' && c.source !== 'jira') return false;
      if (state.filter === 'confluence' && c.source !== 'confluence') return false;
      if (state.filter === 'approved' && c.status !== 'APPROVED') return false;
      if (state.filter === 'held' && c.status !== 'HELD') return false;
      if (q) {
        var hay = [c.id, c.title, c.body, c.tag, c.ownerTeam, (c.labels || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function renderCards() {
    var grid = $('decision-cards-grid');
    clearNode(grid);
    var cards = filteredCards();

    if (!cards.length) {
      var box = el('div', 'dl-empty-box');
      box.textContent = 'No decision cards match the current filter.';
      grid.appendChild(box);
      return;
    }

    cards.forEach(function (card) {
      var wrap = el('article', 'dl-card ' + cardToneClass(card));
      wrap.dataset.cardId = card.id;

      // Top row: ID link + tag + status + urgency score
      var head = el('div', 'dl-card-head');
      var idGroup = el('div', 'dl-card-id-group');
      if (card.sourceUrl && !card.preview) {
        idGroup.appendChild(makeLink(card.id + ' ↗', card.sourceUrl, 'dl-source-link dl-mono'));
      } else {
        idGroup.appendChild(el('span', 'dl-mono', card.id));
      }
      var tagTone = card.category === 'blocked' ? 'danger' : card.category === 'overdue' ? 'warn' : card.source === 'confluence' ? 'purple' : 'info';
      idGroup.appendChild(el('span', chipToneClass(tagTone), card.tag || 'DECISION'));
      if (card.status === 'APPROVED') {
        idGroup.appendChild(el('span', 'dl-chip dl-chip-ok', 'APPROVED'));
      } else if (card.status === 'HELD') {
        idGroup.appendChild(el('span', 'dl-chip dl-chip-warn', 'HELD'));
      }
      head.appendChild(idGroup);
      head.appendChild(el('span', 'dl-chip dl-mono', 'Urgency ' + (card.conf || (card.confidence + '/100'))));
      wrap.appendChild(head);

      // Title + Body
      wrap.appendChild(el('h3', 'dl-card-title', card.title));
      wrap.appendChild(el('p', 'dl-card-body', card.body));

      // Evidence chips
      if (Array.isArray(card.evidence) && card.evidence.length) {
        var evRow = el('div', 'dl-evidence-row');
        card.evidence.forEach(function (ev) {
          evRow.appendChild(el('span', chipToneClass(ev.tone), ev.detail));
        });
        wrap.appendChild(evRow);
      }

      // Linked Confluence context box
      var rel = Array.isArray(card.relatedPages) ? card.relatedPages : [];
      var ctxBox = el('div', 'dl-context-box');
      ctxBox.appendChild(el('div', 'dl-context-label', card.source === 'confluence' ? 'Correlated Jira Work' : 'Correlated Confluence Context'));
      if (card.source === 'confluence' && Array.isArray(card.linkedIssues) && card.linkedIssues.length) {
        card.linkedIssues.forEach(function (li) {
          var row = el('div');
          row.appendChild(makeLink(li.key + ' - ' + li.summary + ' ↗', li.url));
          ctxBox.appendChild(row);
        });
      } else if (rel.length) {
        rel.forEach(function (pg) {
          var row = el('div');
          row.appendChild(makeLink(pg.title + ' ↗', pg.url));
          row.appendChild(el('span', 'dl-muted', ' (' + pg.matchReason + ')'));
          ctxBox.appendChild(row);
        });
      } else {
        ctxBox.appendChild(el('span', 'dl-muted', 'No linked Confluence brief found yet - approving will create a Decision Record automatically.'));
      }
      wrap.appendChild(ctxBox);

      // Dispatched Artifacts Strip
      if (card.jiraIssueKey || card.confluencePageId) {
        var art = el('div', 'dl-artifact-strip');
        art.appendChild(el('strong', '', 'Written to Atlassian: '));
        if (card.jiraIssueKey) {
          art.appendChild(makeLink('Jira ' + card.jiraIssueKey + ' ↗', card.jiraIssueUrl, 'dl-source-link dl-mono'));
        }
        if (card.confluencePageId) {
          art.appendChild(makeLink('Confluence #' + card.confluencePageId + ' ↗', card.confluencePageUrl, 'dl-source-link dl-mono'));
        }
        wrap.appendChild(art);
      }

      // Rationale input + Approve / Hold actions
      if (!card.preview) {
        var footer = el('div', 'dl-card-footer');
        var input = el('input', 'dl-input');
        input.type = 'text';
        input.placeholder = 'Optional decision rationale (recorded in Jira comment, Confluence page & KVS)…';
        input.value = state.rationales[card.id] || '';
        input.addEventListener('input', function (e) {
          state.rationales[card.id] = e.target.value;
        });
        footer.appendChild(input);

        var actions = el('div', 'dl-action-row');
        var isBusy = state.busyCardId === card.id;
        var btnApprove = el(
          'button',
          'dl-btn dl-btn-approve',
          isBusy ? 'Writing to Jira & Confluence…' : (card.status === 'APPROVED' ? 'Re-Approve & Write Record' : 'Approve → Jira + Confluence')
        );
        btnApprove.type = 'button';
        btnApprove.disabled = !!state.busyCardId;
        btnApprove.addEventListener('click', function () {
          runDecisionAction(card, 'approve');
        });

        var btnHold = el('button', 'dl-btn dl-btn-subtle', isBusy ? 'Working…' : 'Hold → Comment + KVS');
        btnHold.type = 'button';
        btnHold.disabled = !!state.busyCardId;
        btnHold.addEventListener('click', function () {
          runDecisionAction(card, 'hold');
        });

        actions.appendChild(btnApprove);
        actions.appendChild(btnHold);
        footer.appendChild(actions);
        wrap.appendChild(footer);
      }

      grid.appendChild(wrap);
    });
  }

  function renderGraph() {
    var list = $('context-graph-list');
    var pills = $('graph-summary-pills');
    clearNode(list);
    clearNode(pills);

    var jiraCards = state.cards.filter(function (c) { return !c.preview && c.source === 'jira'; });
    var documented = jiraCards.filter(function (c) { return c.hasDecisionDoc || c.confluencePageId; }).length;
    var correlated = jiraCards.filter(function (c) { return c.relatedPages && c.relatedPages.length > 0; }).length;
    var gaps = jiraCards.length - documented;

    pills.appendChild(el('span', 'dl-chip dl-chip-info', jiraCards.length + ' Live Jira Issues'));
    pills.appendChild(el('span', 'dl-chip dl-chip-purple', correlated + ' Linked to Confluence Briefs'));
    pills.appendChild(el('span', 'dl-chip dl-chip-ok', documented + ' Formal Decision Records'));
    pills.appendChild(el('span', gaps > 0 ? 'dl-chip dl-chip-warn' : 'dl-chip dl-chip-ok', gaps + ' Undocumented Gaps'));

    if (!jiraCards.length) {
      var empty = el('div', 'dl-empty-box', 'No live Jira issues loaded yet. Click "Seed Sample Data" to populate real cross-product context.');
      list.appendChild(empty);
      return;
    }

    jiraCards.forEach(function (c) {
      var row = el('div', 'dl-graph-row');

      // Node 1: Jira Issue
      var n1 = el('div', 'dl-graph-node');
      n1.appendChild(el('div', 'dl-context-label', 'JIRA ISSUE · ' + (c.issueStatus || 'OPEN')));
      n1.appendChild(makeLink(c.id + ' - ' + c.title + ' ↗', c.sourceUrl));
      n1.appendChild(el('span', 'dl-muted', 'Priority: ' + (c.jiraPriority || 'None') + (c.dueDate ? ' · Due ' + c.dueDate : '')));
      row.appendChild(n1);

      row.appendChild(el('div', 'dl-graph-arrow', '→'));

      // Node 2: Correlated Confluence Context
      var n2 = el('div', 'dl-graph-node');
      n2.appendChild(el('div', 'dl-context-label', 'CONFLUENCE CONTEXT'));
      if (c.relatedPages && c.relatedPages.length) {
        c.relatedPages.forEach(function (pg) {
          n2.appendChild(makeLink(pg.title + ' ↗', pg.url));
          n2.appendChild(el('span', 'dl-muted', pg.matchReason));
        });
      } else {
        n2.appendChild(el('span', 'dl-muted', 'No strategy page correlated yet'));
      }
      row.appendChild(n2);

      row.appendChild(el('div', 'dl-graph-arrow', '→'));

      // Node 3: Governance Outcome
      var n3 = el('div', 'dl-graph-node');
      n3.appendChild(el('div', 'dl-context-label', 'GOVERNANCE OUTCOME'));
      if (c.status === 'APPROVED') {
        n3.appendChild(el('span', 'dl-chip dl-chip-ok', 'APPROVED'));
        if (c.jiraIssueKey) n3.appendChild(makeLink('Execution: ' + c.jiraIssueKey + ' ↗', c.jiraIssueUrl, 'dl-source-link dl-mono'));
        if (c.confluencePageId) n3.appendChild(makeLink('Decision Record #' + c.confluencePageId + ' ↗', c.confluencePageUrl, 'dl-source-link dl-mono'));
      } else if (c.status === 'HELD') {
        n3.appendChild(el('span', 'dl-chip dl-chip-warn', 'HELD · COMMENTED IN JIRA'));
        if (c.rationale) n3.appendChild(el('span', 'dl-muted', c.rationale));
      } else {
        n3.appendChild(el('span', 'dl-chip dl-chip-warn', 'DECISION NEEDED'));
        var jumpBtn = el('button', 'dl-btn dl-btn-subtle', 'Review in Queue');
        jumpBtn.type = 'button';
        jumpBtn.addEventListener('click', function () {
          setTab('queue');
        });
        n3.appendChild(jumpBtn);
      }
      row.appendChild(n3);

      list.appendChild(row);
    });
  }

  function renderAudit() {
    var tbody = $('audit-table-body');
    clearNode(tbody);

    if (!state.auditLog.length) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'dl-muted';
      td.textContent = 'No decisions logged in Forge KVS yet. Approve or Hold any decision card to create a permanent audit entry.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    state.auditLog.forEach(function (entry) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', 'dl-mono', entry.dateLabel || (entry.timestamp || '').slice(0, 10)));

      var tdDec = document.createElement('td');
      tdDec.appendChild(el('strong', 'dl-mono', entry.cardId || '-'));
      tdDec.appendChild(document.createTextNode(' · ' + (entry.title || 'Decision')));
      tr.appendChild(tdDec);

      var tdSt = document.createElement('td');
      var stTone = entry.status === 'APPROVED' ? 'ok' : entry.status === 'HELD' ? 'warn' : 'info';
      tdSt.appendChild(el('span', chipToneClass(stTone), entry.status || 'LOGGED'));
      tr.appendChild(tdSt);

      tr.appendChild(el('td', '', entry.rationale || entry.impact || '-'));

      var tdArt = document.createElement('td');
      var hasAny = false;
      if (entry.jiraIssueKey) {
        tdArt.appendChild(makeLink(entry.jiraIssueKey + ' ↗', entry.jiraUrl || entry.jiraIssueUrl, 'dl-source-link dl-mono'));
        hasAny = true;
      }
      if (entry.confluencePageId) {
        if (hasAny) tdArt.appendChild(document.createTextNode(' · '));
        tdArt.appendChild(makeLink('Conf #' + entry.confluencePageId + ' ↗', entry.confluenceUrl || entry.confluencePageUrl, 'dl-source-link dl-mono'));
        hasAny = true;
      }
      if (!hasAny) {
        tdArt.appendChild(el('span', 'dl-muted', 'Jira comment + Forge KVS'));
      }
      tr.appendChild(tdArt);
      tbody.appendChild(tr);
    });
  }

  function renderInspector() {
    // Rovo prompts
    var pList = $('rovo-prompts-list');
    clearNode(pList);
    var firstKey = (state.cards.find(function (c) { return !c.preview && c.source === 'jira'; }) || {}).id || 'DEC-1';
    var prompts = [
      'Which live Jira issues need a decision right now?',
      'Approve ' + firstKey + ' with rationale "Unblock Friday launch gate" and write the Jira issue and Confluence record.',
      'Hold ' + firstKey + ' until Thursday finance review and post the reason on the ticket.',
      'Show the decision audit log with clickable Jira and Confluence links.'
    ];
    prompts.forEach(function (text) {
      var item = el('div', 'dl-prompt-item');
      item.appendChild(el('span', '', text));
      var copyBtn = el('button', 'dl-btn dl-btn-subtle', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { showToast('Copied prompt for Ask Rovo'); });
        } else {
          showToast(text);
        }
      });
      item.appendChild(copyBtn);
      pList.appendChild(item);
    });

    // Workspace config dropdowns
    var projSel = $('cfg-project');
    clearNode(projSel);
    var autoOptP = document.createElement('option');
    autoOptP.value = '';
    autoOptP.textContent = 'Auto-detect first writable Jira project';
    projSel.appendChild(autoOptP);
    (state.projects || []).forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.key;
      o.textContent = p.key + ' - ' + p.name;
      projSel.appendChild(o);
    });
    projSel.value = (state.workspaceConfig && state.workspaceConfig.projectKey) || '';

    var spaceSel = $('cfg-space');
    clearNode(spaceSel);
    var autoOptS = document.createElement('option');
    autoOptS.value = '';
    autoOptS.textContent = 'Auto-detect first writable Confluence space';
    spaceSel.appendChild(autoOptS);
    (state.spaces || []).forEach(function (sp) {
      var o = document.createElement('option');
      o.value = sp.id;
      o.textContent = sp.name + ' (' + sp.key + ' · #' + sp.id + ')';
      spaceSel.appendChild(o);
    });
    spaceSel.value = (state.workspaceConfig && state.workspaceConfig.spaceId) || '';
    $('cfg-log-page').value = (state.workspaceConfig && state.workspaceConfig.decisionLogPageId) || '';

    // Scopes list
    var sList = $('scopes-list');
    clearNode(sList);
    (state.forgeScopes || []).forEach(function (sc) {
      var item = el('div', 'dl-scope-item');
      var top = el('div', 'dl-scope-top');
      top.appendChild(el('code', '', sc.scope));
      top.appendChild(el('span', sc.access.indexOf('WRITE') !== -1 ? 'dl-chip dl-chip-warn' : 'dl-chip dl-chip-ok', sc.product + ' · ' + sc.access));
      item.appendChild(top);
      item.appendChild(el('span', 'dl-muted', sc.api + ' - ' + sc.rationale));
      sList.appendChild(item);
    });
  }

  function renderAll() {
    renderHeader();
    renderKpis();
    renderCards();
    renderGraph();
    renderAudit();
    renderInspector();
  }

  function setTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.dl-tab').forEach(function (btn) {
      var active = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.dl-view').forEach(function (sec) {
      sec.classList.toggle('is-active', sec.id === 'view-' + tabName);
    });
  }

  async function loadBootstrap() {
    state.loading = true;
    renderHeader();
    try {
      var ctx = await bridge.getContext();
      if (ctx && ctx.extension && ctx.extension.type) {
        state.surface = ctx.extension.type;
      }
      var boot = await bridge.invoke('getBootstrap', {});
      if (boot && boot.ok) {
        state.mode = boot.mode || bridge.mode;
        state.siteUrl = boot.siteUrl || (ctx && ctx.siteUrl) || '';
        state.emptyWorkspace = !!boot.emptyWorkspace;
        state.emptyMessage = boot.emptyMessage || '';
        state.jiraError = boot.jiraError || null;
        state.confluenceError = boot.confluenceError || null;
        state.signals = boot.signals || {};
        state.brief = boot.brief || null;
        state.cards = Array.isArray(boot.decisionCards) ? boot.decisionCards : [];
        state.projects = Array.isArray(boot.projects) ? boot.projects : [];
        state.spaces = Array.isArray(boot.spaces) ? boot.spaces : [];
        state.pages = Array.isArray(boot.pages) ? boot.pages : [];
        state.auditLog = Array.isArray(boot.auditLog) ? boot.auditLog : [];
        state.workspaceConfig = boot.workspaceConfig || {};
        if (Array.isArray(boot.forgeScopes) && boot.forgeScopes.length) {
          state.forgeScopes = boot.forgeScopes;
        }
      } else {
        state.jiraError = (boot && boot.error) || 'Failed to load workspace bootstrap.';
      }
    } catch (err) {
      state.jiraError = String((err && err.message) || err);
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  async function runDecisionAction(card, action) {
    state.busyCardId = card.id;
    renderCards();
    try {
      var key = action === 'approve' ? 'approveDecision' : 'holdDecision';
      var rationale = state.rationales[card.id] || '';
      var res = await bridge.invoke(key, {
        cardId: card.id,
        title: card.title,
        body: card.body,
        tag: card.tag,
        impact: card.impact,
        rationale: rationale
      });
      if (!res || res.ok === false) {
        showToast('Action error: ' + ((res && res.error) || 'Unknown error'));
      } else {
        showToast(res.summary || (action === 'approve' ? 'Approved and written to Jira + Confluence.' : 'Held and logged to Jira + KVS.'));
        state.rationales[card.id] = '';
        await loadBootstrap();
      }
    } catch (err) {
      showToast('Resolver error: ' + String((err && err.message) || err));
    } finally {
      state.busyCardId = null;
      renderCards();
    }
  }

  async function runSeed() {
    state.seeding = true;
    renderHeader();
    try {
      var res = await bridge.invoke('seedLiveSample', {});
      if (res && res.ok) {
        var count = (res.issues || []).filter(function (i) { return i.key; }).length;
        showToast('Seeded ' + count + ' Jira issues and ' + (res.pages || []).length + ' Confluence briefs.');
        await loadBootstrap();
      } else {
        showToast('Seed failed: ' + ((res && res.error) || 'Check Jira project permissions.'));
      }
    } catch (err) {
      showToast('Seed error: ' + String((err && err.message) || err));
    } finally {
      state.seeding = false;
      renderHeader();
    }
  }

  async function runExport(format) {
    try {
      var pack = await bridge.invoke('exportBoardBrief', {});
      if (!pack || !pack.ok) {
        showToast('Export failed.');
        return;
      }
      var isJson = format === 'json';
      var content = isJson ? JSON.stringify(pack.json, null, 2) : pack.markdown;
      var filename = isJson ? 'decisions-governance-brief.json' : 'decisions-governance-brief.md';
      var blob = new Blob([content], { type: isJson ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);

      var rec = $('export-receipt');
      rec.textContent = 'Exported ' + filename + ' (' + content.length + ' bytes) · ' + (pack.summary ? pack.summary.totalCards : 0) + ' decisions · ' + (pack.summary ? pack.summary.auditReceiptCount : 0) + ' Forge KVS receipts.';
      rec.classList.remove('dl-hidden');
      showToast('Downloaded ' + filename);
    } catch (err) {
      showToast('Export error: ' + String((err && err.message) || err));
    }
  }

  async function runMcpTest(kind) {
    var out = $('mcp-output');
    var chip = $('mcp-status-chip');
    out.textContent = 'Executing live JSON-RPC 2.0 call…';
    var payload;
    if (kind === 'tools-list') {
      payload = { method: 'tools/list', params: {} };
    } else if (kind === 'query-signals') {
      payload = { method: 'tools/call', params: { name: 'query_decision_signals', arguments: { category: 'all' } } };
    } else if (kind === 'audit-log') {
      payload = { method: 'tools/call', params: { name: 'list_decision_audit_log', arguments: { limit: 10 } } };
    } else {
      payload = { method: 'tools/call', params: { name: 'approve_decision', arguments: {} } };
    }
    try {
      var res = await bridge.invoke('runMcpRpc', payload);
      out.textContent = JSON.stringify(res, null, 2);
      var hasRpcErr = res && res.response && res.response.error;
      if (kind === 'schema-guard' && hasRpcErr && res.response.error.code === -32602) {
        chip.className = 'dl-chip dl-chip-ok';
        chip.textContent = 'Guard Passed (-32602)';
        showToast('Schema Guard rejected missing cardId with JSON-RPC -32602');
      } else if (hasRpcErr) {
        chip.className = 'dl-chip dl-chip-danger';
        chip.textContent = 'RPC Error ' + res.response.error.code;
      } else {
        chip.className = 'dl-chip dl-chip-ok';
        chip.textContent = '200 OK · Schema Valid';
      }
    } catch (err) {
      out.textContent = JSON.stringify({ error: String((err && err.message) || err) }, null, 2);
      chip.className = 'dl-chip dl-chip-danger';
      chip.textContent = 'Error';
    }
  }

  function initEvents() {
    document.querySelectorAll('.dl-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setTab(btn.dataset.tab);
      });
    });

    document.querySelectorAll('.dl-filter').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.filter = btn.dataset.filter;
        document.querySelectorAll('.dl-filter').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        renderCards();
      });
    });

    $('search-input').addEventListener('input', function (e) {
      state.search = e.target.value || '';
      renderCards();
    });

    $('btn-refresh').addEventListener('click', function () {
      loadBootstrap().then(function () { showToast('Refreshed live Jira & Confluence data'); });
    });

    $('btn-seed').addEventListener('click', runSeed);

    $('btn-theme').addEventListener('click', function () {
      var cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      $('btn-theme').textContent = next === 'dark' ? 'Light' : 'Dark';
      try { global.localStorage.setItem('decisions_layer_theme', next); } catch (_) {}
    });

    $('btn-export-md').addEventListener('click', function () { runExport('md'); });
    $('btn-export-json').addEventListener('click', function () { runExport('json'); });

    document.querySelectorAll('[data-mcp]').forEach(function (btn) {
      btn.addEventListener('click', function () { runMcpTest(btn.dataset.mcp); });
    });

    $('workspace-config-form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var status = $('cfg-save-status');
      status.textContent = 'Saving…';
      try {
        var res = await bridge.invoke('saveWorkspaceConfig', {
          projectKey: $('cfg-project').value,
          spaceId: $('cfg-space').value,
          decisionLogPageId: $('cfg-log-page').value
        });
        if (res && res.ok) {
          state.workspaceConfig = res.workspaceConfig;
          status.textContent = 'Saved to Forge KVS.';
          showToast('Saved Jira & Confluence targets to Forge KVS');
        } else {
          status.textContent = 'Save failed.';
        }
      } catch (err) {
        status.textContent = String((err && err.message) || err);
      }
    });
  }

  function boot() {
    try {
      var savedTheme = global.localStorage.getItem('decisions_layer_theme');
      if (savedTheme === 'dark' || savedTheme === 'light') {
        document.documentElement.dataset.theme = savedTheme;
        $('btn-theme').textContent = savedTheme === 'dark' ? 'Light' : 'Dark';
      }
    } catch (_) {}
    initEvents();
    loadBootstrap();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
