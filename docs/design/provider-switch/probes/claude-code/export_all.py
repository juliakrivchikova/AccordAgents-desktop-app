#!/usr/bin/env python3
"""Runs export.py's logical export over every Claude Code session on this
computer and prints counts only (no paths, ids or text): how many exported,
failed, started at a compaction, had their kept messages found, and how many
items of each kind the current contexts hold. Probe folders are skipped."""
import glob, json, os, sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import export  # noqa: E402

ROOT = os.path.expanduser('~/.claude/projects')
stats, kinds = Counter(), Counter()
for path in glob.glob(os.path.join(ROOT, '*', '*.jsonl')):
    if 'provider-switch-step0' in path:
        continue
    try:
        rows = export.load(path)
        chain = export.active_chain(rows)
        items = export.items_of(chain)
    except Exception as error:  # noqa: BLE001
        stats['failed:' + type(error).__name__] += 1
        continue
    stats['exported'] += 1
    if chain and chain[0].get('subtype') == 'compact_boundary':
        stats['context_starts_at_compaction'] += 1
        source = chain[0].get('_preservedSource')
        stats['kept_messages_from_' + str(source)] += 1
        meta = chain[0].get('compactMetadata') or {}
        wanted = (meta.get('preservedMessages') or {}).get('allUuids') or (meta.get('preservedMessages') or {}).get('uuids') or []
        found = sum(1 for r in chain if r.get('_preserved'))
        if wanted and found < len(set(wanted)):
            stats['kept_messages_partly_found'] += 1
    for it in items:
        kinds[it['type'] + (':out_of_context' if it.get('inContext') is False else '')] += 1
        if it['type'] == 'reasoning':
            kinds['reasoning_signed' if it.get('signature') else 'reasoning_unsigned'] += 1
            kinds['reasoning_readable' if (it.get('text') or '').strip() else 'reasoning_empty'] += 1
print(json.dumps({'sessions': dict(stats), 'items_in_current_contexts': dict(sorted(kinds.items()))}, indent=1))
