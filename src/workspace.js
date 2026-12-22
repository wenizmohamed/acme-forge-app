/**
 * Real Jira + Confluence workspace context engine.
 * - Uses bounded JQL on /rest/api/3/search/jql (never unbounded, never removed /search).
 * - Resolves live site baseUrl dynamically on any Atlassian site (zero hardcoded tenant domains).
 * - Correlates Jira issues <-> Confluence pages automatically and computes explainable urgency scores.
 * - Writes real Jira REST v3 ADF issues, source issue comments, and Confluence REST v2 Decision Records.
 */

import api, { route } from '@forge/api';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'are', 'was',
  'were', 'not', 'but', 'all', 'has', 'have', 'had', 'will', 'can', 'need',
  'needs', 'before', 'after', 'while', 'when', 'from', 'decision', 'record',
  'approved', 'execution', 'issue', 'page', 'note', 'brief', 'live', 'work',
  'template', 'home', 'software', 'development', 'decisions', 'launch'
]);

export function adfToText(node, depth = 0) {
  if (!node || depth > 8) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  const children = Array.isArray(node.content)
    ? node.content.map((child) => adfToText(child, depth + 1)).join(' ')
    : '';
  return children.replace(/\s+/g, ' ').trim();
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export function extractOrigin(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return '';
  const match = urlStr.trim().match(/^(https?:\/\/[^/]+)/i);
  return match ? match[1].replace(/\/$/, '') : '';
}

function siteBase(context = {}, fallbackOrigin = '') {
  const fromCtx = extractOrigin(context?.siteUrl || '');
  if (fromCtx) return fromCtx;
  return extractOrigin(fallbackOrigin || '');
}

export function issueUrl(key, base = '') {
  if (!key) return null;
  const clean = extractOrigin(base);
  return clean ? `${clean}/browse/${key}` : `/browse/${key}`;
}

export function pageUrl(webui, base = '') {
  if (!webui) return null;
  if (String(webui).startsWith('http')) return webui;
  const path = String(webui).startsWith('/') ? webui : `/${webui}`;
  const wikiPath = path.startsWith('/wiki') ? path : `/wiki${path}`;
  const clean = extractOrigin(base);
  return clean ? `${clean}${wikiPath}` : wikiPath;
}

function isOverdue(due) {
  if (!due) return false;
  const stamp = Date.parse(due);
  if (Number.isNaN(stamp)) return false;
  return stamp < Date.now() - 12 * 60 * 60 * 1000;
}

function priorityRank(name) {
  const value = String(name || '').toLowerCase();
  if (value.includes('highest') || value.includes('critical')) return 0;
  if (value.includes('high')) return 1;
  if (value.includes('medium')) return 2;
  return 3;
}

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
  );
}

export function isDecisionRecordPage(title) {
  return /^decision record[:\s]/i.test(String(title || '').trim());
}

export function isGeneratedExecutionIssue(summary, labels = []) {
  const s = String(summary || '').trim();
  const hasLabel = Array.isArray(labels) && labels.includes('approved') && labels.includes('decision-layer');
  return /^\[(ACME )?Decision\b/i.test(s) || /^Approved execution:/i.test(s) || hasLabel;
}

export function normalizeIssue(raw, base = '') {
  const fields = raw?.fields || {};
  const links = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];
  const blockers = links
    .map((link) => link.inwardIssue || link.outwardIssue)
    .filter(Boolean)
    .map((issue) => issue.key)
    .filter(Boolean);
  const status = fields.status?.name || 'Unknown';
  const statusCategory = fields.status?.statusCategory?.key || '';
  const labels = Array.isArray(fields.labels) ? fields.labels : [];
  const blocked =
    /block/i.test(status) ||
    labels.some((label) => /block/i.test(label)) ||
    links.some((link) => /block/i.test(link.type?.name || '') || /block/i.test(link.type?.inward || ''));
  const origin = base || extractOrigin(raw?.self || '');
  return {
    id: raw.id,
    key: raw.key,
    projectKey: fields.project?.key || String(raw.key || '').split('-')[0] || '',
    projectName: fields.project?.name || '',
    summary: fields.summary || raw.key,
    status,
    statusCategory,
    priority: fields.priority?.name || 'None',
    assignee: fields.assignee?.displayName || 'Unassigned',
    labels,
    dueDate: fields.duedate || null,
    updated: fields.updated || null,
    overdue: statusCategory !== 'done' && isOverdue(fields.duedate),
    blocked,
    blockers,
    issueType: fields.issuetype?.name || 'Task',
    isExecutionArtifact: isGeneratedExecutionIssue(fields.summary, labels),
    url: issueUrl(raw.key, origin),
    description: adfToText(fields.description).slice(0, 600)
  };
}

/**
 * Correlates a Jira issue with matching Confluence pages (strategy briefs + decision records)
 * and computes a transparent, deterministic urgency score from live workspace fields.
 */
export function matchRelatedPages(issue, pages = []) {
  const keyLower = String(issue.key || '').toLowerCase();
  const issueTokens = tokenize(`${issue.summary} ${issue.description} ${(issue.labels || []).join(' ')}`);
  const matches = [];
  for (const page of pages) {
    const titleLower = String(page.title || '').toLowerCase();
    const directKeyHit = keyLower && titleLower.includes(keyLower);
    const pageTokens = tokenize(page.title);
    const shared = [...issueTokens].filter((t) => pageTokens.has(t));
    if (directKeyHit || shared.length >= 2 || (shared.length === 1 && (issue.labels || []).some((l) => l.toLowerCase() === shared[0]))) {
      matches.push({
        id: page.id,
        title: page.title,
        spaceName: page.spaceName,
        url: page.url,
        isDecisionRecord: isDecisionRecordPage(page.title),
        matchReason: directKeyHit ? `References ${issue.key}` : `Shared context: ${shared.slice(0, 3).join(', ')}`
      });
    }
  }
  return matches;
}

export function scoreIssueDecision(issue, relatedPages = []) {
  let score = 35;
  const evidence = [];
  const hasDecisionDoc = relatedPages.some((p) => p.isDecisionRecord);

  if (issue.blocked) {
    score += 34;
    evidence.push({
      code: 'BLOCKED',
      points: 34,
      tone: 'danger',
      detail: issue.blockers.length ? `Blocked by ${issue.blockers.join(', ')}` : 'Flagged blocked in Jira'
    });
  }
  if (issue.overdue) {
    score += 24;
    evidence.push({
      code: 'OVERDUE',
      points: 24,
      tone: 'warn',
      detail: `Past due date (${issue.dueDate})`
    });
  }
  const prio = String(issue.priority || '').toLowerCase();
  if (prio.includes('highest') || prio.includes('critical')) {
    score += 22;
    evidence.push({ code: 'CRITICAL_PRIO', points: 22, tone: 'danger', detail: `Priority: ${issue.priority}` });
  } else if (prio.includes('high')) {
    score += 16;
    evidence.push({ code: 'HIGH_PRIO', points: 16, tone: 'warn', detail: `Priority: ${issue.priority}` });
  } else if (prio.includes('medium')) {
    score += 8;
    evidence.push({ code: 'MED_PRIO', points: 8, tone: 'neutral', detail: `Priority: ${issue.priority}` });
  }
  if (!hasDecisionDoc) {
    score += 10;
    evidence.push({ code: 'NO_DECISION_DOC', points: 10, tone: 'info', detail: 'No Confluence decision record linked yet' });
  } else {
    evidence.push({ code: 'DOC_LINKED', points: 0, tone: 'ok', detail: 'Confluence decision record on file' });
  }
  if (issue.assignee === 'Unassigned') {
    score += 6;
    evidence.push({ code: 'UNASSIGNED', points: 6, tone: 'neutral', detail: 'No Jira owner assigned' });
  }
  if (relatedPages.some((p) => !p.isDecisionRecord)) {
    evidence.push({
      code: 'CONTEXT_BRIEF',
      points: 0,
      tone: 'ok',
      detail: `Matched brief: ${relatedPages.find((p) => !p.isDecisionRecord).title}`
    });
  }
  return {
    score: Math.max(20, Math.min(98, score)),
    hasDecisionDoc,
    evidence
  };
}

export function issueToCard(issue, pages = []) {
  const relatedPages = matchRelatedPages(issue, pages);
  const { score, hasDecisionDoc, evidence } = scoreIssueDecision(issue, relatedPages);
  const tone = issue.blocked ? '#C9372C' : issue.overdue ? '#CF9F02' : '#0C66E4';
  const tag = issue.blocked ? 'BLOCKED' : issue.overdue ? 'OVERDUE' : String(issue.priority || 'PRIORITY').toUpperCase();
  const category = issue.blocked ? 'blocked' : issue.overdue ? 'overdue' : 'priority';
  const reasons = [];
  if (issue.blocked) reasons.push(issue.blockers.length ? `blocked by ${issue.blockers.join(', ')}` : 'flagged blocked');
  if (issue.overdue) reasons.push(`overdue since ${issue.dueDate}`);
  if (issue.priority && issue.priority !== 'None') reasons.push(`${issue.priority} priority`);
  reasons.push(`status ${issue.status}`);
  reasons.push(`owner ${issue.assignee}`);

  return {
    id: issue.key,
    sourceKey: issue.key,
    sourceUrl: issue.url,
    projectKey: issue.projectKey,
    tag,
    category,
    tone,
    confidence: score,
    conf: `${score}/100`,
    title: issue.summary,
    body: issue.description
      ? `${issue.description} (${issue.key}: ${reasons.join(' · ')})`
      : `${issue.key} is ${reasons.join(', ')}.`,
    impact: issue.blocked
      ? 'Unblocks downstream launch path'
      : issue.overdue
        ? `Past due ${issue.dueDate} · needs sign-off`
        : hasDecisionDoc
          ? 'Linked decision record exists'
          : 'Needs formal Jira + Confluence decision record',
    ownerTeam: issue.assignee,
    jiraIssueType: issue.issueType,
    jiraPriority: issue.priority,
    dueDate: issue.dueDate,
    issueStatus: issue.status,
    labels: ['decision-layer', ...(issue.labels || [])].slice(0, 6),
    relatedPages,
    hasDecisionDoc,
    evidence,
    source: 'jira',
    preview: false
  };
}

export function pageToCard(page, issues = []) {
  const pageTokens = tokenize(page.title);
  const linkedIssues = issues
    .filter((iss) => {
      const t = tokenize(`${iss.summary} ${iss.description}`);
      const shared = [...pageTokens].filter((w) => t.has(w));
      return shared.length >= 2 || String(page.title || '').toLowerCase().includes(String(iss.key || '').toLowerCase());
    })
    .map((iss) => ({ key: iss.key, summary: iss.summary, url: iss.url, status: iss.status }));

  const score = linkedIssues.length > 0 ? 72 : 58;
  return {
    id: `PAGE-${page.id}`,
    sourcePageId: page.id,
    sourceUrl: page.url,
    spaceId: page.spaceId,
    spaceName: page.spaceName,
    tag: 'CONFLUENCE BRIEF',
    category: 'strategy',
    tone: '#6E5DC6',
    confidence: score,
    conf: `${score}/100`,
    title: page.title,
    body: linkedIssues.length
      ? `Confluence brief in ${page.spaceName || 'workspace'} correlated with ${linkedIssues.map((i) => i.key).join(', ')}. Approve to dispatch a tracked Jira execution ticket and decision record.`
      : `Confluence brief in ${page.spaceName || 'workspace'} with no linked execution ticket yet. Approve to create a Jira issue and formal decision record.`,
    impact: linkedIssues.length
      ? `Correlated with ${linkedIssues.length} Jira issue${linkedIssues.length === 1 ? '' : 's'}`
      : 'Turns strategy doc into tracked Jira execution',
    ownerTeam: page.spaceName || 'Confluence',
    jiraIssueType: 'Task',
    labels: ['decision-layer', 'confluence'],
    relatedPages: [{ id: page.id, title: page.title, spaceName: page.spaceName, url: page.url, isDecisionRecord: false, matchReason: 'Source Confluence page' }],
    linkedIssues,
    hasDecisionDoc: false,
    evidence: [
      { code: 'CONFLUENCE_BRIEF', points: 58, tone: 'info', detail: `Space: ${page.spaceName || page.spaceKey || page.spaceId}` },
      linkedIssues.length
        ? { code: 'JIRA_MATCH', points: 14, tone: 'ok', detail: `Correlated with ${linkedIssues.map((i) => i.key).join(', ')}` }
        : { code: 'UNTRACKED_DOC', points: 0, tone: 'warn', detail: 'No Jira execution ticket linked yet' }
    ],
    source: 'confluence',
    preview: false
  };
}

export function previewCards() {
  return [
    {
      id: 'PREVIEW-1',
      tag: 'EMPTY SITE',
      category: 'preview',
      tone: '#626F86',
      confidence: 0,
      conf: 'empty',
      title: 'No live Jira issues found on this site yet',
      body: 'Click "Seed Live Sample Project" above to create 4 real multi-market launch Jira issues and 2 Confluence decision briefs in your first writable project and space.',
      impact: 'Ready to seed live workspace data',
      ownerTeam: 'Workspace',
      relatedPages: [],
      evidence: [{ code: 'EMPTY_SITE', points: 0, tone: 'neutral', detail: 'Zero Jira issues returned by bounded JQL search' }],
      preview: true,
      labels: ['preview']
    }
  ];
}

export async function discoverSiteBaseUrl(apiClient = api, context = {}) {
  const fromCtx = siteBase(context);
  if (fromCtx) return fromCtx;
  try {
    const res = await apiClient.asUser().requestJira(route`/rest/api/3/serverInfo`, {
      headers: { Accept: 'application/json' }
    });
    if (res.ok) {
      const data = await readJson(res);
      const origin = extractOrigin(data.baseUrl || '');
      if (origin) return origin;
    }
  } catch {
    // Fallback to resource self/_links origins
  }
  return '';
}

export async function listJiraProjects(apiClient = api) {
  try {
    const res = await apiClient.asUser().requestJira(route`/rest/api/3/project/search?maxResults=25`, {
      headers: { Accept: 'application/json' }
    });
    const data = await readJson(res);
    if (!res.ok) {
      return { ok: false, projects: [], origin: '', error: data.errorMessages?.join('; ') || `Jira projects HTTP ${res.status}` };
    }
    const projects = (data.values || []).map((p) => ({
      key: p.key,
      id: String(p.id),
      name: p.name,
      projectTypeKey: p.projectTypeKey || '',
      origin: extractOrigin(p.self || '')
    }));
    return { ok: true, projects, origin: projects.find((p) => p.origin)?.origin || '' };
  } catch (err) {
    return { ok: false, projects: [], origin: '', error: String(err?.message || err) };
  }
}

export async function searchJiraIssues(apiClient = api, context = {}) {
  const fields = 'summary,status,priority,assignee,labels,duedate,updated,issuelinks,issuetype,description,project';
  // Jira Cloud /rest/api/3/search/jql strictly requires a bounded JQL clause.
  const queries = [
    'project is not EMPTY ORDER BY updated DESC',
    'updated >= -365d ORDER BY updated DESC'
  ];

  let res = null;
  let data = {};
  for (const jql of queries) {
    res = await apiClient.asUser().requestJira(
      route`/rest/api/3/search/jql?jql=${jql}&maxResults=30&fields=${fields}`,
      { headers: { Accept: 'application/json' } }
    );
    data = await readJson(res);
    if (res.ok) break;
  }

  if (!res || !res.ok) {
    return {
      ok: false,
      status: res?.status || 500,
      issues: [],
      origin: '',
      error: data.errorMessages?.join('; ') || `Jira search HTTP ${res?.status || 'ERR'}`
    };
  }

  const rawIssues = data.issues || data.values || [];
  const discoveredOrigin = siteBase(context, rawIssues.find((i) => i.self)?.self || '');
  const issues = rawIssues.map((issue) => normalizeIssue(issue, discoveredOrigin));
  issues.sort((a, b) => {
    if (a.isExecutionArtifact !== b.isExecutionArtifact) return a.isExecutionArtifact ? 1 : -1;
    if (a.blocked !== b.blocked) return a.blocked ? -1 : 1;
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    return priorityRank(a.priority) - priorityRank(b.priority);
  });
  return { ok: true, status: res.status, issues, origin: discoveredOrigin };
}

export async function listConfluencePages(apiClient = api, context = {}) {
  const spacesRes = await apiClient.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=15`, {
    headers: { Accept: 'application/json' }
  });
  const spacesData = await readJson(spacesRes);
  if (!spacesRes.ok) {
    return {
      ok: false,
      status: spacesRes.status,
      spaces: [],
      pages: [],
      origin: '',
      error: spacesData.message || `Confluence spaces HTTP ${spacesRes.status}`
    };
  }

  const discoveredOrigin = siteBase(context, spacesData._links?.base || '');
  const spaces = (spacesData.results || []).map((space) => ({
    id: String(space.id),
    key: space.key,
    name: space.name,
    type: space.type
  }));

  // Prefer global/team spaces first, then others
  const orderedSpaces = [...spaces].sort((a, b) => {
    const rank = (t) => (t === 'global' ? 0 : t === 'personal' ? 2 : 1);
    return rank(a.type) - rank(b.type);
  });

  const pages = [];
  for (const space of orderedSpaces.slice(0, 5)) {
    const pageRes = await apiClient.asUser().requestConfluence(
      route`/wiki/api/v2/pages?space-id=${space.id}&limit=10&sort=-modified-date`,
      { headers: { Accept: 'application/json' } }
    );
    const pageData = await readJson(pageRes);
    if (!pageRes.ok) continue;
    const pageBase = discoveredOrigin || extractOrigin(pageData._links?.base || '');
    for (const page of pageData.results || []) {
      pages.push({
        id: String(page.id),
        title: page.title,
        spaceId: space.id,
        spaceKey: space.key,
        spaceName: space.name,
        spaceType: space.type,
        status: page.status,
        isDecisionRecord: isDecisionRecordPage(page.title),
        url: pageUrl(page._links?.webui || `/pages/${page.id}`, pageBase)
      });
    }
  }
  return { ok: true, spaces, pages, origin: discoveredOrigin };
}

export async function resolveWritableProject(apiClient = api, preferredKey) {
  const { projects, error } = await listJiraProjects(apiClient);
  if (preferredKey) {
    const match = projects.find((project) => project.key === String(preferredKey).toUpperCase());
    if (match) return match;
  }
  const first = projects[0];
  if (!first?.key) {
    return { error: error || 'No Jira project is visible on this site.' };
  }
  return first;
}

export async function resolveIssueTypeName(apiClient = api, projectKey, preferred = 'Task') {
  try {
    const res = await apiClient.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, {
      headers: { Accept: 'application/json' }
    });
    const data = await readJson(res);
    const types = data.issueTypes || data.values || [];
    const names = types.map((type) => type.name).filter(Boolean);
    const wanted = names.find((name) => name.toLowerCase() === String(preferred).toLowerCase());
    return wanted || names.find((name) => /task/i.test(name)) || names[0] || 'Task';
  } catch {
    return preferred || 'Task';
  }
}

export async function resolveWritableSpace(apiClient = api, preferredId) {
  const res = await apiClient.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=25`, {
    headers: { Accept: 'application/json' }
  });
  const data = await readJson(res);
  const spaces = data.results || [];
  const origin = extractOrigin(data._links?.base || '');
  if (preferredId) {
    const match = spaces.find((space) => String(space.id) === String(preferredId));
    if (match) return { id: String(match.id), key: match.key, name: match.name, origin };
  }
  const writable =
    spaces.find((space) => space.type === 'global') ||
    spaces.find((space) => space.type !== 'personal') ||
    spaces[0];
  if (!writable?.id) return { error: data.message || 'No Confluence space is visible on this site.' };
  return { id: String(writable.id), key: writable.key, name: writable.name, origin };
}

export async function createIssue(apiClient, { projectKey, issueType, summary, descriptionAdf, labels, dueDate, priorityName }) {
  const fields = {
    project: { key: projectKey },
    summary: String(summary).slice(0, 240),
    issuetype: { name: issueType },
    labels: (labels || []).slice(0, 6),
    description: descriptionAdf
  };
  if (dueDate) fields.duedate = dueDate;
  if (priorityName) fields.priority = { name: priorityName };

  const attempt = async (bodyFields) => {
    const res = await apiClient.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: bodyFields })
    });
    const data = await readJson(res);
    return { res, data };
  };

  let { res, data } = await attempt(fields);
  // Some team-managed Jira projects omit priority/duedate on the Create screen — gracefully retry without optional fields
  if (!res.ok && res.status === 400 && (fields.duedate || fields.priority)) {
    const minimal = { ...fields };
    delete minimal.duedate;
    delete minimal.priority;
    ({ res, data } = await attempt(minimal));
  }

  if (!res.ok) {
    return {
      status: 'ERROR',
      httpStatus: res.status,
      error: data.errorMessages?.join('; ') || JSON.stringify(data.errors || {}) || `Jira create HTTP ${res.status}`,
      requestPayload: { fields }
    };
  }
  return {
    status: 'CREATED',
    httpStatus: res.status,
    id: data.id,
    key: data.key,
    self: data.self || null,
    origin: extractOrigin(data.self || ''),
    requestPayload: { fields }
  };
}

export async function commentOnIssue(apiClient, issueKey, text) {
  if (!issueKey) return { status: 'SKIPPED' };
  const res = await apiClient.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      body: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: String(text).slice(0, 2000) }] }]
      }
    })
  });
  const data = await readJson(res);
  if (!res.ok) {
    return { status: 'ERROR', httpStatus: res.status, error: data.errorMessages?.join('; ') || `Comment HTTP ${res.status}` };
  }
  return { status: 'CREATED', id: data.id };
}

export async function createPage(apiClient, { spaceId, title, storageValue }) {
  const payload = {
    spaceId: String(spaceId),
    status: 'current',
    title: String(title).slice(0, 240),
    body: { representation: 'storage', value: storageValue }
  };
  const res = await apiClient.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await readJson(res);
  if (!res.ok) {
    return {
      status: 'ERROR',
      httpStatus: res.status,
      error: data.message || data.errors?.[0]?.title || `Confluence create HTTP ${res.status}`,
      requestPayload: payload
    };
  }
  return {
    status: 'CREATED',
    httpStatus: res.status,
    id: String(data.id),
    title: data.title,
    webui: data._links?.webui || `/pages/${data.id}`,
    origin: extractOrigin(data._links?.base || ''),
    requestPayload: payload
  };
}

export async function appendToDecisionLogPage(apiClient, { pageId, blockStorage, cardId, jiraKey }) {
  const getRes = await apiClient.asUser().requestConfluence(
    route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
    { headers: { Accept: 'application/json' } }
  );
  if (!getRes.ok) {
    const errData = await readJson(getRes);
    return { status: 'ERROR', httpStatus: getRes.status, error: errData.message || `Confluence GET HTTP ${getRes.status}` };
  }
  const existing = await readJson(getRes);
  const currentBody = existing?.body?.storage?.value || '';
  const nextVersion = Number(existing?.version?.number || 1) + 1;
  const payload = {
    id: String(pageId),
    status: 'current',
    title: existing.title || 'Decision Governance Log',
    body: {
      representation: 'storage',
      value: `${blockStorage}${currentBody}`
    },
    version: {
      number: nextVersion,
      message: `Recorded decision ${cardId}${jiraKey ? ` (${jiraKey})` : ''}`
    }
  };
  const putRes = await apiClient.asUser().requestConfluence(
    route`/wiki/api/v2/pages/${pageId}`,
    {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }
  );
  const updated = await readJson(putRes);
  if (!putRes.ok) {
    return { status: 'ERROR', httpStatus: putRes.status, error: updated.message || `Confluence PUT HTTP ${putRes.status}` };
  }
  return {
    status: 'APPENDED',
    httpStatus: putRes.status,
    id: String(updated.id || pageId),
    title: updated.title || payload.title,
    version: updated.version?.number || nextVersion,
    webui: updated._links?.webui || `/pages/${pageId}`,
    origin: extractOrigin(updated._links?.base || ''),
    requestPayload: payload
  };
}

function paragraph(text) {
  return { type: 'paragraph', content: [{ type: 'text', text: String(text) }] };
}

function labeledBullet(label, value) {
  return {
    type: 'listItem',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: `${label}: `, marks: [{ type: 'strong' }] },
          { type: 'text', text: String(value) }
        ]
      }
    ]
  };
}

export function decisionIssueAdf(card, rationale, actor, timestamp = new Date().toISOString()) {
  const relatedTitles = (card.relatedPages || []).map((p) => p.title).join('; ') || 'None linked';
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `Approved Decision: ${card.title}` }] },
      paragraph(card.body || 'Approved from Decisions Layer & Command Center.'),
      {
        type: 'bulletList',
        content: [
          labeledBullet('Source Record', card.sourceKey || card.sourcePageId || card.id),
          labeledBullet('Urgency Score', card.conf || `${card.confidence || 0}/100`),
          labeledBullet('Correlated Confluence Context', relatedTitles),
          labeledBullet('Decision Rationale', rationale || 'Approved from Decisions Layer & Command Center.'),
          labeledBullet('Approved By', `${actor} (${timestamp})`)
        ]
      }
    ]
  };
}

export function decisionPageStorage(card, jira, rationale, actor, timestamp = new Date().toISOString()) {
  const esc = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const jiraCell = jira?.key
    ? `<a href="${esc(jira.url || `/browse/${jira.key}`)}">${esc(jira.key)}</a>`
    : '<code>PENDING</code>';
  const sourceCell = card.sourceUrl
    ? `<a href="${esc(card.sourceUrl)}">${esc(card.sourceKey || card.id)}</a>`
    : esc(card.sourceKey || card.id);
  const evidenceText = Array.isArray(card.evidence) && card.evidence.length
    ? card.evidence.map((e) => e.detail).join(' | ')
    : card.impact || 'Live workspace context';

  return [
    `<h2>${esc(card.id)} - ${esc(card.title)}</h2>`,
    `<p><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Green</ac:parameter><ac:parameter ac:name="title">APPROVED</ac:parameter></ac:structured-macro> `,
    `<strong>Signal:</strong> ${esc(card.tag || 'DECISION')} | <strong>Urgency:</strong> ${esc(card.conf || 'n/a')} | <strong>Recorded:</strong> ${esc(timestamp)}</p>`,
    `<p>${esc(card.body || '')}</p>`,
    '<table><tbody>',
    `<tr><th>Source Record</th><td>${sourceCell}</td></tr>`,
    `<tr><th>Jira Execution Ticket</th><td>${jiraCell}</td></tr>`,
    `<tr><th>Context Evidence</th><td>${esc(evidenceText)}</td></tr>`,
    `<tr><th>Decision Rationale</th><td>${esc(rationale || 'Approved from Decisions Layer & Command Center.')}</td></tr>`,
    `<tr><th>Approved By</th><td>${esc(actor)}</td></tr>`,
    '</tbody></table>',
    '<hr />'
  ].join('');
}

function isoDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400000);
  return d.toISOString().slice(0, 10);
}

export const SAMPLE_ISSUES = [
  {
    summary: 'Launch gate: EU media burst blocked by missing Arabic cut',
    description: 'The 15-market launch cannot clear Friday go-live while the Arabic CTV cut is missing sign-off. Search intent is already live across key regions.',
    labels: ['decision-layer', 'launch', 'blocked'],
    priorityName: 'High',
    dueDate: isoDaysAgo(2)
  },
  {
    summary: 'Reallocate 40000 EUR from display to search before Friday',
    description: 'Display CPA is 42% over cap this week while non-brand search is carrying conversion volume. Needs an auditable budget approval logged to Jira and Confluence.',
    labels: ['decision-layer', 'budget'],
    priorityName: 'High',
    dueDate: isoDaysAgo(1)
  },
  {
    summary: 'Vendor contract for summer radio is past the decision date',
    description: 'Regional radio media hold is past its renewal window and waiting on a written go or hold decision linked to the Q3 launch brief.',
    labels: ['decision-layer', 'vendor'],
    priorityName: 'Medium',
    dueDate: isoDaysAgo(3)
  },
  {
    summary: 'CRM journey is English-only while Arabic calls dominate',
    description: 'Lifecycle onboarding emails are missing the Arabic-first branch even though 80%+ of support volume is Arabic. Decide whether to pause and rebuild before next send.',
    labels: ['decision-layer', 'crm'],
    priorityName: 'High',
    dueDate: null
  }
];

export const SAMPLE_PAGES = [
  {
    title: 'Launch decision brief: 15-market media gate',
    body: '<p>Working brief for the 15-market launch gate. All go/no-go calls must link back to a Jira execution issue and decision record.</p><p>Open items: Arabic CTV cut approval, Friday search budget shift, and summer radio vendor contract.</p>'
  },
  {
    title: 'Budget reallocation note: display to search',
    body: '<p>Finance and Growth Ops memo for shifting 40,000 EUR from display into paid search before the Friday launch gate.</p>'
  }
];
