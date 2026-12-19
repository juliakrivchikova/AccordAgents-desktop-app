#!/usr/bin/env python3
"""Step-0 "return to Claude Code" probe: how a session that went to another
provider and comes back keeps Claude's signed thinking.

  append <session.jsonl>
      Appends the other provider's turns (a user message, an assistant text
      with a call of a tool Claude Code does not have, its result, a reply) to
      the SAME session file after its last record: append-only, Claude's
      earlier records untouched.
  rebuild <export.json> <cwd> <new-session-id>
      Writes a NEW session from an export (export.py) the way an importer that
      rebuilds from the neutral format would: messages, signed thinking, calls
      and results, without the CLI's attachments (its CLAUDE.md, skills,
      environment reminders) and without its prompt snapshot.
No model turn and no tool runs here: it only writes files.
"""
import json, os, re, sys, uuid
from datetime import datetime, timezone

VERSION = '2.1.337'


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def base(kind, parent, session_id, cwd):
    return {'parentUuid': parent, 'isSidechain': False, 'userType': 'external', 'cwd': cwd, 'sessionId': session_id,
            'version': VERSION, 'gitBranch': '', 'type': kind, 'uuid': str(uuid.uuid4()), 'timestamp': now()}


def assistant_message(blocks):
    return {'id': f'msg_import_{uuid.uuid4().hex[:20]}', 'type': 'message', 'role': 'assistant', 'model': '<synthetic>', 'content': blocks,
            'stop_reason': 'tool_use' if any(b['type'] == 'tool_use' for b in blocks) else 'end_turn', 'stop_sequence': None,
            'usage': {'input_tokens': 0, 'output_tokens': 0}}


def append(path):
    rows = [json.loads(line) for line in open(path) if line.strip()]
    main = [r for r in rows if r.get('type') in ('user', 'assistant', 'attachment', 'system') and r.get('uuid') and not r.get('isSidechain')]
    leaf = main[-1]
    session_id, cwd = leaf['sessionId'], leaf['cwd']
    out, parent = [], leaf['uuid']
    plan = [
        ('user', {'role': 'user', 'content': [{'type': 'text', 'text': 'Question asked while another provider ran this member. Marker M-OTHER-USER-1'}]}),
        ('assistant', assistant_message([{'type': 'text', 'text': 'Another provider answered here. Marker M-OTHER-ASSIST-1'},
                                         {'type': 'tool_use', 'id': 'call_other_01', 'name': 'shell_command', 'input': {'command': 'echo M-OTHER-ARG-1'}}])),
        ('user', {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': 'call_other_01', 'content': [{'type': 'text', 'text': 'M-OTHER-RESULT-1'}]}]}),
        ('assistant', assistant_message([{'type': 'text', 'text': 'The command printed its marker. Marker M-OTHER-ASSIST-2'}])),
    ]
    for kind, message in plan:
        record = {**base(kind, parent, session_id, cwd), 'message': message}
        out.append(record)
        parent = record['uuid']
    with open(path, 'a') as f:
        for r in out:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print(f'appended {len(out)} records after {leaf["uuid"]}')


def rebuild(export_path, cwd, session_id):
    items = json.load(open(export_path))['items']
    real = os.path.realpath(cwd)
    folder = os.path.join(os.path.expanduser('~/.claude/projects'), re.sub(r'[^A-Za-z0-9]', '-', real))
    os.makedirs(folder, exist_ok=True)
    records, parent, pending, results, message_id = [], None, [], [], None

    def add(kind, message):
        nonlocal parent
        record = {**base(kind, parent, session_id, real), 'message': message}
        records.append(record)
        parent = record['uuid']

    def flush():
        nonlocal pending, results, message_id
        if pending:
            add('assistant', {**assistant_message(pending), 'id': message_id or f'msg_import_{uuid.uuid4().hex[:20]}'})
        if results:
            add('user', {'role': 'user', 'content': results})
        pending, results, message_id = [], [], None

    for it in items:
        t = it['type']
        if t in ('context', 'cli_note', 'compaction'):
            continue
        if t == 'reasoning' and it.get('inContext', True):
            if results or (message_id and it['messageId'] != message_id):
                flush()
            message_id = it['messageId']
            pending.append({'type': 'thinking', 'thinking': it.get('text', ''), 'signature': it.get('signature')})
        elif t == 'tool_call':
            if results or (message_id and it['messageId'] != message_id):
                flush()
            message_id = it['messageId']
            pending.append({'type': 'tool_use', 'id': it['id'], 'name': it['name'], 'input': it['arguments']})
        elif t == 'tool_result':
            block = {'type': 'tool_result', 'tool_use_id': it['callId'], 'content': it['content']}
            if it['isError']:
                block['is_error'] = True
            results.append(block)
        elif t == 'message' and it['role'] == 'assistant':
            if results or (message_id and it['messageId'] != message_id):
                flush()
            message_id = it['messageId']
            pending.extend({'type': 'text', 'text': p['text']} for p in it['parts'])
        elif t == 'message' and it['role'] == 'user':
            flush()
            add('user', {'role': 'user', 'content': [({'type': 'text', 'text': p['text']} if p['type'] == 'text' else {'type': p['type'], 'source': p['source']}) for p in it['parts']]})
    flush()
    path = os.path.join(folder, f'{session_id}.jsonl')
    with open(path, 'w') as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + '\n')
    print(path)


if __name__ == '__main__':
    if sys.argv[1] == 'append':
        append(sys.argv[2])
    else:
        rebuild(sys.argv[2], sys.argv[3], sys.argv[4])
