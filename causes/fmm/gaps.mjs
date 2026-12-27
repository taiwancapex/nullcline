// Reads the rank table of Perminov's catalogue (docs/ranks.md) and answers two questions:
//   gaps(table)            where the best rank with coefficients -1, 0, 1 (ZT) is above the rank over Z or Q;
//   derivable(table, ring) which ranks the table itself already lowers, by three constructions that keep
//                          the coefficients of the schemes they start from:
//     sum      <a,b,c1> and <a,b,c2> side by side give <a,b,c1+c2> (in any of the three dimensions);
//     product  the tensor product of <a1,b1,c1> and <a2,b2,c2> gives <a1a2,b1b2,c1c2>;
//     delete   a scheme for a larger format, with one row or column set to zero, gives the smaller one.
// A rank of 1 in a dimension needs no scheme: <1,b,c> has rank b*c. Ranks do not change when the three
// dimensions are permuted, so every format is kept sorted.
// The catalogue checks simple unions about once a month by hand (issue 42); this does it from the table
// alone, in a second, so that it can run on every commit there. It only says which formats can be lowered
// and from which two (or one) others; building the scheme is left to the catalogue's own tools.

export const RINGS = ["ZT", "Z", "Q"];

const key = (f) => [...f].sort((x, y) => x - y).join("x");

/** The rows of docs/ranks.md: Map "axbxc" (sorted) -> {n, ZT, Z, Q}. Rejects a table it does not understand. */
export function parseRanks(md) {
  const table = new Map();
  for (const line of md.split(/\r?\n/)) {
    const m = /^\|\s*`(\d+)x(\d+)x(\d+)`\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/.exec(line);
    if (!m) continue;
    const n = [m[1], m[2], m[3]].map(Number);
    const k = key(n);
    if (table.has(k)) throw new TypeError(`ranks.md: ${k} twice`);
    table.set(k, { n: k.split("x").map(Number), ZT: +m[4], Z: +m[5], Q: +m[6] });
  }
  if (table.size < 10) throw new TypeError("ranks.md: fewer than 10 rows read; has the format of the table changed?");
  return table;
}

/** Formats whose ZT rank is above the Z or Q rank, largest gap to Q first, then smallest format. */
export function gaps(table) {
  const size = (r) => r.n[0] * r.n[1] * r.n[2];
  return [...table.values()]
    .filter((r) => r.ZT > r.Z || r.ZT > r.Q)
    .map((r) => ({ format: r.n.join("x"), ZT: r.ZT, Z: r.Z, Q: r.Q, to_Z: r.ZT - r.Z, to_Q: r.ZT - r.Q }))
    .sort((a, b) => b.to_Q - a.to_Q || size(table.get(a.format)) - size(table.get(b.format)));
}

const divisors = (x) => Array.from({ length: x }, (_, i) => i + 1).filter((d) => x % d === 0);

/**
 * Ranks of `ring` that the table lowers by itself. Repeats until nothing changes, so a chain of
 * constructions is found too; each result names the step that gave its final value, and `from` the
 * formats used, whose ranks may themselves come from this list.
 */
export function derivable(table, ring = "ZT") {
  if (!RINGS.includes(ring)) throw new TypeError(`ring must be one of ${RINGS.join(", ")}`);
  const best = new Map([...table].map(([k, r]) => [k, r[ring]]));
  const how = new Map();
  const rank = (f) => {
    const s = [...f].sort((x, y) => x - y);
    return s[0] === 1 ? s[1] * s[2] : best.get(key(s));
  };
  const lower = (k, value, step) => {
    if (value === undefined || value >= best.get(k)) return false;
    best.set(k, value);
    how.set(k, step);
    return true;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, r] of table) {
      const n = r.n;
      for (let ax = 0; ax < 3; ax++) {
        for (let s = 1; s <= n[ax] >> 1; s++) {
          const a = [...n]; const b = [...n];
          a[ax] = s; b[ax] = n[ax] - s;
          const x = rank(a); const y = rank(b);
          if (x !== undefined && y !== undefined) changed = lower(k, x + y, { how: "sum", from: [key(a), key(b)] }) || changed;
        }
        const up = [...n]; up[ax] += 1;
        changed = lower(k, rank(up), { how: "delete", from: [key(up)] }) || changed;
      }
      for (const d0 of divisors(n[0])) for (const d1 of divisors(n[1])) for (const d2 of divisors(n[2])) {
        const a = [d0, d1, d2]; const b = [n[0] / d0, n[1] / d1, n[2] / d2];
        if (a.every((v) => v === 1) || b.every((v) => v === 1)) continue;
        const x = rank(a); const y = rank(b);
        if (x !== undefined && y !== undefined) changed = lower(k, x * y, { how: "product", from: [key(a), key(b)] }) || changed;
      }
    }
  }
  return [...how].map(([k, step]) => ({ format: k, ring, table: table.get(k)[ring], derived: best.get(k), ...step }))
    .sort((a, b) => (b.table - b.derived) - (a.table - a.derived) || a.format.localeCompare(b.format, "en", { numeric: true }));
}
