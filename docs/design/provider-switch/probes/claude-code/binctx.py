import sys, mmap, re
path, pat, width = sys.argv[1], sys.argv[2].encode(), int(sys.argv[3])
maxn = int(sys.argv[4]) if len(sys.argv) > 4 else 5
with open(path, 'rb') as f:
    m = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
    seen = set(); n = 0; start = 0
    while n < maxn:
        i = m.find(pat, start)
        if i < 0: break
        start = i + 1
        chunk = m[max(0, i-width): i+len(pat)+width]
        key = chunk[width-50:width+50]
        if key in seen: continue
        seen.add(key); n += 1
        print('=====', i)
        print(chunk.decode('utf-8', 'replace'))
