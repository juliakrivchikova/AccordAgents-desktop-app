#!/usr/bin/env python3
"""Prints the message sequence of a captured /v1/messages request body (block
kinds, ids, first characters of text). Synthetic sessions only."""
import json, sys
b = json.load(open(sys.argv[1]))['body']
width = int(sys.argv[2]) if len(sys.argv) > 2 else 60
print('model', b.get('model'), 'thinking', b.get('thinking'), 'max_tokens', b.get('max_tokens'), 'tools', len(b.get('tools') or []), 'system_blocks', len(b.get('system') or []))
for i, m in enumerate(b['messages']):
    c = m['content']
    out = []
    for x in (c if isinstance(c, list) else [{'type': 'text', 'text': c}]):
        t = x['type']
        if t == 'text': out.append(('text', x['text'][:width].replace('\n', ' ')))
        elif t == 'tool_use': out.append(('tool_use', x['name'], x['id'][-6:]))
        elif t == 'tool_result': out.append(('tool_result', x['tool_use_id'][-6:], x.get('is_error'), str(x.get('content'))[:width].replace('\n', ' ')))
        elif t == 'thinking': out.append(('thinking', len(x['thinking']), len(x.get('signature', ''))))
        else: out.append((t,))
    print(i, m['role'], out)
