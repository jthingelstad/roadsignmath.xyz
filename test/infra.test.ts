// The web function's role allows every DynamoDB action the store sends. A missing one passes
// every other test (the fake table checks no permissions) and fails only live: on 2026-11-12 a
// co-find's condition check was refused, and Quiz answered "Something broke".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const template = readFileSync(new URL('../infra/template.yaml', import.meta.url), 'utf8');
const store = readFileSync(new URL('../src/store/dynamo.ts', import.meta.url), 'utf8');

/** What each command, or each kind of item in a transaction, needs. */
const NEEDS: Record<string, string> = {
  GetCommand: 'dynamodb:GetItem',
  PutCommand: 'dynamodb:PutItem',
  UpdateCommand: 'dynamodb:UpdateItem',
  DeleteCommand: 'dynamodb:DeleteItem',
  QueryCommand: 'dynamodb:Query',
  ScanCommand: 'dynamodb:Scan',
  BatchGetCommand: 'dynamodb:BatchGetItem',
  BatchWriteCommand: 'dynamodb:BatchWriteItem',
  'ConditionCheck:': 'dynamodb:ConditionCheckItem',
  'Put:': 'dynamodb:PutItem',
  'Update:': 'dynamodb:UpdateItem',
  'Delete:': 'dynamodb:DeleteItem'
};

test('the web role allows every DynamoDB action src/store/dynamo.ts uses', () => {
  const allowed = new Set(template.match(/dynamodb:[A-Za-z]+/g));
  const used = Object.keys(NEEDS).filter((k) =>
    k.endsWith(':') ? new RegExp(`\\b${k}\\s*\\{`).test(store) : new RegExp(`new ${k}\\(`).test(store)
  );
  assert.ok(used.includes('ConditionCheck:') && used.includes('QueryCommand'), 'the store was read');
  for (const k of used) assert.ok(allowed.has(NEEDS[k]!), `${k} needs ${NEEDS[k]} in infra/template.yaml`);
  // Transactions need nothing of their own beyond each item's action.
  assert.ok(!allowed.has('dynamodb:Scan'), 'no scans');
});

// The Content-Security-Policy is one header policy both distributions use. A page that loads from a
// host it doesn't name breaks only in a browser, and only live, so the hosts the pages use are held
// here beside it.
test('every behaviour sends the security headers, and their policy names each host the pages load from', async () => {
  const uses = template.match(/ResponseHeadersPolicyId: .*/g) ?? [];
  assert.equal(uses.length, 10);
  for (const use of uses) assert.equal(use, 'ResponseHeadersPolicyId: !Ref SecurityHeaders');

  const block = /ContentSecurityPolicy: >-\n((?: {14}.*\n)+)/.exec(template)?.[1];
  assert.ok(block, 'the policy was read');
  const policy = Object.fromEntries(
    block
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .map(([name, ...sources]) => [name, sources])
  ) as Record<string, string[]>;

  const { TURNSTILE_SCRIPT_URL } = await import('../src/auth/turnstile.ts');
  const turnstile = new URL(TURNSTILE_SCRIPT_URL).origin;
  const map = readFileSync(new URL('../src/web/home-map.ts', import.meta.url), 'utf8');
  const cdn = new URL(/const CDN = '([^']+)'/.exec(map)![1]!).origin;
  for (const host of [turnstile, cdn, 'https://tinylytics.app']) assert.ok(policy['script-src']!.includes(host), host);
  assert.ok(policy['frame-src']!.includes(turnstile));
  assert.ok(policy['style-src']!.includes(cdn) && policy['style-src']!.includes('https://fonts.googleapis.com'));
  assert.deepEqual(policy['font-src'], ["'self'", 'https://fonts.gstatic.com']);
  // The photo a player picks on /post is shown from a blob: address; map tiles and Quiz's images are https.
  for (const source of ["'self'", 'data:', 'blob:', 'https:']) assert.ok(policy['img-src']!.includes(source), source);
  assert.deepEqual(policy['default-src'], ["'self'"]);
  assert.deepEqual(policy['object-src'], ["'none'"]);
  for (const name of ['base-uri', 'form-action', 'frame-ancestors']) assert.deepEqual(policy[name], ["'self'"], name);
});
