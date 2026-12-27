#!/usr/bin/env python3
"""Checks the logical export against the CLI's own request records, by hash
only, for sessions with no capture (her earlier sessions included): prints
counts, never text, paths or ids.

For each session: the last `api-request` of the main conversation names every
message it sent by hash (native_request.message_hash). The export's assistant
messages (records of one API message id merged, in the export's order) that
were written before that request are hashed the same way; each must be among
the request's messages.

Usage: verify_history.py [<session.jsonl> ...]   (default: all sessions)
"""
import glob, json, os, sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import export  # noqa: E402
from native_request import message_hash  # noqa: E402


def assistant_messages(items):
    """(first file line, API message) per assistant message of the export:
    its reasoning still in context, texts and calls, as the records hold
    them, merged per API message id."""
    out, current = [], None
    for it in items:
        if it['type'] not in ('reasoning', 'tool_call', 'message', 'tool_result') or (it['type'] == 'message' and it['role'] != 'assistant'):
            current = None
            continue
        if it['type'] == 'tool_result':
            continue
        if it['type'] == 'reasoning' and it.get('inContext') is False:
            continue
        if current is not None and current[2] == it.get('messageId'):
            current[1]['content'].append(it['raw'])
        else:
            current = [it['line'], {'role': 'assistant', 'content': [it['raw']]}, it.get('messageId')]
            out.append(current)
    return [(line, message) for line, message, _ in out]


def request_messages(requests):
    """Message hashes per request: the `keep` first messages of the request
    named by `base` (the previous one when `base` is absent) plus `tail`."""
    by_id, out, previous = {}, [], []
    for r in requests:
        base = by_id.get(r.get('base'), previous) if r.get('base') else []
        hashes = base[:r.get('keep', 0)] + list(r['tail'])
        by_id[r.get('id')] = hashes
        out.append(hashes)
        previous = hashes
    return out


def check(path):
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
        return None
    hashes, last_line = set(request_messages(requests)[-1]), requests[-1]['_line']
    items = export.items_of(export.active_chain(rows))
    sent = [m for line, m in assistant_messages(items) if line < last_line]
    found = sum(message_hash(m) in hashes for m in sent)
    return {'assistant_messages_before_last_request': len(sent), 'found_in_last_request': found}


def main():
    paths = sys.argv[1:] or [p for p in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')) if 'provider-switch-step0' not in p]
    stats = Counter()
    for path in paths:
        try:
            result = check(path)
        except Exception as error:  # noqa: BLE001
            stats['failed:' + type(error).__name__] += 1
            continue
        if result is None:
            stats['no_request_records'] += 1
            continue
        stats['sessions_checked'] += 1
        stats['assistant_messages'] += result['assistant_messages_before_last_request']
        stats['found'] += result['found_in_last_request']
        missing = result['assistant_messages_before_last_request'] - result['found_in_last_request']
        stats['sessions_all_found' if missing == 0 else 'sessions_with_missing'] += 1
        stats['missing_total'] += missing
    print(json.dumps(dict(stats), indent=1))


if __name__ == '__main__':
    main()
