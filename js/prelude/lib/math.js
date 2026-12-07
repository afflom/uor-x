// Math: the functions V8 (node 22) computes with its port of fdlibm
// (v8/src/base/ieee754.cc), ported line for line so results are
// bit-identical, plus round, sign, hypot (V8's Kahan-summation algorithm from
// src/builtins/math.tq), fround, clz32, imul, random and the constants.
// floor, ceil, trunc, abs, sqrt, max and min are native.
//
// Word access: __bitsHi / __bitsLo give the words as unsigned numbers; the C
// code's int32_t words are `__bitsHi(x) | 0`. SET_HIGH_WORD / SET_LOW_WORD /
// INSERT_WORDS become __fromBits.

function __math_setLo(d, lo) {
  return __fromBits(__bitsHi(d), lo >>> 0);
}
function __math_setHi(d, hi) {
  return __fromBits(hi >>> 0, __bitsLo(d));
}

// scalbn(x, n): x * 2^n with a single rounding (as libm's scalbn).
function __math_scalbn(x, n) {
  var y = x;
  if (n > 1023) {
    y *= 8.98846567431158e307; // 2^1023
    n -= 1023;
    if (n > 1023) {
      y *= 8.98846567431158e307;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    // 2^-1022 * 2^53 = 2^-969: keeps y normal, so the step is exact
    y *= 2.004168360008973e-292;
    n += 969;
    if (n < -1022) {
      y *= 2.004168360008973e-292;
      n += 969;
      if (n < -1022) n = -1022;
    }
  }
  return y * __fromBits((0x3ff + n) << 20, 0);
}

// ------------------------------------------------- argument reduction --

var __math_two_over_pi = [
  0xa2f983, 0x6e4e44, 0x1529fc, 0x2757d1, 0xf534dd, 0xc0db62, 0x95993c, 0x439041, 0xfe5163, 0xabdebb, 0xc561b7,
  0x246e3a, 0x424dd2, 0xe00649, 0x2eea09, 0xd1921c, 0xfe1deb, 0x1cb129, 0xa73ee8, 0x8235f5, 0x2ebb44, 0x84e99c,
  0x7026b4, 0x5f7e41, 0x3991d6, 0x398353, 0x39f49c, 0x845f8b, 0xbdf928, 0x3b1ff8, 0x97ffde, 0x05980f, 0xef2f11,
  0x8b5a0a, 0x6d1f6d, 0x367ecf, 0x27cb09, 0xb74f46, 0x3f669e, 0x5fea2d, 0x7527ba, 0xc7ebe5, 0xf17b3d, 0x0739f7,
  0x8a5292, 0xea6bfb, 0x5fb11f, 0x8d5d08, 0x560330, 0x46fc7b, 0x6babf0, 0xcfbc20, 0x9af436, 0x1da9e3, 0x91615e,
  0xe61b08, 0x659985, 0x5f14a0, 0x68408d, 0xffd880, 0x4d7327, 0x310606, 0x1556ca, 0x73a8c9, 0x60e27b, 0xc08c6b,
];

var __math_npio2_hw = [
  0x3ff921fb, 0x400921fb, 0x4012d97c, 0x401921fb, 0x401f6a7a, 0x4022d97c, 0x4025fdbb, 0x402921fb, 0x402c463a,
  0x402f6a7a, 0x4031475c, 0x4032d97c, 0x40346b9c, 0x4035fdbb, 0x40378fdb, 0x403921fb, 0x403ab41b, 0x403c463a,
  0x403dd85a, 0x403f6a7a, 0x40407e4c, 0x4041475c, 0x4042106c, 0x4042d97c, 0x4043a28c, 0x40446b9c, 0x404534ac,
  0x4045fdbb, 0x4046c6cb, 0x40478fdb, 0x404858eb, 0x404921fb,
];

var __math_PIo2 = [
  1.57079625129699707031e00, 7.54978941586159635335e-8, 5.39030252995776476554e-15, 3.28200341580791294123e-22,
  1.27065575308067607349e-29, 1.22933308981111328932e-36, 2.73370053816464559624e-44, 2.16741683877804819444e-51,
];

// __kernel_rem_pio2 for prec = 2 (the only use): returns n & 7, fills y[0..1]
function __math_kernel_rem_pio2(x, y, e0, nx, ipio2) {
  var two24 = 1.6777216e7, twon24 = 5.9604644775390625e-8;
  var jz, jx, jv, jp, jk, carry, n, i, j, k, m, q0, ih, z, fw;
  var iq = [], f = [], fq = [], q = [];
  jk = 4; // init_jk[2]
  jp = jk;
  jx = nx - 1;
  jv = ((e0 - 3) / 24) | 0;
  if (jv < 0) jv = 0;
  q0 = e0 - 24 * (jv + 1);
  j = jv - jx;
  m = jx + jk;
  for (i = 0; i <= m; i++, j++) f[i] = j < 0 ? 0 : ipio2[j];
  for (i = 0; i <= jk; i++) {
    for (j = 0, fw = 0.0; j <= jx; j++) fw += x[j] * f[jx + i - j];
    q[i] = fw;
  }
  jz = jk;
  for (;;) {
    // recompute:
    for (i = 0, j = jz, z = q[jz]; j > 0; i++, j--) {
      fw = (twon24 * z) | 0;
      iq[i] = (z - two24 * fw) | 0;
      z = q[j - 1] + fw;
    }
    z = __math_scalbn(z, q0);
    z -= 8.0 * Math.floor(z * 0.125);
    n = z | 0;
    z -= n;
    ih = 0;
    if (q0 > 0) {
      i = iq[jz - 1] >> (24 - q0);
      n += i;
      iq[jz - 1] -= i << (24 - q0);
      ih = iq[jz - 1] >> (23 - q0);
    } else if (q0 === 0) {
      ih = iq[jz - 1] >> 23;
    } else if (z >= 0.5) {
      ih = 2;
    }
    if (ih > 0) {
      n += 1;
      carry = 0;
      for (i = 0; i < jz; i++) {
        j = iq[i];
        if (carry === 0) {
          if (j !== 0) {
            carry = 1;
            iq[i] = 0x1000000 - j;
          }
        } else {
          iq[i] = 0xffffff - j;
        }
      }
      if (q0 > 0) {
        if (q0 === 1) iq[jz - 1] &= 0x7fffff;
        else if (q0 === 2) iq[jz - 1] &= 0x3fffff;
      }
      if (ih === 2) {
        z = 1.0 - z;
        if (carry !== 0) z -= __math_scalbn(1.0, q0);
      }
    }
    if (z === 0) {
      j = 0;
      for (i = jz - 1; i >= jk; i--) j |= iq[i];
      if (j === 0) {
        for (k = 1; jk >= k && iq[jk - k] === 0; k++) {}
        for (i = jz + 1; i <= jz + k; i++) {
          f[jx + i] = ipio2[jv + i];
          for (j = 0, fw = 0.0; j <= jx; j++) fw += x[j] * f[jx + i - j];
          q[i] = fw;
        }
        jz += k;
        continue;
      }
    }
    break;
  }
  if (z === 0.0) {
    jz -= 1;
    q0 -= 24;
    while (iq[jz] === 0) {
      jz--;
      q0 -= 24;
    }
  } else {
    z = __math_scalbn(z, -q0);
    if (z >= two24) {
      fw = (twon24 * z) | 0;
      iq[jz] = (z - two24 * fw) | 0;
      jz += 1;
      q0 += 24;
      iq[jz] = fw;
    } else {
      iq[jz] = z | 0;
    }
  }
  fw = __math_scalbn(1.0, q0);
  for (i = jz; i >= 0; i--) {
    q[i] = fw * iq[i];
    fw *= twon24;
  }
  for (i = jz; i >= 0; i--) {
    for (fw = 0.0, k = 0; k <= jp && k <= jz - i; k++) fw += __math_PIo2[k] * q[i + k];
    fq[jz - i] = fw;
  }
  fw = 0.0;
  for (i = jz; i >= 0; i--) fw += fq[i];
  y[0] = ih === 0 ? fw : -fw;
  fw = fq[0] - fw;
  for (i = 1; i <= jz; i++) fw += fq[i];
  y[1] = ih === 0 ? fw : -fw;
  return n & 7;
}

function __math_rem_pio2(x, y) {
  var half = 0.5,
    two24 = 1.6777216e7,
    invpio2 = 6.36619772367581382433e-1,
    pio2_1 = 1.57079632673412561417e00,
    pio2_1t = 6.07710050650619224932e-11,
    pio2_2 = 6.07710050630396597660e-11,
    pio2_2t = 2.02226624879595063154e-21,
    pio2_3 = 2.02226624871116645580e-21,
    pio2_3t = 8.47842766036889956997e-32;
  var z = 0, w, t, r, fn, e0, i, j, nx, n, ix, hx, high, low;
  var tx = [];
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    y[0] = x;
    y[1] = 0;
    return 0;
  }
  if (ix < 0x4002d97c) {
    if (hx > 0) {
      z = x - pio2_1;
      if (ix !== 0x3ff921fb) {
        y[0] = z - pio2_1t;
        y[1] = z - y[0] - pio2_1t;
      } else {
        z -= pio2_2;
        y[0] = z - pio2_2t;
        y[1] = z - y[0] - pio2_2t;
      }
      return 1;
    } else {
      z = x + pio2_1;
      if (ix !== 0x3ff921fb) {
        y[0] = z + pio2_1t;
        y[1] = z - y[0] + pio2_1t;
      } else {
        z += pio2_2;
        y[0] = z + pio2_2t;
        y[1] = z - y[0] + pio2_2t;
      }
      return -1;
    }
  }
  if (ix <= 0x413921fb) {
    t = Math.abs(x);
    n = (t * invpio2 + half) | 0;
    fn = n;
    r = t - fn * pio2_1;
    w = fn * pio2_1t;
    if (n < 32 && ix !== __math_npio2_hw[n - 1]) {
      y[0] = r - w;
    } else {
      j = ix >> 20;
      y[0] = r - w;
      high = __bitsHi(y[0]);
      i = j - ((high >>> 20) & 0x7ff);
      if (i > 16) {
        t = r;
        w = fn * pio2_2;
        r = t - w;
        w = fn * pio2_2t - (t - r - w);
        y[0] = r - w;
        high = __bitsHi(y[0]);
        i = j - ((high >>> 20) & 0x7ff);
        if (i > 49) {
          t = r;
          w = fn * pio2_3;
          r = t - w;
          w = fn * pio2_3t - (t - r - w);
          y[0] = r - w;
        }
      }
    }
    y[1] = r - y[0] - w;
    if (hx < 0) {
      y[0] = -y[0];
      y[1] = -y[1];
      return -n;
    }
    return n;
  }
  if (ix >= 0x7ff00000) {
    y[0] = y[1] = x - x;
    return 0;
  }
  low = __bitsLo(x);
  e0 = (ix >> 20) - 1046;
  z = __fromBits((ix - (e0 << 20)) >>> 0, low);
  for (i = 0; i < 2; i++) {
    tx[i] = z | 0;
    z = (z - tx[i]) * two24;
  }
  tx[2] = z;
  nx = 3;
  while (tx[nx - 1] === 0) nx--;
  n = __math_kernel_rem_pio2(tx, y, e0, nx, __math_two_over_pi);
  if (hx < 0) {
    y[0] = -y[0];
    y[1] = -y[1];
    return -n;
  }
  return n;
}

// ------------------------------------------------------------ kernels --

function __math_kernel_cos(x, y) {
  var C1 = 4.16666666666666019037e-2,
    C2 = -1.38888888888741095749e-3,
    C3 = 2.48015872894767294178e-5,
    C4 = -2.75573143513906633035e-7,
    C5 = 2.08757232129817482790e-9,
    C6 = -1.13596475577881948265e-11;
  var a, iz, z, r, qx, ix;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix < 0x3e400000) {
    if ((x | 0) === 0) return 1.0;
  }
  z = x * x;
  r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  if (ix < 0x3fd33333) {
    return 1.0 - (0.5 * z - (z * r - x * y));
  }
  if (ix > 0x3fe90000) {
    qx = 0.28125;
  } else {
    qx = __fromBits(ix - 0x00200000, 0);
  }
  iz = 0.5 * z - qx;
  a = 1.0 - qx;
  return a - (iz - (z * r - x * y));
}

function __math_kernel_sin(x, y, iy) {
  var half = 0.5,
    S1 = -1.66666666666666324348e-1,
    S2 = 8.33333333332248946124e-3,
    S3 = -1.98412698298579493134e-4,
    S4 = 2.75573137070700676789e-6,
    S5 = -2.50507602534068634195e-8,
    S6 = 1.58969099521155010221e-10;
  var z, r, v, ix;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix < 0x3e400000) {
    if ((x | 0) === 0) return x;
  }
  z = x * x;
  v = z * x;
  r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  if (iy === 0) return x + v * (S1 + z * r);
  return x - ((z * (half * y - v * r) - y) - v * S1);
}

var __math_T = [
  3.33333333333334091986e-1, 1.33333333333201242699e-1, 5.39682539762260521377e-2, 2.18694882948595424599e-2,
  8.86323982359930005737e-3, 3.59207910759131235356e-3, 1.45620945432529025516e-3, 5.88041240820264096874e-4,
  2.46463134818469906812e-4, 7.81794442939557092300e-5, 7.14072491382608190305e-5, -1.85586374855275456654e-5,
  2.59073051863633712884e-5,
];

function __math_kernel_tan(x, y, iy) {
  var T = __math_T,
    pio4 = 7.85398163397448278999e-1,
    pio4lo = 3.06161699786838301793e-17;
  var z, r, v, w, s, a, t, ix, hx, low;
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix < 0x3e300000) {
    if ((x | 0) === 0) {
      low = __bitsLo(x);
      if ((ix | low | (iy + 1)) === 0) {
        return 1.0 / Math.abs(x);
      } else if (iy === 1) {
        return x;
      } else {
        z = w = x + y;
        z = __math_setLo(z, 0);
        v = y - (z - x);
        t = a = -1.0 / w;
        t = __math_setLo(t, 0);
        s = 1.0 + t * z;
        return t + a * (s + t * v);
      }
    }
  }
  if (ix >= 0x3fe59428) {
    if (hx < 0) {
      x = -x;
      y = -y;
    }
    z = pio4 - x;
    w = pio4lo - y;
    x = z + w;
    y = 0.0;
  }
  z = x * x;
  w = z * z;
  r = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
  v = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
  s = z * x;
  r = y + z * (s * (r + v) + y);
  r += T[0] * s;
  w = x + r;
  if (ix >= 0x3fe59428) {
    v = iy;
    return (1 - ((hx >> 30) & 2)) * (v - 2.0 * (x - ((w * w) / (w + v) - r)));
  }
  if (iy === 1) return w;
  z = w;
  z = __math_setLo(z, 0);
  v = r - (z - x);
  t = a = -1.0 / w;
  t = __math_setLo(t, 0);
  s = 1.0 + t * z;
  return t + a * (s + t * v);
}

// ------------------------------------------------------ trigonometric --

function __math_sin(x) {
  var y = [0, 0], n, ix;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) return __math_kernel_sin(x, 0.0, 0);
  if (ix >= 0x7ff00000) return x - x;
  n = __math_rem_pio2(x, y);
  switch (n & 3) {
    case 0:
      return __math_kernel_sin(y[0], y[1], 1);
    case 1:
      return __math_kernel_cos(y[0], y[1]);
    case 2:
      return -__math_kernel_sin(y[0], y[1], 1);
    default:
      return -__math_kernel_cos(y[0], y[1]);
  }
}

function __math_cos(x) {
  var y = [0, 0], n, ix;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) return __math_kernel_cos(x, 0.0);
  if (ix >= 0x7ff00000) return x - x;
  n = __math_rem_pio2(x, y);
  switch (n & 3) {
    case 0:
      return __math_kernel_cos(y[0], y[1]);
    case 1:
      return -__math_kernel_sin(y[0], y[1], 1);
    case 2:
      return -__math_kernel_cos(y[0], y[1]);
    default:
      return __math_kernel_sin(y[0], y[1], 1);
  }
}

function __math_tan(x) {
  var y = [0, 0], n, ix;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) return __math_kernel_tan(x, 0.0, 1);
  if (ix >= 0x7ff00000) return x - x;
  n = __math_rem_pio2(x, y);
  return __math_kernel_tan(y[0], y[1], 1 - ((n & 1) << 1));
}

var __math_pS0 = 1.66666666666666657415e-1,
  __math_pS1 = -3.25565818622400915405e-1,
  __math_pS2 = 2.01212532134862925881e-1,
  __math_pS3 = -4.00555345006794114027e-2,
  __math_pS4 = 7.91534994289814532176e-4,
  __math_pS5 = 3.47933107596021167570e-5,
  __math_qS1 = -2.40339491173441421878e00,
  __math_qS2 = 2.02094576023350569471e00,
  __math_qS3 = -6.88283971605453293030e-1,
  __math_qS4 = 7.70381505559019352791e-2;

function __math_acos(x) {
  var pi = 3.14159265358979311600e00,
    pio2_hi = 1.57079632679489655800e00,
    pio2_lo = 6.12323399573676603587e-17;
  var pS0 = __math_pS0, pS1 = __math_pS1, pS2 = __math_pS2, pS3 = __math_pS3, pS4 = __math_pS4, pS5 = __math_pS5;
  var qS1 = __math_qS1, qS2 = __math_qS2, qS3 = __math_qS3, qS4 = __math_qS4;
  var z, p, q, r, w, s, c, df, hx, ix, lx;
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    lx = __bitsLo(x);
    if (((ix - 0x3ff00000) | lx) === 0) {
      if (hx > 0) return 0.0;
      return pi + 2.0 * pio2_lo;
    }
    return NaN;
  }
  if (ix < 0x3fe00000) {
    if (ix <= 0x3c600000) return pio2_hi + pio2_lo;
    z = x * x;
    p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
    q = 1.0 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
    r = p / q;
    return pio2_hi - (x - (pio2_lo - x * r));
  } else if (hx < 0) {
    z = (1.0 + x) * 0.5;
    p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
    q = 1.0 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
    s = Math.sqrt(z);
    r = p / q;
    w = r * s - pio2_lo;
    return pi - 2.0 * (s + w);
  } else {
    z = (1.0 - x) * 0.5;
    s = Math.sqrt(z);
    df = __math_setLo(s, 0);
    c = (z - df * df) / (s + df);
    p = z * (pS0 + z * (pS1 + z * (pS2 + z * (pS3 + z * (pS4 + z * pS5)))));
    q = 1.0 + z * (qS1 + z * (qS2 + z * (qS3 + z * qS4)));
    r = p / q;
    w = r * s + c;
    return 2.0 * (df + w);
  }
}

function __math_asin(x) {
  var huge = 1.0e300,
    pio2_hi = 1.57079632679489655800e00,
    pio2_lo = 6.12323399573676603587e-17,
    pio4_hi = 7.85398163397448278999e-1;
  var pS0 = __math_pS0, pS1 = __math_pS1, pS2 = __math_pS2, pS3 = __math_pS3, pS4 = __math_pS4, pS5 = __math_pS5;
  var qS1 = __math_qS1, qS2 = __math_qS2, qS3 = __math_qS3, qS4 = __math_qS4;
  var t = 0, w, p, q, c, r, s, hx, ix, lx;
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix >= 0x3ff00000) {
    lx = __bitsLo(x);
    if (((ix - 0x3ff00000) | lx) === 0) return x * pio2_hi + x * pio2_lo;
    return NaN;
  } else if (ix < 0x3fe00000) {
    if (ix < 0x3e400000) {
      if (huge + x > 1.0) return x;
    } else {
      t = x * x;
    }
    p = t * (pS0 + t * (pS1 + t * (pS2 + t * (pS3 + t * (pS4 + t * pS5)))));
    q = 1.0 + t * (qS1 + t * (qS2 + t * (qS3 + t * qS4)));
    w = p / q;
    return x + x * w;
  }
  w = 1.0 - Math.abs(x);
  t = w * 0.5;
  p = t * (pS0 + t * (pS1 + t * (pS2 + t * (pS3 + t * (pS4 + t * pS5)))));
  q = 1.0 + t * (qS1 + t * (qS2 + t * (qS3 + t * qS4)));
  s = Math.sqrt(t);
  if (ix >= 0x3fef3333) {
    w = p / q;
    t = pio2_hi - (2.0 * (s + s * w) - pio2_lo);
  } else {
    w = __math_setLo(s, 0);
    c = (t - w * w) / (s + w);
    r = p / q;
    p = 2.0 * s * r - (pio2_lo - 2.0 * c);
    q = pio4_hi - 2.0 * w;
    t = pio4_hi - (p - q);
  }
  return hx > 0 ? t : -t;
}

var __math_atanhi = [
  4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.57079632679489655800e00,
];
var __math_atanlo = [
  2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17,
];
var __math_aT = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.11111104054623557880e-1,
  9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2,
  4.97687799461593236017e-2, -3.65315727442169155270e-2, 1.62858201153657823623e-2,
];

function __math_atan(x) {
  var aT = __math_aT, huge = 1.0e300;
  var w, s1, s2, z, ix, hx, id, low;
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix >= 0x44100000) {
    low = __bitsLo(x);
    if (ix > 0x7ff00000 || (ix === 0x7ff00000 && low !== 0)) return x + x;
    if (hx > 0) return __math_atanhi[3] + __math_atanlo[3];
    return -__math_atanhi[3] - __math_atanlo[3];
  }
  if (ix < 0x3fdc0000) {
    if (ix < 0x3e400000) {
      if (huge + x > 1.0) return x;
    }
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) {
      if (ix < 0x3fe60000) {
        id = 0;
        x = (2.0 * x - 1.0) / (2.0 + x);
      } else {
        id = 1;
        x = (x - 1.0) / (x + 1.0);
      }
    } else if (ix < 0x40038000) {
      id = 2;
      x = (x - 1.5) / (1.0 + 1.5 * x);
    } else {
      id = 3;
      x = -1.0 / x;
    }
  }
  z = x * x;
  w = z * z;
  s1 = z * (aT[0] + w * (aT[2] + w * (aT[4] + w * (aT[6] + w * (aT[8] + w * aT[10])))));
  s2 = w * (aT[1] + w * (aT[3] + w * (aT[5] + w * (aT[7] + w * aT[9]))));
  if (id < 0) return x - x * (s1 + s2);
  z = __math_atanhi[id] - (x * (s1 + s2) - __math_atanlo[id] - x);
  return hx < 0 ? -z : z;
}

function __math_atan2(y, x) {
  var tiny = 1.0e-300,
    pi_o_4 = 7.8539816339744827900e-1,
    pi_o_2 = 1.5707963267948965580e00,
    pi = 3.1415926535897931160e00,
    pi_lo = 1.2246467991473531772e-16;
  var z, k, m, hx, hy, ix, iy, lx, ly;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  ix = hx & 0x7fffffff;
  hy = __bitsHi(y) | 0;
  ly = __bitsLo(y);
  iy = hy & 0x7fffffff;
  if ((ix | (lx !== 0 ? 1 : 0)) > 0x7ff00000 || (iy | (ly !== 0 ? 1 : 0)) > 0x7ff00000) return x + y;
  if (((hx - 0x3ff00000) | lx) === 0) return __math_atan(y);
  m = ((hy >> 31) & 1) | ((hx >> 30) & 2);
  if ((iy | ly) === 0) {
    switch (m) {
      case 0:
      case 1:
        return y;
      case 2:
        return pi + tiny;
      default:
        return -pi - tiny;
    }
  }
  if ((ix | lx) === 0) return hy < 0 ? -pi_o_2 - tiny : pi_o_2 + tiny;
  if (ix === 0x7ff00000) {
    if (iy === 0x7ff00000) {
      switch (m) {
        case 0:
          return pi_o_4 + tiny;
        case 1:
          return -pi_o_4 - tiny;
        case 2:
          return 3.0 * pi_o_4 + tiny;
        default:
          return -3.0 * pi_o_4 - tiny;
      }
    } else {
      switch (m) {
        case 0:
          return 0.0;
        case 1:
          return -0.0;
        case 2:
          return pi + tiny;
        default:
          return -pi - tiny;
      }
    }
  }
  if (iy === 0x7ff00000) return hy < 0 ? -pi_o_2 - tiny : pi_o_2 + tiny;
  k = (iy - ix) >> 20;
  if (k > 60) {
    z = pi_o_2 + 0.5 * pi_lo;
    m &= 1;
  } else if (hx < 0 && k < -60) {
    z = 0.0;
  } else {
    z = __math_atan(Math.abs(y / x));
  }
  switch (m) {
    case 0:
      return z;
    case 1:
      return -z;
    case 2:
      return pi - (z - pi_lo);
    default:
      return z - pi_lo - pi;
  }
}

// ----------------------------------------------- exponential and log --

function __math_exp(x) {
  var o_threshold = 7.09782712893383973096e2,
    u_threshold = -7.45133219101941108420e2,
    invln2 = 1.44269504088896338700e00,
    ln2HI0 = 6.93147180369123816490e-1,
    ln2LO0 = 1.90821492927058770002e-10,
    P1 = 1.66666666666666019037e-1,
    P2 = -2.77777777770155933842e-3,
    P3 = 6.61375632143793436117e-5,
    P4 = -1.65339022054652515390e-6,
    P5 = 4.13813679705723846039e-8,
    E = 2.718281828459045,
    huge = 1.0e300,
    twom1000 = 9.33263618503218878990e-302,
    two1023 = 8.988465674311579539e307;
  var y, hi = 0.0, lo = 0.0, c, t, twopk, k = 0, xsb, hx, lx;
  hx = __bitsHi(x);
  xsb = hx >>> 31;
  hx &= 0x7fffffff;
  if (hx >= 0x40862e42) {
    if (hx >= 0x7ff00000) {
      lx = __bitsLo(x);
      if (((hx & 0xfffff) | lx) !== 0) return x + x;
      return xsb === 0 ? x : 0.0;
    }
    if (x > o_threshold) return huge * huge;
    if (x < u_threshold) return twom1000 * twom1000;
  }
  if (hx > 0x3fd62e42) {
    if (hx < 0x3ff0a2b2) {
      if (x === 1.0) return E;
      hi = x - (xsb === 0 ? ln2HI0 : -ln2HI0);
      lo = xsb === 0 ? ln2LO0 : -ln2LO0;
      k = 1 - xsb - xsb;
    } else {
      k = (invln2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
      t = k;
      hi = x - t * ln2HI0;
      lo = t * ln2LO0;
    }
    x = hi - lo;
  } else if (hx < 0x3e300000) {
    if (huge + x > 1.0) return 1.0 + x;
  } else {
    k = 0;
  }
  t = x * x;
  if (k >= -1021) {
    twopk = __fromBits((0x3ff00000 + (k << 20)) >>> 0, 0);
  } else {
    twopk = __fromBits((0x3ff00000 + ((k + 1000) << 20)) >>> 0, 0);
  }
  c = x - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  if (k === 0) return 1.0 - ((x * c) / (c - 2.0) - x);
  y = 1.0 - (lo - (x * c) / (2.0 - c) - hi);
  if (k >= -1021) {
    if (k === 1024) return y * 2.0 * two1023;
    return y * twopk;
  }
  return y * twopk * twom1000;
}

function __math_expm1(x) {
  var tiny = 1.0e-300,
    o_threshold = 7.09782712893383973096e2,
    ln2_hi = 6.93147180369123816490e-1,
    ln2_lo = 1.90821492927058770002e-10,
    invln2 = 1.44269504088896338700e00,
    Q1 = -3.33333333333331316428e-2,
    Q2 = 1.58730158725481460165e-3,
    Q3 = -7.93650757867487942473e-5,
    Q4 = 4.00821782732936239552e-6,
    Q5 = -2.01099218183624371326e-7,
    huge = 1.0e300;
  var y, hi, lo, c = 0, t, e, hxs, hfx, r1, twopk, k, xsb, hx, low;
  hx = __bitsHi(x);
  xsb = hx >>> 31;
  hx &= 0x7fffffff;
  if (hx >= 0x4043687a) {
    if (hx >= 0x40862e42) {
      if (hx >= 0x7ff00000) {
        low = __bitsLo(x);
        if (((hx & 0xfffff) | low) !== 0) return x + x;
        return xsb === 0 ? x : -1.0;
      }
      if (x > o_threshold) return huge * huge;
    }
    if (xsb !== 0) {
      if (x + tiny < 0.0) return tiny - 1.0;
    }
  }
  if (hx > 0x3fd62e42) {
    if (hx < 0x3ff0a2b2) {
      if (xsb === 0) {
        hi = x - ln2_hi;
        lo = ln2_lo;
        k = 1;
      } else {
        hi = x + ln2_hi;
        lo = -ln2_lo;
        k = -1;
      }
    } else {
      k = (invln2 * x + (xsb === 0 ? 0.5 : -0.5)) | 0;
      t = k;
      hi = x - t * ln2_hi;
      lo = t * ln2_lo;
    }
    x = hi - lo;
    c = hi - x - lo;
  } else if (hx < 0x3c900000) {
    t = huge + x;
    return x - (t - (huge + x));
  } else {
    k = 0;
  }
  hfx = 0.5 * x;
  hxs = x * hfx;
  r1 = 1.0 + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
  t = 3.0 - r1 * hfx;
  e = hxs * ((r1 - t) / (6.0 - x * t));
  if (k === 0) return x - (x * e - hxs);
  twopk = __fromBits((0x3ff00000 + (k << 20)) >>> 0, 0);
  e = x * (e - c) - c;
  e -= hxs;
  if (k === -1) return 0.5 * (x - e) - 0.5;
  if (k === 1) {
    if (x < -0.25) return -2.0 * (e - (x + 0.5));
    return 1.0 + 2.0 * (x - e);
  }
  if (k <= -2 || k > 56) {
    y = 1.0 - (e - x);
    if (k === 1024) y = y * 2.0 * 8.98846567431158e307;
    else y = y * twopk;
    return y - 1.0;
  }
  t = 1.0;
  if (k < 20) {
    t = __math_setHi(t, 0x3ff00000 - (0x200000 >> k));
    y = t - (e - x);
    y = y * twopk;
  } else {
    t = __math_setHi(t, (0x3ff - k) << 20);
    y = x - (e + t);
    y += 1.0;
    y = y * twopk;
  }
  return y;
}

function __math_log(x) {
  var ln2_hi = 6.93147180369123816490e-1,
    ln2_lo = 1.90821492927058770002e-10,
    two54 = 1.80143985094819840000e16,
    Lg1 = 6.666666666666735130e-1,
    Lg2 = 3.999999999940941908e-1,
    Lg3 = 2.857142874366239149e-1,
    Lg4 = 2.222219843214978396e-1,
    Lg5 = 1.818357216161805012e-1,
    Lg6 = 1.531383769920937332e-1,
    Lg7 = 1.479819860511658591e-1;
  var hfsq, f, s, z, R, w, t1, t2, dk, k, hx, i, j, lx;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = __bitsHi(x) | 0;
  }
  if (hx >= 0x7ff00000) return x + x;
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  i = (hx + 0x95f64) & 0x100000;
  x = __math_setHi(x, hx | (i ^ 0x3ff00000));
  k += i >> 20;
  f = x - 1.0;
  if ((0x000fffff & (2 + hx)) < 3) {
    if (f === 0) {
      if (k === 0) return 0;
      dk = k;
      return dk * ln2_hi + dk * ln2_lo;
    }
    R = f * f * (0.5 - 0.33333333333333333 * f);
    if (k === 0) return f - R;
    dk = k;
    return dk * ln2_hi - (R - dk * ln2_lo - f);
  }
  s = f / (2.0 + f);
  dk = k;
  z = s * s;
  i = hx - 0x6147a;
  w = z * z;
  j = 0x6b851 - hx;
  t1 = w * (Lg2 + w * (Lg4 + w * Lg6));
  t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7)));
  i |= j;
  R = t2 + t1;
  if (i > 0) {
    hfsq = 0.5 * f * f;
    if (k === 0) return f - (hfsq - s * (hfsq + R));
    return dk * ln2_hi - (hfsq - (s * (hfsq + R) + dk * ln2_lo) - f);
  }
  if (k === 0) return f - s * (f - R);
  return dk * ln2_hi - (s * (f - R) - dk * ln2_lo - f);
}

function __math_log1p(x) {
  var ln2_hi = 6.93147180369123816490e-1,
    ln2_lo = 1.90821492927058770002e-10,
    two54 = 1.80143985094819840000e16,
    Lp1 = 6.666666666666735130e-1,
    Lp2 = 3.999999999940941908e-1,
    Lp3 = 2.857142874366239149e-1,
    Lp4 = 2.222219843214978396e-1,
    Lp5 = 1.818357216161805012e-1,
    Lp6 = 1.531383769920937332e-1,
    Lp7 = 1.479819860511658591e-1;
  var hfsq, f = 0, c = 0, s, z, R, u, k, hx, hu = 0, ax;
  hx = __bitsHi(x) | 0;
  ax = hx & 0x7fffffff;
  k = 1;
  if (hx < 0x3fda827a) {
    if (ax >= 0x3ff00000) {
      if (x === -1.0) return -Infinity;
      return NaN;
    }
    if (ax < 0x3e200000) {
      if (two54 + x > 0 && ax < 0x3c900000) return x;
      return x - x * x * 0.5;
    }
    if (hx > 0 || hx <= (0xbfd2bec4 | 0)) {
      k = 0;
      f = x;
      hu = 1;
    }
  }
  if (hx >= 0x7ff00000) return x + x;
  if (k !== 0) {
    if (hx < 0x43400000) {
      u = 1.0 + x;
      hu = __bitsHi(u) | 0;
      k = (hu >> 20) - 1023;
      c = k > 0 ? 1.0 - (u - x) : x - (u - 1.0);
      c /= u;
    } else {
      u = x;
      hu = __bitsHi(u) | 0;
      k = (hu >> 20) - 1023;
      c = 0;
    }
    hu &= 0x000fffff;
    if (hu < 0x6a09e) {
      u = __math_setHi(u, hu | 0x3ff00000);
    } else {
      k += 1;
      u = __math_setHi(u, hu | 0x3fe00000);
      hu = (0x00100000 - hu) >> 2;
    }
    f = u - 1.0;
  }
  hfsq = 0.5 * f * f;
  if (hu === 0) {
    if (f === 0) {
      if (k === 0) return 0;
      c += k * ln2_lo;
      return k * ln2_hi + c;
    }
    R = hfsq * (1.0 - 0.66666666666666666 * f);
    if (k === 0) return f - R;
    return k * ln2_hi - (R - (k * ln2_lo + c) - f);
  }
  s = f / (2.0 + f);
  z = s * s;
  R = z * (Lp1 + z * (Lp2 + z * (Lp3 + z * (Lp4 + z * (Lp5 + z * (Lp6 + z * Lp7))))));
  if (k === 0) return f - (hfsq - s * (hfsq + R));
  return k * ln2_hi - (hfsq - (s * (hfsq + R) + (k * ln2_lo + c)) - f);
}

function __math_k_log1p(f) {
  var Lg1 = 6.666666666666735130e-1,
    Lg2 = 3.999999999940941908e-1,
    Lg3 = 2.857142874366239149e-1,
    Lg4 = 2.222219843214978396e-1,
    Lg5 = 1.818357216161805012e-1,
    Lg6 = 1.531383769920937332e-1,
    Lg7 = 1.479819860511658591e-1;
  var hfsq, s, z, R, w, t1, t2;
  s = f / (2.0 + f);
  z = s * s;
  w = z * z;
  t1 = w * (Lg2 + w * (Lg4 + w * Lg6));
  t2 = z * (Lg1 + w * (Lg3 + w * (Lg5 + w * Lg7)));
  R = t2 + t1;
  hfsq = 0.5 * f * f;
  return s * (hfsq + R);
}

function __math_log2(x) {
  var two54 = 1.80143985094819840000e16,
    ivln2hi = 1.44269504072144627571e00,
    ivln2lo = 1.67517131648865118353e-10;
  var f, hfsq, hi, lo, r, val_hi, val_lo, w, y, i, k, hx, lx;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = __bitsHi(x) | 0;
  }
  if (hx >= 0x7ff00000) return x + x;
  if (hx === 0x3ff00000 && lx === 0) return 0;
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  i = (hx + 0x95f64) & 0x100000;
  x = __math_setHi(x, hx | (i ^ 0x3ff00000));
  k += i >> 20;
  y = k;
  f = x - 1.0;
  hfsq = 0.5 * f * f;
  r = __math_k_log1p(f);
  hi = f - hfsq;
  hi = __math_setLo(hi, 0);
  lo = f - hi - hfsq + r;
  val_hi = hi * ivln2hi;
  val_lo = (lo + hi) * ivln2lo + lo * ivln2hi;
  w = y + val_hi;
  val_lo += y - w + val_hi;
  val_hi = w;
  return val_lo + val_hi;
}

function __math_log10(x) {
  var two54 = 1.80143985094819840000e16,
    ivln10 = 4.34294481903251816668e-1,
    log10_2hi = 3.01029995663611771306e-1,
    log10_2lo = 3.69423907715893078616e-13;
  var y, z, i, k, hx, lx;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  k = 0;
  if (hx < 0x00100000) {
    if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
    if (hx < 0) return NaN;
    k -= 54;
    x *= two54;
    hx = __bitsHi(x) | 0;
    lx = __bitsLo(x);
  }
  if (hx >= 0x7ff00000) return x + x;
  if (hx === 0x3ff00000 && lx === 0) return 0;
  k += (hx >> 20) - 1023;
  i = k >>> 31;
  hx = (hx & 0x000fffff) | ((0x3ff - i) << 20);
  y = k + i;
  x = __fromBits(hx >>> 0, lx);
  z = y * log10_2lo + ivln10 * __math_log(x);
  return z + y * log10_2hi;
}

function __math_cbrt(x) {
  var B1 = 715094163,
    B2 = 696219795,
    P0 = 1.87595182427177009643,
    P1 = -1.88497979543377169875,
    P2 = 1.621429720105354466140,
    P3 = -0.758397934778766047437,
    P4 = 0.145996192886612446982;
  var hx, r, s, t = 0.0, w, sign, high, low, thi, tlo;
  hx = __bitsHi(x);
  low = __bitsLo(x);
  sign = hx & 0x80000000;
  hx = (hx ^ sign) >>> 0;
  if (hx >= 0x7ff00000) return x + x;
  if (hx < 0x00100000) {
    if ((hx | low) === 0) return x;
    t = __fromBits(0x43500000, 0);
    t *= x;
    high = __bitsHi(t);
    t = __fromBits((sign | (Math.floor((high & 0x7fffffff) / 3) + B2)) >>> 0, 0);
  } else {
    t = __fromBits((sign | (Math.floor(hx / 3) + B1)) >>> 0, 0);
  }
  r = t * t * (t / x);
  t = t * (P0 + r * (P1 + r * P2) + r * r * r * (P3 + r * P4));
  // bits = (bits + 0x80000000) & 0xFFFFFFFFC0000000
  thi = __bitsHi(t);
  tlo = __bitsLo(t) + 0x80000000;
  if (tlo >= 0x100000000) {
    tlo -= 0x100000000;
    thi = (thi + 1) >>> 0;
  }
  t = __fromBits(thi, (tlo & 0xc0000000) >>> 0);
  s = t * t;
  r = x / s;
  w = t + t;
  r = (r - t) / (w + r);
  t = t + t * r;
  return t;
}

// ---------------------------------------------- hyperbolic functions --

function __math_acosh(x) {
  var ln2 = 6.93147180559945286227e-1;
  var t, hx, lx;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  if (hx < 0x3ff00000) return NaN;
  if (hx >= 0x41b00000) {
    if (hx >= 0x7ff00000) return x + x;
    return __math_log(x) + ln2;
  }
  if (((hx - 0x3ff00000) | lx) === 0) return 0.0;
  if (hx > 0x40000000) {
    t = x * x;
    return __math_log(2.0 * x - 1.0 / (x + Math.sqrt(t - 1.0)));
  }
  t = x - 1.0;
  return __math_log1p(t + Math.sqrt(2.0 * t + t * t));
}

function __math_asinh(x) {
  var ln2 = 6.93147180559945286227e-1, huge = 1.0e300;
  var t, w, hx, ix;
  hx = __bitsHi(x) | 0;
  ix = hx & 0x7fffffff;
  if (ix >= 0x7ff00000) return x + x;
  if (ix < 0x3e300000) {
    if (huge + x > 1.0) return x;
  }
  if (ix > 0x41b00000) {
    w = __math_log(Math.abs(x)) + ln2;
  } else if (ix > 0x40000000) {
    t = Math.abs(x);
    w = __math_log(2.0 * t + 1.0 / (Math.sqrt(x * x + 1.0) + t));
  } else {
    t = x * x;
    w = __math_log1p(Math.abs(x) + t / (1.0 + Math.sqrt(1.0 + t)));
  }
  return hx > 0 ? w : -w;
}

function __math_atanh(x) {
  var huge = 1e300;
  var t, hx, ix, lx;
  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  ix = hx & 0x7fffffff;
  if ((ix | (lx !== 0 ? 1 : 0)) > 0x3ff00000) return NaN;
  if (ix === 0x3ff00000) return x > 0 ? Infinity : -Infinity;
  if (ix < 0x3e300000 && huge + x > 0) return x;
  x = __math_setHi(x, ix);
  if (ix < 0x3fe00000) {
    t = x + x;
    t = 0.5 * __math_log1p(t + (t * x) / (1.0 - x));
  } else {
    t = 0.5 * __math_log1p((x + x) / (1.0 - x));
  }
  return hx >= 0 ? t : -t;
}

function __math_cosh(x) {
  var KCOSH_OVERFLOW = 710.4758600739439, half = 0.5, huge = 1.0e300;
  var ix, t, w;
  ix = __bitsHi(x) & 0x7fffffff;
  if (ix < 0x3fd62e43) {
    t = __math_expm1(Math.abs(x));
    w = 1.0 + t;
    if (ix < 0x3c800000) return w;
    return 1.0 + (t * t) / (w + w);
  }
  if (ix < 0x40360000) {
    t = __math_exp(Math.abs(x));
    return half * t + half / t;
  }
  if (ix < 0x40862e42) return half * __math_exp(Math.abs(x));
  if (Math.abs(x) <= KCOSH_OVERFLOW) {
    w = __math_exp(half * Math.abs(x));
    t = half * w;
    return t * w;
  }
  if (ix >= 0x7ff00000) return x * x;
  return huge * huge;
}

function __math_sinh(x) {
  var KSINH_OVERFLOW = 710.4758600739439,
    TWO_M28 = 3.725290298461914e-9,
    LOG_MAXD = 709.7822265625,
    shuge = 1.0e307;
  var h = x < 0 ? -0.5 : 0.5;
  var ax = Math.abs(x), t, w;
  if (ax < 22) {
    if (ax < TWO_M28) return x;
    t = __math_expm1(ax);
    if (ax < 1) return h * (2 * t - (t * t) / (t + 1));
    return h * (t + t / (t + 1));
  }
  if (ax < LOG_MAXD) return h * __math_exp(ax);
  if (ax <= KSINH_OVERFLOW) {
    w = __math_exp(0.5 * ax);
    t = h * w;
    return t * w;
  }
  return x * shuge;
}

function __math_tanh(x) {
  var tiny = 1.0e-300, huge = 1.0e300;
  var t, z, jx, ix;
  jx = __bitsHi(x) | 0;
  ix = jx & 0x7fffffff;
  if (ix >= 0x7ff00000) {
    if (jx >= 0) return 1.0 / x + 1.0;
    return 1.0 / x - 1.0;
  }
  if (ix < 0x40360000) {
    if (ix < 0x3e300000) {
      if (huge + x > 1.0) return x;
    }
    if (ix >= 0x3ff00000) {
      t = __math_expm1(2.0 * Math.abs(x));
      z = 1.0 - 2.0 / (t + 2.0);
    } else {
      t = __math_expm1(-2.0 * Math.abs(x));
      z = -t / (t + 2.0);
    }
  } else {
    z = 1.0 - tiny;
  }
  return jx >= 0 ? z : -z;
}

// ---------------------------------------------------------------- pow --

// fdlibm e_pow.c as in V8's ieee754::pow; it already has the ECMAScript
// special cases (x ** NaN is NaN, (+-1) ** +-Infinity is NaN).
function __math_pow(x, y) {
  var dp_h1 = 5.84962487220764160156e-1,
    dp_l1 = 1.35003920212974897128e-8,
    two53 = 9007199254740992.0,
    huge = 1.0e300,
    tiny = 1.0e-300,
    L1 = 5.99999999999994648725e-1,
    L2 = 4.28571428578550184252e-1,
    L3 = 3.33333329818377432918e-1,
    L4 = 2.72728123808534006489e-1,
    L5 = 2.30660745775561754067e-1,
    L6 = 2.06975017800338417784e-1,
    P1 = 1.66666666666666019037e-1,
    P2 = -2.77777777770155933842e-3,
    P3 = 6.61375632143793436117e-5,
    P4 = -1.65339022054652515390e-6,
    P5 = 4.13813679705723846039e-8,
    lg2 = 6.93147180559945286227e-1,
    lg2_h = 6.93147182464599609375e-1,
    lg2_l = -1.90465429995776804525e-9,
    ovt = 8.0085662595372944372e-17,
    cp = 9.61796693925975554329e-1,
    cp_h = 9.61796700954437255859e-1,
    cp_l = -7.02846165095275826516e-9,
    ivln2 = 1.44269504088896338700e00,
    ivln2_h = 1.44269502162933349609e00,
    ivln2_l = 1.92596299112661746887e-8;
  var z, ax, z_h, z_l, p_h, p_l, y1, t1, t2, r, s, t, u, v, w;
  var ss, s2, s_h, s_l, t_h, t_l, bp, dp_h, dp_l;
  var i, j, k, yisint, n, hx, hy, ix, iy, lx, ly, tmp;

  hx = __bitsHi(x) | 0;
  lx = __bitsLo(x);
  hy = __bitsHi(y) | 0;
  ly = __bitsLo(y);
  ix = hx & 0x7fffffff;
  iy = hy & 0x7fffffff;

  if ((iy | ly) === 0) return 1.0;
  if (ix > 0x7ff00000 || (ix === 0x7ff00000 && lx !== 0) || iy > 0x7ff00000 || (iy === 0x7ff00000 && ly !== 0)) {
    return x + y;
  }

  yisint = 0;
  if (hx < 0) {
    if (iy >= 0x43400000) {
      yisint = 2;
    } else if (iy >= 0x3ff00000) {
      k = (iy >> 20) - 0x3ff;
      if (k > 20) {
        j = ly >>> (52 - k);
        if ((j << (52 - k)) === (ly | 0)) yisint = 2 - (j & 1);
      } else if (ly === 0) {
        j = iy >> (20 - k);
        if (j << (20 - k) === iy) yisint = 2 - (j & 1);
      }
    }
  }

  if (ly === 0) {
    if (iy === 0x7ff00000) {
      if (((ix - 0x3ff00000) | lx) === 0) return y - y;
      if (ix >= 0x3ff00000) return hy >= 0 ? y : 0.0;
      return hy < 0 ? -y : 0.0;
    }
    if (iy === 0x3ff00000) {
      if (hy < 0) return 1.0 / x;
      return x;
    }
    if (hy === 0x40000000) return x * x;
    if (hy === 0x3fe00000) {
      if (hx >= 0) return Math.sqrt(x);
    }
  }

  ax = Math.abs(x);
  if (lx === 0) {
    if (ix === 0x7ff00000 || ix === 0 || ix === 0x3ff00000) {
      z = ax;
      if (hy < 0) z = 1.0 / z;
      if (hx < 0) {
        if (((ix - 0x3ff00000) | yisint) === 0) {
          z = NaN;
        } else if (yisint === 1) {
          z = -z;
        }
      }
      return z;
    }
  }

  n = (hx >> 31) + 1;
  if ((n | yisint) === 0) return NaN;

  s = 1.0;
  if ((n | (yisint - 1)) === 0) s = -1.0;

  if (iy > 0x41e00000) {
    if (iy > 0x43f00000) {
      if (ix <= 0x3fefffff) return hy < 0 ? huge * huge : tiny * tiny;
      if (ix >= 0x3ff00000) return hy > 0 ? huge * huge : tiny * tiny;
    }
    if (ix < 0x3fefffff) return hy < 0 ? s * huge * huge : s * tiny * tiny;
    if (ix > 0x3ff00000) return hy > 0 ? s * huge * huge : s * tiny * tiny;
    t = ax - 1.0;
    w = t * t * (0.5 - t * (0.3333333333333333333333 - t * 0.25));
    u = ivln2_h * t;
    v = t * ivln2_l - w * ivln2;
    t1 = u + v;
    t1 = __math_setLo(t1, 0);
    t2 = v - (t1 - u);
  } else {
    n = 0;
    if (ix < 0x00100000) {
      ax *= two53;
      n -= 53;
      ix = __bitsHi(ax) | 0;
    }
    n += (ix >> 20) - 0x3ff;
    j = ix & 0x000fffff;
    ix = j | 0x3ff00000;
    if (j <= 0x3988e) {
      k = 0;
    } else if (j < 0xbb67a) {
      k = 1;
    } else {
      k = 0;
      n += 1;
      ix -= 0x00100000;
    }
    ax = __math_setHi(ax, ix);
    bp = k === 0 ? 1.0 : 1.5;
    dp_h = k === 0 ? 0.0 : dp_h1;
    dp_l = k === 0 ? 0.0 : dp_l1;

    u = ax - bp;
    v = 1.0 / (ax + bp);
    ss = u * v;
    s_h = ss;
    s_h = __math_setLo(s_h, 0);
    t_h = __fromBits((((ix >> 1) | 0x20000000) + 0x00080000 + (k << 18)) >>> 0, 0);
    t_l = ax - (t_h - bp);
    s_l = v * (u - s_h * t_h - s_h * t_l);
    s2 = ss * ss;
    r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += s_l * (s_h + ss);
    s2 = s_h * s_h;
    t_h = 3.0 + s2 + r;
    t_h = __math_setLo(t_h, 0);
    t_l = r - (t_h - 3.0 - s2);
    u = s_h * t_h;
    v = s_l * t_h + t_l * ss;
    p_h = u + v;
    p_h = __math_setLo(p_h, 0);
    p_l = v - (p_h - u);
    z_h = cp_h * p_h;
    z_l = cp_l * p_h + p_l * cp + dp_l;
    t = n;
    t1 = z_h + z_l + dp_h + t;
    t1 = __math_setLo(t1, 0);
    t2 = z_l - (t1 - t - dp_h - z_h);
  }

  y1 = __math_setLo(y, 0);
  p_l = (y - y1) * t1 + y * t2;
  p_h = y1 * t1;
  z = p_l + p_h;
  j = __bitsHi(z) | 0;
  i = __bitsLo(z) | 0;
  if (j >= 0x40900000) {
    if (((j - 0x40900000) | i) !== 0) return s * huge * huge;
    if (p_l + ovt > z - p_h) return s * huge * huge;
  } else if ((j & 0x7fffffff) >= 0x4090cc00) {
    if (((j - (0xc090cc00 | 0)) | i) !== 0) return s * tiny * tiny;
    if (p_l <= z - p_h) return s * tiny * tiny;
  }
  i = j & 0x7fffffff;
  k = (i >> 20) - 0x3ff;
  n = 0;
  if (i > 0x3fe00000) {
    n = (j + (0x00100000 >> (k + 1))) | 0;
    k = ((n & 0x7fffffff) >> 20) - 0x3ff;
    t = __fromBits((n & ~(0x000fffff >> k)) >>> 0, 0);
    n = ((n & 0x000fffff) | 0x00100000) >> (20 - k);
    if (j < 0) n = -n;
    p_h -= t;
  }
  t = p_l + p_h;
  t = __math_setLo(t, 0);
  u = t * lg2_h;
  v = (p_l - (t - p_h)) * lg2 + t * lg2_l;
  z = u + v;
  w = v - (z - u);
  t = z * z;
  t1 = z - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  r = (z * t1) / (t1 - 2.0 - (w + z * w));
  z = 1.0 - (r - z);
  j = __bitsHi(z) | 0;
  j = (j + (n << 20)) | 0;
  if (j >> 20 <= 0) {
    z = __math_scalbn(z, n);
  } else {
    tmp = __bitsHi(z) | 0;
    z = __math_setHi(z, (tmp + (n << 20)) | 0);
  }
  return s * z;
}

// ----------------------------------------------------- other functions --

// V8's MathHypot (src/builtins/math.tq): Kahan summation of squares of the
// arguments scaled by the largest magnitude.
function __math_hypot(values) {
  var length = values.length, abs = [], oneArgIsNaN = false, max = 0, i, value, a;
  if (length === 0) return 0;
  for (i = 0; i < length; i++) {
    value = values[i];
    if (value !== value) {
      oneArgIsNaN = true;
      abs[i] = 0;
    } else {
      a = Math.abs(value);
      abs[i] = a;
      if (a > max) max = a;
    }
  }
  if (max === Infinity) return Infinity;
  if (oneArgIsNaN) return NaN;
  if (max === 0) return 0;
  var sum = 0, compensation = 0, n, summand, preliminary;
  for (i = 0; i < length; i++) {
    n = abs[i] / max;
    summand = n * n - compensation;
    preliminary = sum + summand;
    compensation = preliminary - sum - summand;
    sum = preliminary;
  }
  return Math.sqrt(sum) * max;
}

// Round to the nearest binary32 value, ties to even.
function __math_fround(x) {
  if (x !== x || x === 0 || x === Infinity || x === -Infinity) return x;
  var a = Math.abs(x), e, q, m, r, d;
  // 2^128 - 2^103: halfway between the largest float and 2^128
  if (a >= 3.4028235677973366e38) return x < 0 ? -Infinity : Infinity;
  e = ((__bitsHi(a) >>> 20) & 0x7ff) - 1023; // a is normal here or subnormal (e = -1023)
  if (e < -126) q = 1.401298464324817e-45; // 2^-149
  else q = __fromBits((e - 23 + 1023) << 20, 0);
  m = a / q;
  r = Math.floor(m);
  d = m - r;
  if (d > 0.5 || (d === 0.5 && r % 2 === 1)) r += 1;
  r *= q;
  return x < 0 ? -r : r;
}

function __math_round(x) {
  var r = Math.ceil(x);
  if (r - 0.5 > x) r -= 1.0;
  return r;
}

function __math_sign(x) {
  if (x !== x || x === 0) return x;
  return x > 0 ? 1 : -1;
}

function __math_clz32(x) {
  var n = x >>> 0, c = 0;
  if (n === 0) return 32;
  while (n < 0x80000000) {
    n *= 2;
    c++;
  }
  return c;
}

function __math_imul(a, b) {
  var x = a | 0, y = b | 0;
  var xh = (x >>> 16) & 0xffff, xl = x & 0xffff, yh = (y >>> 16) & 0xffff, yl = y & 0xffff;
  return (xl * yl + (((xh * yl + xl * yh) << 16) >>> 0)) | 0;
}

// --------------------------------------------------------- installing --

__define(Math, "acos", function acos(x) { return __math_acos(+x); });
__define(Math, "acosh", function acosh(x) { return __math_acosh(+x); });
__define(Math, "asin", function asin(x) { return __math_asin(+x); });
__define(Math, "asinh", function asinh(x) { return __math_asinh(+x); });
__define(Math, "atan", function atan(x) { return __math_atan(+x); });
__define(Math, "atanh", function atanh(x) { return __math_atanh(+x); });
__define(Math, "atan2", function atan2(y, x) {
  var b = +y, a = +x;
  return __math_atan2(b, a);
});
__define(Math, "cbrt", function cbrt(x) { return __math_cbrt(+x); });
__define(Math, "cos", function cos(x) { return __math_cos(+x); });
__define(Math, "cosh", function cosh(x) { return __math_cosh(+x); });
__define(Math, "exp", function exp(x) { return __math_exp(+x); });
__define(Math, "expm1", function expm1(x) { return __math_expm1(+x); });
__define(Math, "log", function log(x) { return __math_log(+x); });
__define(Math, "log1p", function log1p(x) { return __math_log1p(+x); });
__define(Math, "log2", function log2(x) { return __math_log2(+x); });
__define(Math, "log10", function log10(x) { return __math_log10(+x); });
__define(Math, "sin", function sin(x) { return __math_sin(+x); });
__define(Math, "sinh", function sinh(x) { return __math_sinh(+x); });
__define(Math, "tan", function tan(x) { return __math_tan(+x); });
__define(Math, "tanh", function tanh(x) { return __math_tanh(+x); });
__define(Math, "pow", function pow(x, y) {
  var a = +x, b = +y;
  return __math_pow(a, b);
});
__define(Math, "hypot", function hypot(value1, value2) {
  var values = [];
  for (var i = 0; i < arguments.length; i++) values.push(+arguments[i]);
  return __math_hypot(values);
});
__define(Math, "fround", function fround(x) { return __math_fround(+x); });
__define(Math, "round", function round(x) { return __math_round(+x); });
__define(Math, "sign", function sign(x) { return __math_sign(+x); });
__define(Math, "clz32", function clz32(x) { return __math_clz32(+x); });
__define(Math, "imul", function imul(a, b) {
  var x = +a, y = +b;
  return __math_imul(x, y);
});
__define(Math, "random", function random() { return __host("Math.random"); });

(function () {
  var constants = [
    ["E", 2.718281828459045],
    ["LN10", 2.302585092994046],
    ["LN2", 0.6931471805599453],
    ["LOG10E", 0.4342944819032518],
    ["LOG2E", 1.4426950408889634],
    ["PI", 3.141592653589793],
    ["SQRT1_2", 0.7071067811865476],
    ["SQRT2", 1.4142135623730951],
  ];
  for (var i = 0; i < constants.length; i++) {
    Object.defineProperty(Math, constants[i][0], {
      value: constants[i][1], writable: false, enumerable: false, configurable: false,
    });
  }
})();
