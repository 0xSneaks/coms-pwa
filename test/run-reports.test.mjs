import test from 'node:test';
import assert from 'node:assert/strict';
import { readReports } from '../lib/run-reports.mjs';
import { reportedRun, panelReceipt } from '../public/records.js';
const at = '2026-12-31T14:30:00.000Z';
const now = Date.parse(at);
const item = { phase: 'heartbeat', job: 'test', run:'abcdef0123456789', started:at, at };
const read = agents => readReports(JSON.stringify({ version:1, agents }), now);
const room = { reports: read({codex:item}), observed:at };
test('allowlist removes unknown speakers, extra content and invalid clocks', () => {
  assert.deepEqual(read({codex:{...item, prompt:'private'}, unknown:item, 'grok-bot-fake':item,
    muse:{...item, at:'2026-12-31T14:32:00.000Z'}, astra:{...item, job:'<html>'},
    chatgpt:{...item, started:'2027-02-30T00:00:00.000Z'}, jev:{...item,phase:'thinking'}}), { codex:item });
  for (const bad of [null,'no','[]','{"version":1,"agents":[]}', 'x'.repeat(17000)]) assert.equal(readReports(bad, now),null);
});
test('owner reports age to stale and unknown independently of a fresh snapshot', () => {
  const value = ms => reportedRun(room,'codex',false,now+ms);
  assert.equal(value(-1), undefined);
  assert.equal(value(89999).state,'Executing');
  assert.equal(value(90000).state,'Stale');
  assert.equal(value(600000),undefined);
  assert.equal(reportedRun(room,'codex',true,now).state,'Stale');
  assert.equal(reportedRun({agents:{codex:item}},'codex',false,now),undefined);
});
test('terminal reports never imply ongoing work, even for a failed job', () => {
  for (const phase of ['completed','failed','cancelled']) {
    const data = { observed: at, reports:read({ codex:{...item,phase} }) };
    assert.equal(reportedRun(data,'codex',false,now).state,'Unknown');
    assert.equal(reportedRun(data,'codex',false,now).label,'Last test '+phase);
    assert.equal(reportedRun(data,'codex',false,now+86400000),undefined);
  }
});
test('only an exited panel with a matching model can link a prior reply', () => {
  const result = {kind:'panel',replies:[{model:'deepseek-v3.2'}]};
  assert.equal(panelReceipt({results:[result]},'deepseek'),undefined);
  result.cleanup='exited';
  assert.equal(panelReceipt({results:[result]},'deepseek'),result);
  assert.equal(panelReceipt({results:[result]},'codex'),undefined);
});
