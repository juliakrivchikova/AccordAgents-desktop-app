#!/usr/bin/env python3
"""Reverse of verify_history.py, by hash only, counts only: every assistant
message the CLI's last request of a session sent, that the session file holds
as a reply (records of one API message id, all branches, the wire tool inputs
from `wireToolInputs`), must also be in the logical export. Sessions compacted
after their last recorded request are skipped and counted.

Usage: verify_reverse.py [<session.jsonl> ...]   (default: all sessions)
"""
import glob, json, os, sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import export  # noqa: E402
import verify_history  # noqa: E402
from native_request import message_hash  # noqa: E402


def replies_in_file(rows):
    groups = {}
    for position, r in enumerate(rows):
        if r.get('type') == 'assistant' and not r.get('isSidechain') and (r.get('message') or {}).get('id'):
            groups.setdefault(r['message']['id'], []).append((position, r))
    hashes = set()
    for records in groups.values():
        blocks, seen = [], set()
        for _, r in sorted(records, key=lambda p: (p[1].get('apiBlockIndex') is None, p[1].get('apiBlockIndex') or 0, p[0])):
            for b in r['message'].get('content') or []:
                if b.get('type') == 'tool_use':
                    wire = (r.get('wireToolInputs') or {}).get(b.get('id'))
                    b = {**b, 'input': wire} if wire is not None else b
                key = json.dumps(b, sort_keys=True)
                if key not in seen:
                    seen.add(key)
                    blocks.append(b)
        hashes.add(message_hash({'role': 'assistant', 'content': blocks}))
        without_reasoning = [b for b in blocks if b.get('type') not in ('thinking', 'redacted_thinking')]
        if without_reasoning:
            hashes.add(message_hash({'role': 'assistant', 'content': without_reasoning}))
    return hashes


def main():
    paths = sys.argv[1:] or [p for p in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')) if 'provider-switch-step0' not in p]
    stats = Counter()
    for path in paths:
        rows = []
        for n, line in enumerate(open(path, encoding='utf-8', errors='replace')):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            r['_line'] = n
            rows.append(r)
        requests = [r for r in rows if r.get('type') == 'api-request']
        if not requests:
            continue
        boundaries = [r['_line'] for r in rows if r.get('subtype') == 'compact_boundary' and not r.get('isSidechain')]
        if boundaries and boundaries[-1] > requests[-1]['_line']:
            # compacted after its last recorded request (the compaction's own
            # request is not recorded): that request is no longer the context
            stats['skipped_compacted_after_last_request'] += 1
            continue
        last = verify_history.request_messages(requests)[-1]
        replies = replies_in_file(rows)
        sent_replies = [h for h in last if h in replies]
        exported = {message_hash(m) for _, m in verify_history.assistant_messages(export.items_of(export.active_chain(rows)))}
        missing = sum(h not in exported for h in sent_replies)
        stats['sessions'] += 1
        stats['replies_in_last_request'] += len(sent_replies)
        stats['of_them_in_export'] += len(sent_replies) - missing
        stats['sessions_with_replies_missing_from_export'] += bool(missing)
    print(json.dumps(dict(stats), indent=1))


if __name__ == '__main__':
    main()
