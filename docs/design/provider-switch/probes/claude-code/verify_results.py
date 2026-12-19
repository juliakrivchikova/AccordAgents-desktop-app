#!/usr/bin/env python3
"""Tool results: what the CLI sent (the `api-request-blob` copies of the
messages of each session's last request) against what the transcript stores,
counts only, never text. Answers whether any result was cut or cleared in
memory: a sent result is `equal`, `stored + appended <system-reminder>` (the
CLI puts reminders rendered beside a result inside it), `stored minus its
trailing <system-reminder> block` (the reverse placement), or `other`.
Also counts the `Tool loaded.` text the CLI adds after a ToolSearch result and
any `[Old tool result content cleared]` / `microcompact_boundary` in the files.

Usage: verify_results.py [<session.jsonl> ...]   (default: all sessions)
"""
import glob, json, os, re, sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify_history  # noqa: E402
from native_request import normalized  # noqa: E402

CLEARED = '[Old tool result content cleared]'


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(x.get('text', '') if x.get('type') == 'text' else '<<%s>>' % x.get('type') for x in content or [])


def main():
    paths = sys.argv[1:] or [p for p in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')) if 'provider-switch-step0' not in p]
    stats = Counter()
    for path in paths:
        rows = []
        for line in open(path, encoding='utf-8', errors='replace'):
            stats['microcompact_boundary'] += '"microcompact_boundary"' in line
            stats['records_with_cleared_marker'] += CLEARED in line
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
        requests = [r for r in rows if r.get('type') == 'api-request']
        if not requests:
            continue
        last = set(verify_history.request_messages(requests)[-1])
        stored = {}
        for r in rows:
            content = (r.get('message') or {}).get('content')
            if r.get('type') == 'user' and isinstance(content, list):
                for b in content:
                    if b.get('type') == 'tool_result':
                        stored.setdefault(b.get('tool_use_id'), b)
        for r in rows:
            if r.get('type') != 'api-request-blob' or r['hash'] not in last:
                continue
            message = normalized(r['message'])
            if not isinstance(message.get('content'), list):
                continue
            blocks = message['content']
            for i, sent in enumerate(blocks):
                if sent.get('type') != 'tool_result':
                    continue
                if isinstance(sent.get('content'), list) and any(x.get('type') == 'tool_reference' for x in sent['content']):
                    stats['toolsearch_results'] += 1
                    stats['followed_by_tool_loaded_text'] += any(b.get('type') == 'text' and b.get('text') == 'Tool loaded.' for b in blocks[i + 1:])
                original = stored.get(sent.get('tool_use_id'))
                if original is None:
                    stats['sent_result_not_in_transcript'] += 1
                    continue
                original = normalized({'role': 'user', 'content': [original]})['content'][0]
                sent_text, stored_text = text_of(sent.get('content')), text_of(original.get('content'))
                if sent == original or sent_text == stored_text:
                    stats['equal'] += 1
                elif sent_text.startswith(stored_text) and re.match(r'\s*<system-reminder>', sent_text[len(stored_text):]):
                    stats['stored + appended <system-reminder>'] += 1
                elif stored_text.startswith(sent_text) and re.match(r'\s*<system-reminder>', stored_text[len(sent_text):]):
                    stats['stored minus its trailing <system-reminder>'] += 1
                elif CLEARED in sent_text:
                    stats['cleared'] += 1
                else:
                    stats['other'] += 1
    print(json.dumps(dict(stats), indent=1))


if __name__ == '__main__':
    main()
