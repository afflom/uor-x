# blocks (UorXBlocks): one byte form for the κ store, memory and the wire

The LexLean model of docs/completeness.md group B. The host side is `app/host/blocks/`; the two are held equal
by the host's tests. LexLean source admits no comments, so each module is described here.

## Tree

`leftSize n` is the size of the left subtree of a tree over `n` leaves (n ≥ 2): the largest power of two strictly
below `n`. It is BLAKE3's own split (BLAKE3 spec §2.1: a left subtree holds the largest power of two number of chunks
that leaves at least one for the right), so one shape serves BLAKE3's chunk tree, transport
frames, and every reduction and scan of the rule language (lanes/ imports it; B8). `largestPow2AtMost` is plain
structural recursion on `Nat`, with no fuel, so it is easy to prove against; it is unary, and a host runs it as a
jet (bit length), held to it by κ.

## Content

The canonical content of a column, which κ hashes (B1). It names no lane width and no block size.

* A fixed column's element type has a bit count `b` (lanes' element types: integers of any bits, IEEE formats as
  bit patterns, bool). Its byte width is `byteWidth b = ⌈b / 8⌉`, 8 being the bits of an octet. Each element is
  exactly that many little-endian octets (`elementOctets`), unused high bits zero (`fits`), in index order, with
  nothing between them (`columnOctets`). So a bool is one octet, as rustc lays it out.
* A variable column (byte strings, text) is two fixed columns: `ends`, the exclusive end offset of each element in
  the data (`endsFrom 0`), at `bitLength` of the data's total length bits (derived from the data: an empty total
  gives zero bits and zero-width ends), and the data octets.
* `decodeColumn` reads a column back; `roundTripExample` and the host tests check that it inverts `columnOctets`.

Content is modelled as a list of octets (naturals below `octetRadix`): LexLean has no primitive that makes a byte
from a natural, and a list of octets is what its structural recursion admits.

## Layout

What a host and a transport derive from the content (B2, B5). Every constant is a spec value:

* `chunkLength` 1024 and `chainingValueLength` 32 are BLAKE3's CHUNK_LEN and OUT_LEN (BLAKE3 spec §2.1); a parent
  node is two chaining values.
* `frameBytes limit length`: a transport frame is the largest whole BLAKE3 subtree (a power of two number of
  chunks) within the transport's own spec limit; a transport without one (`none`) sends the content as one frame.
  `webRtcFrame` checks RFC 8831 §6.6's 16 KiB; `ipnsRecordFrame` checks the room an IPNS record leaves its value
  (6,287 bytes, derived in app/host/blocks/ipns.mjs from the IPNS Record spec's 10 KiB).
* `largest` of the host's queried units (vector bytes per backend, cache line, GPU coalescing unit) is its alignment
  unit; `alignedLength` and `padding` lay a column into it. Padding is never part of the content, so it is never
  part of κ.
