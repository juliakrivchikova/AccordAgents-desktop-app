"""Make the descriptor set from extractDescriptors.py loadable by Python protobuf.

  python3 -I prepareDescriptors.py <agy-descriptors.pb> <out.pb> [<protoc include dir, default /usr/local/include>]

1. Keeps only the FileDescriptorProtos that protoc can decode (a walk sometimes runs a few bytes past a
   file's end: those are trimmed one byte at a time until protoc accepts the rest).
2. Rewrites FileDescriptorProto.edition (field 14) 1001 (EDITION_2024) to 1000 (EDITION_2023): agy 1.6.0
   carries 2024 files, the pip protobuf runtime used here refuses them, and the messages read do not
   depend on 2024-only features.
"""
import subprocess
import sys

MAX_TRIM = 64
EDITION_FIELD = 14
EDITION_2024 = 1001
EDITION_2023 = 1000


def varint(data, pos):
    shift = 0
    value = 0
    while True:
        byte = data[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7


def encode_varint(value):
    out = bytearray()
    while True:
        low = value & 0x7F
        value >>= 7
        out.append(low | (0x80 if value else 0))
        if not value:
            return bytes(out)


def files_in(data):
    pos = 0
    while pos < len(data):
        assert data[pos] == 0x0A
        length, start = varint(data, pos + 1)
        yield data[start:start + length]
        pos = start + length


def decodes(blob, include):
    result = subprocess.run(["protoc", "--decode=google.protobuf.FileDescriptorProto", "-I" + include, "google/protobuf/descriptor.proto"],
                            input=blob, capture_output=True)
    return result.returncode == 0


def valid_file(blob, include):
    if decodes(blob, include):
        return blob
    for cut in range(1, MAX_TRIM):
        if decodes(blob[:-cut], include):
            return blob[:-cut]
    return None


def with_edition_2023(blob):
    pos = 0
    out = bytearray()
    while pos < len(blob):
        tag, after_tag = varint(blob, pos)
        field, wire = tag >> 3, tag & 7
        if wire == 0:
            value, end = varint(blob, after_tag)
            if field == EDITION_FIELD and value == EDITION_2024:
                value = EDITION_2023
            out += encode_varint(tag) + encode_varint(value)
            pos = end
        elif wire == 2:
            length, start = varint(blob, after_tag)
            out += blob[pos:start + length]
            pos = start + length
        else:
            raise SystemExit("unexpected wire type %d" % wire)
    return bytes(out)


def main():
    source, target = sys.argv[1], sys.argv[2]
    include = sys.argv[3] if len(sys.argv) > 3 else "/usr/local/include"
    out = bytearray()
    kept = dropped = 0
    for blob in files_in(open(source, "rb").read()):
        valid = valid_file(blob, include)
        if valid is None:
            dropped += 1
            continue
        patched = with_edition_2023(valid)
        out += b"\x0a" + encode_varint(len(patched)) + patched
        kept += 1
    open(target, "wb").write(out)
    print("kept", kept, "dropped", dropped)


main()
