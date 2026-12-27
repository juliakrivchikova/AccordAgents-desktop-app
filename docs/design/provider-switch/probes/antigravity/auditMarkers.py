"""Count every fixture marker M-... in one captured request body (contents only, then system/tools),
in order, with the role and part kind it sits in. Also checks the image by sha256.
  python3 -I auditMarkers.py <requests.jsonl> <seq> <fixture.json> [<image.png>]"""
import base64
import hashlib
import json
import re
import sys

MARKER = re.compile(r"M-[A-Z]+-\d+-[A-Z0-9]{4}")


def walk_parts(contents):
    for index, content in enumerate(contents):
        for part in content.get("parts", []):
            if "text" in part:
                yield index, content.get("role"), "thought" if part.get("thought") else "text", part["text"]
            if "functionCall" in part:
                yield index, content.get("role"), "functionCall", json.dumps(part["functionCall"])
            if "functionResponse" in part:
                response = part["functionResponse"]
                yield index, content.get("role"), "functionResponse", json.dumps(response.get("response"))
                for inner in response.get("parts", []):
                    if "inlineData" in inner:
                        yield index, content.get("role"), "functionResponse.inlineData", inner["inlineData"]
            if "inlineData" in part:
                yield index, content.get("role"), "inlineData", part["inlineData"]


def main():
    log, seq, fixture_path = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    image = open(sys.argv[4], "rb").read() if len(sys.argv) > 4 else None
    body = next(json.loads(line) for line in open(log) if json.loads(line)["seq"] == seq)["body"]
    if isinstance(body.get("request"), dict):  # Cloud Code v1internal wrapper (agy's own sign-in)
        body = body["request"]
    expected = []
    for marker in MARKER.findall(open(fixture_path).read()):
        if marker not in expected:
            expected.append(marker)
    found = []
    images = []
    for index, role, kind, value in walk_parts(body.get("contents", [])):
        if isinstance(value, dict):
            digest = hashlib.sha256(base64.b64decode(value.get("data", ""))).hexdigest()
            images.append({"content": index, "role": role, "kind": kind, "mimeType": value.get("mimeType"), "sha256": digest,
                           "matchesFixture": image is not None and digest == hashlib.sha256(image).hexdigest()})
            continue
        for marker in MARKER.findall(value):
            found.append({"marker": marker, "content": index, "role": role, "kind": kind})
    outside = json.dumps({"systemInstruction": body.get("systemInstruction"), "tools": body.get("tools")})
    counts = {marker: sum(1 for item in found if item["marker"] == marker) for marker in expected}
    order = [item["marker"] for item in found if item["marker"] in expected]
    first_seen = [marker for position, marker in enumerate(order) if marker not in order[:position]]
    print(json.dumps({
        "seq": seq,
        "missing": [marker for marker, count in counts.items() if count == 0],
        "duplicated": [marker for marker, count in counts.items() if count > 1],
        "inSystemOrTools": [marker for marker in expected if marker in outside],
        "orderAsFixture": first_seen == [marker for marker in expected if counts[marker] > 0],
        "found": found,
        "images": images,
    }, indent=1))


main()
