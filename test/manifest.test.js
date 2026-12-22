import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as entry from '../src/index.js';
import { FORGE_SCOPES } from '../src/catalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

test('manifest.yml declares Rovo Agent, rovo:mcp, app.rovo, Jira/Confluence modules, KVS scope, and valid handlers', () => {
  const manifest = fs.readFileSync(path.join(root, 'manifest.yml'), 'utf-8');

  assert.match(manifest, /rovo:agent:/);
  assert.match(manifest, /rovo:mcp:/);
  assert.match(manifest, /key:\s*acme-decisions-agent/);
  assert.match(manifest, /key:\s*decisions-mcp/);
  assert.match(manifest, /rovo:\s*\r?\n\s+tag:\s*decision/);
  assert.match(manifest, /action:/);
  assert.match(manifest, /jira:globalPage:/);
  assert.match(manifest, /confluence:globalPage:/);
  assert.match(manifest, /\n\s+macro:/);
  assert.match(manifest, /webtrigger:/);
  assert.match(manifest, /-\s*storage:app/);
  assert.match(manifest, /-\s*write:jira-work/);
  assert.match(manifest, /-\s*write:page:confluence/);
  assert.match(manifest, /name:\s*nodejs22\.x/);

  const handlers = [...manifest.matchAll(/handler:\s*index\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
  assert.ok(handlers.length >= 6);
  for (const fn of handlers) {
    assert.equal(typeof entry[fn], 'function', `Expected src/index.js to export function ${fn}`);
  }
});

test('manifest.yml least-privilege scopes match FORGE_SCOPES catalog 1-to-1 with zero admin wildcards', () => {
  const manifest = fs.readFileSync(path.join(root, 'manifest.yml'), 'utf-8');
  const block = manifest.match(/scopes:\s*\r?\n((?:\s+-\s+[^\r\n]+\r?\n?)+)/);
  assert.ok(block, 'Expected permissions.scopes block in manifest.yml');

  const manifestScopes = [...block[1].matchAll(/-\s+([^\s#]+)/g)].map((m) => m[1].trim());
  const catalogScopes = FORGE_SCOPES.map((s) => s.scope);

  assert.deepEqual(manifestScopes, catalogScopes);
  assert.equal(manifestScopes.length, 8);
  for (const scope of manifestScopes) {
    assert.doesNotMatch(scope, /admin|manage:jira-configuration|\*/i, `Unexpected overly broad scope: ${scope}`);
  }
});

test('rovo:agent actions cross-reference valid action modules in manifest.yml', () => {
  const manifest = fs.readFileSync(path.join(root, 'manifest.yml'), 'utf-8');
  const actionsBlock = manifest.match(/actions:\s*\r?\n((?:\s+-\s+[^\r\n]+\r?\n?)+)/);
  assert.ok(actionsBlock, 'Expected rovo:agent actions list');

  const agentActions = [...actionsBlock[1].matchAll(/-\s+([a-z0-9-]+)/g)].map((m) => m[1]);
  assert.deepEqual(agentActions, [
    'approve-decision-card',
    'hold-decision-card',
    'query-acme-signals',
    'list-decision-audit-log'
  ]);

  for (const actKey of agentActions) {
    assert.match(manifest, new RegExp(`-\\s+key:\\s*${actKey}\\b`), `Missing action module declaration for ${actKey}`);
  }
});

test('root MIT LICENSE file exists for GitHub license detection', () => {
  const licensePath = path.join(root, 'LICENSE');
  assert.equal(fs.existsSync(licensePath), true, 'Expected root LICENSE file');
  const lic = fs.readFileSync(licensePath, 'utf-8');
  assert.match(lic, /MIT License/);
  assert.match(lic, /Permission is hereby granted, free of charge/);
});

test('static/main-ui assets are CSP-pure (zero inline script/style, uses __bridge) and synced with root GitHub Pages', () => {
  for (const file of ['index.html', 'app.css', 'app.js', 'forge-bridge-adapter.js']) {
    const staticContent = fs.readFileSync(path.join(root, 'static', 'main-ui', file), 'utf-8');
    const rootContent = fs.readFileSync(path.join(root, file), 'utf-8');
    assert.equal(staticContent, rootContent, `Root ${file} must match static/main-ui/${file} (run npm run sync:ui)`);
  }

  const html = fs.readFileSync(path.join(root, 'static', 'main-ui', 'index.html'), 'utf-8');
  assert.doesNotMatch(html, /<style\b/i, 'Custom UI must not use inline <style> blocked by Forge CSP');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'Custom UI must not use inline <script> blocked by Forge CSP');
  assert.doesNotMatch(html, /\{\{/, 'Custom UI must not contain raw template tags');
  assert.match(html, /href="\.\/app\.css"/);
  assert.match(html, /src="\.\/forge-bridge-adapter\.js"/);
  assert.match(html, /src="\.\/app\.js"/);

  const adapter = fs.readFileSync(path.join(root, 'static', 'main-ui', 'forge-bridge-adapter.js'), 'utf-8');
  assert.match(adapter, /global\.__bridge/, 'Adapter must detect host-injected window.__bridge');
  assert.match(adapter, /callBridge\('invoke'/, 'Adapter must use @forge/bridge callBridge("invoke", ...) signature');
});

test('validate-manifest.mjs CLI exits cleanly with verified summary', () => {
  const out = execFileSync(process.execPath, [path.join(root, 'scripts', 'validate-manifest.mjs')], {
    encoding: 'utf-8'
  });
  assert.match(out, /Manifest validation PASSED/);
  assert.match(out, /8 least-privilege scopes/);
  assert.match(out, /CSP-safe UI/);
  assert.match(out, /MIT LICENSE present/);
});
