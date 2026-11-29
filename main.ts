// rubiks-cube-solver — a Kociemba two-phase solver in pure TypeScript (stdlib only).
//
// One run answers a set of 10 scrambled cubes: it reads /input/<id>/cube.txt
// (a 54-letter facelet string, Kociemba order U, R, F, D, L, B) and writes
// /output/<id>/solution.txt, a whitespace-separated move string in the half-turn
// metric (U, U2, U', ...). The search is a deterministic two-phase search
// (Herbert Kociemba's algorithm): phase 1 drives the cube into the subgroup
// <U, D, R2, F2, L2, B2>, phase 2 finishes inside it, and each cube is tried
// on three axes (U/D, F/B and R/L as the phase-1 axis, reached by whole-cube
// rotations) keeping the shortest solution found. All pruning tables are
// generated in memory at startup from the code below — nothing is shipped as
// data — and the search budget is counted in nodes, never in wall-clock time,
// so two runs on the same set write byte-identical answers.
//
// Run locally on the kit's practice set:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// (Node 22 strips the types natively; no install step.)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The cube: cubie model.
//
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7) and edges UR, UF, UL,
// UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11). cp[i] is the cubie sitting at
// position i, co[i] its twist (0..2); ep/eo likewise for the edges (flip 0..1).
// A move is a number m = face * 3 + power, face in U,R,F,D,L,B order, power
// 0 = quarter turn, 1 = half turn, 2 = counter-quarter turn.

export const FACES = 'URFDLB';

const CORNER_COUNT = 8;
const EDGE_COUNT = 12;

// The six face turns as cubie permutations and orientation deltas. A quarter
// turn of a face cycles four corners and four edges; the orientation deltas
// say how each moved cubie twists or flips. (Standard Kociemba definitions.)
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

export class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];

  constructor(other?: Cube) {
    this.cp = other ? other.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = other ? other.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = other ? other.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = other ? other.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  clone(): Cube {
    return new Cube(this);
  }

  /** this = this * m on the corners: the cubie now at `to` came from m.cp[to]. */
  cornerMultiply(m: { cp: number[]; co: number[] }): Cube {
    const cp = new Array<number>(CORNER_COUNT);
    const co = new Array<number>(CORNER_COUNT);
    for (let to = 0; to < CORNER_COUNT; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }

  /** this = this * m on the edges. */
  edgeMultiply(m: { ep: number[]; eo: number[] }): Cube {
    const ep = new Array<number>(EDGE_COUNT);
    const eo = new Array<number>(EDGE_COUNT);
    for (let to = 0; to < EDGE_COUNT; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }

  /** Applies move number m (face * 3 + power). */
  turn(m: number): Cube {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }

  apply(moves: number[]): Cube {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved(): boolean {
    for (let i = 0; i < CORNER_COUNT; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < EDGE_COUNT; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet numbers of each corner (three stickers) and each edge (two stickers)
// in the 54-letter string: face f occupies indices 9 * FACES.indexOf(f) .. +8,
// read row by row as the face is seen from outside, U up.
const facelet = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [facelet('U', 6), facelet('R', 2)],
  [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)],
  [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)],
  [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)],
  [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)],
  [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)],
  [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The facelet string of this cube (solved = U*9 R*9 F*9 D*9 L*9 B*9). */
export function toFacelets(c: Cube): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < CORNER_COUNT; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < EDGE_COUNT; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cube a 54-letter facelet string names, or null when no cube can be in that state. */
export function cubeFromFacelets(s: string): Cube | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set<number>();
  for (let i = 0; i < CORNER_COUNT; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < EDGE_COUNT; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

/** The name of move number m: U, U2, U', R, ... */
export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ---------------------------------------------------------------------------
// Coordinates.
//
// A cube state is tracked as small integer coordinates, each with a move table
// (what the coordinate becomes after each of the 18 moves) and, where needed,
// a pruning table (a lower bound on the moves still needed, from a breadth-
// first search over the coordinate graph). All tables are built at startup.
//
//   twist    0..2186  corner orientation (base-3 of co[0..6])
//   flip     0..2047  edge orientation (base-2 of eo[0..10])
//   FRtoBR   0..11879 permutation of the four middle-slice edges (FR,FL,BL,BR)
//   URFtoDLF 0..20159 permutation of corners URF..DLF
//   URtoDF   0..20159 permutation of edges UR..DF
//   URtoUL   0..1319  permutation of edges UR,UF,UL
//   UBtoDF   0..1319  permutation of edges UB,DR,DF
// A permutation coordinate packs two numbers: which positions hold the tracked
// cubies (a combination index) and in what order they sit there (a Lehmer
// code). For FRtoBR the combination is ranked from the end, so the solved
// middle slice (edges in their home positions) has combination index 0 —
// phase-2 moves keep it there, so inside phase 2 the whole FRtoBR coordinate
// is just the order of the slice edges, 0..23.

function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}
function rotateLeft(a: number[], l: number, r: number): void {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}
function rotateRight(a: number[], l: number, r: number): void {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}

/** A permutation coordinate for the cubies lo..hi (corners or edges). */
function permCoord(corners: boolean, lo: number, hi: number, fromEnd: boolean) {
  const count = hi - lo + 1;
  const total = corners ? CORNER_COUNT : EDGE_COUNT;
  const maxB = factorial(count);
  const key: 'cp' | 'ep' = corners ? 'cp' : 'ep';
  const our = new Array<number>(count);
  return {
    /** Writes this coordinate's value into a scratch cube (other cubies -1). */
    set(cube: Cube, index: number): Cube {
      for (let i = 0; i < count; i++) our[i] = i + lo;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[key];
      for (let i = 0; i < total; i++) perm[i] = -1;
      // Rebuild the tracked cubies' order from the Lehmer code b.
      for (let j = 1; j < count; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      // Place them at the positions the combination index a names.
      let x = count - 1;
      if (fromEnd) {
        for (let j = 0; j < total; j++) {
          const c = cnk(total - 1 - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[count - 1 - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = total - 1; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    /** Reads this coordinate's value from a cube. */
    get(cube: Cube): number {
      const perm = cube[key];
      for (let i = 0; i < count; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = total - 1; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += cnk(total - 1 - j, x + 1);
            our[count - 1 - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j < total; j++) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      // Lehmer code of `our` against the sorted order lo..hi.
      for (let j = count - 1; j >= 0; j--) {
        let k = 0;
        while (our[j] !== lo + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

export const COORD = {
  twist: {
    set(cube: Cube, v: number): Cube {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = v % 3;
        v = (v / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube: Cube, v: number): Cube {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = v % 2;
        v = (v / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permCoord(true, 0, 5, false),
  URtoUL: permCoord(false, 0, 2, false),
  UBtoDF: permCoord(false, 3, 5, false),
  URtoDF: permCoord(false, 0, 5, false),
  FRtoBR: permCoord(false, 8, 11, true),
};

/** Parity (0 even, 1 odd) of the corner permutation. */
export function cornerParity(cube: Cube): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  }
  return s % 2;
}

/** A quarter turn flips the corner parity; a half turn does not. */
function parityAfter(parity: number, m: number): number {
  return m % 3 === 1 ? parity : parity ^ 1;
}

// ---------------------------------------------------------------------------
// Tables (built once at startup).

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495; // combinations of 4 slice-edge positions out of 12
const N_SLICE2 = 24; // orders of the four slice edges
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Moves allowed after a move of face f (6 = no previous move): never the same
 *  face twice running, and opposite faces only in the order U D, R L, F B,
 *  so commuting neighbours are never tried in both orders. */
function nextMoves(last: number, phase2: boolean): number[] {
  const pool = phase2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  const out: number[] = [];
  for (const m of pool) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return out;
}
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(last, false));
  NEXT2.push(nextMoves(last, true));
}

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  FRtoBR: Int32Array;
  URFtoDLF: Int32Array;
  URtoDF: Int32Array;
  URtoUL: Int32Array;
  UBtoDF: Int32Array;
  /** URtoDF from (URtoUL, UBtoDF); -1 when the two halves clash. */
  merge: Int32Array;
  /** Phase-1 distance lower bounds, indexed [flip|twist][slice]. */
  sliceFlip: Uint8Array;
  sliceTwist: Uint8Array;
  /** Phase-2 distance lower bounds, indexed [(coord, slice2, parity)]. */
  sliceURFtoDLFParity: Uint8Array;
  sliceURtoDFParity: Uint8Array;
  ready: boolean;
}
export const T: Tables = {
  twist: new Int32Array(0),
  flip: new Int32Array(0),
  FRtoBR: new Int32Array(0),
  URFtoDLF: new Int32Array(0),
  URtoDF: new Int32Array(0),
  URtoUL: new Int32Array(0),
  UBtoDF: new Int32Array(0),
  merge: new Int32Array(0),
  sliceFlip: new Uint8Array(0),
  sliceTwist: new Uint8Array(0),
  sliceURFtoDLFParity: new Uint8Array(0),
  sliceURtoDFParity: new Uint8Array(0),
  ready: false,
};

/** Move table for one coordinate: table[i * 18 + m] is the coordinate after move m. */
export function moveTable(
  corners: boolean,
  coord: { set(c: Cube, v: number): Cube; get(c: Cube): number },
  size: number,
): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        if (corners) cube.cornerMultiply(BASIC[j]);
        else cube.edgeMultiply(BASIC[j]);
        table[i * 18 + j * 3 + k] = coord.get(cube);
      }
      if (corners) cube.cornerMultiply(BASIC[j]);
      else cube.edgeMultiply(BASIC[j]);
    }
  }
  return table;
}

/** Breadth-first distances from 0 over a coordinate graph. */
function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  if (tail !== size) throw new Error(`pruning table of size ${size} is disconnected (reached ${tail})`);
  return table;
}

/** Builds every table once. */
export function initTables(): void {
  if (T.ready) return;
  T.twist = moveTable(true, COORD.twist, N_TWIST);
  T.flip = moveTable(false, COORD.flip, N_FLIP);
  T.FRtoBR = moveTable(false, COORD.FRtoBR, N_FRtoBR);
  T.URFtoDLF = moveTable(true, COORD.URFtoDLF, N_URFtoDLF);
  T.URtoDF = moveTable(false, COORD.URtoDF, N_URtoDF);
  T.URtoUL = moveTable(false, COORD.URtoUL, N_URtoUL);
  T.UBtoDF = moveTable(false, COORD.UBtoDF, N_UBtoDF);

  // URtoDF from its two halves: URtoUL names where edges UR,UF,UL sit, UBtoDF
  // where UB,DR,DF sit; together they name where UR..DF sit.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let clash = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            clash = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = clash ? -1 : COORD.URtoDF.get(b);
    }
  }

  const allMoves = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  // Phase-1 bounds: the slice (which positions hold the slice edges) after a
  // move depends only on the slice before it, so a representative with the
  // slice edges in order (b = 0) stands in for the whole slice.
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, allMoves, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, allMoves, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 bounds: inside the subgroup the slice edges sit in their home
  // positions, so the FRtoBR coordinate is just their order, 0..23, and
  // phase-2 moves keep it that way.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// ---------------------------------------------------------------------------
// The search.
//
// Iterative deepening on the phase-1 length d1: for each d1, every phase-1
// sequence of that length is tried (pruned by the phase-1 lower bound), and
// each sequence that lands in the subgroup hands over to a phase-2 search for
// the shortest finish inside the moves left. The best solution found so far
// caps the search: phase 2 is only tried while d1 + d2 can still beat it.
// The budget is counted in search nodes, never in wall-clock time, so the
// result is the same on every run and every machine.

export interface SolveOptions {
  /** Longest solution worth finding (bestLen starts at maxLength + 1). */
  maxLength: number;
  /** Search nodes allowed; Infinity means no budget. */
  nodeBudget: number;
  /** Stop at the first solution instead of hunting for shorter ones. */
  stopAtFirst: boolean;
  /** A solution already in hand: only shorter ones replace it. */
  incumbent?: number[] | null;
}

export function solve(cube: Cube, opts: SolveOptions): { moves: number[] | null; nodes: number } {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best: number[] | null = opts.incumbent ? opts.incumbent.slice() : null;
  let bestLen = Math.min(best === null ? Infinity : best.length, opts.maxLength + 1);
  let spent = 0;
  let stop = false;

  /** Phase-1 lower bound: moves still needed to reach the subgroup. */
  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  /** Phase-2 lower bound: moves still needed inside the subgroup. */
  const dist2 = (urtodf: number, urftodlf: number, frtobr: number, parity: number): number =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  /** Phase 2: iterative-deepening search inside the subgroup. */
  function phase2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    frtobr: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > opts.nodeBudget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.URtoDF[urtodf * 18 + m],
          T.URFtoDLF[urftodlf * 18 + m],
          T.FRtoBR[frtobr * 18 + m],
          parityAfter(parity, m),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  /** A phase-1 solution of length d1 is in hand (path[0..d1)); finish it. */
  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = parityAfter(parity, m);
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return; // the two halves clash: not a real cube state
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (opts.stopAtFirst) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  /** Phase 1: iterative-deepening search for sequences landing in the subgroup. */
  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > opts.nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // A phase-1 solution ending in a phase-2 move is redundant: dropping
      // that last move leaves a shorter phase-1 solution for the same finish.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: Math.min(spent, opts.nodeBudget) };
}

// ---------------------------------------------------------------------------
// Whole-cube rotations: trying the search on three axes.
//
// The two-phase search is tied to one axis: phase 1 treats U/D as the special
// faces. A cube that is awkward on that axis can be easy on another, so each
// cube is also solved with F/B and with R/L as the phase-1 axis. That is a
// whole-cube rotation: the cube is turned so another face pair becomes U/D,
// solved there, and the solution's moves are mapped back. A rotation is a
// permutation of the 54 facelets (position and sticker normal both rotate),
// followed by relabelling the colours so the centres again name their faces
// (a rotation moves the centres too). A move keeps its power under a proper
// rotation — clockwise stays clockwise — so only the face letter is remapped.

function faceletPos(face: string, row: number, col: number): [number, number, number] {
  switch (face) {
    case 'U': return [col - 1, 1, row - 1]; // row 0 (top) is the B side
    case 'D': return [col - 1, -1, 1 - row]; // row 0 (top) is the F side
    case 'F': return [col - 1, 1 - row, 1];
    case 'B': return [1 - col, 1 - row, -1];
    case 'R': return [1, 1 - row, 1 - col]; // col 0 is the F side
    case 'L': return [-1, 1 - row, col - 1]; // col 0 is the B side
    default: throw new Error(`no face ${face}`);
  }
}

function faceletNormal(face: string): [number, number, number] {
  switch (face) {
    case 'U': return [0, 1, 0];
    case 'D': return [0, -1, 0];
    case 'F': return [0, 0, 1];
    case 'B': return [0, 0, -1];
    case 'R': return [1, 0, 0];
    case 'L': return [-1, 0, 0];
    default: throw new Error(`no face ${face}`);
  }
}

function rowColFor(face: string, x: number, y: number, z: number): [number, number] {
  switch (face) {
    case 'U': return [z + 1, x + 1];
    case 'D': return [1 - z, x + 1];
    case 'F': return [1 - y, x + 1];
    case 'B': return [1 - y, 1 - x];
    case 'R': return [1 - y, 1 - z];
    case 'L': return [1 - y, z + 1];
    default: throw new Error(`no face ${face}`);
  }
}

type Rotation = (x: number, y: number, z: number) => [number, number, number];

/** The facelet permutation of a rotation: rotated[dest] = facelets[src]. */
function rotationPerm(rot: Rotation): number[] {
  const perm = new Array<number>(54);
  for (let f = 0; f < 6; f++) {
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const src = f * 9 + row * 3 + col;
        const [x, y, z] = faceletPos(FACES[f], row, col);
        const [nx, ny, nz] = rot(x, y, z);
        const [un, vn, wn] = rot(...faceletNormal(FACES[f]));
        const nf = un === 1 ? 'R' : un === -1 ? 'L' : vn === 1 ? 'U' : vn === -1 ? 'D' : wn === 1 ? 'F' : 'B';
        const [nrow, ncol] = rowColFor(nf, nx, ny, nz);
        perm[FACES.indexOf(nf) * 9 + nrow * 3 + ncol] = src;
      }
    }
  }
  return perm;
}

/** Which face each face's stickers move to under a rotation (from its centres). */
function faceMapOf(perm: number[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (let f = 0; f < 6; f++) {
    const dest = perm.indexOf(f * 9 + 4);
    map[FACES[f]] = FACES[(dest / 9) | 0];
  }
  return map;
}

interface Axis {
  name: string;
  perm: number[] | null;
  faceMap: Record<string, string> | null;
}

// +90 deg about the R axis (U->F, F->D, D->B, B->U); -90 deg about the F axis
// (U->R, R->D, D->L, L->U). Together with the identity they put each of the
// three face pairs on the phase-1 axis.
const rotX: Rotation = (x, y, z) => [x, -z, y];
const rotZ: Rotation = (x, y, z) => [y, -x, z];
const AXES: Axis[] = (() => {
  const axes: Axis[] = [{ name: 'UD', perm: null, faceMap: null }];
  for (const [name, rot] of [['FB', rotX], ['RL', rotZ]] as [string, Rotation][]) {
    const perm = rotationPerm(rot);
    axes.push({ name, perm, faceMap: faceMapOf(perm) });
  }
  return axes;
})();

/** The cube's facelets after a rotation, relabelled so the centres name their faces. */
function rotateFacelets(s: string, axis: Axis): string {
  if (axis.perm === null || axis.faceMap === null) return s;
  const out = new Array<string>(54);
  for (let d = 0; d < 54; d++) out[d] = s[axis.perm[d]];
  return out.map((ch) => axis.faceMap![ch]).join('');
}

/** Remaps a move list's faces through a rotation's face map. forward=true maps
 *  original-frame moves to rotated-frame moves; false maps them back. */
function mapMoves(moves: number[], faceMap: Record<string, string> | null, forward: boolean): number[] {
  if (faceMap === null) return moves.slice();
  const m: Record<string, string> = {};
  for (const [a, b] of Object.entries(faceMap)) m[forward ? a : b] = forward ? b : a;
  return moves.map((mv) => FACES.indexOf(m[FACES[(mv / 3) | 0]]) * 3 + (mv % 3));
}

// ---------------------------------------------------------------------------
// Driver.
//
// Per cube: first find any solution of at most 22 moves (fast, and the safety
// net that guarantees an answer), then spend a fixed node budget on each of
// the three axes hunting for a shorter one, always keeping the shortest
// solution found. The budget is per axis and counted in nodes, so the whole
// run's work — and its output — is identical every time.

/** Search nodes spent hunting for a shorter solution, per cube per axis. */
const NODES_PER_AXIS = 13_333_333;

function solveCube(cube: Cube): number[] {
  const first = solve(cube, { maxLength: 22, nodeBudget: 10_000_000, stopAtFirst: true });
  let best = first.moves;
  if (best === null) {
    // No 22-move solution in budget: fall back to a longer cap (a solution of
    // at most 30 always exists: phase 1 <= 12, phase 2 <= 18).
    const longer = solve(cube, { maxLength: 30, nodeBudget: 100_000_000, stopAtFirst: true });
    best = longer.moves;
  }
  if (best === null) return [];
  const facelets = toFacelets(cube);
  for (const axis of AXES) {
    const rcube = cubeFromFacelets(rotateFacelets(facelets, axis));
    if (rcube === null) continue; // a real rotation always names a cube
    // The best solution so far, carried into this axis's frame; only trust it
    // if it really solves the rotated cube.
    const incumbent = mapMoves(best, axis.faceMap, true);
    const useIncumbent = rcube.clone().apply(incumbent).isSolved() ? incumbent : null;
    const r = solve(rcube, {
      maxLength: 20,
      nodeBudget: NODES_PER_AXIS,
      stopAtFirst: false,
      incumbent: useIncumbent,
    });
    if (r.moves !== null) {
      const mapped = mapMoves(r.moves, axis.faceMap, false);
      if (mapped.length < best.length) best = mapped;
    }
  }
  return best;
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

// Run the driver only when this file is executed directly, so the solver can
// be imported (and unit-tested) without answering a set.
import { pathToFileURL } from 'node:url';
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
