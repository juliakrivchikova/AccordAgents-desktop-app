#!/usr/bin/env python3
"""Step-0 importer, variant (a): writes the neutral fixture
(probes/fixture.json) as a Claude Code 2.1.337 session JSONL in the CLI's
project folder of <cwd>, so that `claude --resume <session-id>` continues it.
No model turn, no tool runs: it only writes the file.

Mapping (one record per API message, linked by parentUuid):
  message user        -> {type:user, message:{role:user, content:[text|image]}}
  reasoning + message assistant + tool_calls that follow
                      -> one {type:assistant} record (one API message:
                         [thinking?, text, tool_use, tool_use])
  tool_results that follow those calls
                      -> one {type:user} record with every tool_result, in the
                         fixture's order (here the reverse of the calls)
Options:
  --reasoning omit|unsigned|text|plain  how the unsigned foreign reasoning goes in
                                   (default unsigned: a thinking block with no
                                   signature; text: a <reasoning> text block;
                                   plain: its bare text as a text block)
  --rename-tool Old=New            give a call another name (a tool the
                                   receiving CLI does not have)
  --per-block                      write each assistant block as its own record
                                   with a shared message id, as the CLI does

Usage: import_fixture.py <fixture.json> <cwd> <session-id> [options]
Prints the path of the written JSONL.
"""
import base64, json, os, re, sys, uuid
from datetime import datetime, timedelta, timezone

VERSION = '2.1.337'


def opt(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def project_dir(cwd):
    real = os.path.realpath(cwd)
    return os.path.join(os.path.expanduser('~/.claude/projects'), re.sub(r'[^A-Za-z0-9]', '-', real)), real


def main():
    fixture_path, cwd, session_id = sys.argv[1], sys.argv[2], sys.argv[3]
    reasoning_mode = opt('--reasoning', 'unsigned')
    renames = dict(r.split('=', 1) for r in ([opt('--rename-tool')] if opt('--rename-tool') else []))
    per_block = '--per-block' in sys.argv
    fixture = json.load(open(fixture_path))
    folder, real_cwd = project_dir(cwd)
    os.makedirs(folder, exist_ok=True)
    out = os.path.join(folder, f'{session_id}.jsonl')
    clock = datetime.now(timezone.utc) - timedelta(minutes=5)
    records, parent = [], None

    def stamp():
        nonlocal clock
        clock += timedelta(seconds=1)
        return clock.isoformat(timespec='milliseconds').replace('+00:00', 'Z')

    def common(kind):
        return {'parentUuid': parent, 'isSidechain': False, 'userType': 'external', 'cwd': real_cwd, 'sessionId': session_id,
                'version': VERSION, 'gitBranch': '', 'type': kind, 'uuid': str(uuid.uuid4()), 'timestamp': stamp()}

    def add(record):
        nonlocal parent
        records.append(record)
        parent = record['uuid']

    def user(content):
        add({**common('user'), 'message': {'role': 'user', 'content': content}})

    def assistant(blocks):
        message_id = f'msg_import_{uuid.uuid4().hex[:20]}'
        groups = [[b] for b in blocks] if per_block else [blocks]
        for group in groups:
            add({**common('assistant'), 'message': {'id': message_id, 'type': 'message', 'role': 'assistant', 'model': '<synthetic>',
                 'content': group, 'stop_reason': 'tool_use' if any(b['type'] == 'tool_use' for b in blocks) else 'end_turn',
                 'stop_sequence': None, 'usage': {'input_tokens': 0, 'output_tokens': 0}}})

    base_dir = os.path.dirname(os.path.abspath(fixture_path))
    pending_assistant, pending_results = [], []

    def flush_assistant():
        if pending_assistant:
            assistant(list(pending_assistant))
            pending_assistant.clear()

    def flush_results():
        if pending_results:
            user(list(pending_results))
            pending_results.clear()

    for item in fixture['items']:
        t = item['type']
        if t == 'reasoning':
            flush_results()
            if reasoning_mode == 'unsigned':
                pending_assistant.append({'type': 'thinking', 'thinking': item['text']})
            elif reasoning_mode == 'text':
                pending_assistant.append({'type': 'text', 'text': f"<reasoning>\n{item['text']}\n</reasoning>"})
            elif reasoning_mode == 'plain':
                pending_assistant.append({'type': 'text', 'text': item['text']})
        elif t == 'message' and item['role'] == 'assistant':
            flush_results()
            if pending_assistant and any(b['type'] == 'tool_use' for b in pending_assistant):
                flush_assistant()
            pending_assistant.extend({'type': 'text', 'text': p['text']} for p in item['parts'])
        elif t == 'tool_call':
            flush_results()
            pending_assistant.append({'type': 'tool_use', 'id': item['id'], 'name': renames.get(item['name'], item['name']), 'input': item['arguments']})
        elif t == 'tool_result':
            flush_assistant()
            block = {'type': 'tool_result', 'tool_use_id': item['callId'], 'content': [{'type': 'text', 'text': c['text']} for c in item['content']]}
            if item.get('isError'):
                block['is_error'] = True
            pending_results.append(block)
        elif t == 'message' and item['role'] == 'user':
            flush_assistant()
            flush_results()
            content = []
            for p in item['parts']:
                if p['type'] == 'text':
                    content.append({'type': 'text', 'text': p['text']})
                elif p['type'] == 'image':
                    data = base64.b64encode(open(os.path.join(base_dir, p['path']), 'rb').read()).decode()
                    content.append({'type': 'image', 'source': {'type': 'base64', 'media_type': p['mimeType'], 'data': data}})
            user(content)
    flush_assistant()
    flush_results()
    with open(out, 'w') as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print(out)


if __name__ == '__main__':
    main()
