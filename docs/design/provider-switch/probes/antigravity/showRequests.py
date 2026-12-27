"""Print the shape of every request a mock log holds: path, step, and each `contents` entry
(role, part kinds, and a short text with any marker M-...). Usage: python3 -I showRequests.py <log.jsonl> [seq...]"""
import json
import re
import sys

MARKER = re.compile(r"M-[A-Z]+-\d+-[A-Z0-9]{4}")


def part_kind(part):
    if "functionCall" in part:
        call = part["functionCall"]
        return f"call:{call.get('name')}({json.dumps(call.get('args'))[:80]})" + (" +sig" if "thoughtSignature" in part else "")
    if "functionResponse" in part:
        response = part["functionResponse"]
        body = json.dumps(response.get("response"))
        return f"result:{response.get('name')}[{len(body)}c {','.join(MARKER.findall(body))}]" + (" parts" if response.get("parts") else "")
    if "inlineData" in part:
        data = part["inlineData"]
        return f"inline:{data.get('mimeType')}[{len(data.get('data', ''))}b64]"
    if "fileData" in part:
        return f"file:{json.dumps(part['fileData'])[:80]}"
    if "text" in part:
        text = part["text"]
        tag = "thought" if part.get("thought") else "text"
        return f"{tag}[{len(text)}c {','.join(MARKER.findall(text))}]" + (" +sig" if "thoughtSignature" in part else "")
    return "other:" + ",".join(part.keys())


def main():
    path = sys.argv[1]
    wanted = {int(value) for value in sys.argv[2:]}
    for line in open(path):
        record = json.loads(line)
        if wanted and record["seq"] not in wanted:
            continue
        body = record.get("body") or {}
        wrapper = body if isinstance(body, dict) and isinstance(body.get("request"), dict) else None
        if wrapper:  # agy's own sign-in route (Cloud Code v1internal): the Gemini request sits in `request`
            body = wrapper["request"]
        if not isinstance(body, dict) or "contents" not in body:
            continue
        contents = body.get("contents", [])
        system = body.get("systemInstruction", {}).get("parts", [])
        system_chars = sum(len(part.get("text", "")) for part in system)
        tools = [decl["name"] for tool in body.get("tools", []) for decl in tool.get("functionDeclarations", [])]
        extra = f" model={wrapper.get('model')} type={wrapper.get('requestType')}" if wrapper else ""
        print(f"#{record['seq']} {record['path']}{extra} step={record.get('step')} contents={len(contents)} system={system_chars}c tools={len(tools)}")
        for index, content in enumerate(contents):
            kinds = " | ".join(part_kind(part) for part in content.get("parts", []))
            print(f"   [{index}] {content.get('role')}: {kinds}")


main()
