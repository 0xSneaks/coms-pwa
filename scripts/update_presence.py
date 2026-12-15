#!/usr/bin/env python3
"""Update Crew Room presence lights. Run on every !ping / panel run.

Usage: update_presence.py glm kimi deepseek ... [--project '!ping'] [--at ISO]
Merges into presence.json in 0xSneaks/ai-coms (read by coms-pwa /api/presence).
Green = responded <1h, amber = today, grey = older. Only list models that
actually responded — never fake liveness.
"""
import argparse, base64, json, os, subprocess, sys
from datetime import datetime, timezone

GH = os.path.expanduser('~/workspace/custom-connectors/custom.legacy-github/bin/gh-rest')
PATH = '/repos/0xSneaks/ai-coms/contents/presence.json'

def gh(method, payload=None):
    env = dict(os.environ, GH_REST_MAXLEN='200000')
    args = [GH, method, PATH] + ([json.dumps(payload)] if payload else [])
    r = subprocess.run(args, capture_output=True, text=True, env=env)
    return json.loads(r.stdout)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('agents', nargs='+')
    ap.add_argument('--project', default='!ping')
    ap.add_argument('--source', default='ping')
    ap.add_argument('--at', default=None, help='ISO timestamp, default now UTC')
    a = ap.parse_args()
    at = a.at or datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    cur = gh('GET')
    data, sha = {'agents': {}}, None
    if cur.get('status') == 200:
        sha = cur['body']['sha']
        data = json.loads(base64.b64decode(cur['body']['content']))
    for agent in a.agents:
        data.setdefault('agents', {})[agent] = {'lastSeen': at, 'project': a.project, 'source': a.source}
    data['updatedAt'] = at
    payload = {'message': f'presence: {", ".join(a.agents)} {a.project}',
               'content': base64.b64encode(json.dumps(data, indent=2).encode()).decode()}
    if sha: payload['sha'] = sha
    res = gh('PUT', payload)
    print(res.get('status'), res.get('body', {}).get('content', {}).get('sha', res.get('body')))
    sys.exit(0 if res.get('status') in (200, 201) else 1)

if __name__ == '__main__':
    main()
