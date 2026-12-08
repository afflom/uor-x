// The octet: a byte is 8 bits (ISO/IEC 2382-1), the unit every format the host reads or writes counts in: UTF-8's
// code unit (RFC 3629), APPNOTE.TXT's ZIP fields, the guest's little-endian words and its state's LEB128 groups.
// The one place the host (and what loads it) names it.
export const BYTE_BITS = 8;
/** One byte's bits, as a BigInt mask. */
export const BYTE_MASK = (1n << BigInt(BYTE_BITS)) - 1n;
