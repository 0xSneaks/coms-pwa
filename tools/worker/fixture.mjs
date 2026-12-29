// All SDK requests terminate here. Deliberately no fallback to the network.
export function fixture(job, opts = {}) {
  const calls = [];
  const transport = async (input, init) => {
    const req = new Request(input, init);
    const { pathname, origin } = new URL(req.url);
    if (origin !== 'https://fixture.invalid') throw Error('Unexpected fixture origin');
    const route = req.method + ' ' + pathname;
    const body = req.body ? await req.json() : null;
    calls.push({ route, origin, body, key: req.headers.get('idempotency-key') });
    const json = Response.json;
    switch (route) {
      case 'GET /v0/features':
        return json({ actions: Object.fromEntries(['sandbox.create', 'sandbox.get', 'networkpolicy.get',
          'process.start', 'process.get', 'sandbox.delete'].map(action =>
          [action, { served: true, inputs: ['policy_ids', 'on_timeout'] }])) });
      case 'POST /v0/sandboxes':
        if (opts.createFail) throw Error('private error');
        return json({ id: 'box-1' }, { status: 201 });
      case 'GET /v0/sandboxes/box-1':
        return json({ id: 'box-1', status: 'running', labels: { 'job-id': job.id },
          on_timeout: 'delete', ...opts.info });
      case 'GET /v0/sandboxes/box-1/network-policy':
        return json({ effective: { mode: 'deny_all', allow_networks: [], deny_networks: [], ...opts.policy } });
      case 'POST /v0/sandboxes/box-1/processes':
        opts.cancel?.abort();
        return json({ id: 'proc-1', status: 'running' }, { status: 201 });
      case 'GET /v0/sandboxes/box-1/processes/proc-1':
        return json({ id: 'proc-1', status: 'exited', exit_code: opts.code ?? 0 });
      case 'DELETE /v0/sandboxes/box-1':
        if (opts.cleanupFail) throw Error('private error');
        return new Response(null, { status: 204 });
      default: throw Error('Unexpected SDK request');
    }
  };
  return { calls, transport };
}
