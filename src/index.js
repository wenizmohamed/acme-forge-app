/**
 * Decisions Layer & Command Center — Atlassian Forge Backend Entrypoint
 *
 * Exports:
 *  - `handler`: `@forge/resolver` handler for Jira Global Page, Confluence Global Page, and Confluence Macro Custom UI
 *  - `approveDecisionCard`: Rovo Agent & rovo:mcp action (`approve-decision-card`)
 *  - `holdDecisionCard`: Rovo Agent & rovo:mcp action (`hold-decision-card`)
 *  - `queryAcmeSignals`: Rovo Agent & rovo:mcp action (`query-acme-signals`)
 *  - `listDecisionAuditLog`: Rovo Agent & rovo:mcp action (`list-decision-audit-log`)
 *  - `mcpHandler`: Forge Webtrigger JSON-RPC 2.0 endpoint
 *  - `createAcmeService`: Injectable service factory for deterministic tests
 */

import ResolverPkg from '@forge/resolver';
import api from '@forge/api';
import { kvs } from '@forge/kvs';

const Resolver = ResolverPkg?.default ?? ResolverPkg;

import {
  MCP_TOOLS,
  FORGE_APP_ID,
  FORGE_SCOPES,
  findDecisionCard,
  liveSignals
} from './catalog.js';
import {
  buildAuditEntry,
  buildExecutiveBoardBrief,
  buildRovoDecisionCardResponse
} from './builders.js';
import {
  getAuditLog,
  appendAuditEntry,
  getDecisionStates,
  saveDecisionState,
  getWorkspaceConfig,
  saveWorkspaceConfig,
  getCardCache,
  saveCardCache
} from './storage.js';
import { handleMcpRequest } from './mcp.js';
import { completeWithFallback } from './ai-router.js';
import {
  discoverSiteBaseUrl,
  listJiraProjects,
  searchJiraIssues,
  listConfluencePages,
  issueToCard,
  pageToCard,
  previewCards,
  resolveWritableProject,
  resolveIssueTypeName,
  resolveWritableSpace,
  createIssue,
  createPage,
  appendToDecisionLogPage,
  commentOnIssue,
  decisionIssueAdf,
  decisionPageStorage,
  issueUrl,
  pageUrl,
  SAMPLE_ISSUES,
  SAMPLE_PAGES
} from './workspace.js';

export function createAcmeService({
  apiClient = api,
  store = kvs,
  now = () => new Date().toISOString()
} = {}) {
  async function loadWorkspace(context = {}) {
    const [baseFromServer, projRes, jira, confluence] = await Promise.all([
      discoverSiteBaseUrl(apiClient, context),
      listJiraProjects(apiClient),
      searchJiraIssues(apiClient, context),
      listConfluencePages(apiClient, context)
    ]);

    const siteUrl = baseFromServer || jira.origin || confluence.origin || projRes.origin || context?.siteUrl || '';
    const issues = (jira.issues || []).map((iss) => ({
      ...iss,
      url: issueUrl(iss.key, siteUrl)
    }));
    const pages = (confluence.pages || []).map((pg) => ({
      ...pg,
      url: pg.url && pg.url.startsWith('http') ? pg.url : pageUrl(pg.url || `/pages/${pg.id}`, siteUrl)
    }));

    const actionableIssues = issues.filter((i) => !i.isExecutionArtifact && i.statusCategory !== 'done');
    const sourceIssues = actionableIssues.length ? actionableIssues : issues;
    const strategyPages = pages.filter((p) => !p.isDecisionRecord && !/^template\s*-/i.test(p.title) && !/home$/i.test(p.title));

    const empty = issues.length === 0;
    const liveCards = [
      ...sourceIssues.slice(0, 12).map((iss) => issueToCard(iss, pages)),
      ...strategyPages.slice(0, 6).map((pg) => pageToCard(pg, issues))
    ];
    const cards = empty ? previewCards() : liveCards;
    if (!empty) await saveCardCache(cards, store);

    return {
      empty,
      siteUrl,
      projects: projRes.projects || [],
      spaces: confluence.spaces || [],
      issues,
      pages,
      cards,
      jiraError: jira.ok === false ? jira.error : null,
      confluenceError: confluence.ok === false ? confluence.error : null
    };
  }

  async function resolveCard(cardId, context = {}) {
    const cache = await getCardCache(store);
    const cached = findDecisionCard(cardId, cache.cards || []);
    if (cached && !cached.preview) return cached;
    const workspace = await loadWorkspace(context);
    return findDecisionCard(cardId, workspace.cards) || cached;
  }

  async function queryAcmeSignals(payload = {}, context = {}) {
    const category = String(payload?.category || 'all').trim().toLowerCase();
    const [states, auditLog, config, workspace] = await Promise.all([
      getDecisionStates(store),
      getAuditLog(store, { limit: 25 }),
      getWorkspaceConfig(store),
      loadWorkspace(context)
    ]);

    const brief = await completeWithFallback({
      graph: workspace,
      prompt: `Write a 3-sentence operational risk brief from these live Jira and Confluence records only: ${JSON.stringify({
        issues: workspace.issues.slice(0, 8).map((i) => ({ key: i.key, summary: i.summary, status: i.status, priority: i.priority, blocked: i.blocked, overdue: i.overdue, dueDate: i.dueDate })),
        pages: workspace.pages.slice(0, 6).map((p) => ({ id: p.id, title: p.title, isDecisionRecord: p.isDecisionRecord }))
      })}`
    });

    const cards = workspace.cards
      .filter((card) => {
        if (category === 'all' || card.preview) return true;
        if (card.category === category) return true;
        return Array.isArray(card.labels) && card.labels.some((l) => String(l).toLowerCase() === category);
      })
      .map((card) => {
        const persisted = states[card.id] || null;
        return {
          ...card,
          status: persisted?.status || 'PENDING',
          jiraIssueKey: persisted?.jiraIssueKey || null,
          jiraIssueUrl: persisted?.jiraIssueUrl || null,
          confluencePageId: persisted?.confluencePageId || null,
          confluencePageUrl: persisted?.confluencePageUrl || null,
          rationale: persisted?.rationale || null,
          updatedAt: persisted?.updatedAt || null,
          links: [
            card.sourceUrl ? { label: card.sourceKey || 'Source', url: card.sourceUrl } : null,
            persisted?.jiraIssueUrl ? { label: persisted.jiraIssueKey, url: persisted.jiraIssueUrl } : null,
            persisted?.confluencePageUrl ? { label: `Confluence #${persisted.confluencePageId || 'Record'}`, url: persisted.confluencePageUrl } : null
          ].filter(Boolean)
        };
      });

    return {
      ok: true,
      appId: FORGE_APP_ID,
      runtime: 'atlassian-forge-nodejs22',
      siteUrl: workspace.siteUrl,
      emptyWorkspace: workspace.empty,
      emptyMessage: workspace.empty
        ? "Empty Workspace Detected - Click 'Seed Live Sample Project' to create real Jira issues and Confluence briefs on this site."
        : null,
      signals: liveSignals(workspace),
      brief,
      decisionCards: cards,
      projects: workspace.projects,
      spaces: workspace.spaces,
      pages: workspace.pages.slice(0, 16),
      issueCount: workspace.issues.length,
      pageCount: workspace.pages.length,
      jiraError: workspace.jiraError,
      confluenceError: workspace.confluenceError,
      auditLogCount: auditLog.length,
      workspaceConfig: config,
      timestamp: now()
    };
  }

  async function approveDecisionCard(payload = {}, context = {}) {
    const t0 = Date.now();
    const cardId = payload?.cardId || payload?.id || payload?.title;
    const card = (await resolveCard(cardId, context)) || {
      id: String(cardId || 'CUSTOM'),
      tag: payload?.tag || 'DECISION',
      title: payload?.title || `Decision ${cardId || 'custom'}`,
      body: payload?.body || payload?.rationale || 'Approved from Decisions Layer & Command Center.',
      impact: payload?.impact || payload?.projectedImpact || 'Tracked Jira issue and Confluence Decision Record',
      conf: payload?.conf || '80/100',
      confidence: 80,
      ownerTeam: payload?.ownerTeam || 'Workspace Ops',
      labels: ['decision-layer'],
      relatedPages: [],
      evidence: [],
      preview: false
    };
    if (card.preview) {
      return { ok: false, error: 'Preview cards cannot be approved. Click "Seed Live Sample Project" or create Jira issues first.' };
    }

    const config = await getWorkspaceConfig(store);
    const timestamp = now();
    const actor = payload?.actor || context?.accountId || 'Workspace User';
    const rationale = String(payload?.rationale || '').trim() || 'Approved from Decisions Layer & Command Center.';

    const [baseFromServer, project] = await Promise.all([
      discoverSiteBaseUrl(apiClient, context),
      resolveWritableProject(apiClient, payload?.projectKey || config.projectKey)
    ]);
    if (project.error) {
      return { ok: false, error: project.error };
    }

    const [issueType, space] = await Promise.all([
      resolveIssueTypeName(apiClient, project.key, config.defaultIssueType || 'Task'),
      resolveWritableSpace(apiClient, payload?.spaceId || config.spaceId)
    ]);

    const tJira = Date.now();
    const created = await createIssue(apiClient, {
      projectKey: project.key,
      issueType,
      summary: `[Decision] ${card.title}`,
      descriptionAdf: decisionIssueAdf(card, rationale, actor, timestamp),
      labels: ['decision-layer', 'approved']
    });
    const jiraMs = Math.max(1, Date.now() - tJira);

    const resolvedSite = baseFromServer || created.origin || project.origin || space?.origin || context?.siteUrl || '';
    const jiraLink = created.key ? issueUrl(created.key, resolvedSite) : null;
    const jiraResult = {
      ...created,
      browseUrl: jiraLink,
      url: jiraLink,
      projectKey: project.key
    };

    const tConf = Date.now();
    const targetLogPageId = String(payload?.decisionLogPageId || config.decisionLogPageId || '').trim();
    const storageHtml = decisionPageStorage(card, jiraResult, rationale, actor, timestamp);
    let confluenceResult = { status: 'SKIPPED_NO_SPACE' };

    if (targetLogPageId) {
      const appended = await appendToDecisionLogPage(apiClient, {
        pageId: targetLogPageId,
        blockStorage: storageHtml,
        cardId: card.id,
        jiraKey: created.key
      });
      const webUrl = appended.webui ? pageUrl(appended.webui, resolvedSite || appended.origin) : null;
      confluenceResult = { ...appended, webUrl };
    } else if (space?.id && !space.error) {
      const page = await createPage(apiClient, {
        spaceId: space.id,
        title: `Decision record: ${card.id} (${timestamp.slice(0, 16).replace('T', ' ')})`,
        storageValue: `<p><em>Recorded by Decisions Layer &amp; Command Center on Atlassian Forge.</em></p>${storageHtml}`
      });
      const webUrl = page.webui ? pageUrl(page.webui, resolvedSite || page.origin) : null;
      confluenceResult = { ...page, webUrl };
    }
    const confMs = Math.max(1, Date.now() - tConf);

    // Bi-directional trace comment on source Jira issue when approving an existing Jira issue
    const sourceKey =
      card.sourceKey && /^[A-Z][A-Z0-9]+-\d+$/.test(card.sourceKey)
        ? card.sourceKey
        : /^[A-Z][A-Z0-9]+-\d+$/.test(card.id)
          ? card.id
          : null;
    let sourceComment = { status: 'SKIPPED' };
    if (sourceKey && sourceKey !== created.key) {
      const commentParts = [`Decision APPROVED by ${actor}.`, `Rationale: ${rationale}`];
      if (jiraResult.key) commentParts.push(`Execution issue: ${jiraResult.key} (${jiraResult.url})`);
      if (confluenceResult.webUrl) commentParts.push(`Confluence Decision Record: ${confluenceResult.webUrl}`);
      sourceComment = await commentOnIssue(apiClient, sourceKey, commentParts.join(' | '));
    }

    const auditEntry = buildAuditEntry({
      card,
      status: 'APPROVED',
      actor,
      rationale,
      timestamp,
      jiraResult,
      confluenceResult,
      cloudId: context?.cloudId
    });

    const tKvs = Date.now();
    await appendAuditEntry(auditEntry, store);
    await saveDecisionState(
      card.id,
      {
        status: 'APPROVED',
        rationale,
        jiraIssueKey: jiraResult.key || null,
        jiraIssueUrl: jiraResult.url || null,
        confluencePageId: confluenceResult.id || null,
        confluencePageUrl: confluenceResult.webUrl || null,
        sourceCommentStatus: sourceComment.status,
        auditEntryId: auditEntry.id,
        updatedAt: timestamp
      },
      store
    );
    const kvsMs = Math.max(1, Date.now() - tKvs);

    const response = buildRovoDecisionCardResponse({
      card,
      status: 'APPROVED',
      auditEntry,
      jiraResult,
      confluenceResult,
      cloudId: context?.cloudId
    });
    return {
      ...response,
      siteUrl: resolvedSite,
      sourceComment,
      traces: [
        { api: 'requestJira', endpoint: `POST /rest/api/3/issue -> ${jiraResult.key || jiraResult.status}`, status: jiraResult.httpStatus || 201, ms: jiraMs },
        { api: 'requestConfluence', endpoint: `${targetLogPageId ? 'PUT' : 'POST'} /wiki/api/v2/pages -> ${confluenceResult.id ? `#${confluenceResult.id}` : confluenceResult.status}`, status: confluenceResult.httpStatus || 200, ms: confMs },
        { api: '@forge/kvs', endpoint: 'kvs.set(decisions:audit-log)', status: 200, ms: kvsMs }
      ],
      elapsedMs: Date.now() - t0
    };
  }

  async function holdDecisionCard(payload = {}, context = {}) {
    const cardId = payload?.cardId || payload?.id || payload?.title;
    const card = await resolveCard(cardId, context);
    if (!card || card.preview) {
      return {
        ok: false,
        error: card?.preview
          ? 'Preview cards cannot be held. Seed live Jira issues first.'
          : `Unknown decision card: ${String(cardId || '')}`
      };
    }

    const timestamp = now();
    const actor = payload?.actor || context?.accountId || 'Workspace User';
    const rationale = String(payload?.rationale || '').trim() || 'Held for the next decision review.';
    const sourceKey =
      card.sourceKey && /^[A-Z][A-Z0-9]+-\d+$/.test(card.sourceKey)
        ? card.sourceKey
        : /^[A-Z][A-Z0-9]+-\d+$/.test(card.id)
          ? card.id
          : null;

    const tComment = Date.now();
    const comment = sourceKey
      ? await commentOnIssue(apiClient, sourceKey, `Decision HELD by ${actor}. Rationale: ${rationale}`)
      : { status: 'SKIPPED' };
    const commentMs = Math.max(1, Date.now() - tComment);

    const auditEntry = buildAuditEntry({
      card,
      status: 'HELD',
      actor,
      rationale,
      timestamp,
      jiraResult: { status: 'SKIPPED' },
      confluenceResult: { status: 'SKIPPED' },
      cloudId: context?.cloudId
    });

    const tKvs = Date.now();
    await appendAuditEntry(auditEntry, store);
    await saveDecisionState(
      card.id,
      {
        status: 'HELD',
        rationale,
        commentStatus: comment.status,
        auditEntryId: auditEntry.id,
        updatedAt: timestamp
      },
      store
    );
    const kvsMs = Math.max(1, Date.now() - tKvs);

    const response = buildRovoDecisionCardResponse({
      card,
      status: 'HELD',
      auditEntry,
      jiraResult: { status: 'SKIPPED' },
      confluenceResult: { status: 'SKIPPED' },
      cloudId: context?.cloudId
    });
    return {
      ...response,
      sourceComment: comment,
      traces: [
        { api: 'requestJira', endpoint: sourceKey ? `POST /rest/api/3/issue/${sourceKey}/comment -> ${comment.status}` : 'No Jira ticket to comment', status: comment.status === 'CREATED' ? 201 : 200, ms: commentMs },
        { api: '@forge/kvs', endpoint: 'kvs.set(decisions:audit-log)', status: 200, ms: kvsMs }
      ]
    };
  }

  async function listDecisionAuditLog(payload = {}) {
    const limit = Number(payload?.limit) || 25;
    const entries = await getAuditLog(store, { limit });
    return {
      ok: true,
      count: entries.length,
      entries: entries.map((entry) => ({
        ...entry,
        jiraUrl: entry.jiraIssueUrl || entry.jiraResult?.browseUrl || null,
        confluenceUrl: entry.confluencePageUrl || entry.confluenceResult?.webUrl || null
      })),
      storage: '@forge/kvs'
    };
  }

  async function seedLiveSample(payload = {}, context = {}) {
    const [baseFromServer, project] = await Promise.all([
      discoverSiteBaseUrl(apiClient, context),
      resolveWritableProject(apiClient, payload?.projectKey)
    ]);
    if (project.error) return { ok: false, error: project.error };

    const [issueType, space] = await Promise.all([
      resolveIssueTypeName(apiClient, project.key, 'Task'),
      resolveWritableSpace(apiClient, payload?.spaceId)
    ]);

    const createdIssues = [];
    const createdPages = [];
    let resolvedSite = baseFromServer || project.origin || space?.origin || context?.siteUrl || '';

    for (const sample of SAMPLE_ISSUES) {
      const created = await createIssue(apiClient, {
        projectKey: project.key,
        issueType,
        summary: sample.summary,
        descriptionAdf: {
          type: 'doc',
          version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: sample.description }] }]
        },
        labels: sample.labels,
        dueDate: sample.dueDate,
        priorityName: sample.priorityName
      });
      if (!resolvedSite && created.origin) resolvedSite = created.origin;
      createdIssues.push({
        ...created,
        url: created.key ? issueUrl(created.key, resolvedSite) : null
      });
    }

    if (space?.id && !space.error) {
      for (const sample of SAMPLE_PAGES) {
        const page = await createPage(apiClient, {
          spaceId: space.id,
          title: `${sample.title} (${now().slice(0, 16).replace('T', ' ')})`,
          storageValue: sample.body
        });
        if (!resolvedSite && page.origin) resolvedSite = page.origin;
        createdPages.push({
          ...page,
          url: page.webui ? pageUrl(page.webui, resolvedSite) : null
        });
      }
    }

    await saveWorkspaceConfig(
      { projectKey: project.key, spaceId: space?.id || '', defaultIssueType: issueType, seededAt: now() },
      store
    );
    await appendAuditEntry(
      {
        id: `AUD-SEED-${Date.now()}`,
        timestamp: now(),
        dateLabel: 'SEEDED',
        cardId: 'SEED',
        title: `Seeded ${createdIssues.filter((item) => item.key).length} Jira issues & ${createdPages.filter((item) => item.id).length} Confluence briefs`,
        status: 'SEEDED',
        actor: context?.accountId || 'Workspace User',
        impact: `${project.key} / ${space?.key || 'Confluence'}`,
        jiraIssueKey: createdIssues.find((item) => item.key)?.key || null,
        jiraIssueUrl: createdIssues.find((item) => item.url)?.url || null,
        confluencePageId: createdPages.find((item) => item.id)?.id || null,
        confluencePageUrl: createdPages.find((item) => item.url)?.url || null
      },
      store
    );

    return {
      ok: createdIssues.some((item) => item.key),
      siteUrl: resolvedSite,
      projectKey: project.key,
      issueType,
      spaceId: space?.id || null,
      issues: createdIssues,
      pages: createdPages,
      errors: [
        ...createdIssues.filter((item) => item.error).map((item) => item.error),
        ...createdPages.filter((item) => item.error).map((item) => item.error)
      ]
    };
  }

  async function getBootstrap(payload = {}, context = {}) {
    const [signalsBundle, auditBundle] = await Promise.all([
      queryAcmeSignals(payload, context),
      listDecisionAuditLog({ limit: 30 })
    ]);
    return {
      ok: true,
      mode: 'FORGE_LIVE',
      appId: FORGE_APP_ID,
      cloudId: context?.cloudId || null,
      accountId: context?.accountId || null,
      siteUrl: signalsBundle.siteUrl || context?.siteUrl || '',
      signals: signalsBundle.signals,
      brief: signalsBundle.brief,
      decisionCards: signalsBundle.decisionCards,
      projects: signalsBundle.projects,
      spaces: signalsBundle.spaces,
      pages: signalsBundle.pages,
      emptyWorkspace: signalsBundle.emptyWorkspace,
      emptyMessage: signalsBundle.emptyMessage,
      jiraError: signalsBundle.jiraError,
      confluenceError: signalsBundle.confluenceError,
      auditLog: auditBundle.entries,
      workspaceConfig: signalsBundle.workspaceConfig,
      mcpTools: MCP_TOOLS,
      forgeScopes: FORGE_SCOPES
    };
  }

  async function exportBoardBrief(payload = {}, context = {}) {
    const [signalsBundle, states, auditBundle] = await Promise.all([
      queryAcmeSignals(payload, context),
      getDecisionStates(store),
      listDecisionAuditLog({ limit: 50 })
    ]);
    const cfg = signalsBundle.workspaceConfig || {};
    const brief = buildExecutiveBoardBrief({
      decisionCards: signalsBundle.decisionCards,
      decisionStates: states,
      auditLog: auditBundle.entries,
      signals: signalsBundle.signals,
      cloudId: context?.cloudId || 'workspace',
      projectKey: payload?.projectKey || cfg.projectKey || signalsBundle.projects?.[0]?.key || 'DEC',
      spaceId: payload?.spaceId || cfg.spaceId || signalsBundle.spaces?.[0]?.id || '',
      generatedAt: now()
    });
    return { ok: true, ...brief };
  }

  async function updateWorkspaceConfig(payload = {}) {
    const config = await saveWorkspaceConfig(payload, store);
    return { ok: true, workspaceConfig: config };
  }

  async function mcpHandler(req, context = {}) {
    return handleMcpRequest(
      req,
      {
        queryAcmeSignals,
        approveDecisionCard,
        holdDecisionCard,
        listDecisionAuditLog
      },
      context
    );
  }

  async function runMcpRpc(payload = {}, context = {}) {
    const rpcReq = {
      jsonrpc: '2.0',
      id: payload?.id ?? Date.now() % 100000,
      method: payload?.method || 'tools/list',
      params: payload?.params || {}
    };
    const res = await mcpHandler({ body: JSON.stringify(rpcReq) }, context);
    return {
      ok: true,
      request: rpcReq,
      statusCode: res.statusCode,
      response: JSON.parse(res.body)
    };
  }

  return {
    queryAcmeSignals,
    approveDecisionCard,
    holdDecisionCard,
    listDecisionAuditLog,
    seedLiveSample,
    getBootstrap,
    exportBoardBrief,
    updateWorkspaceConfig,
    mcpHandler,
    runMcpRpc
  };
}

const defaultService = createAcmeService();

const resolver = new Resolver();
resolver.define('getBootstrap', ({ payload, context }) => defaultService.getBootstrap(payload, context));
resolver.define('querySignals', ({ payload, context }) => defaultService.queryAcmeSignals(payload, context));
resolver.define('approveDecision', ({ payload, context }) => defaultService.approveDecisionCard(payload, context));
resolver.define('holdDecision', ({ payload, context }) => defaultService.holdDecisionCard(payload, context));
resolver.define('getAuditLog', ({ payload }) => defaultService.listDecisionAuditLog(payload));
resolver.define('exportBoardBrief', ({ payload, context }) => defaultService.exportBoardBrief(payload, context));
resolver.define('saveWorkspaceConfig', ({ payload }) => defaultService.updateWorkspaceConfig(payload));
resolver.define('seedLiveSample', ({ payload, context }) => defaultService.seedLiveSample(payload, context));
resolver.define('runMcpRpc', ({ payload, context }) => defaultService.runMcpRpc(payload, context));
resolver.define('listMcpTools', () => ({ ok: true, tools: MCP_TOOLS, forgeScopes: FORGE_SCOPES }));

export const handler = resolver.getDefinitions();

export const approveDecisionCard = (payload, context) =>
  defaultService.approveDecisionCard(payload, context);

export const holdDecisionCard = (payload, context) =>
  defaultService.holdDecisionCard(payload, context);

export const queryAcmeSignals = (payload, context) =>
  defaultService.queryAcmeSignals(payload, context);

export const listDecisionAuditLog = (payload, context) =>
  defaultService.listDecisionAuditLog(payload, context);

export const mcpHandler = (req, context) => defaultService.mcpHandler(req, context);
