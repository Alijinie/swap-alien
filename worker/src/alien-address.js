const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_CONST = 1;
const ALIEN_HRP = 'aln';
const ALIEN_ADDRESS_BYTE_LENGTH = 16;
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const value of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) {
      if ((top >> i) & 1) chk ^= GENERATORS[i];
    }
  }
  return chk;
}

function hrpExpand(hrp) {
  const expanded = [];
  for (let i = 0; i < hrp.length; i += 1) {
    expanded.push(hrp.charCodeAt(i) >> 5);
  }
  expanded.push(0);
  for (let i = 0; i < hrp.length; i += 1) {
    expanded.push(hrp.charCodeAt(i) & 31);
  }
  return expanded;
}

function convertBits(data, fromBits, toBits, pad) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;

  for (const value of data) {
    if (value < 0 || value >> fromBits) return null;
    acc = ((acc << fromBits) | value) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >> bits) & maxv);
    }
  }

  if (pad) {
    if (bits > 0) ret.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv)) {
    return null;
  }

  return ret;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function decodeBech32(value) {
  const raw = String(value ?? '').trim();
  if (raw.length < 8 || raw.length > 90) return null;
  if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) return null;

  const lower = raw.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lower.length) return null;

  const hrp = lower.slice(0, sep);
  const data = [];
  for (let i = sep + 1; i < lower.length; i += 1) {
    const idx = BECH32_CHARSET.indexOf(lower[i]);
    if (idx === -1) return null;
    data.push(idx);
  }

  if (polymod(hrpExpand(hrp).concat(data)) !== BECH32_CONST) {
    return null;
  }

  const decoded = convertBits(data.slice(0, -6), 5, 8, false);
  if (!decoded) return null;

  return { hrp, bytes: Uint8Array.from(decoded) };
}

export function encodeBech32(hrp, bytes) {
  const words = convertBits(bytes, 8, 5, true);
  if (!words) throw new Error('Failed to encode Bech32 payload');
  const values = hrpExpand(hrp).concat(words).concat([0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ BECH32_CONST;
  const checksum = [];
  for (let i = 0; i < 6; i += 1) {
    checksum.push((mod >> (5 * (5 - i))) & 31);
  }
  return `${hrp}1${words
    .concat(checksum)
    .map((digit) => BECH32_CHARSET[digit])
    .join('')}`;
}

/**
 * Normalizes an Alien provider address (either 32-char hex or `aln1...` Bech32)
 * into 32-char lowercase hex. Returns null if invalid.
 */
export function normalizeAlienAddress(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;

  if (/^[0-9a-fA-F]{32}$/.test(raw)) {
    return raw.toLowerCase();
  }

  const decoded = decodeBech32(raw);
  if (!decoded || decoded.hrp !== ALIEN_HRP) return null;
  if (decoded.bytes.length !== ALIEN_ADDRESS_BYTE_LENGTH) return null;
  return bytesToHex(decoded.bytes);
}

/**
 * Formats an Alien provider address (hex or `aln1...`) into canonical `aln1...` Bech32.
 * Returns null if invalid.
 */
export function formatAlienBech32(value) {
  const hex = normalizeAlienAddress(value);
  if (!hex) return null;
  return encodeBech32(ALIEN_HRP, hexToBytes(hex));
}

/**
 * Compares two Alien addresses, treating equivalent hex and `aln1...` Bech32
 * encodings as equal.
 */
export function alienAddressesEqual(a, b) {
  const normA = normalizeAlienAddress(a);
  const normB = normalizeAlienAddress(b);
  if (normA && normB) return normA === normB;
  return String(a ?? '').trim() === String(b ?? '').trim();
}
