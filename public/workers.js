// Local fixtures only. No provider, prompt, credential or network interface.
function record(list, result) {
  if (list.some(item => item.id === result.id)) return;
  list.unshift(result);
  if (list.length > 5) list.pop();
}

const latestFor = (list, project) => list.find(item => item.project === project);

// Exercise the same receipt store as the UI, using a separate fixture per run.
function sampleChecks() {
  const list = [];
  const first = { id: 1, project: 'alpha' };
  const second = { id: 2, project: 'beta' };
  return [
    ['Record a result', () => {
      record(list, first);
      return latestFor(list, 'alpha') === first;
    }],
    ['Ignore a duplicate', () => {
      record(list, { ...first });
      return list.length === 1 && list[0] === first;
    }],
    ['Separate two threads', () => {
      record(list, second);
      return latestFor(list, 'alpha') === first && latestFor(list, 'beta') === second;
    }],
  ];
}

export function workerDemo({ btn, h, redraw }) {
  let job, timer, timeout, checks, sequence = 0;
  const receipts = [];
  const active = () => job && ['Running', 'Paused'].includes(job.state);
  function finish(state) {
    clearTimeout(timer);
    clearTimeout(timeout);
    job.state = state;
    job.finished = Date.now();
    record(receipts, job);
  }
  function schedule() {
    const current = job;
    timer = setTimeout(() => {
      if (job !== current || job.state !== 'Running') return;
      const [label, check] = checks[job.log.length];
      const ok = check();
      job.log.push(label + (ok ? ' · Pass' : ' · Fail'));
      if (!ok) finish('Failed');
      else if (job.log.length === checks.length) finish('Completed');
      else schedule();
      redraw();
    }, 1500);
  }
  function act(action, project = '') {
    if (action === 'start' && !active()) {
      checks = sampleChecks();
      job = { id: ++sequence, project, state: 'Running', log: [], started: Date.now() };
      timeout = setTimeout(() => {
        finish('Timed out');
        redraw();
      }, 60000);
      schedule();
    } else if (active()) {
      if (action === 'pause' && job.state === 'Running') {
        clearTimeout(timer);
        job.state = 'Paused';
      } else if (action === 'resume' && job.state === 'Paused') {
        job.state = 'Running';
        schedule();
      } else if (action === 'stop') finish('Stopped');
    }
  }
  function receipt(r) {
    return '<section class="card worker"><div class="spread"><small>Simulation #' + r.id +
      '</small><span class="badge">' + r.state + '</span></div><h3>' + h(r.project || 'Crew Room') +
      '</h3><p>' + r.log.length + '/3 checks run · ' +
      ((r.finished - r.started) / 1000).toFixed(1) + 's elapsed · $0.00</p>' +
      (r.log.length ? '<details><summary>Test log</summary><p>' + r.log.join('<br>') + '</p></details>' : '') +
      '</section>';
  }

  function view() {
    const running = active();
    const status = running ? job.state + ' · #' + job.id : 'Ready';
    const progress = running ? job.log.length : 0;
    const steps = (checks || sampleChecks()).map(([title], index) =>
      '<li><span>' + title + '</span><small>' + (index < progress ? 'Pass' :
        running && index === progress ? job.state : 'Pending') + '</small></li>').join('');
    const controls = running ? '<div class="bar">' +
      (job.state === 'Running' ? btn('worker:pause', 'Pause') : btn('worker:resume', 'Resume')) +
      btn('worker:stop', 'Stop') + '</div>' : btn('worker:start', 'Run Crew Room test', 'wide bright');
    const project = job?.project;
    return '<section class="card worker"><div class="spread"><small>Simulation only</small>' +
      '<span class="badge" role="status">' + status + '</span></div>' +
      '<h2>Receipt check</h2><p>Test delivery with sample data. Docker and AI calls are off.</p>' +
      '<div class="spread"><strong>' + h((running && project) || 'Crew Room') +
      '</strong><small>$0.00</small></div><ol>' + steps + '</ol>' + controls +
      (project ? btn('thread:' + project, 'View project thread', 'wide') : '') +
      '<p>One minute limit, including pauses. Reload or lock to clear.</p></section>' +
      (receipts.length ? '<h2>Recent receipts</h2>' + receipts.map(receipt).join('') : '');
  }
  return {
    act, view,
    reset() {
      clearTimeout(timer);
      clearTimeout(timeout);
      job = undefined;
      receipts.length = 0;
    },
    thread(project) {
      if (active() && job.project === project) {
        return btn('Workers', 'Simulation #' + job.id + ' · ' + job.state + ' · View worker', 'wide');
      }
      const latest = latestFor(receipts, project);
      return (latest ? receipt(latest) : '') +
        (project && !active() ? btn('worker:project', 'Simulate a worker for this thread', 'wide') : '');
    },
  };
}
