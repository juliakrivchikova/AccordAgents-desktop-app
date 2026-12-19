#!/usr/bin/env python3
"""Step-0 exporter for Claude Code 2.1.337 sessions.

Reads a session JSONL and prints, as JSON, the sequence that is in the model's
context now (the "logical" export):
  - the active branch: from the leaf up the `parentUuid` links to the root or
    to the latest `system/compact_boundary` (its `parentUuid` is null);
  - after a compaction: the boundary, its summary (`isCompactSummary`) and the
    messages the compaction kept as they were (`compactMetadata.preservedSegment`
    head..tail, else `preservedMessages.allUuids/uuids`) inserted right after
    the summary (their anchor), then everything written after it;
  - subagent records (`isSidechain`, `<id>/subagents/*.jsonl`) are not part of
    the main context and are left out; only the Agent call and its result are.
Each item keeps its role, its kind, its links (tool_use id <-> tool_result
tool_use_id) and its source uuid. Assistant records that share one API message
id are one assistant message. Attachments (CLI framing: CLAUDE.md, skills,
environment, ...) are kept as `context` items with the text the CLI renders and
the role it renders them in. A tool call carries the input the API got
(`wireToolInputs`), not the normalized copy in `message.content`.

Usage: export.py <session.jsonl> [--leaf <uuid>]
"""
import json, sys

CHAIN_TYPES = {'user', 'assistant', 'attachment', 'system'}


def load(path):
    return [json.loads(line) for line in open(path) if line.strip()]


def active_chain(rows, leaf_uuid=None):
    by_uuid = {r['uuid']: r for r in rows if r.get('uuid')}
    main = [r for r in rows if r.get('type') in CHAIN_TYPES and r.get('uuid') and not r.get('isSidechain')]
    leaf = by_uuid[leaf_uuid] if leaf_uuid else main[-1]
    chain, seen, cur = [], set(), leaf
    while cur is not None and cur['uuid'] not in seen:
        seen.add(cur['uuid'])
        chain.append(cur)
        parent = cur.get('parentUuid')
        cur = by_uuid.get(parent) if parent else None
    chain.reverse()
    if chain and chain[0].get('subtype') == 'compact_boundary':
        chain = insert_preserved(chain, by_uuid)
    return regroup_replies(chain, main)


def regroup_replies(chain, main):
    """One reply (one API message id) is written as one record per block, and
    its parallel calls hang off each other with their results in between; the
    next turn may continue from any of them, so the `parentUuid` walk can miss
    sibling calls and their results, and a user message that arrived mid-reply
    can sit between its blocks. The CLI sends the whole reply as one message
    and its results after it: at the first record of a reply all its records
    (stream order: `apiBlockIndex`, then file order) are placed, followed by
    the results of the sibling calls the walk missed."""
    records_of = {}
    for position, r in enumerate(main):
        if r.get('type') == 'assistant' and (r.get('message') or {}).get('id'):
            records_of.setdefault(r['message']['id'], []).append((position, r))
    result_record = {}
    for r in main:
        content = (r.get('message') or {}).get('content') if r.get('type') == 'user' else None
        for b in content if isinstance(content, list) else []:
            if b.get('type') == 'tool_result':
                result_record.setdefault(b.get('tool_use_id'), r)
    on_chain = {r['uuid'] for r in chain}
    out, placed, grouped = [], set(), set()
    for r in chain:
        message_id = (r.get('message') or {}).get('id') if r.get('type') == 'assistant' else None
        if not message_id or len(records_of.get(message_id, [])) < 2:
            if r['uuid'] not in placed:
                out.append(r)
                placed.add(r['uuid'])
            continue
        if message_id in grouped:
            continue
        grouped.add(message_id)
        group, seen_blocks = [], set()
        for position, x in sorted(records_of[message_id], key=lambda p: (p[1].get('apiBlockIndex') is None, p[1].get('apiBlockIndex') or 0, p[0])):
            key = json.dumps(x['message'].get('content'), sort_keys=True)
            if key in seen_blocks or x['uuid'] in placed:
                continue
            seen_blocks.add(key)
            group.append(x)
        missed_results = []
        for x in group:
            if x['uuid'] in on_chain:
                continue
            for b in x['message'].get('content') or []:
                found = result_record.get(b.get('id')) if b.get('type') == 'tool_use' else None
                if found is not None and found['uuid'] not in on_chain and found['uuid'] not in placed and found not in missed_results:
                    missed_results.append(found)
        for x in group + missed_results:
            out.append(dict(x, _sibling=True) if x['uuid'] not in on_chain else x)
            placed.add(x['uuid'])
    return out


def preserved_entries(meta, by_uuid):
    segment = meta.get('preservedSegment')
    if segment and segment.get('tailUuid') in by_uuid:
        out, cur = [], by_uuid[segment['tailUuid']]
        while cur is not None:
            out.append(cur)
            if cur['uuid'] == segment.get('headUuid'):
                break
            parent = cur.get('parentUuid')
            cur = by_uuid.get(parent) if parent else None
        out.reverse()
        return segment.get('anchorUuid'), out, 'preservedSegment'
    kept = meta.get('preservedMessages')
    if kept:
        ids = kept.get('allUuids') or kept.get('uuids') or []
        return kept.get('anchorUuid'), [by_uuid[i] for i in ids if i in by_uuid], 'preservedMessages'
    return None, [], None


def insert_preserved(chain, by_uuid):
    meta = chain[0].get('compactMetadata') or {}
    anchor, kept, source = preserved_entries(meta, by_uuid)
    chain[0]['_preservedSource'] = source
    if not kept:
        return chain
    at = next((i for i, r in enumerate(chain) if r['uuid'] == anchor), 1)
    return chain[:at + 1] + [dict(r, _preserved=True) for r in kept] + chain[at + 1:]


def part_of(block):
    kind = block.get('type')
    if kind == 'text':
        return {'type': 'text', 'text': block['text']}
    if kind == 'image':
        return {'type': 'image', 'source': block.get('source')}
    if kind == 'document':
        return {'type': 'document', 'source': block.get('source')}
    return {'type': kind, 'raw': block}


def items_of(chain):
    """Items in API order: the CLI writes each block of a reply as its own
    record and each tool result right after its call (A, result A, B, result
    B), but sends one assistant message with all calls and then one user
    message with all results; results are held until the reply's message id
    changes."""
    items, held, open_id = [], [], None

    def flush():
        items.extend(held)
        held.clear()

    for r in chain:
        kind = r.get('type')
        message_id = (r.get('message') or {}).get('id') if kind == 'assistant' else None
        is_result_only = kind == 'user' and isinstance((r.get('message') or {}).get('content'), list) and all(
            b.get('type') == 'tool_result' for b in r['message']['content']) and r['message']['content']
        if not (kind == 'assistant' and message_id == open_id) and not is_result_only:
            flush()
        open_id = message_id if kind == 'assistant' else (open_id if is_result_only else None)
        base = {'uuid': r['uuid'], **({'preserved': True} if r.get('_preserved') else {}), **({'offBranchSibling': True} if r.get('_sibling') else {}), **({'line': r['_line']} if '_line' in r else {})}
        if kind == 'system':
            if r.get('subtype') == 'compact_boundary':
                meta = r.get('compactMetadata') or {}
                items.append({**base, 'type': 'compaction', 'trigger': meta.get('trigger'), 'preTokens': meta.get('preTokens'),
                              'postTokens': meta.get('postTokens'), 'keptBy': r.get('_preservedSource')})
            else:
                items.append({**base, 'type': 'cli_note', 'subtype': r.get('subtype'), 'inContext': False})
            continue
        if kind == 'attachment':
            if r['attachment'].get('type') == 'thinking_stripped':
                # The API refused a thinking block (no or a foreign signature)
                # and the CLI resent without thinking: from here on it sends
                # none of the thinking blocks before this record.
                flush()
                for earlier in items:
                    if earlier['type'] == 'reasoning':
                        earlier['inContext'] = False
                items.append({**base, 'type': 'cli_note', 'subtype': 'thinking_stripped', 'scope': r['attachment'].get('scope'), 'inContext': False})
                continue
            if r.get('rendered'):
                items.append({**base, 'type': 'context', 'attachment': r['attachment'].get('type'), 'renderedRole': r.get('renderedRole'),
                              'besideToolResult': bool(r.get('renderedBesideToolResult')),
                              'texts': [x.get('content') for x in r['rendered']]})
            continue
        message = r.get('message') or {}
        content = message.get('content')
        blocks = [{'type': 'text', 'text': content}] if isinstance(content, str) else (content or [])
        if kind == 'user':
            origin = 'compact_summary' if r.get('isCompactSummary') else 'meta' if r.get('isMeta') else 'user'
            results = [b for b in blocks if b.get('type') == 'tool_result']
            for b in results:
                (held if is_result_only else items).append({**base, 'type': 'tool_result', 'callId': b.get('tool_use_id'), 'isError': bool(b.get('is_error')),
                              'content': b.get('content')})
            rest = [b for b in blocks if b.get('type') != 'tool_result']
            if rest:
                items.append({**base, 'type': 'message', 'role': 'user', 'origin': origin, 'parts': [part_of(b) for b in rest]})
        elif kind == 'assistant':
            if r.get('isApiErrorMessage'):
                # The CLI's own error line ("API Error: ..."), never sent.
                items.append({**base, 'type': 'cli_note', 'subtype': 'api_error', 'inContext': False})
                continue
            for b in blocks:
                t = b.get('type')
                if t == 'thinking':
                    items.append({**base, 'type': 'reasoning', 'messageId': message_id, 'text': b.get('thinking', ''), 'signature': b.get('signature'), 'raw': b})
                elif t == 'redacted_thinking':
                    items.append({**base, 'type': 'reasoning', 'messageId': message_id, 'redacted': b.get('data'), 'raw': b})
                elif t == 'tool_use':
                    # message.content keeps the input after the CLI normalized it
                    # (Bash: `cd <cwd> && ` stripped; Edit: `replace_all: false`
                    # added); the API gets the model's own input, kept in
                    # `wireToolInputs[<tool_use id>]`.
                    wire = (r.get('wireToolInputs') or {}).get(b.get('id'))
                    sent = {**b, 'input': wire} if wire is not None else b
                    items.append({**base, 'type': 'tool_call', 'messageId': message_id, 'id': b.get('id'), 'name': b.get('name'), 'arguments': sent.get('input'),
                                  'storedArguments': b.get('input') if wire is not None and wire != b.get('input') else None, 'raw': sent})
                elif t == 'text':
                    items.append({**base, 'type': 'message', 'role': 'assistant', 'messageId': message_id, 'parts': [part_of(b)], 'raw': b})
                else:
                    items.append({**base, 'type': 'assistant_block', 'messageId': message_id, 'raw': b})
    flush()
    drop_reasoning_only_replies(items)
    return items


def drop_reasoning_only_replies(items):
    """A reply that ended with reasoning only (no text, no call) is not sent
    again: its reasoning is marked out of context (seen 6 of 6 in her
    sessions' request records)."""
    kinds = {}
    for it in items:
        if it.get('messageId') and it['type'] in ('reasoning', 'tool_call', 'message', 'assistant_block'):
            kinds.setdefault(it['messageId'], set()).add(it['type'])
    for it in items:
        if it['type'] == 'reasoning' and kinds.get(it.get('messageId')) == {'reasoning'}:
            it['inContext'] = False
            it['outOfContextReason'] = 'reasoning_only_reply'


def main():
    path = sys.argv[1]
    leaf = sys.argv[sys.argv.index('--leaf') + 1] if '--leaf' in sys.argv else None
    chain = active_chain(load(path), leaf)
    print(json.dumps({'format': 'claude-code-export/probe-v0', 'items': items_of(chain)}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
