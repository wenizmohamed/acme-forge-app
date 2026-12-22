/**
 * Pure payload & response builders for Atlassian Jira REST API v3,
 * Confluence Cloud REST API v2, Forge KVS Audit Log, and Governance Brief export.
 */

import { FORGE_APP_ID, FORGE_SCOPES } from './catalog.js';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatShortDate(isoTimestamp) {
  const dt = isoTimestamp ? new Date(isoTimestamp) : new Date();
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const m = months[dt.getUTCMonth()] || 'DEC';
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${m} ${d}`;
}

/**
 * Builds deterministic Atlassian Resource Identifier (ARI) references linking
 * the Forge app, source/created Jira issue, and Confluence Decision Record.
 */
export function buildTeamworkGraphLinks({ cloudId, jiraIssueKey, confluencePageId, card }) {
  const siteScope = cloudId || 'workspace';
  const cardId = card?.id || 'DEC-1';
  const links = [
    {
      type: 'forge-app',
      ari: FORGE_APP_ID,
      relation: 'GOVERNED_BY',
      label: 'Decisions Layer & Command Center'
    }
  ];

  if (jiraIssueKey) {
    links.push({
      type: 'jira-issue',
      ari: `ari:cloud:jira:${siteScope}:issue/${jiraIssueKey}`,
      relation: 'DISPATCHED_TO',
      key: jiraIssueKey,
      label: `Jira Execution Issue ${jiraIssueKey}`
    });
  }

  if (confluencePageId) {
    links.push({
      type: 'confluence-page',
      ari: `ari:cloud:confluence:${siteScope}:page/${confluencePageId}`,
      relation: 'DOCUMENTED_IN',
      pageId: String(confluencePageId),
      label: `Confluence Decision Record #${confluencePageId}`
    });
  }

  links.push({
    type: 'decision-lineage',
    ari: `ari:cloud:ecosystem:${siteScope}:decision-lineage/${cardId}${jiraIssueKey ? `/${jiraIssueKey}` : ''}`,
    relation: 'AUDIT_TRAIL',
    label: `Decision Audit Lineage (${cardId})`
  });

  if (Array.isArray(card?.relatedPages)) {
    for (const pg of card.relatedPages) {
      if (pg?.id) {
        links.push({
          type: 'confluence-context',
          ari: `ari:cloud:confluence:${siteScope}:page/${pg.id}`,
          relation: 'INFORMED_BY',
          label: pg.title || `Confluence #${pg.id}`
        });
      }
    }
  }

  return links;
}

export function buildJiraIssuePayload(card, options = {}) {
  const projectKey = (options.projectKey || card?.projectKey || 'DEC').trim().toUpperCase();
  const issueType = options.issueType || card?.jiraIssueType || 'Task';
  const actor = options.actor || 'Workspace User';
  const rationale = options.rationale || 'Approved via Decisions Layer & Command Center.';
  const timestamp = options.timestamp || new Date().toISOString();

  const summary = `[Decision ${card.id}] ${card.title}`;

  const adfDescription = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: `${card.tag || 'DECISION'}: ${card.title}` }]
      },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: card.body || 'Approved from Decisions Layer & Command Center.' }]
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Source Record: ', marks: [{ type: 'strong' }] }, { type: 'text', text: String(card.sourceKey || card.id) }] }]
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Impact / Context: ', marks: [{ type: 'strong' }] }, { type: 'text', text: String(card.impact || 'Tracked execution') }] }]
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Urgency Score: ', marks: [{ type: 'strong' }] }, { type: 'text', text: String(card.conf || `${card.confidence || 0}/100`) }] }]
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Owner: ', marks: [{ type: 'strong' }] }, { type: 'text', text: String(card.ownerTeam || 'Workspace Ops') }] }]
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Approved By: ', marks: [{ type: 'strong' }] }, { type: 'text', text: `${actor} (${timestamp})` }] }]
          },
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rationale: ', marks: [{ type: 'strong' }] }, { type: 'text', text: String(rationale) }] }]
          }
        ]
      }
    ]
  };

  return {
    fields: {
      project: { key: projectKey },
      summary,
      issuetype: { name: issueType },
      labels: Array.from(new Set([...(card.labels || []), 'decision-layer', 'approved'])),
      description: adfDescription
    }
  };
}

export function buildConfluenceDecisionBlock(card, jiraResult = {}, options = {}) {
  const actor = escapeXml(options.actor || 'Workspace User');
  const timestamp = escapeXml(options.timestamp || new Date().toISOString());
  const rationale = escapeXml(options.rationale || 'Approved via Decisions Layer & Command Center.');
  const jiraKey = escapeXml(jiraResult.key || 'PENDING');
  const jiraUrl = jiraResult.browseUrl || jiraResult.url ? escapeXml(jiraResult.browseUrl || jiraResult.url) : '';
  const jiraCell = jiraUrl
    ? `<a href="${jiraUrl}">${jiraKey}</a>`
    : `<code>${jiraKey}</code>`;

  return [
    `<h2>${escapeXml(card.id)} - ${escapeXml(card.title)}</h2>`,
    `<p><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Green</ac:parameter><ac:parameter ac:name="title">APPROVED</ac:parameter></ac:structured-macro> `,
    `<strong>Signal:</strong> ${escapeXml(card.tag || 'DECISION')} | <strong>Urgency:</strong> ${escapeXml(card.conf || `${card.confidence || 0}/100`)} | <strong>Approved:</strong> ${timestamp}</p>`,
    `<p>${escapeXml(card.body || '')}</p>`,
    '<table><tbody>',
    `<tr><th>Impact / Context</th><td>${escapeXml(card.impact || 'Tracked execution')}</td></tr>`,
    `<tr><th>Jira Execution Ticket</th><td>${jiraCell}</td></tr>`,
    `<tr><th>Owner</th><td>${escapeXml(card.ownerTeam || 'Workspace Ops')}</td></tr>`,
    `<tr><th>Approved By</th><td>${actor}</td></tr>`,
    `<tr><th>Rationale</th><td>${rationale}</td></tr>`,
    '</tbody></table>',
    '<hr />'
  ].join('');
}

export function buildConfluenceCreatePagePayload(card, jiraResult = {}, options = {}) {
  const spaceId = String(options.spaceId || '').trim();
  const timestamp = options.timestamp || new Date().toISOString();
  const titleSuffix = jiraResult.key ? ` (${jiraResult.key})` : ` (${formatShortDate(timestamp)})`;
  const title = `Decision Record: ${card.id} - ${card.title}${titleSuffix}`;

  const value = [
    '<p><em>Recorded by Decisions Layer &amp; Command Center (Atlassian Forge).</em></p>',
    buildConfluenceDecisionBlock(card, jiraResult, options)
  ].join('');

  const payload = {
    spaceId,
    status: 'current',
    title,
    body: {
      representation: 'storage',
      value
    }
  };

  if (options.parentId) {
    payload.parentId = String(options.parentId);
  }

  return payload;
}

export function buildConfluenceAppendPagePayload(existingPage, card, jiraResult = {}, options = {}) {
  const currentBody = existingPage?.body?.storage?.value || '';
  const currentVersion = Number(existingPage?.version?.number || 1);
  const appendedBlock = buildConfluenceDecisionBlock(card, jiraResult, options);

  return {
    id: String(existingPage.id),
    status: 'current',
    title: existingPage.title || 'Decision Governance Log',
    body: {
      representation: 'storage',
      value: `${appendedBlock}${currentBody}`
    },
    version: {
      number: currentVersion + 1,
      message: `Logged decision ${card.id}${jiraResult.key ? ` (${jiraResult.key})` : ''}`
    }
  };
}

export function buildAuditEntry({
  card,
  status,
  actor,
  rationale,
  timestamp,
  jiraResult,
  confluenceResult,
  cloudId
}) {
  const ts = timestamp || new Date().toISOString();
  const cleanId = `AUD-${card.id}-${Date.parse(ts) || Date.now()}`;
  const links = buildTeamworkGraphLinks({
    cloudId,
    jiraIssueKey: jiraResult?.key || null,
    confluencePageId: confluenceResult?.id || null,
    card
  });

  return {
    id: cleanId,
    dateLabel: formatShortDate(ts),
    timestamp: ts,
    cardId: card.id,
    tag: card.tag || 'DECISION',
    title: card.title,
    impact: card.impact || 'Tracked execution',
    confidence: card.conf || `${card.confidence || 0}/100`,
    status,
    actor: actor || 'Workspace User',
    rationale: rationale || (status === 'HELD' ? 'Deferred to next review.' : 'Approved via Decisions Layer.'),
    jiraIssueKey: jiraResult?.key || null,
    jiraIssueUrl: jiraResult?.browseUrl || jiraResult?.url || null,
    jiraStatus: jiraResult?.status || (status === 'HELD' ? 'SKIPPED' : 'PENDING'),
    confluencePageId: confluenceResult?.id || null,
    confluencePageUrl: confluenceResult?.webUrl || null,
    confluenceStatus: confluenceResult?.status || (status === 'HELD' ? 'SKIPPED' : 'PENDING'),
    resourceAris: links.map((l) => l.ari)
  };
}

export function buildRovoDecisionCardResponse({
  card,
  status,
  auditEntry,
  jiraResult,
  confluenceResult,
  cloudId
}) {
  const resourceLinks = buildTeamworkGraphLinks({
    cloudId,
    jiraIssueKey: jiraResult?.key || auditEntry?.jiraIssueKey || null,
    confluencePageId: confluenceResult?.id || auditEntry?.confluencePageId || null,
    card
  });

  return {
    ok: true,
    status,
    card: {
      id: card.id,
      tag: card.tag,
      title: card.title,
      urgencyScore: card.conf || `${card.confidence || 0}/100`,
      impact: card.impact,
      ownerTeam: card.ownerTeam
    },
    execution: {
      jira: jiraResult || { status: 'SKIPPED' },
      confluence: confluenceResult || { status: 'SKIPPED' },
      auditLogPersisted: true,
      auditEntryId: auditEntry.id
    },
    resourceLinks,
    summary:
      status === 'APPROVED'
        ? `Approved ${card.id} (${card.title}). Jira: ${jiraResult?.key || jiraResult?.status || 'pending'}. Confluence: ${confluenceResult?.id ? `#${confluenceResult.id}` : confluenceResult?.status || 'skipped'}. Logged in Forge KVS.`
        : `Held ${card.id} (${card.title}) and logged rationale in Jira comment + Forge KVS.`
  };
}

export function buildExecutiveBoardBrief({
  decisionCards = [],
  decisionStates = {},
  auditLog = [],
  signals = {},
  cloudId = 'workspace',
  projectKey = 'DEC',
  spaceId = '',
  generatedAt = new Date().toISOString()
} = {}) {
  const realCards = decisionCards.filter((c) => !c.preview);
  const compiledDecisions = realCards.map((card) => {
    const st = decisionStates[card.id] || {};
    const status = st.status || card.status || 'PENDING';
    const jiraKey = st.jiraIssueKey || card.jiraIssueKey || null;
    const confluencePageId = st.confluencePageId || card.confluencePageId || null;
    const jiraPayload = buildJiraIssuePayload(card, {
      projectKey,
      actor: st.actor || 'Workspace Reviewer',
      rationale: st.rationale || 'Pending decision rationale',
      timestamp: st.updatedAt || generatedAt
    });
    const confluencePayload = buildConfluenceCreatePagePayload(
      card,
      { key: jiraKey || 'PENDING', browseUrl: st.jiraIssueUrl || (jiraKey ? `/browse/${jiraKey}` : '') },
      {
        spaceId,
        actor: st.actor || 'Workspace Reviewer',
        rationale: st.rationale || 'Pending decision rationale',
        timestamp: st.updatedAt || generatedAt
      }
    );
    const resourceLinks = buildTeamworkGraphLinks({
      cloudId,
      jiraIssueKey: jiraKey,
      confluencePageId,
      card
    });

    return {
      id: card.id,
      tag: card.tag,
      title: card.title,
      urgencyScore: card.conf || `${card.confidence || 0}/100`,
      impact: card.impact,
      ownerTeam: card.ownerTeam || 'Workspace Ops',
      status,
      jiraIssueKey: jiraKey,
      jiraIssueUrl: st.jiraIssueUrl || null,
      confluencePageId,
      confluencePageUrl: st.confluencePageUrl || null,
      updatedAt: st.updatedAt || null,
      resourceLinks,
      jiraAdfPayload: jiraPayload,
      confluenceXhtmlPayload: confluencePayload
    };
  });

  const approvedCount = compiledDecisions.filter((d) => d.status === 'APPROVED').length;
  const heldCount = compiledDecisions.filter((d) => d.status === 'HELD').length;
  const pendingCount = compiledDecisions.filter((d) => d.status === 'PENDING').length;

  const jsonPack = {
    schemaVersion: 'decisions-layer.governance-brief/v2',
    generatedAt,
    appId: FORGE_APP_ID,
    runtime: 'nodejs22.x',
    summary: {
      totalCards: compiledDecisions.length,
      approvedCount,
      heldCount,
      pendingCount,
      auditReceiptCount: auditLog.length,
      leastPrivilegeScopeCount: FORGE_SCOPES.length
    },
    workspaceSignals: signals,
    forgeScopes: FORGE_SCOPES,
    decisions: compiledDecisions,
    kvsAuditReceipts: auditLog
  };

  const mdLines = [
    '# Decisions Layer - Live Jira & Confluence Governance Brief',
    '',
    `- **Generated:** ${generatedAt}`,
    `- **Atlassian Forge App ID:** \`${FORGE_APP_ID}\``,
    `- **Runtime:** \`nodejs22.x\` | **Least-Privilege Scopes:** ${FORGE_SCOPES.length} verified`,
    `- **Decision Status:** ${approvedCount} Approved | ${heldCount} Held | ${pendingCount} Pending | ${auditLog.length} Forge KVS Receipts`,
    '',
    '## 1. Live Decision Queue',
    '',
    '| ID | Signal | Decision | Urgency | Status | Artifacts |',
    '| --- | --- | --- | --- | --- | --- |',
    ...compiledDecisions.map((d) => {
      const refs = [d.jiraIssueKey, d.confluencePageId ? `Conf #${d.confluencePageId}` : ''].filter(Boolean).join(' / ') || 'Pending';
      return `| ${d.id} | ${d.tag} | ${d.title} | ${d.urgencyScore} | **${d.status}** | ${refs} |`;
    }),
    '',
    '## 2. Forge KVS Audit Ledger (`decisions:audit-log`)',
    '',
    '| Receipt ID | Date | Card | Status | Jira | Confluence | Rationale |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...auditLog.map((r) => `| \`${r.id || 'AUD'}\` | ${r.dateLabel || 'LIVE'} | ${r.cardId || '-'} | ${r.status || 'LOGGED'} | ${r.jiraIssueKey || '-'} | ${r.confluencePageId ? `#${r.confluencePageId}` : '-'} | ${String(r.rationale || '-').replace(/\|/g, '/')} |`),
    '',
    '## 3. Verified Least-Privilege Forge Scopes (`manifest.yml`)',
    '',
    '| Scope | Product | Access | API Binding |',
    '| --- | --- | --- | --- |',
    ...FORGE_SCOPES.map((sc) => `| \`${sc.scope}\` | ${sc.product} | ${sc.access} | ${sc.api} |`),
    ''
  ];

  return {
    schemaVersion: jsonPack.schemaVersion,
    generatedAt,
    summary: jsonPack.summary,
    json: jsonPack,
    markdown: mdLines.join('\n')
  };
}
