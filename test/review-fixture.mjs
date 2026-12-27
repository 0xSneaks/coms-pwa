export const sample = () => ({
  project: 'Test lab',
  source: 'https://github.com/0xSneaks/coms-pwa/issues/1',
  revision: 'test-v1',
  action: 'Review sample report',
  reason: 'Synthetic test only',
  target: 'Test report',
  scope: 'One draft',
  risk: 'Low',
  cost: 'None',
  impact: 'No external effects',
  rollback: 'Discard draft',
  expires: Date.now() + 3600000,
});
