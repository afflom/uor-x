#!/usr/bin/env python3
"""Check a uor-x bag: a readable ZIP, BagIt 1.0 tag files, every payload file in both
manifests with its SHA-256 and SHA-512, and the Payload-Oxum. Exit 1 with the reason."""
import hashlib, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None, "a member's CRC does not match"
names = z.namelist()
read = lambda n: z.read(n)
assert read("bagit.txt") == b"BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n", "bagit.txt"
payload = [n for n in names if n.startswith("data/")]
for algorithm in ("sha256", "sha512"):
    rows = dict(reversed(line.split(" ", 1)) for line in read(f"manifest-{algorithm}.txt").decode().splitlines())
    assert sorted(rows) == sorted(payload), f"manifest-{algorithm} lists {sorted(rows)}, payload is {sorted(payload)}"
    for n in payload:
        assert hashlib.new(algorithm, read(n)).hexdigest() == rows[n], f"{algorithm} of {n}"
info = dict(line.split(": ", 1) for line in read("bag-info.txt").decode().splitlines())
octets = sum(len(read(n)) for n in payload)
assert info["Payload-Oxum"] == f"{octets}.{len(payload)}", "Payload-Oxum"
print(f"valid bag: {len(payload)} payload files, {octets} octets")
