# Decisions Layer & Command Center (Atlassian Codegeist 2026)

[![Devpost Submission](https://img.shields.io/badge/Devpost-Codegeist%202026-003E54?style=for-the-badge&logo=devpost&logoColor=white)](https://devpost.com/software/acme-decisions-layer-command-center)
[![Interactive Preview](https://img.shields.io/badge/Interactive%20Preview-GitHub%20Pages-0C66E4?style=for-the-badge)](https://wenizmohamed.github.io/acme-forge-app/)
[![License: MIT](https://img.shields.io/badge/License-MIT-1F845A?style=for-the-badge)](./LICENSE)

**Decisions Layer & Command Center** is an **Atlassian Forge (`nodejs22.x`)** app built for business, marketing, and launch operations teams that run cross-functional decisions inside **Jira**, **Confluence**, and **Rovo**.

It turns live Jira issues and Confluence strategy briefs into a prioritized Decision Queue with explainable urgency scoring, cross-product Jira-to-Confluence context correlation, 1-click **Approve** and **Hold** workflows, a live **Rovo Agent** (`Decisions Agent`), native **Atlassian MCP (`rovo:mcp`)**, and a persistent **Forge KVS** governance audit ledger.

- **Atlassian Forge App ID:** `ari:cloud:ecosystem::app/1ccdf603-166b-400f-b0d9-6f6dab65f91a`
- **Devpost Submission:** https://devpost.com/software/acme-decisions-layer-command-center
- **Interactive Browser Preview (GitHub Pages):** https://wenizmohamed.github.io/acme-forge-app/

---

## Why We Built It

When marketing ops and launch leads run weekly multi-market go/no-go gates, decisions routinely happen verbally or in chat while Jira tickets sit blocked and Confluence briefs go stale. Two weeks later, nobody can trace *who* approved reallocating budget or *why* a launch item was held.

Decisions Layer closes that loop natively inside Atlassian Cloud:

1. **Reads Live Workspace Context:** Queries real Jira issues via bounded JQL (`GET /rest/api/3/search/jql`) and real Confluence spaces/pages (`GET /wiki/api/v2/spaces` + `/wiki/api/v2/pages`), dynamically discovering the tenant's base URL on any Atlassian site (zero hardcoded site domains).
2. **Correlates Jira Issues ↔ Confluence Briefs:** Matches Jira tickets to relevant Confluence strategy briefs and existing Decision Records, computing a transparent, deterministic **Urgency Score (0-100)** from verifiable fields (blocked status/links, overdue due date, priority, unassigned owner, missing Confluence decision record).
3. **1-Click Governed Execution (UI or Ask Rovo):**
   - **Approve:** Creates a structured **Jira Cloud REST v3 ADF execution issue** (`POST /rest/api/3/issue`), posts a **bi-directional trace comment** on the source Jira issue (`POST /rest/api/3/issue/{key}/comment`), publishes a **Confluence Cloud REST v2 Decision Record** (`POST /wiki/api/v2/pages` with a green `APPROVED` status macro and clickable Jira link - or appends with incremented version via `PUT /wiki/api/v2/pages/{id}` when a standing Decision Log page ID is configured), and saves an immutable audit receipt in **Forge KVS** (`@forge/kvs`).
   - **Hold:** Posts the hold rationale as a comment on the source Jira issue and records `HELD` in Forge KVS without creating unnecessary execution tickets.
4. **Judge-Friendly Empty-Site Seeding:** On a brand-new or empty test site, the app detects zero issues and offers a 1-click **Seed Sample Data** button that creates 4 real launch-ops Jira issues and 2 matching Confluence decision briefs in the site's first writable project and space.

---

## Architecture

```text
Jira Global Page / Confluence Global Page / Confluence Macro (CSP-pure static/main-ui/)
        │
        ├── Inside Atlassian Cloud iframe  ──► window.__bridge.callBridge('invoke', ...) ──► src/index.js (@forge/resolver)
        └── Outside Forge (GitHub Pages)   ──► forge-bridge-adapter.js (clearly labeled localStorage sandbox)

Rovo Agent (acme-decisions-agent) ──► 4 Forge Actions (manifest.yml) ──► src/index.js
Atlassian MCP (rovo:mcp decisions-mcp) ──► 4 Tools exposed to MCP hosts ──► src/index.js
JSON-RPC 2.0 Webtrigger (decisions-rest-webhook) ──► src/mcp.js (strict JSON Schema -32602 guard)
                                                                          │
                   ┌──────────────────────────────────────────────────────┼──────────────────────────────┐
                   ▼                                                      ▼                              ▼
   api.asUser().requestJira()                           api.asUser().requestConfluence()           @forge/kvs
   GET  /rest/api/3/search/jql (bounded JQL)            GET  /wiki/api/v2/spaces & /pages          decisions:audit-log
   POST /rest/api/3/issue (ADF)                         POST /wiki/api/v2/pages (Storage XHTML)    decisions:card-states
   POST /rest/api/3/issue/{key}/comment                 PUT  /wiki/api/v2/pages/{id} (append)      decisions:workspace-config
```

## Forge Modules (`manifest.yml`)

| Module | Key | Purpose |
| --- | --- | --- |
| `rovo:agent` | `acme-decisions-agent` | **Decisions Agent** available in Ask Rovo across Jira & Confluence with 4 bound actions |
| `rovo:mcp` | `decisions-mcp` | Native Atlassian MCP server (paired with `app.rovo` metadata) exposing all 4 decision tools |
| `action` | `query-acme-signals` | Reads live Jira issues & Confluence briefs, correlates context, returns scored decision cards |
| `action` | `approve-decision-card` | Creates Jira v3 ADF execution issue, comments on source ticket, publishes Confluence v2 Decision Record, logs to KVS |
| `action` | `hold-decision-card` | Comments hold rationale on source Jira issue and persists `HELD` status in Forge KVS |
| `action` | `list-decision-audit-log` | Returns stored Forge KVS audit entries with clickable Jira and Confluence URLs |
| `jira:globalPage` | `acme-command-center-page` | CSP-pure Custom UI (**Decisions Layer & Command Center**) embedded inside Jira |
| `confluence:globalPage` | `acme-confluence-decisions-page` | Full Decisions Layer page embedded inside Confluence (`/acme-decisions`) |
| `macro` | `acme-executive-scorecard` | Embeddable **Decisions Layer** macro for any Confluence page |
| `webtrigger` | `decisions-rest-webhook` | JSON-RPC 2.0 endpoint with strict JSON Schema validation (`-32602` guard) |

## Least-Privilege Permissions (8 Verified Scopes - Zero Admin Wildcards)

- `storage:app` (`@forge/kvs` audit ledger, card states, workspace target config)
- `read:jira-work`, `write:jira-work` (bounded JQL search, project discovery, ADF issue creation, source issue comments)
- `read:page:confluence`, `write:page:confluence`, `read:space:confluence` (space discovery, brief correlation, Decision Record creation & version-incremented appends)
- `read:confluence-content.all`, `write:confluence-content` (Confluence Global Page & embeddable macro)

## Local Verification & Testing

```bash
npm install
npm run sync:ui       # syncs CSP-pure static/main-ui/ assets to root for GitHub Pages preview
npm run verify        # runs manifest + scope + CSP + LICENSE validator and 29 passing Node.js tests
forge lint            # verifies 0 errors, 0 warnings against Atlassian Forge manifest schema
```

## Deploying to Atlassian Cloud

```bash
forge deploy -e production
forge install --site <your-site>.atlassian.net --product jira -e production
forge install --site <your-site>.atlassian.net --product confluence -e production
```

## License

Released under the [MIT License](./LICENSE).
