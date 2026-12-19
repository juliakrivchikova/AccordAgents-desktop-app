#!/usr/bin/env python3
"""Checks an export (export.py) against the model's actual input: a captured
/v1/messages request body (proxy.mjs) or the CLI's own record of a request
(`api-request` + `api-request-blob` lines, see native_request.py).

Both sides are flattened to (role, block) pairs. On the request side the
system prompt, tools and `role: system` messages are left out (CLI framing,
checked separately), and so are user text blocks that are the rendered text of
one of the export's `context` items (attachments; the CLI may add a trailing
newline when it renders one beside a tool result). `cache_control` is
ignored. The request must equal the export's prefix block for block; what the
export has after it must be the reply to that request.

Usage: compare.py <export.json> <request.json> [--marker-prefix N-]
"""
import copy, json, re, sys
from collections import Counter


def export_blocks(items):
    out, context_texts = [], set()
    for it in items:
        t = it['type']
        if t == 'context':
            context_texts.update(x.strip() for x in it['texts'] if x)
        elif t == 'message':
            for p in it['parts']:
                block = {'type': 'text', 'text': p['text']} if p['type'] == 'text' else ({'type': p['type'], 'source': p['source']} if 'source' in p else p.get('raw'))
                out.append((it['role'], block))
        elif t == 'reasoning' and it.get('inContext', True):
            out.append(('assistant', {'type': 'thinking', 'thinking': it.get('text', ''), 'signature': it.get('signature')}))
        elif t == 'tool_call':
            out.append(('assistant', {'type': 'tool_use', 'id': it['id'], 'name': it['name'], 'input': it['arguments']}))
        elif t == 'tool_result':
            block = {'type': 'tool_result', 'tool_use_id': it['callId'], 'content': it['content']}
            if it['isError']:
                block['is_error'] = True
            out.append(('user', block))
    return out, context_texts


def request_blocks(body, context_texts):
    out, framing = [], Counter()
    for m in body['messages']:
        if m['role'] == 'system':
            framing['system_message'] += 1
            continue
        content = m['content'] if isinstance(m['content'], list) else [{'type': 'text', 'text': m['content']}]
        for b in content:
            b = copy.deepcopy(b)
            b.pop('cache_control', None)
            if b.get('type') == 'text' and b['text'].strip() in context_texts:
                framing['attachment_block'] += 1
                continue
            if b.get('type') == 'tool_result' and not b.get('is_error'):
                b.pop('is_error', None)
            if b.get('type') == 'tool_use':
                b.pop('caller', None)
            out.append((m['role'], b))
    return out, framing


def markers(blocks, prefix):
    found = []
    for _, b in blocks:
        found += re.findall(re.escape(prefix) + r'[A-Z]+-\d+(?:-[A-Z0-9]+)?', json.dumps(b, ensure_ascii=False))
    return found


def main():
    export = json.load(open(sys.argv[1]))
    req = json.load(open(sys.argv[2]))
    body = req.get('body', req)
    prefix = sys.argv[sys.argv.index('--marker-prefix') + 1] if '--marker-prefix' in sys.argv else 'N-'
    exp, context_texts = export_blocks(export['items'])
    got, framing = request_blocks(body, context_texts)
    n = len(got)
    joined = 0
    for i, ((role, block), (_, other)) in enumerate(zip(got, exp)):
        # The CLI ends a text with "\n" when it joins it to the next record of
        # the same user message; the record itself has no such newline.
        if block.get('type') == 'text' and other.get('type') == 'text' and block['text'] == other['text'] + '\n':
            got[i] = (role, dict(block, text=other['text']))
            joined += 1
    same = got == exp[:n]
    print('request blocks', n, 'export blocks', len(exp), 'request == export prefix:', same, 'framing left out:', dict(framing),
          'texts that differ only by the joining newline:', joined)
    if not same:
        for i, (a, b) in enumerate(zip(got, exp)):
            if a != b:
                print('first difference at', i)
                print('  request:', json.dumps(a, ensure_ascii=False)[:300])
                print('  export :', json.dumps(b, ensure_ascii=False)[:300])
                break
    rest = exp[n:]
    print('export after the request (the reply):', [(r, b.get('type')) for r, b in rest])
    got_markers = Counter(markers(got, prefix))
    print('markers in request (conversation part):', dict(sorted(got_markers.items())))
    dup = {k: v for k, v in got_markers.items() if v > 1}
    print('markers seen more than once:', dup or 'none')


if __name__ == '__main__':
    main()
