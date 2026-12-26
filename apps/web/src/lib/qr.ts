/**
 * Self-contained QR encoder for the local demo production link.
 * Moved unchanged from `components/home-screen.tsx`.
 */

// ponytail: self-contained QR encoder for byte URLs up to 134 chars (QR v6-L);
// if longer URLs are ever needed, extract a full QR library with versions 7-40.

const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    QR_GF_EXP[i] = value;
    QR_GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
}

function qrGfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]]!;
}

function qrRsGenerator(degree: number): Uint8Array {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= qrGfMul(poly[j]!, QR_GF_EXP[i]!);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

function qrRsRemainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = qrRsGenerator(degree);
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < degree; i += 1) {
        rem[i] = rem[i]! ^ qrGfMul(gen[i + 1]!, factor);
      }
    }
  }
  return rem;
}

/** [total codewords, EC codewords per block, block count] for ECC level L. */
const QR_L_VERSIONS: readonly (readonly [number, number, number])[] = [
  [26, 7, 1],
  [44, 10, 1],
  [70, 15, 1],
  [100, 20, 1],
  [134, 26, 1],
  [172, 18, 2],
];

function qrFormatBits(mask: number): number {
  const data = (1 << 3) | mask; // ECC level L = 1
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function qrMask(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function qrPenalty(matrix: Int8Array, size: number): number {
  let penalty = 0;
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    let run = 1;
    for (let x = 1; x < size; x += 1) {
      const current = matrix[y * size + x]!;
      if (current === matrix[y * size + x - 1]!) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let x = 0; x < size; x += 1) {
    let run = 1;
    for (let y = 1; y < size; y += 1) {
      const current = matrix[y * size + x]!;
      if (current === matrix[(y - 1) * size + x]!) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const value = matrix[y * size + x]!;
      if (
        value === matrix[y * size + x + 1] &&
        value === matrix[(y + 1) * size + x] &&
        value === matrix[(y + 1) * size + x + 1]
      ) {
        penalty += 3;
      }
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const bit = matrix[y * size + x]!;
      if (bit === 1) dark += 1;
      if (
        x + 6 < size &&
        bit === 1 &&
        matrix[y * size + x + 1] === 0 &&
        matrix[y * size + x + 2] === 1 &&
        matrix[y * size + x + 3] === 1 &&
        matrix[y * size + x + 4] === 1 &&
        matrix[y * size + x + 5] === 0 &&
        matrix[y * size + x + 6] === 1 &&
        (x === 0 || matrix[y * size + x - 1] === 0) &&
        (x + 7 >= size || matrix[y * size + x + 7] === 0)
      ) {
        penalty += 40;
      }
      if (
        y + 6 < size &&
        bit === 1 &&
        matrix[(y + 1) * size + x] === 0 &&
        matrix[(y + 2) * size + x] === 1 &&
        matrix[(y + 3) * size + x] === 1 &&
        matrix[(y + 4) * size + x] === 1 &&
        matrix[(y + 5) * size + x] === 0 &&
        matrix[(y + 6) * size + x] === 1 &&
        (y === 0 || matrix[(y - 1) * size + x] === 0) &&
        (y + 7 >= size || matrix[(y + 7) * size + x] === 0)
      ) {
        penalty += 40;
      }
    }
  }
  const ratio = Math.abs((dark * 20) / (size * size) - 10);
  return penalty + Math.floor(ratio / 5) * 10;
}

/** Build a scannable SVG QR code for a short URL (QR Model 2, byte mode, L). */
export function qrSvg(url: string): { svg: string; size: number } | null {
  const payload = new TextEncoder().encode(url);
  const versionIndex = QR_L_VERSIONS.findIndex(
    ([total, ec, blocks]) => payload.length <= total - ec * blocks - 2,
  );
  if (versionIndex < 0) return null;
  const version = versionIndex + 1;
  const [total, ecPerBlock, blocks] = QR_L_VERSIONS[versionIndex]!;
  const dataCodewords = total - ecPerBlock * blocks;
  const size = version * 4 + 17;

  const bits: boolean[] = [];
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push(((value >>> i) & 1) === 1);
  };
  pushBits(0b0100, 4); // byte mode
  pushBits(payload.length, 8);
  for (const byte of payload) pushBits(byte, 8);
  const terminator = Math.min(4, dataCodewords * 8 - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(false);
  while (bits.length % 8 !== 0) bits.push(false);
  const data = new Uint8Array(dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (bits[i * 8 + j] ? 1 : 0);
    data[i] = byte;
  }
  for (let i = bits.length / 8, pad = 0xec; i < dataCodewords; i += 1, pad ^= 0xec ^ 0x11) {
    data[i] = pad;
  }

  const shortLen = Math.floor(dataCodewords / blocks);
  const longBlocks = dataCodewords % blocks;
  const blockData: Uint8Array[] = [];
  const blockEc: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < blocks; b += 1) {
    const length = shortLen + (b < longBlocks ? 1 : 0);
    const chunk = data.subarray(offset, offset + length);
    offset += length;
    blockData.push(chunk);
    blockEc.push(qrRsRemainder(chunk, ecPerBlock));
  }
  const codewords: number[] = [];
  const maxDataLen = shortLen + (longBlocks > 0 ? 1 : 0);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < blocks; b += 1) {
      if (col < blockData[b]!.length) codewords.push(blockData[b]![col]!);
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < blocks; b += 1) codewords.push(blockEc[b]![col]!);
  }

  const matrix = new Int8Array(size * size).fill(-1);
  const func = new Uint8Array(size * size);
  const setFunction = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    matrix[y * size + x] = dark ? 1 : 0;
    func[y * size + x] = 1;
  };
  const finder = (left: number, top: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = left + dx;
        const y = top + dy;
        const dark =
          dx >= 0 &&
          dx <= 6 &&
          dy >= 0 &&
          dy <= 6 &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 ||
            (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunction(x, y, dark);
      }
    }
  };
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);
  for (let i = 8; i < size - 8; i += 1) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  if (version >= 2) {
    const center = size - 7;
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        setFunction(
          center + dx,
          center + dy,
          Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
        );
      }
    }
  }
  // Reserve format-information areas around the finders.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunction(size - 1 - i, 8, false);
    setFunction(8, size - 1 - i, false);
  }

  const placeData = (mask: number) => {
    const copy = Int8Array.from(matrix);
    let bitIndex = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert += 1) {
        const y = upward ? size - 1 - vert : vert;
        for (let dx = 0; dx < 2; dx += 1) {
          const x = right - dx;
          if (func[y * size + x]) continue;
          let dark = false;
          if (bitIndex < codewords.length * 8) {
            dark = ((codewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1) === 1;
            bitIndex += 1;
          }
          if (qrMask(mask, x, y)) dark = !dark;
          copy[y * size + x] = dark ? 1 : 0;
        }
      }
      upward = !upward;
    }
    const format = qrFormatBits(mask);
    const bit = (index: number) => ((format >>> index) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) copy[i * size + 8] = bit(i) ? 1 : 0;
    copy[7 * size + 8] = bit(6) ? 1 : 0;
    copy[8 * size + 8] = bit(7) ? 1 : 0;
    copy[8 * size + 7] = bit(8) ? 1 : 0;
    for (let i = 9; i < 15; i += 1) copy[(14 - i) * size + 8] = bit(i) ? 1 : 0;
    for (let i = 0; i < 8; i += 1) copy[8 * size + (size - 1 - i)] = bit(i) ? 1 : 0;
    for (let i = 8; i < 15; i += 1) copy[(size - 15 + i) * size + 8] = bit(i) ? 1 : 0;
    copy[(size - 8) * size + 8] = 1;
    return copy;
  };

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestMatrix = matrix;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = placeData(mask);
    const penalty = qrPenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  const quiet = size + 8;
  let path = "";
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (bestMatrix[y * size + x] === 1) {
        path += `M${x + 4} ${y + 4}h1v1h-1z`;
      }
    }
  }
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${quiet} ${quiet}" shape-rendering="crispEdges"><rect width="${quiet}" height="${quiet}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`,
    size: quiet,
  };
}
