/**
 * Decisions Layer & Command Center — Forge Catalog, Least-Privilege Scopes,
 * Live Signal Aggregator, and MCP Tool JSON Schemas.
 */

export const FORGE_APP_ID = 'ari:cloud:ecosystem::app/1ccdf603-166b-400f-b0d9-6f6dab65f91a';

export const FORGE_SCOPES = [
  {
    scope: 'storage:app',
    product: 'Forge KVS',
    access: 'READ / WRITE',
    api: '@forge/kvs (decisions:audit-log, decisions:card-states, decisions:workspace-config)',
    rationale: 'Persists immutable decision receipts, card statuses, and workspace target config in Atlassian Forge KVS.'
  },
  {
    scope: 'read:jira-work',
    product: 'Jira Cloud',
    access: 'READ',
    api: 'GET /rest/api/3/search/jql, /project/search, /serverInfo',
    rationale: 'Reads live Jira issues, projects, priorities, due dates, and issue links via bounded JQL.'
  },
  {
    scope: 'write:jira-work',
    product: 'Jira Cloud',
    access: 'WRITE',
    api: 'POST /rest/api/3/issue & /issue/{key}/comment (asUser)',
    rationale: 'Creates structured ADF execution issues on approval and posts bi-directional trace comments on source tickets.'
  },
  {
    scope: 'read:page:confluence',
    product: 'Confluence Cloud',
    access: 'READ',
    api: 'GET /wiki/api/v2/pages & /wiki/api/v2/pages/{id}',
    rationale: 'Reads live Confluence strategy briefs for context correlation and reads standing Decision Logs before appending.'
  },
  {
    scope: 'write:page:confluence',
    product: 'Confluence Cloud',
    access: 'WRITE',
    api: 'POST /wiki/api/v2/pages & PUT /wiki/api/v2/pages/{id}',
    rationale: 'Publishes Confluence Decision Records with status macros and clickable Jira links, or appends to a standing log.'
  },
  {
    scope: 'read:space:confluence',
    product: 'Confluence Cloud',
    access: 'READ',
    api: 'GET /wiki/api/v2/spaces',
    rationale: 'Discovers accessible Confluence spaces automatically when no explicit target spaceId is configured.'
  },
  {
    scope: 'read:confluence-content.all',
    product: 'Confluence Cloud',
    access: 'READ',
    api: 'Confluence Global Page & Macro context lookup',
    rationale: 'Allows the Confluence Global Page and embeddable Decisions Layer macro to read workspace content.'
  },
  {
    scope: 'write:confluence-content',
    product: 'Confluence Cloud',
    access: 'WRITE',
    api: 'Confluence Macro & Governance Record storage sync',
    rationale: 'Permits structured storage-format decision governance pages scoped to user-authorized spaces.'
  }
];

export const DECISION_CARDS = [];

export function liveSignals(graph = {}) {
  const issues = graph.issues || [];
  const openIssues = issues.filter((i) => !i.isExecutionArtifact && i.statusCategory !== 'done');
  const pages = graph.pages || [];
  const decisionDocs = pages.filter((p) => p.isDecisionRecord).length;
  const strategyDocs = pages.length - decisionDocs;
  const blocked = openIssues.filter((issue) => issue.blocked).length;
  const overdue = openIssues.filter((issue) => issue.overdue).length;
  const high = openIssues.filter((issue) => /high|highest|critical/i.test(issue.priority || '')).length;
  const cards = graph.cards || [];
  const correlated = cards.filter((c) => !c.preview && Array.isArray(c.relatedPages) && c.relatedPages.length > 0).length;

  return {
    appId: FORGE_APP_ID,
    source: 'jira-confluence',
    issueCount: issues.length,
    openIssueCount: openIssues.length,
    pageCount: pages.length,
    strategyDocCount: strategyDocs,
    decisionRecordCount: decisionDocs,
    blockedCount: blocked,
    overdueCount: overdue,
    highPriorityCount: high,
    correlatedCount: correlated,
    summary: issues.length
      ? `${openIssues.length} active Jira issues (${blocked} blocked, ${overdue} overdue, ${high} high priority) correlated with ${pages.length} Confluence pages (${decisionDocs} decision records).`
      : 'No Jira issues found on this site yet.'
  };
}

export const MCP_TOOLS = [
  {
    name: 'query_decision_signals',
    alias: 'acme_query_signals',
    action: 'query-acme-signals',
    description: 'Read live Jira issues and Confluence pages and return prioritized decision cards with cross-product context.',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: ['all', 'blocked', 'overdue', 'priority', 'strategy', 'budget', 'creative', 'regional', 'fix'],
          description: 'Optional decision category filter.'
        }
      }
    }
  },
  {
    name: 'approve_decision',
    alias: 'acme_approve_decision',
    action: 'approve-decision-card',
    description: 'Approve a decision card: creates a real Jira issue, comments on the source ticket, publishes a Confluence Decision Record, and stores the audit entry in Forge KVS.',
    inputSchema: {
      type: 'object',
      required: ['cardId'],
      properties: {
        cardId: { type: 'string', description: 'Decision card id, usually the source Jira issue key.' },
        projectKey: { type: 'string', description: 'Optional target Jira project key.' },
        spaceId: { type: 'string', description: 'Optional target Confluence space ID.' },
        decisionLogPageId: { type: 'string', description: 'Optional existing Confluence Decision Log page ID to append to.' },
        rationale: { type: 'string', description: 'Decision rationale attached to Jira, Confluence, and Forge KVS.' }
      }
    }
  },
  {
    name: 'hold_decision',
    alias: 'acme_hold_decision',
    action: 'hold-decision-card',
    description: 'Hold a decision card, store the rationale in Forge KVS, and comment on the source Jira issue.',
    inputSchema: {
      type: 'object',
      required: ['cardId'],
      properties: {
        cardId: { type: 'string', description: 'Decision card id, usually the source Jira issue key.' },
        rationale: { type: 'string', description: 'Reason for holding the decision.' }
      }
    }
  },
  {
    name: 'list_decision_audit_log',
    alias: 'acme_get_audit_log',
    action: 'list-decision-audit-log',
    description: 'Return stored Forge KVS audit entries with clickable Jira and Confluence URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 100, description: 'Maximum audit entries to return.' }
      }
    }
  }
];

export function findDecisionCard(cardId, cards = DECISION_CARDS) {
  if (!cardId) return null;
  const normalized = String(cardId).trim().toLowerCase();
  const list = Array.isArray(cards) ? cards : [];
  return (
    list.find((c) => String(c.id).toLowerCase() === normalized) ||
    list.find((c) => String(c.sourceKey || '').toLowerCase() === normalized) ||
    list.find((c) => String(c.title || '').toLowerCase() === normalized) ||
    null
  );
}
