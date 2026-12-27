#!/usr/bin/env python3
"""Prints the structure of a Claude Code session JSONL: one line per record
with its type, ids, links and the kinds/sizes of its content blocks. Text is
shown only when --text is given (synthetic sessions only)."""
import json, sys

def blocks(content, show):
    if isinstance(content, str):
        return [('str', len(content), content[:60] if show else '')]
    out = []
    for b in content or []:
        t = b.get('type')
        extra = ''
        if t == 'text': extra = b['text'][:70] if show else len(b['text'])
        elif t == 'thinking': extra = 'thinking_len=%d sig_len=%d' % (len(b.get('thinking', '')), len(b.get('signature', '')))
        elif t == 'tool_use': extra = '%s id=%s' % (b.get('name'), b.get('id', '')[-6:])
        elif t == 'tool_result': extra = 'for=%s err=%s' % (b.get('tool_use_id', '')[-6:], b.get('is_error'))
        elif t == 'image': extra = b.get('source', {}).get('media_type')
        out.append((t, extra))
    return out

show = '--text' in sys.argv
for n, line in enumerate(open(sys.argv[1])):
    e = json.loads(line)
    t = e.get('type')
    if t in ('user', 'assistant', 'system', 'attachment'):
        msg = e.get('message') or {}
        flags = [k for k in ('isSidechain', 'isMeta', 'isCompactSummary', 'isVisibleInTranscriptOnly', 'isApiErrorMessage') if e.get(k)]
        att = e.get('attachment', {}).get('type') if isinstance(e.get('attachment'), dict) else ''
        sub = e.get('subtype') or ''
        extra = ''
        if sub == 'compact_boundary':
            extra = json.dumps({k: v for k, v in (e.get('compactMetadata') or {}).items()})[:400] + ' logicalParent=%s' % (e.get('logicalParentUuid') or '')[:8]
        if t == 'attachment':
            extra = 'renderedRole=%s rendered=%s' % (e.get('renderedRole'), (json.dumps(e.get('rendered'))[:80] if show else len(json.dumps(e.get('rendered')))))
        tr = ''
        if e.get('toolUseResult') is not None:
            tr = 'toolUseResult=%s' % type(e['toolUseResult']).__name__
        print(n, t, sub, att, (e.get('uuid') or '')[:8], '<-', (e.get('parentUuid') or '')[:8], flags, msg.get('role', ''), msg.get('id', '')[-6:] if msg.get('id') else '', blocks(msg.get('content'), show), tr, extra)
    else:
        info = ''
        if t == 'api-request': info = 'keep=%s tail=%d' % (e.get('keep'), len(e.get('tail', [])))
        print(n, t, info)
