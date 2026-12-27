#!/usr/bin/env python3
"""Checks the CLI's own record of its requests (Claude Code 2.1.337) against
captured bodies.

Per API request of the main conversation the CLI writes to the session JSONL:
  api-request-shape {shapeHash, shape: {system, tools}}      (once per shape)
  api-request-blob  {hash, message}            (only for some messages)
  api-request       {params, shapeHash, keep, tail[hashes], cacheControl[paths]}
messages(request) = messages(request named by `base`)[:keep] + messages named
by `tail` (`base` is the previous request almost always; none: keep is 0).
A message's hash is sha256 of its JSON with sorted keys and no spaces, its
content as a list of blocks (a string becomes one text block) and without
`cache_control` (measured here; the CLI records the cache paths separately).
Messages the transcript already holds (assistant replies, tool results) are
named by hash only, with no blob.

Usage: native_request.py <session.jsonl> [<captured-dir>]
"""
import glob, hashlib, json, os, sys


def normalized(message):
    def strip(value):
        if isinstance(value, dict):
            return {k: strip(v) for k, v in value.items() if k != 'cache_control'}
        if isinstance(value, list):
            return [strip(v) for v in value]
        return value
    message = strip(message)
    if isinstance(message.get('content'), str):
        message = {**message, 'content': [{'type': 'text', 'text': message['content']}]}
    return message


def message_hash(message):
    return hashlib.sha256(json.dumps(normalized(message), separators=(',', ':'), ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def recorded(path):
    rows = [json.loads(line) for line in open(path) if line.strip()]
    blobs = {r['hash']: r['message'] for r in rows if r.get('type') == 'api-request-blob'}
    requests, previous, by_id = [], [], {}
    for r in rows:
        if r.get('type') != 'api-request':
            continue
        base = by_id.get(r.get('base'), previous) if r.get('base') else []
        hashes = base[:r.get('keep', 0)] + list(r['tail'])
        by_id[r.get('id')] = hashes
        previous = hashes
        requests.append({'querySource': r.get('querySource'), 'hashes': hashes, 'withBlob': sum(h in blobs for h in hashes),
                         'params': r['params'], 'shapeHash': r.get('shapeHash')})
    bad_blobs = [h for h, m in blobs.items() if message_hash(m) != h]
    return requests, bad_blobs


def main():
    requests, bad_blobs = recorded(sys.argv[1])
    print('recorded requests', len(requests), 'blobs whose hash differs from their content:', len(bad_blobs))
    captured = []
    if len(sys.argv) > 2:
        for f in sorted(glob.glob(os.path.join(sys.argv[2], '*-messages.req.json'))):
            body = json.load(open(f))['body']
            captured.append((os.path.basename(f)[:3], [message_hash(m) for m in body['messages']], body))
    for i, r in enumerate(requests):
        line = f"{i} {r['querySource']} messages={len(r['hashes'])} with_blob={r['withBlob']}"
        if captured:
            same = [n for n, hashes, _ in captured if hashes == r['hashes']]
            line += f" -> captured body with the same messages: {same or 'none'}"
            if same:
                body = next(b for n, _, b in captured if n == same[-1])
                params_same = all(body.get(k) == r['params'].get(k) for k in ('model', 'max_tokens', 'thinking', 'context_management', 'output_config'))
                line += f" params_same={params_same}"
        print(line)


if __name__ == '__main__':
    main()
