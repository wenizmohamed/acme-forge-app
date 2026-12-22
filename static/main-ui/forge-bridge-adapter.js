/**
 * Atlassian Forge Custom UI Bridge Adapter (v5 - CSP-Pure).
 *
 * Inside Atlassian Jira / Confluence Forge Custom UI iframe:
 *   Uses the real host-injected `window.__bridge.callBridge` protocol
 *   (identical to `@forge/bridge` v7.3.0: `callBridge('invoke', { functionKey, payload })`,
 *    `callBridge('getContext')`, `callBridge('navigate', { url, type: 'new-tab' })`).
 *
 * Outside Atlassian Forge (e.g., GitHub Pages live interactive sandbox):
 *   Runs a clearly labeled localStorage-backed preview sandbox using realistic
 *   multi-market launch operations issues and Confluence briefs so visitors can
 *   test Approve, Hold, Context Graph, Audit Log, MCP Schema Guard, and Board Brief Export.
 */
(function (global) {
  'use strict';

  var FORGE_APP_ID = 'ari:cloud:ecosystem::app/1ccdf603-166b-400f-b0d9-6f6dab65f91a';
  var STORAGE_KEY = 'decisions_layer_preview_v5';

  var FORGE_SCOPES = [
    {
      scope: 'storage:app',
      product: 'Forge KVS',
      access: 'READ / WRITE',
      api: '@forge/kvs (decisions:audit-log, decisions:card-states, decisions:workspace-config)',
      rationale: 'Persists immutable decision receipts, card statuses, and workspace target config in Forge KVS.'
    },
    {
      scope: 'read:jira-work',
      product: 'Jira Cloud',
      access: 'READ',
      api: 'GET /rest/api/3/search/jql, /project/search, /serverInfo',
      rationale: 'Reads live Jira issues, priorities, due dates, and issue links via bounded JQL.'
    },
    {
      scope: 'write:jira-work',
      product: 'Jira Cloud',
      access: 'WRITE',
      api: 'POST /rest/api/3/issue & /issue/{key}/comment (asUser)',
      rationale: 'Creates ADF execution issues on approval and posts bi-directional trace comments on source tickets.'
    },
    {
      scope: 'read:page:confluence',
      product: 'Confluence Cloud',
      access: 'READ',
      api: 'GET /wiki/api/v2/pages & /wiki/api/v2/pages/{id}',
      rationale: 'Reads Confluence strategy briefs for context correlation and standing Decision Logs before appending.'
    },
    {
      scope: 'write:page:confluence',
      product: 'Confluence Cloud',
      access: 'WRITE',
      api: 'POST /wiki/api/v2/pages & PUT /wiki/api/v2/pages/{id}',
      rationale: 'Publishes Confluence Decision Records with status macros and clickable Jira links.'
    },
    {
      scope: 'read:space:confluence',
      product: 'Confluence Cloud',
      access: 'READ',
      api: 'GET /wiki/api/v2/spaces',
      rationale: 'Discovers accessible Confluence spaces automatically when no explicit spaceId is set.'
    },
    {
      scope: 'read:confluence-content.all',
      product: 'Confluence Cloud',
      access: 'READ',
      api: 'Confluence Global Page & Macro context lookup',
      rationale: 'Enables the Confluence Global Page and embeddable Decisions Layer macro.'
    },
    {
      scope: 'write:confluence-content',
      product: 'Confluence Cloud',
      access: 'WRITE',
      api: 'Confluence Macro & Governance Record storage sync',
      rationale: 'Permits structured storage-format decision pages scoped to user-authorized spaces.'
    }
  ];

  var MCP_TOOLS = [
    {
      name: 'query_decision_signals',
      action: 'query-acme-signals',
      description: 'Read live Jira issues and Confluence pages and return prioritized decision cards with cross-product context.',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: ['all', 'blocked', 'overdue', 'priority', 'strategy'] }
        }
      }
    },
    {
      name: 'approve_decision',
      action: 'approve-decision-card',
      description: 'Approve a decision card: creates a real Jira issue, comments on source ticket, publishes Confluence Decision Record, and logs to Forge KVS.',
      inputSchema: {
        type: 'object',
        required: ['cardId'],
        properties: {
          cardId: { type: 'string' },
          projectKey: { type: 'string' },
          spaceId: { type: 'string' },
          rationale: { type: 'string' }
        }
      }
    },
    {
      name: 'hold_decision',
      action: 'hold-decision-card',
      description: 'Hold a decision card, post rationale comment on source Jira issue, and log HELD status in Forge KVS.',
      inputSchema: {
        type: 'object',
        required: ['cardId'],
        properties: {
          cardId: { type: 'string' },
          rationale: { type: 'string' }
        }
      }
    },
    {
      name: 'list_decision_audit_log',
      action: 'list-decision-audit-log',
      description: 'Return persisted Forge KVS audit entries with Jira and Confluence URLs.',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', minimum: 1, maximum: 100 }
        }
      }
    }
  ];

  function detectBridge() {
    try {
      if (global.__bridge && typeof global.__bridge.callBridge === 'function') {
        return {
          mode: 'FORGE_LIVE',
          callBridge: global.__bridge.callBridge.bind(global.__bridge)
        };
      }
      if (global.ForgeBridge && typeof global.ForgeBridge.invoke === 'function') {
        return {
          mode: 'FORGE_LIVE',
          callBridge: function (name, args) {
            if (name === 'invoke') {
              return global.ForgeBridge.invoke(args.functionKey, args.payload || {});
            }
            return Promise.resolve(null);
          }
        };
      }
    } catch (_) {
      // Fallback to preview sandbox
    }
    return { mode: 'PREVIEW_SANDBOX', callBridge: null };
  }

  function defaultPreviewState() {
    var pages = [
      { id: '98344', title: 'Launch decision brief: 15-market media gate', spaceId: '65870', spaceKey: 'LD', spaceName: 'Launch Decisions', isDecisionRecord: false, url: '#preview-page-98344' },
      { id: '327686', title: 'Budget reallocation note: display to search', spaceId: '65870', spaceKey: 'LD', spaceName: 'Launch Decisions', isDecisionRecord: false, url: '#preview-page-327686' }
    ];
    var cards = [
      {
        id: 'DEC-1',
        sourceKey: 'DEC-1',
        sourceUrl: '#preview-issue-DEC-1',
        projectKey: 'DEC',
        tag: 'BLOCKED',
        category: 'blocked',
        confidence: 95,
        conf: '95/100',
        title: 'Launch gate: EU media burst blocked by missing Arabic cut',
        body: 'The 15-market launch cannot clear Friday go-live while the Arabic CTV cut is missing sign-off. Search intent is already live across key regions.',
        impact: 'Unblocks downstream launch path',
        ownerTeam: 'Launch Ops',
        dueDate: '2026-12-20',
        issueStatus: 'Blocked',
        jiraPriority: 'High',
        labels: ['decision-layer', 'launch', 'blocked'],
        relatedPages: [{ id: '98344', title: 'Launch decision brief: 15-market media gate', spaceName: 'Launch Decisions', url: '#preview-page-98344', isDecisionRecord: false, matchReason: 'Shared context: market, media, gate' }],
        hasDecisionDoc: false,
        evidence: [
          { code: 'BLOCKED', points: 34, tone: 'danger', detail: 'Flagged blocked in Jira' },
          { code: 'OVERDUE', points: 24, tone: 'warn', detail: 'Past due date (2026-12-20)' },
          { code: 'HIGH_PRIO', points: 16, tone: 'warn', detail: 'Priority: High' },
          { code: 'NO_DECISION_DOC', points: 10, tone: 'info', detail: 'No Confluence decision record linked yet' }
        ],
        source: 'jira',
        preview: false
      },
      {
        id: 'DEC-2',
        sourceKey: 'DEC-2',
        sourceUrl: '#preview-issue-DEC-2',
        projectKey: 'DEC',
        tag: 'OVERDUE',
        category: 'overdue',
        confidence: 85,
        conf: '85/100',
        title: 'Reallocate 40000 EUR from display to search before Friday',
        body: 'Display CPA is 42% over cap this week while non-brand search is carrying conversion volume. Needs an auditable budget approval logged to Jira and Confluence.',
        impact: 'Past due 2026-12-21 · needs sign-off',
        ownerTeam: 'Growth Media',
        dueDate: '2026-12-21',
        issueStatus: 'To Do',
        jiraPriority: 'High',
        labels: ['decision-layer', 'budget'],
        relatedPages: [{ id: '327686', title: 'Budget reallocation note: display to search', spaceName: 'Launch Decisions', url: '#preview-page-327686', isDecisionRecord: false, matchReason: 'Shared context: budget, display, search' }],
        hasDecisionDoc: false,
        evidence: [
          { code: 'OVERDUE', points: 24, tone: 'warn', detail: 'Past due date (2026-12-21)' },
          { code: 'HIGH_PRIO', points: 16, tone: 'warn', detail: 'Priority: High' },
          { code: 'NO_DECISION_DOC', points: 10, tone: 'info', detail: 'No Confluence decision record linked yet' }
        ],
        source: 'jira',
        preview: false
      },
      {
        id: 'DEC-3',
        sourceKey: 'DEC-3',
        sourceUrl: '#preview-issue-DEC-3',
        projectKey: 'DEC',
        tag: 'OVERDUE',
        category: 'overdue',
        confidence: 77,
        conf: '77/100',
        title: 'Vendor contract for summer radio is past the decision date',
        body: 'Regional radio media hold is past its renewal window and waiting on a written go or hold decision linked to the launch brief.',
        impact: 'Past due 2026-12-19 · needs sign-off',
        ownerTeam: 'Regional Media',
        dueDate: '2026-12-19',
        issueStatus: 'To Do',
        jiraPriority: 'Medium',
        labels: ['decision-layer', 'vendor'],
        relatedPages: [],
        hasDecisionDoc: false,
        evidence: [
          { code: 'OVERDUE', points: 24, tone: 'warn', detail: 'Past due date (2026-12-19)' },
          { code: 'MED_PRIO', points: 8, tone: 'neutral', detail: 'Priority: Medium' },
          { code: 'NO_DECISION_DOC', points: 10, tone: 'info', detail: 'No Confluence decision record linked yet' }
        ],
        source: 'jira',
        preview: false
      },
      {
        id: 'DEC-4',
        sourceKey: 'DEC-4',
        sourceUrl: '#preview-issue-DEC-4',
        projectKey: 'DEC',
        tag: 'HIGH',
        category: 'priority',
        confidence: 61,
        conf: '61/100',
        title: 'CRM journey is English-only while Arabic calls dominate',
        body: 'Lifecycle onboarding emails are missing the Arabic-first branch even though 80%+ of support volume is Arabic. Decide whether to pause and rebuild before next send.',
        impact: 'Needs formal Jira + Confluence decision record',
        ownerTeam: 'Lifecycle CRM',
        dueDate: null,
        issueStatus: 'To Do',
        jiraPriority: 'High',
        labels: ['decision-layer', 'crm'],
        relatedPages: [],
        hasDecisionDoc: false,
        evidence: [
          { code: 'HIGH_PRIO', points: 16, tone: 'warn', detail: 'Priority: High' },
          { code: 'NO_DECISION_DOC', points: 10, tone: 'info', detail: 'No Confluence decision record linked yet' }
        ],
        source: 'jira',
        preview: false
      },
      {
        id: 'PAGE-98344',
        sourcePageId: '98344',
        sourceUrl: '#preview-page-98344',
        spaceId: '65870',
        spaceName: 'Launch Decisions',
        tag: 'CONFLUENCE BRIEF',
        category: 'strategy',
        confidence: 72,
        conf: '72/100',
        title: 'Launch decision brief: 15-market media gate',
        body: 'Confluence brief in Launch Decisions correlated with DEC-1. Approve to dispatch a tracked Jira execution ticket and decision record.',
        impact: 'Correlated with 1 Jira issue',
        ownerTeam: 'Launch Decisions',
        labels: ['decision-layer', 'confluence'],
        relatedPages: [pages[0]],
        linkedIssues: [{ key: 'DEC-1', summary: 'Launch gate: EU media burst blocked by missing Arabic cut', url: '#preview-issue-DEC-1' }],
        hasDecisionDoc: false,
        evidence: [
          { code: 'CONFLUENCE_BRIEF', points: 58, tone: 'info', detail: 'Space: Launch Decisions' },
          { code: 'JIRA_MATCH', points: 14, tone: 'ok', detail: 'Correlated with DEC-1' }
        ],
        source: 'confluence',
        preview: false
      }
    ];
    return {
      seq: 10,
      states: {},
      auditLog: [],
      config: { projectKey: 'DEC', spaceId: '65870', decisionLogPageId: '', defaultIssueType: 'Task' },
      projects: [{ key: 'DEC', id: '10001', name: 'Decisions' }],
      spaces: [{ id: '65870', key: 'LD', name: 'Launch Decisions', type: 'global' }],
      pages: pages,
      cards: cards
    };
  }

  function loadPreview() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.cards)) return parsed;
      }
    } catch (_) {}
    return defaultPreviewState();
  }

  function savePreview(st) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch (_) {}
  }

  function shortDate(iso) {
    var d = iso ? new Date(iso) : new Date();
    var m = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return (m[d.getUTCMonth()] || 'DEC') + ' ' + String(d.getUTCDate()).padStart(2, '0');
  }

  async function previewInvoke(functionKey, payload) {
    var st = loadPreview();
    var ts = new Date().toISOString();
    payload = payload || {};

    function hydratedCards() {
      return st.cards.map(function (c) {
        var p = st.states[c.id] || null;
        return Object.assign({}, c, {
          status: (p && p.status) || 'PENDING',
          jiraIssueKey: (p && p.jiraIssueKey) || null,
          jiraIssueUrl: (p && p.jiraIssueUrl) || null,
          confluencePageId: (p && p.confluencePageId) || null,
          confluencePageUrl: (p && p.confluencePageUrl) || null,
          rationale: (p && p.rationale) || null,
          updatedAt: (p && p.updatedAt) || null
        });
      });
    }

    function buildSignals(cards) {
      var jiraCards = cards.filter(function (c) { return c.source === 'jira'; });
      var blocked = jiraCards.filter(function (c) { return c.category === 'blocked'; }).length;
      var overdue = jiraCards.filter(function (c) { return c.category === 'overdue'; }).length;
      var correlated = cards.filter(function (c) { return c.relatedPages && c.relatedPages.length > 0; }).length;
      var approvedDocs = st.auditLog.filter(function (e) { return e.confluencePageId; }).length;
      return {
        source: 'preview-sandbox',
        issueCount: jiraCards.length,
        openIssueCount: jiraCards.length,
        pageCount: st.pages.length + approvedDocs,
        strategyDocCount: st.pages.length,
        decisionRecordCount: approvedDocs,
        blockedCount: blocked,
        overdueCount: overdue,
        highPriorityCount: 3,
        correlatedCount: correlated,
        summary: jiraCards.length + ' sample Jira issues (' + blocked + ' blocked, ' + overdue + ' overdue) correlated with ' + st.pages.length + ' Confluence briefs.'
      };
    }

    if (functionKey === 'getBootstrap' || functionKey === 'querySignals') {
      var cards = hydratedCards();
      var sig = buildSignals(cards);
      return {
        ok: true,
        mode: 'PREVIEW_SANDBOX',
        appId: FORGE_APP_ID,
        siteUrl: '',
        emptyWorkspace: false,
        signals: sig,
        brief: {
          ok: true,
          source: 'workspace-graph',
          text: 'Preview sandbox loaded with 4 multi-market launch issues and 2 Confluence briefs. DEC-1 is blocked and overdue; DEC-2 and DEC-3 are past due without written Confluence decision records. Install via the Atlassian Forge link to connect to your real Jira and Confluence site.'
        },
        decisionCards: cards,
        projects: st.projects,
        spaces: st.spaces,
        pages: st.pages,
        auditLog: st.auditLog,
        workspaceConfig: st.config,
        mcpTools: MCP_TOOLS,
        forgeScopes: FORGE_SCOPES
      };
    }

    if (functionKey === 'approveDecision') {
      var card = st.cards.find(function (c) { return c.id === payload.cardId; }) || st.cards[0];
      st.seq += 1;
      var jKey = (st.config.projectKey || 'DEC') + '-' + st.seq;
      var cId = String(410000 + st.seq);
      var rationale = String(payload.rationale || '').trim() || 'Approved in interactive preview sandbox.';
      var entry = {
        id: 'AUD-' + card.id + '-' + Date.now(),
        dateLabel: shortDate(ts),
        timestamp: ts,
        cardId: card.id,
        title: card.title,
        status: 'APPROVED',
        actor: 'Preview Reviewer',
        rationale: rationale,
        jiraIssueKey: jKey,
        jiraIssueUrl: '#preview-created-' + jKey,
        confluencePageId: cId,
        confluencePageUrl: '#preview-record-' + cId
      };
      st.auditLog = [entry].concat(st.auditLog).slice(0, 50);
      st.states[card.id] = {
        status: 'APPROVED',
        rationale: rationale,
        jiraIssueKey: jKey,
        jiraIssueUrl: entry.jiraIssueUrl,
        confluencePageId: cId,
        confluencePageUrl: entry.confluencePageUrl,
        updatedAt: ts
      };
      savePreview(st);
      return {
        ok: true,
        status: 'APPROVED',
        card: card,
        execution: {
          jira: { status: 'CREATED', key: jKey, url: entry.jiraIssueUrl },
          confluence: { status: 'CREATED', id: cId, webUrl: entry.confluencePageUrl },
          auditLogPersisted: true,
          auditEntryId: entry.id
        },
        summary: 'Preview: Approved ' + card.id + ' -> simulated ' + jKey + ' + Confluence #' + cId + ' (install in Forge for live writes).'
      };
    }

    if (functionKey === 'holdDecision') {
      var hCard = st.cards.find(function (c) { return c.id === payload.cardId; });
      if (!hCard) return { ok: false, error: 'Unknown card: ' + payload.cardId };
      var hRat = String(payload.rationale || '').trim() || 'Held for next weekly launch review.';
      var hEntry = {
        id: 'AUD-' + hCard.id + '-' + Date.now(),
        dateLabel: shortDate(ts),
        timestamp: ts,
        cardId: hCard.id,
        title: hCard.title,
        status: 'HELD',
        actor: 'Preview Reviewer',
        rationale: hRat,
        jiraIssueKey: null,
        confluencePageId: null
      };
      st.auditLog = [hEntry].concat(st.auditLog).slice(0, 50);
      st.states[hCard.id] = { status: 'HELD', rationale: hRat, updatedAt: ts };
      savePreview(st);
      return {
        ok: true,
        status: 'HELD',
        card: hCard,
        execution: { jira: { status: 'SKIPPED' }, confluence: { status: 'SKIPPED' }, auditLogPersisted: true, auditEntryId: hEntry.id },
        summary: 'Preview: Held ' + hCard.id + ' and recorded rationale.'
      };
    }

    if (functionKey === 'getAuditLog') {
      return { ok: true, count: st.auditLog.length, entries: st.auditLog };
    }

    if (functionKey === 'saveWorkspaceConfig') {
      st.config = Object.assign({}, st.config, payload);
      savePreview(st);
      return { ok: true, workspaceConfig: st.config };
    }

    if (functionKey === 'seedLiveSample') {
      var fresh = defaultPreviewState();
      savePreview(fresh);
      return { ok: true, issues: fresh.cards.filter(function (c) { return c.source === 'jira'; }).map(function (c) { return { key: c.id }; }), pages: fresh.pages };
    }

    if (functionKey === 'runMcpRpc') {
      var method = payload.method || 'tools/list';
      var params = payload.params || {};
      var reqObj = { jsonrpc: '2.0', id: payload.id || 1, method: method, params: params };
      if (method === 'tools/list') {
        return { ok: true, request: reqObj, statusCode: 200, response: { jsonrpc: '2.0', id: reqObj.id, result: { protocolVersion: '2025-03-26', tools: MCP_TOOLS } } };
      }
      if (method === 'tools/call') {
        var name = params.name;
        var args = params.arguments || {};
        if ((name === 'approve_decision' || name === 'hold_decision') && !args.cardId) {
          return {
            ok: true,
            request: reqObj,
            statusCode: 200,
            response: {
              jsonrpc: '2.0',
              id: reqObj.id,
              error: { code: -32602, message: 'Invalid params for ' + name + ': Missing required parameter "cardId"' }
            }
          };
        }
        var mapped = name === 'list_decision_audit_log' ? 'getAuditLog' : 'querySignals';
        var inner = await previewInvoke(mapped, args);
        return {
          ok: true,
          request: reqObj,
          statusCode: 200,
          response: { jsonrpc: '2.0', id: reqObj.id, result: { isError: false, structuredContent: inner } }
        };
      }
      return { ok: true, request: reqObj, statusCode: 200, response: { jsonrpc: '2.0', id: reqObj.id, error: { code: -32601, message: 'Method not found' } } };
    }

    if (functionKey === 'exportBoardBrief') {
      var cardsList = hydratedCards();
      var jsonObj = {
        schemaVersion: 'decisions-layer.governance-brief/v2',
        generatedAt: ts,
        appId: FORGE_APP_ID,
        mode: 'PREVIEW_SANDBOX',
        summary: {
          totalCards: cardsList.length,
          approvedCount: cardsList.filter(function (c) { return c.status === 'APPROVED'; }).length,
          heldCount: cardsList.filter(function (c) { return c.status === 'HELD'; }).length,
          pendingCount: cardsList.filter(function (c) { return c.status === 'PENDING'; }).length,
          auditReceiptCount: st.auditLog.length,
          leastPrivilegeScopeCount: FORGE_SCOPES.length
        },
        decisions: cardsList,
        kvsAuditReceipts: st.auditLog,
        forgeScopes: FORGE_SCOPES
      };
      var md = [
        '# Decisions Layer - Governance Brief',
        '',
        '- Generated: ' + ts,
        '- Forge App ID: `' + FORGE_APP_ID + '`',
        '- Decisions: ' + cardsList.length + ' | Audit Receipts: ' + st.auditLog.length,
        '',
        '| ID | Signal | Decision | Urgency | Status |',
        '| --- | --- | --- | --- | --- |'
      ].concat(cardsList.map(function (c) {
        return '| ' + c.id + ' | ' + c.tag + ' | ' + c.title + ' | ' + c.conf + ' | ' + c.status + ' |';
      })).join('\n');
      return { ok: true, summary: jsonObj.summary, json: jsonObj, markdown: md };
    }

    return { ok: false, error: 'Unsupported resolver: ' + functionKey };
  }

  var bridge = detectBridge();

  global.DecisionsBridge = {
    mode: bridge.mode,
    appId: FORGE_APP_ID,
    forgeScopes: FORGE_SCOPES,
    mcpTools: MCP_TOOLS,
    invoke: async function (functionKey, payload) {
      if (bridge.mode === 'FORGE_LIVE' && bridge.callBridge) {
        return bridge.callBridge('invoke', { functionKey: functionKey, payload: payload || {} });
      }
      return previewInvoke(functionKey, payload || {});
    },
    getContext: async function () {
      if (bridge.mode === 'FORGE_LIVE' && bridge.callBridge) {
        try {
          return await bridge.callBridge('getContext');
        } catch (_) {
          return null;
        }
      }
      return { extension: { type: 'preview' } };
    },
    openExternal: function (url) {
      if (!url || String(url).indexOf('#preview-') === 0) return;
      if (bridge.mode === 'FORGE_LIVE' && bridge.callBridge) {
        try {
          bridge.callBridge('navigate', { url: url, type: 'new-tab' });
          return;
        } catch (_) {}
      }
      global.open(url, '_blank', 'noopener,noreferrer');
    }
  };
})(window);
