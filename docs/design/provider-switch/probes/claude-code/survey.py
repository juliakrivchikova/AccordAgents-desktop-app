#!/usr/bin/env python3
"""Structure-only survey of the Claude Code sessions on this computer
(~/.claude/projects/*/<id>.jsonl). Prints counts only: no paths, titles,
text or ids. Probe folders (provider-switch-step0) are skipped.

Per session it looks at record types and flags, never at message text:
compactions (and what each kept: preservedSegment / preservedMessages /
neither, manual or auto), thinking blocks (signed, with readable text, empty),
redacted thinking, subagent records inline (isSidechain) and subagent files,
the CLI's own request records (api-request), stripped-thinking markers, and
whether the active branch walks back to its root or latest compaction.
"""
import glob, json, os
from collections import Counter

ROOT = os.path.expanduser('~/.claude/projects')
CHAIN = {'user', 'assistant', 'attachment', 'system'}


def survey_file(path):
    s = Counter()
    parents, main_last, versions = {}, None, set()
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            try:
                e = json.loads(line)
            except ValueError:
                s['unparsable_lines'] += 1
                continue
            t = e.get('type')
            if e.get('version'):
                versions.add(e['version'])
            if t == 'api-request':
                s['api_request_records'] += 1
            if t == 'attachment' and isinstance(e.get('attachment'), dict) and e['attachment'].get('type') == 'thinking_stripped':
                s['thinking_stripped'] += 1
            if t in CHAIN and e.get('uuid'):
                parents[e['uuid']] = e.get('parentUuid')
                if e.get('isSidechain'):
                    s['sidechain_records'] += 1
                else:
                    main_last = e['uuid']
            if t == 'system' and e.get('subtype') == 'compact_boundary':
                meta = e.get('compactMetadata') or {}
                s['compactions'] += 1
                s['compaction_' + str(meta.get('trigger'))] += 1
                seg, kept = 'preservedSegment' in meta, 'preservedMessages' in meta
                s['kept_by_' + ('both' if seg and kept else 'segment' if seg else 'messages' if kept else 'neither')] += 1
            if t == 'assistant':
                content = (e.get('message') or {}).get('content')
                for b in content if isinstance(content, list) else []:
                    if b.get('type') == 'thinking':
                        s['thinking_blocks'] += 1
                        if b.get('signature'):
                            s['thinking_signed'] += 1
                        s['thinking_readable_text' if (b.get('thinking') or '').strip() else 'thinking_empty_text'] += 1
                    elif b.get('type') == 'redacted_thinking':
                        s['redacted_thinking'] += 1
    # Does the active branch reach a root (or the latest compaction)?
    cur, steps, seen = main_last, 0, set()
    while cur and cur in parents and cur not in seen:
        seen.add(cur)
        cur = parents[cur]
        steps += 1
    s['branch_ok' if cur is None else 'branch_broken'] += 1
    s['branch_records'] = steps
    s['records_total'] = len(parents)
    return s, versions


def main():
    sessions, totals, with_flag, versions = 0, Counter(), Counter(), Counter()
    sizes = []
    for path in glob.glob(os.path.join(ROOT, '*', '*.jsonl')):
        if 'provider-switch-step0' in path:
            continue
        sessions += 1
        s, v = survey_file(path)
        for version in v:
            versions[version.rsplit('.', 1)[0]] += 0
        newest = max(v, key=lambda x: [int(p) if p.isdigit() else 0 for p in x.split('.')], default='unknown')
        versions[newest] += 1
        sizes.append(os.path.getsize(path))
        subagents = glob.glob(os.path.join(path[:-6], 'subagents', '*.jsonl'))
        if subagents:
            with_flag['with_subagent_files'] += 1
            totals['subagent_files'] += len(subagents)
        for key, value in s.items():
            totals[key] += value
            if value and key not in ('records_total', 'branch_records'):
                with_flag[key] += 1
        if s['compactions'] and not s['thinking_signed']:
            with_flag['compacted_without_signed_thinking'] += 1
        if s['thinking_signed'] and s['thinking_readable_text']:
            with_flag['signed_thinking_with_readable_text'] += 1
    sizes.sort()
    print(json.dumps({
        'sessions': sessions,
        'sessions_with': dict(sorted(with_flag.items())),
        'totals': dict(sorted((k, v) for k, v in totals.items() if k not in ('records_total', 'branch_records'))),
        'newest_cli_version_per_session': dict(sorted(((k, v) for k, v in versions.items() if v), key=lambda kv: kv[0])),
        'size_bytes': {'median': sizes[len(sizes) // 2] if sizes else 0, 'max': sizes[-1] if sizes else 0},
    }, indent=1))


if __name__ == '__main__':
    main()
