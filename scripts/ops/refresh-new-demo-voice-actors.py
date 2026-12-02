#!/usr/bin/env python3
"""Request a Pages refresh when an approved Demo links to an unpublished voice profile."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import subprocess
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

PUBLIC = 'https://open-scripts.shawnup.com'
BUNDLE = 'https://api-open-scripts.shawnup.com/api/public-bundle?sections=demoSubmissions,personas'
REPO = 'Shawn-csy/write_project'
WORKFLOW = 'content-refresh.yml'
COOLDOWN = timedelta(minutes=10)


def open_public(url):
    request = Request(url, headers={'User-Agent': 'OpenScriptsPublisher/1.0', 'Cache-Control': 'no-cache'})
    return urlopen(request, timeout=15)


def linked_public_voice_ids(bundle):
    public_voice_ids = {
        persona['id'] for persona in bundle['personas']
        if not persona.get('voiceActorHidden') and 'voice_actor' in persona.get('roles', [])
    }
    return sorted(public_voice_ids.intersection(
        actor.get('personaId')
        for demo in bundle['demoSubmissions']
        for actor in demo.get('manualVoiceActors', [])
    ))


def profile_missing(persona_id):
    try:
        with open_public(PUBLIC + '/author/' + quote(persona_id, safe='')):
            return False
    except HTTPError as error:
        if error.code == 404:
            return True
        raise


def recent_or_active_refresh(runs, now):
    return any(
        run['status'] != 'completed'
        or now - datetime.fromisoformat(run['createdAt'].replace('Z', '+00:00')) < COOLDOWN
        for run in runs
    )


def gh(binary, *args):
    return subprocess.check_output([binary, *args], text=True, timeout=45).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gh', default='gh')
    parser.add_argument('--check', action='store_true', help='Probe profiles without dispatching')
    args = parser.parse_args()

    with open_public(BUNDLE) as response:
        ids = linked_public_voice_ids(json.load(response))
    with ThreadPoolExecutor(max_workers=4) as pool:
        missing = sum(pool.map(profile_missing, ids))
    if args.check:
        print(f'Checked {len(ids)} approved Demo voice profiles. Missing: {missing}.')
    if not missing or args.check:
        return

    runs = json.loads(gh(args.gh, 'run', 'list', '--repo', REPO, '--workflow', WORKFLOW,
                         '--limit', '8', '--json', 'status,createdAt'))
    if recent_or_active_refresh(runs, datetime.now(timezone.utc)):
        return
    run = gh(args.gh, 'workflow', 'run', WORKFLOW, '--repo', REPO, '--ref', 'main')
    print(f'Refresh requested for {missing} missing voice profile(s). {run}')


if __name__ == '__main__':
    main()
