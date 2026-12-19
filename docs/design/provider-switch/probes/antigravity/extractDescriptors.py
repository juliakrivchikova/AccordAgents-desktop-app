"""Extract the protobuf file descriptors compiled into the agy binary into one FileDescriptorSet.

Go protobuf keeps every .proto file's serialized FileDescriptorProto in the binary. This walks the
wire format from each `0x0a <len> <name>.proto` start and keeps the longest clean parse per file name.
Usage: python3 -I extractDescriptors.py <agy-binary> <out.pb>
Then: protoc --descriptor_set_in=<out.pb> --decode=<type> <file.proto> < blob
"""
import sys

FIELDS = {1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2, 7: 2, 8: 2, 9: 2, 10: None, 11: None, 12: 2, 14: 0, 15: 2}


def varint(data, pos):
    shift = 0
    value = 0
    while pos < len(data):
        byte = data[pos]
        pos += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, pos
        shift += 7
        if shift > 63:
            return None, pos
    return None, pos


def walk(data, start, limit):
    pos = start
    seen_name = False
    last_field = 0
    while pos < limit:
        tag, next_pos = varint(data, pos)
        if tag is None:
            break
        field, wire = tag >> 3, tag & 7
        if field not in FIELDS or field < last_field:
            break
        expected = FIELDS[field]
        if expected is not None and wire != expected:
            break
        if wire == 0:
            _, next_pos = varint(data, next_pos)
        elif wire == 2:
            length, next_pos = varint(data, next_pos)
            if length is None or next_pos + length > limit:
                break
            next_pos += length
        else:
            break
        if field == 1:
            if seen_name:
                break
            seen_name = True
        last_field = field
        pos = next_pos
    return pos


def main():
    binary, out = sys.argv[1], sys.argv[2]
    data = open(binary, "rb").read()
    found = {}
    index = 0
    while True:
        index = data.find(b".proto", index + 1)
        if index < 0:
            break
        end = index + len(b".proto")
        for name_length in range(7, 120):
            name_start = end - name_length
            if name_start < 2 or data[name_start - 1] != name_length or data[name_start - 2] != 0x0A:
                continue
            name = data[name_start:end]
            if not all(32 < byte < 127 for byte in name):
                continue
            start = name_start - 2
            if end >= len(data) or data[end] != 0x12:
                continue
            stop = walk(data, start, min(len(data), start + 4_000_000))
            size = stop - start
            key = name.decode()
            if size > 40 and size > len(found.get(key, b"")):
                found[key] = data[start:stop]
    with open(out, "wb") as handle:
        for key in sorted(found):
            blob = found[key]
            length = len(blob)
            prefix = bytearray([0x0A])
            while True:
                byte = length & 0x7F
                length >>= 7
                prefix.append(byte | (0x80 if length else 0))
                if not length:
                    break
            handle.write(bytes(prefix) + blob)
    print(f"{len(found)} descriptors")


main()
