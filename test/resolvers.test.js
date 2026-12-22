import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcmeService } from '../src/index.js';
import {
  createMemoryStore,
  KVS_KEYS,
  appendAuditEntry,
  getAuditLog,
  saveWorkspaceConfig
} from '../src/storage.js';

function createMockAtlassianApi({
  siteUrl = 'https://judge-tenant.atlassian.net',
  jiraKey = 'DEC-501',
  jiraOk = true,
  jiraStatus = 201,
  confluenceSpaceId = '990011',
  confluenceSpacesEmpty = false,
  confluencePageId = '880022',
  existingPage = null
} = {}) {
  const calls = [];

  const mockResponse = (ok, status, data) => ({
    ok,
    status,
    async json() {
      return data;
    }
  });

  const apiClient = {
    asUser() {
      return {
        async requestJira(routeVal, init = {}) {
          const pathStr = String(routeVal?.value ?? routeVal);
          const body = init.body ? JSON.parse(init.body) : null;
          calls.push({ product: 'jira', method: init.method || 'GET', path: pathStr, body });

          if (pathStr.includes('/rest/api/3/serverInfo')) {
            return mockResponse(true, 200, { baseUrl: siteUrl });
          }
          if (pathStr.includes('/rest/api/3/project/search')) {
            return mockResponse(true, 200, {
              values: [{ key: 'LAUNCH', id: '10001', name: 'Launch', self: `${siteUrl}/rest/api/3/project/10001` }]
            });
          }
          if (pathStr.includes('/rest/api/3/search/jql')) {
            // Ensure JQL is strictly bounded (never unbounded "order by updated DESC")
            assert.ok(
              pathStr.includes('project') || pathStr.includes('updated'),
              'JQL query must include a search restriction'
            );
            assert.doesNotMatch(pathStr, /jql=order%20by/i);
            return mockResponse(true, 200, {
              issues: [
                {
                  id: '1',
                  key: 'LAUNCH-9',
                  self: `${siteUrl}/rest/api/3/issue/1`,
                  fields: {
                    summary: 'Launch gate: EU media burst blocked by missing Arabic cut',
                    status: { name: 'Blocked', statusCategory: { key: 'indeterminate' } },
                    priority: { name: 'High' },
                    assignee: { displayName: 'Weni' },
                    labels: ['decision-layer', 'blocked'],
                    duedate: '2026-12-01',
                    issuelinks: [],
                    issuetype: { name: 'Task' },
                    project: { key: 'LAUNCH', name: 'Launch' }
                  }
                }
              ]
            });
          }
          if (pathStr.includes('/rest/api/3/issue/createmeta')) {
            return mockResponse(true, 200, { issueTypes: [{ name: 'Task' }] });
          }
          if (pathStr.includes('/rest/api/3/issue') && pathStr.includes('/comment')) {
            return mockResponse(true, 201, { id: 'c1' });
          }
          if (pathStr.includes('/rest/api/3/issue') && init.method === 'POST') {
            if (!jiraOk) {
              return mockResponse(false, jiraStatus, { errorMessages: ['Project permission denied'] });
            }
            return mockResponse(true, jiraStatus, {
              id: '10501',
              key: jiraKey,
              self: `${siteUrl}/rest/api/3/issue/10501`
            });
          }
          return mockResponse(false, 404, { errorMessages: ['Not mocked'] });
        },
        async requestConfluence(routeVal, init = {}) {
          const pathStr = String(routeVal?.value ?? routeVal);
          const body = init.body ? JSON.parse(init.body) : null;
          calls.push({ product: 'confluence', method: init.method || 'GET', path: pathStr, body });

          if (pathStr.includes('/wiki/api/v2/spaces')) {
            return mockResponse(true, 200, {
              results: confluenceSpacesEmpty ? [] : [{ id: confluenceSpaceId, key: 'LD', name: 'Launch Decisions', type: 'global' }],
              _links: { base: `${siteUrl}/wiki` }
            });
          }
          if (pathStr.includes('/wiki/api/v2/pages/') && (init.method || 'GET') === 'GET') {
            return mockResponse(true, 200, existingPage || {
              id: confluencePageId,
              title: 'Decision Governance Log',
              version: { number: 3 },
              body: { storage: { value: '<p>Previous</p>' } }
            });
          }
          if (pathStr.includes('/wiki/api/v2/pages/') && init.method === 'PUT') {
            return mockResponse(true, 200, {
              id: confluencePageId,
              title: body.title,
              version: { number: body.version.number },
              _links: { webui: `/spaces/LD/pages/${confluencePageId}`, base: `${siteUrl}/wiki` }
            });
          }
          if (pathStr.includes('/wiki/api/v2/pages') && (init.method || 'GET') === 'GET') {
            return mockResponse(true, 200, {
              results: [
                {
                  id: '98344',
                  title: 'Launch decision brief: 15-market media gate',
                  status: 'current',
                  _links: { webui: '/spaces/LD/pages/98344' }
                }
              ],
              _links: { base: `${siteUrl}/wiki` }
            });
          }
          if (pathStr.includes('/wiki/api/v2/pages') && init.method === 'POST') {
            return mockResponse(true, 200, {
              id: confluencePageId,
              spaceId: body.spaceId,
              title: body.title,
              _links: { webui: `/spaces/LD/pages/${confluencePageId}`, base: `${siteUrl}/wiki` }
            });
          }
          return mockResponse(false, 404, { message: 'Not mocked' });
        }
      };
    }
  };

  return { apiClient, calls };
}

test('queryAcmeSignals uses bounded JQL, discovers tenant baseUrl dynamically, and correlates Jira <-> Confluence', async () => {
  const store = createMemoryStore();
  const { apiClient } = createMockAtlassianApi({ siteUrl: 'https://judge-tenant.atlassian.net' });
  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T12:00:00.000Z' });
  const result = await svc.queryAcmeSignals({}, {});
  assert.equal(result.ok, true);
  assert.equal(result.emptyWorkspace, false);
  assert.equal(result.siteUrl, 'https://judge-tenant.atlassian.net');
  const card = result.decisionCards[0];
  assert.equal(card.id, 'LAUNCH-9');
  assert.equal(card.sourceUrl, 'https://judge-tenant.atlassian.net/browse/LAUNCH-9');
  assert.ok(card.relatedPages.length >= 1, 'Expected Confluence brief to correlate with Jira issue');
  assert.equal(card.relatedPages[0].id, '98344');
  assert.ok(card.confidence >= 80, 'Blocked + overdue + high-priority issue should have high urgency score');
});

test('approveDecisionCard writes Jira issue, source comment, Confluence page, and Forge KVS with dynamic tenant URLs', async () => {
  const store = createMemoryStore();
  const { apiClient, calls } = createMockAtlassianApi({
    siteUrl: 'https://judge-tenant.atlassian.net',
    jiraKey: 'LAUNCH-77',
    confluenceSpaceId: '445566',
    confluencePageId: '998877'
  });

  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T12:00:00.000Z' });
  const result = await svc.approveDecisionCard(
    { cardId: 'LAUNCH-9', rationale: 'Cleared Arabic cut for Friday launch' },
    { cloudId: 'site-abc', accountId: 'acct-weni' }
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 'APPROVED');
  assert.equal(result.execution.jira.status, 'CREATED');
  assert.equal(result.execution.jira.key, 'LAUNCH-77');
  assert.equal(result.execution.jira.url, 'https://judge-tenant.atlassian.net/browse/LAUNCH-77');
  assert.equal(result.execution.confluence.status, 'CREATED');
  assert.equal(result.execution.confluence.id, '998877');
  assert.equal(result.execution.confluence.webUrl, 'https://judge-tenant.atlassian.net/wiki/spaces/LD/pages/998877');
  assert.equal(result.sourceComment.status, 'CREATED');

  assert.ok(calls.some((c) => c.product === 'jira' && c.method === 'POST' && c.path.includes('/rest/api/3/issue/LAUNCH-9/comment')));
  assert.ok(calls.some((c) => c.product === 'confluence' && c.method === 'POST' && c.path.includes('/wiki/api/v2/pages')));

  const audit = await store.get(KVS_KEYS.AUDIT_LOG);
  assert.equal(audit[0].cardId, 'LAUNCH-9');
  assert.equal(audit[0].jiraIssueKey, 'LAUNCH-77');
  assert.equal(audit[0].confluencePageId, '998877');
});

test('approveDecisionCard appends to standing Confluence Decision Log page when decisionLogPageId is configured', async () => {
  const store = createMemoryStore();
  await saveWorkspaceConfig({ projectKey: 'LAUNCH', spaceId: '990011', decisionLogPageId: '880022' }, store);
  const { apiClient, calls } = createMockAtlassianApi({ jiraKey: 'LAUNCH-21', confluencePageId: '880022' });
  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T13:00:00.000Z' });
  const res = await svc.approveDecisionCard({ cardId: 'LAUNCH-9' }, { cloudId: 'site-abc' });
  assert.equal(res.execution.confluence.status, 'APPENDED');
  assert.equal(res.execution.confluence.version, 4);
  assert.ok(calls.some((call) => call.product === 'confluence' && call.method === 'PUT'));
});

test('holdDecisionCard skips issue creation, posts Jira comment, and persists HELD status to Forge KVS', async () => {
  const store = createMemoryStore();
  const { apiClient, calls } = createMockAtlassianApi();
  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T14:00:00.000Z' });

  const res = await svc.holdDecisionCard({
    cardId: 'LAUNCH-9',
    rationale: 'Wait for Friday finance review'
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'HELD');
  assert.equal(res.sourceComment.status, 'CREATED');
  assert.equal(calls.some((call) => call.method === 'POST' && call.path === '/rest/api/3/issue'), false);

  const logRes = await svc.listDecisionAuditLog({ limit: 10 });
  assert.equal(logRes.entries[0].cardId, 'LAUNCH-9');
  assert.equal(logRes.entries[0].status, 'HELD');
});

test('holdDecisionCard returns error for unknown decision card without mutating KVS', async () => {
  const store = createMemoryStore();
  const { apiClient } = createMockAtlassianApi();
  const svc = createAcmeService({ apiClient, store });

  const res = await svc.holdDecisionCard({ cardId: 'MISSING-999' });
  assert.equal(res.ok, false);
  assert.match(res.error, /Unknown decision card/);
  assert.equal(await store.get(KVS_KEYS.DECISION_STATES), undefined);
});

test('approveDecisionCard handles Jira HTTP error and missing Confluence space gracefully', async () => {
  const store = createMemoryStore();
  const { apiClient } = createMockAtlassianApi({
    jiraOk: false,
    jiraStatus: 403,
    confluenceSpacesEmpty: true
  });
  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T14:00:00.000Z' });

  const res = await svc.approveDecisionCard({ cardId: 'LAUNCH-9' }, { cloudId: 'site-err' });
  assert.equal(res.ok, true);
  assert.equal(res.execution.jira.status, 'ERROR');
  assert.equal(res.execution.jira.httpStatus, 403);
  assert.equal(res.execution.confluence.status, 'SKIPPED_NO_SPACE');
  assert.equal(res.execution.auditLogPersisted, true);
});

test('getBootstrap, runMcpRpc, and exportBoardBrief reflect persisted KVS states and 8 Forge scopes', async () => {
  const store = createMemoryStore();
  const { apiClient } = createMockAtlassianApi({ jiraKey: 'LAUNCH-88', confluencePageId: '112233' });
  const svc = createAcmeService({ apiClient, store, now: () => '2026-12-22T15:00:00.000Z' });

  await svc.approveDecisionCard({ cardId: 'LAUNCH-9' }, { cloudId: 'site-xyz' });
  await svc.holdDecisionCard({ cardId: 'LAUNCH-9', rationale: 'Pending review' }, { cloudId: 'site-xyz' });

  const boot = await svc.getBootstrap({}, { cloudId: 'site-xyz' });
  assert.equal(boot.ok, true);
  assert.equal(boot.mode, 'FORGE_LIVE');
  assert.equal(boot.mcpTools.length, 4);
  assert.equal(boot.forgeScopes.length, 8);
  assert.equal(boot.projects.length, 1);
  assert.equal(boot.spaces.length, 1);
  const card = boot.decisionCards.find((c) => c.id === 'LAUNCH-9');
  assert.equal(card.status, 'HELD');

  const rpc = await svc.runMcpRpc({ method: 'tools/call', params: { name: 'approve_decision', arguments: {} } });
  assert.equal(rpc.response.error.code, -32602);

  const brief = await svc.exportBoardBrief({}, { cloudId: 'site-xyz' });
  assert.match(brief.markdown, /LAUNCH-9/);
  assert.equal(brief.summary.leastPrivilegeScopeCount, 8);
});

test('KVS storage helpers deduplicate audit entries, cap at 100 entries, and normalize workspace config', async () => {
  const store = createMemoryStore();
  const cfg = await saveWorkspaceConfig({ projectKey: '  revops  ', spaceId: ' 4021 ', defaultIssueType: 'Story' }, store);
  assert.equal(cfg.projectKey, 'REVOPS');
  assert.equal(cfg.spaceId, '4021');
  assert.equal(cfg.defaultIssueType, 'Story');

  await appendAuditEntry({ id: 'AUD-DUP', cardId: 'DEC-1', status: 'APPROVED' }, store);
  await appendAuditEntry({ id: 'AUD-DUP', cardId: 'DEC-1', status: 'APPROVED' }, store);
  const log = await getAuditLog(store, { limit: 100 });
  assert.equal(log.filter((e) => e.id === 'AUD-DUP').length, 1);

  for (let i = 0; i < 110; i++) {
    await appendAuditEntry({ id: `AUD-CAP-${i}`, cardId: 'DEC-1', status: 'APPROVED' }, store);
  }
  const capped = await getAuditLog(store, { limit: 200 });
  assert.equal(capped.length, 100);
});
