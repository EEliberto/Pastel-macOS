#!/usr/bin/env python3
"""Manually compare the reviewed ipatool version with GitHub. Read-only."""
import json
import os
import pathlib
import shutil
import subprocess
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]


def api(path):
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'Pastel-upstream-check'}
    if os.environ.get('GH_TOKEN'):
        headers['Authorization'] = 'Bearer ' + os.environ['GH_TOKEN']
    request = urllib.request.Request('https://api.github.com/' + path, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        if error.code not in (403, 429) or os.environ.get('GH_TOKEN') or not shutil.which('gh'):
            raise
        # Public API requests share a rate limit. Keep credentials inside gh.
        return json.loads(subprocess.check_output(
            ['gh', 'api', '--hostname', 'github.com', path], timeout=30
        ))


def main():
    pinned = json.loads((ROOT / 'StoreHelper/upstream.json').read_text())
    repo = pinned['repository']
    if repo != 'majd/ipatool':
        raise ValueError('Unexpected upstream repository')
    reviewed = pinned.get('reviewedRevision', pinned['revision'])
    release = api(f'repos/{repo}/releases/latest')['tag_name']
    revision = api(f'repos/{repo}/commits/main')['sha']
    print(json.dumps({
        'changed': revision != reviewed or release != pinned['version'],
        'revision': revision,
        'release': release,
        'compare': f'https://github.com/{repo}/compare/{reviewed}...{revision}',
    }))


if __name__ == '__main__':
    main()
