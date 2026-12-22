import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJiraIssuePayload,
  buildConfluenceDecisionBlock,
  buildConfluenceCreatePagePayload,
  buildConfluenceAppendPagePayload,
  buildAuditEntry,
  buildRovoDecisionCardResponse,
  buildTeamworkGraphLinks,
  buildExecutiveBoardBrief
} from '../src/builders.js';

const SAMPLE_CARDS = [
  {
    id: 'DEC-1',
    sourceKey: 'DEC-1',
    tag: 'BLOCKED',
    title: 'Launch gate: EU media burst blocked by missing Arabic cut',
    body: 'Arabic CTV cut is missing sign-off before Friday go-live.',
    impact: 'Unblocks downstream launch path',
    conf: '95/100',
    confidence: 95,
    ownerTeam: 'Launch Ops',
    jiraIssueType: 'Task',
    labels: ['decision-layer', 'blocked'],
    relatedPages: [{ id: '98344', title: 'Launch decision brief: 15-market media gate' }]
  },
  {
    id: 'DEC-2',
    sourceKey: 'DEC-2',
    tag: 'OVERDUE',
    title: 'Reallocate 40000 EUR from display to search before Friday',
    body: 'Display CPA is over cap while search carries conversion volume.',
    impact: 'Past due 2026-12-21',
    conf: '85/100',
    confidence: 85,
    ownerTeam: 'Growth Media',
    jiraIssueType: 'Task',
    labels: ['decision-layer', 'budget'],
    relatedPages: []
  }
];

test('buildJiraIssuePayload produces valid Jira Cloud REST API v3 ADF document', () => {
  const payload = buildJiraIssuePayload(SAMPLE_CARDS[0], {
    projectKey: 'dec',
    actor: 'Launch Lead',
    rationale: 'Approved in weekly launch sync',
    timestamp: '2026-12-22T12:00:00.000Z'
  });

  assert.equal(payload.fields.project.key, 'DEC');
  assert.equal(payload.fields.issuetype.name, 'Task');
  assert.match(payload.fields.summary, /^\[Decision DEC-1\]/);
  assert.ok(payload.fields.labels.includes('decision-layer'));
  assert.ok(payload.fields.labels.includes('approved'));
  assert.equal(payload.fields.description.type, 'doc');
  assert.equal(payload.fields.description.version, 1);
  assert.equal(payload.fields.description.content[0].type, 'heading');
  assert.equal(payload.fields.description.content[2].type, 'bulletList');
});

test('buildConfluenceCreatePagePayload produces valid Confluence REST API v2 storage XHTML', () => {
  const payload = buildConfluenceCreatePagePayload(
    SAMPLE_CARDS[1],
    { key: 'DEC-12', browseUrl: 'https://example.atlassian.net/browse/DEC-12' },
    { spaceId: '65870', actor: 'Growth Director', timestamp: '2026-12-22T12:00:00.000Z' }
  );

  assert.equal(payload.spaceId, '65870');
  assert.equal(payload.status, 'current');
  assert.equal(payload.parentId, undefined);
  assert.match(payload.title, /DEC-2/);
  assert.match(payload.title, /DEC-12/);
  assert.equal(payload.body.representation, 'storage');
  assert.match(payload.body.value, /ac:structured-macro ac:name="status"/);
  assert.match(payload.body.value, /https:\/\/example\.atlassian\.net\/browse\/DEC-12/);
});

test('buildConfluenceCreatePagePayload attaches parentId when provided and escapes XML entities', () => {
  const xssCard = {
    ...SAMPLE_CARDS[0],
    title: 'Shift <budget> & "search" \'now\'',
    body: 'Verify <script>alert(1)</script> escaping'
  };
  const payload = buildConfluenceCreatePagePayload(
    xssCard,
    { key: 'DEC-19' },
    { spaceId: '111', parentId: '4021000', actor: 'Ops & Finance', rationale: 'Safe <xml>' }
  );

  assert.equal(payload.parentId, '4021000');
  assert.doesNotMatch(payload.body.value, /<script>/);
  assert.match(payload.body.value, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(payload.body.value, /Ops &amp; Finance/);
});

test('buildConfluenceAppendPagePayload increments page version and prepends new record', () => {
  const existing = {
    id: '555123',
    title: 'Decision Governance Log',
    version: { number: 7 },
    body: { storage: { value: '<p>Earlier records</p>' } }
  };
  const payload = buildConfluenceAppendPagePayload(
    existing,
    SAMPLE_CARDS[1],
    { key: 'DEC-20' },
    { actor: 'Regional Lead', timestamp: '2026-12-22T12:15:00.000Z' }
  );

  assert.equal(payload.id, '555123');
  assert.equal(payload.version.number, 8);
  assert.match(payload.body.value, /DEC-2/);
  assert.ok(payload.body.value.endsWith('<p>Earlier records</p>'));
});

test('buildTeamworkGraphLinks and buildRovoDecisionCardResponse include Forge, Jira, Confluence, and Context ARIs', () => {
  const card = SAMPLE_CARDS[0];
  const links = buildTeamworkGraphLinks({
    cloudId: 'cloud-123',
    jiraIssueKey: 'DEC-30',
    confluencePageId: '777888',
    card
  });

  const types = links.map((l) => l.type);
  assert.ok(types.includes('forge-app'));
  assert.ok(types.includes('jira-issue'));
  assert.ok(types.includes('confluence-page'));
  assert.ok(types.includes('decision-lineage'));
  assert.ok(types.includes('confluence-context'));

  assert.ok(links.some((l) => l.ari === 'ari:cloud:jira:cloud-123:issue/DEC-30'));
  assert.ok(links.some((l) => l.ari === 'ari:cloud:confluence:cloud-123:page/777888'));
  assert.ok(links.some((l) => l.ari === 'ari:cloud:confluence:cloud-123:page/98344'));

  const auditEntry = buildAuditEntry({
    card,
    status: 'APPROVED',
    actor: 'Exec',
    jiraResult: { status: 'CREATED', key: 'DEC-30' },
    confluenceResult: { status: 'CREATED', id: '777888' },
    cloudId: 'cloud-123',
    timestamp: '2026-12-22T10:00:00.000Z'
  });

  const rovoCard = buildRovoDecisionCardResponse({
    card,
    status: 'APPROVED',
    auditEntry,
    jiraResult: { status: 'CREATED', key: 'DEC-30' },
    confluenceResult: { status: 'CREATED', id: '777888' },
    cloudId: 'cloud-123'
  });

  assert.equal(rovoCard.ok, true);
  assert.equal(rovoCard.status, 'APPROVED');
  assert.equal(rovoCard.execution.auditLogPersisted, true);
  assert.match(rovoCard.summary, /DEC-30/);
  assert.match(rovoCard.summary, /#777888/);
});

test('buildAuditEntry records HELD status with skipped artifacts', () => {
  const entry = buildAuditEntry({
    card: SAMPLE_CARDS[1],
    status: 'HELD',
    actor: 'Finance Lead',
    rationale: 'Deferred to Thursday review',
    jiraResult: { status: 'SKIPPED' },
    confluenceResult: { status: 'SKIPPED' },
    cloudId: 'site-99',
    timestamp: '2026-12-22T10:00:00.000Z'
  });

  assert.equal(entry.status, 'HELD');
  assert.equal(entry.jiraIssueKey, null);
  assert.equal(entry.confluencePageId, null);
  assert.equal(entry.jiraStatus, 'SKIPPED');
  assert.equal(entry.confluenceStatus, 'SKIPPED');
  assert.ok(entry.resourceAris.some((e) => e.includes('decision-lineage/DEC-2')));
});

test('buildConfluenceDecisionBlock renders code fallback when browseUrl is absent', () => {
  const html = buildConfluenceDecisionBlock(SAMPLE_CARDS[0], { key: 'DEC-404' }, { timestamp: '2026-12-22T10:00:00.000Z' });
  assert.match(html, /<code>DEC-404<\/code>/);
  assert.match(html, /DEC-1/);
});

test('buildExecutiveBoardBrief compiles markdown and json governance packs with scopes and audit receipts', () => {
  const audit = [
    { id: 'AUD-1', dateLabel: 'DEC 22', cardId: 'DEC-1', status: 'APPROVED', jiraIssueKey: 'DEC-10', confluencePageId: '98400', rationale: 'Cleared launch gate' }
  ];
  const brief = buildExecutiveBoardBrief({
    decisionCards: SAMPLE_CARDS,
    decisionStates: {
      'DEC-1': { status: 'APPROVED', jiraIssueKey: 'DEC-10', confluencePageId: '98400', updatedAt: '2026-12-22T11:00:00.000Z' },
      'DEC-2': { status: 'HELD', rationale: 'Wait for finance', updatedAt: '2026-12-22T11:05:00.000Z' }
    },
    auditLog: audit,
    signals: { issueCount: 2, pageCount: 2 },
    cloudId: 'site-board',
    generatedAt: '2026-12-22T12:00:00.000Z'
  });

  assert.equal(brief.schemaVersion, 'decisions-layer.governance-brief/v2');
  assert.equal(brief.summary.approvedCount, 1);
  assert.equal(brief.summary.heldCount, 1);
  assert.equal(brief.summary.pendingCount, 0);
  assert.equal(brief.summary.leastPrivilegeScopeCount, 8);
  assert.equal(brief.json.decisions.length, 2);
  assert.match(brief.markdown, /# Decisions Layer - Live Jira & Confluence Governance Brief/);
  assert.match(brief.markdown, /DEC-10/);
  assert.match(brief.markdown, /storage:app/);
});
