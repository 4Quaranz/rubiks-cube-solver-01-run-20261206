// Rubik's Cube solver — two-phase (Kociemba's idea, implemented here from
// first principles, no library, no copied solver code).
//
// Input:  /input/i001..i010/cube.txt — 54-letter facelet strings (Kociemba
// order, faces U, R, F, D, L, B; see the kit's generator/subject/cube.mjs).
// Output: /output/<id>/solution.txt — moves separated by spaces (U, U2, U',
// R, ... B'), half-turn metric, at most 1,024 bytes.
//
// Method: phase 1 drives the cube into the subgroup G1 (every corner and
// edge oriented, the four middle-slice edges inside their slice) with an
// iterative-deepening search over twist/flip/slice coordinates, pruned by
// breadth-first tables built at startup. Phase 2 finishes inside G1 over
// corner-permutation / UD-edge-permutation / slice-permutation coordinates,
// pruned by two more breadth-first tables. The search enumerates subgroup
// states once per opening move and keeps the shortest total found. Every
// solution is replayed on the cube and only written when it provably solves it.
//
// Deterministic: fixed node budgets, no clock, no randomness — two runs
// write the same bytes. Node 22, no dependencies, no network.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model. Faces U, R, F, D, L, B (index 0..5). A move number is
// face * 3 + power: 0 = quarter turn clockwise, 1 = half turn,
// 2 = counter-clockwise quarter turn. The six quarter turns below are the
// canonical cubie permutations (the kit's cube.mjs BASIC, faces U R F D L B).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);

// cp/co/ep/eo of one clockwise quarter turn of each face, in face order U R F D L B.
const Q_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const Q_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const Q_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const Q_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR. A cubie cube: cp/co (8 corners),
// ep/eo (12 edges). `apply` mutates in place.
class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone(): Cube {
    const c = new Cube();
    c.cp = this.cp.slice();
    c.co = this.co.slice();
    c.ep = this.ep.slice();
    c.eo = this.eo.slice();
    return c;
  }
  copyFrom(o: Cube): void {
    for (let i = 0; i < 8; i++) { this.cp[i] = o.cp[i]; this.co[i] = o.co[i]; }
    for (let i = 0; i < 12; i++) { this.ep[i] = o.ep[i]; this.eo[i] = o.eo[i]; }
  }
  /** One clockwise quarter turn of face f (0..5). */
  quarter(f: number): void {
    const cp = Q_CP[f], co = Q_CO[f], ep = Q_EP[f], eo = Q_EO[f];
    const ncp = new Array<number>(8), nco = new Array<number>(8);
    const nep = new Array<number>(12), neo = new Array<number>(12);
    for (let i = 0; i < 8; i++) { ncp[i] = this.cp[cp[i]]; nco[i] = (this.co[cp[i]] + co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = this.ep[ep[i]]; neo[i] = (this.eo[ep[i]] + eo[i]) % 2; }
    this.cp = ncp; this.co = nco; this.ep = nep; this.eo = neo;
  }
  /** Move number m (face * 3 + power). */
  turn(m: number): void {
    const f = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.quarter(f);
  }
  apply(moves: number[]): void {
    for (const m of moves) this.turn(m);
  }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Facelet layout (Kociemba's order, faces U, R, F, D, L, B, nine facelets
// each, row by row as seen from outside). Corner/edge facelet positions.
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cube a 54-letter facelet string names, or null when it names none. */
function cubeFromFacelets(s: string): Cube | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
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
  for (let i = 0; i < 12; i++) {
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
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (0..2186, base-3 over the first 7 corners), flip
// (0..2047, base-2 over the first 11 edges), slice (0..494, colex rank of
// the 4 middle-slice edges' positions), corner permutation (0..40319),
// UD-edge permutation (0..40319, the 8 U/D edges among their slots),
// slice permutation (0..23, the 4 slice edges among their slots).
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function twistOf(c: Cube): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += c.co[i] * POW3[6 - i];
  return t;
}
function flipOf(c: Cube): number {
  let t = 0;
  for (let i = 0; i < 11; i++) t += c.eo[i] * POW2[10 - i];
  return t;
}
/** Colex rank of the 4 positions holding a middle-slice edge. Solved = 494. */
function sliceOf(c: Cube): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return binom(pos[3], 4) + binom(pos[2], 3) + binom(pos[1], 2) + binom(pos[0], 1);
}
function lehmerRank(p: number[]): number {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    r += smaller * FACT[n - 1 - i];
  }
  return r;
}
function cpOf(c: Cube): number { return lehmerRank(c.cp); }
function epUDOf(c: Cube): number { return lehmerRank(c.ep.slice(0, 8)); }
function spOf(c: Cube): number {
  return lehmerRank([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

const SLICE_SOLVED = 494;

// --- Representative cubes (unranking), to build the move tables. ---

function cubeWithTwist(t: number): Cube {
  const c = new Cube();
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    c.co[i] = Math.floor(t / POW3[6 - i]) % 3;
    sum += c.co[i];
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeWithFlip(t: number): Cube {
  const c = new Cube();
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    c.eo[i] = Math.floor(t / POW2[10 - i]) % 2;
    sum += c.eo[i];
  }
  c.eo[11] = sum % 2;
  return c;
}
function unrankCombination(rank: number, n: number, k: number): number[] {
  const pos: number[] = new Array<number>(k);
  let r = rank;
  for (let j = k; j >= 1; j--) {
    let x = j - 1;
    while (binom(x + 1, j) <= r) x++;
    pos[j - 1] = x;
    r -= binom(x, j);
  }
  return pos;
}
function cubeWithSlice(s: number): Cube {
  const c = new Cube();
  const pos = unrankCombination(s, 12, 4);
  const inSlice = new Set<number>(pos);
  let ud = 0, sl = 8;
  for (let i = 0; i < 12; i++) c.ep[i] = inSlice.has(i) ? sl++ : ud++;
  return c;
}
function unrankPermutation(rank: number, n: number): number[] {
  const p: number[] = [];
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(r / f);
    r %= f;
    p.push(avail.splice(idx, 1)[0]);
  }
  return p;
}
function cubeWithCp(cpRank: number): Cube {
  const c = new Cube();
  c.cp = unrankPermutation(cpRank, 8);
  return c;
}
function cubeWithEpUD(epRank: number): Cube {
  const c = new Cube();
  c.ep = unrankPermutation(epRank, 8).concat([8, 9, 10, 11]);
  return c;
}
function cubeWithSp(spRank: number): Cube {
  const c = new Cube();
  c.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(unrankPermutation(spRank, 4).map((v) => v + 8));
  return c;
}

// --- Move tables: [coordinate][move] -> coordinate. Built once at startup. ---

function buildMoveTable(size: number, rep: (v: number) => Cube, coord: (c: Cube) => number): Uint32Array {
  const tab = new Uint32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = rep(v);
    for (let m = 0; m < 18; m++) {
      const c = base.clone();
      c.turn(m);
      tab[v * 18 + m] = coord(c);
    }
  }
  return tab;
}

let TWIST_MOVE: Uint32Array;
let FLIP_MOVE: Uint32Array;
let SLICE_MOVE: Uint32Array;
let CP_MOVE: Uint32Array;
let EP_MOVE: Uint32Array; // phase-2 moves only (other entries unused)
let SP_MOVE: Uint32Array; // phase-2 moves only (other entries unused)

// The 10 moves of the subgroup G1: U, U2, U', D, D2, D', R2, L2, F2, B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// --- Pruning tables (breadth-first distance to the goal), Uint8, 255 = far. ---

function bfsPrune(
  moveA: Uint32Array, nA: number, moveB: Uint32Array, nB: number,
  goalA: number, goalB: number, moves: number[],
): Uint8Array {
  const total = nA * nB;
  const dist = new Uint8Array(total).fill(255);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const goal = goalA * nB + goalB;
  dist[goal] = 0;
  queue[tail++] = goal;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const a = (s / nB) | 0;
    const b = s % nB;
    for (const m of moves) {
      const ns = moveA[a * 18 + m] * nB + moveB[b * 18 + m];
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

let FLIP_SLICE: Uint8Array;
let TWIST_SLICE: Uint8Array;
let CP_SP: Uint8Array;
let EP_SP: Uint8Array;

function buildTables(): void {
  TWIST_MOVE = buildMoveTable(2187, cubeWithTwist, twistOf);
  FLIP_MOVE = buildMoveTable(2048, cubeWithFlip, flipOf);
  SLICE_MOVE = buildMoveTable(495, cubeWithSlice, sliceOf);
  CP_MOVE = buildMoveTable(40320, cubeWithCp, cpOf);
  EP_MOVE = buildMoveTable(40320, cubeWithEpUD, epUDOf);
  SP_MOVE = buildMoveTable(24, cubeWithSp, spOf);
  const ALL18: number[] = [];
  for (let m = 0; m < 18; m++) ALL18.push(m);
  FLIP_SLICE = bfsPrune(FLIP_MOVE, 2048, SLICE_MOVE, 495, 0, SLICE_SOLVED, ALL18);
  TWIST_SLICE = bfsPrune(TWIST_MOVE, 2187, SLICE_MOVE, 495, 0, SLICE_SOLVED, ALL18);
  CP_SP = bfsPrune(CP_MOVE, 40320, SP_MOVE, 24, 0, 0, PHASE2_MOVES);
  EP_SP = bfsPrune(EP_MOVE, 40320, SP_MOVE, 24, 0, 0, PHASE2_MOVES);
}

// ---------------------------------------------------------------------------
// Search. Two-phase, per opening move for diversity: phase-1 depth-first
// search (greedy child order by the phase-1 heuristic, children pruned by
// the phase-1 depth cap) tries a phase-2 search at every subgroup state it
// reaches; the incumbent total only ever shrinks. Each phase-2 attempt has
// its own node cap so one bad subgroup state cannot eat the budget, and
// each opening move gets a fair share of the per-cube budget. Fixed node
// budgets keep the run deterministic. Per-depth scratch arrays keep the
// search allocation-free.
// ---------------------------------------------------------------------------

const NODE_BUDGET_PER_CUBE = 1200000;
const ATTEMPT_NODE_CAP = 100000;
const PHASE1_MAX_DEPTH = 12;
const PHASE2_MAX = 13;

let nodes = 0;
let globalLimit = 0;
let runLimit = 0;
let aborted = false;
let runAborted = false;
let attemptStart = 0;
let attemptAborted = false;
let best = 99;
let bestMoves: number[] = [];
let phase1MaxDepth = PHASE1_MAX_DEPTH;

// Phase-1 state (mutable, restored on backtrack).
const sCube = new Cube();
let sTwist = 0;
let sFlip = 0;
let sSlice = SLICE_SOLVED;

// Phase-2 state (mutable, restored on backtrack).
let sCp = 0;
let sEp = 0;
let sSp = 0;

/** The inverse of move m (same face, complementary power). */
function invMove(m: number): number {
  const f = (m / 3) | 0;
  const p = m % 3;
  return f * 3 + (p === 0 ? 2 : p === 1 ? 1 : 0);
}

// Per-depth scratch for child ordering (depth 0..24).
const MAXD = 24;
const S1M: Int32Array[] = [];
const S1TW: Int32Array[] = [];
const S1FL: Int32Array[] = [];
const S1SL: Int32Array[] = [];
const S1H: Int32Array[] = [];
const S1IDX: Int32Array[] = [];
const S2M: Int32Array[] = [];
const S2CP: Int32Array[] = [];
const S2EP: Int32Array[] = [];
const S2SP: Int32Array[] = [];
const S2H: Int32Array[] = [];
const S2IDX: Int32Array[] = [];
for (let d = 0; d <= MAXD; d++) {
  S1M.push(new Int32Array(18));
  S1TW.push(new Int32Array(18));
  S1FL.push(new Int32Array(18));
  S1SL.push(new Int32Array(18));
  S1H.push(new Int32Array(18));
  S1IDX.push(new Int32Array(18));
  S2M.push(new Int32Array(10));
  S2CP.push(new Int32Array(10));
  S2EP.push(new Int32Array(10));
  S2SP.push(new Int32Array(10));
  S2H.push(new Int32Array(10));
  S2IDX.push(new Int32Array(10));
}

function h1(): number {
  const a = FLIP_SLICE[sFlip * 495 + sSlice];
  const b = TWIST_SLICE[sTwist * 495 + sSlice];
  return a > b ? a : b;
}
function h2(): number {
  const a = CP_SP[sCp * 24 + sSp];
  const b = EP_SP[sEp * 24 + sSp];
  return a > b ? a : b;
}

const p2Path: number[] = [];
const p1Path: number[] = [];

/** Phase-2 depth-first search, depth limit `lim`. Returns true on success. */
function dfs2(d: number, lim: number, prevFace: number): boolean {
  if (aborted || runAborted || attemptAborted) return false;
  if (++nodes > globalLimit) { aborted = true; return false; }
  if (nodes > runLimit) { runAborted = true; return false; }
  if (nodes - attemptStart > ATTEMPT_NODE_CAP) { attemptAborted = true; return false; }
  const h = h2();
  if (h === 0) return true;
  if (d + h > lim) return false;
  if (d === lim) return false;
  const mArr = S2M[d], cpArr = S2CP[d], epArr = S2EP[d], spArr = S2SP[d];
  const hArr = S2H[d], idx = S2IDX[d];
  let n = 0;
  for (let i = 0; i < PHASE2_MOVES.length; i++) {
    const m = PHASE2_MOVES[i];
    if (((m / 3) | 0) === prevFace) continue;
    const cp = CP_MOVE[sCp * 18 + m];
    const ep = EP_MOVE[sEp * 18 + m];
    const sp = SP_MOVE[sSp * 18 + m];
    const hh = Math.max(CP_SP[cp * 24 + sp], EP_SP[ep * 24 + sp]);
    if (d + 1 + hh > lim) continue;
    mArr[n] = m; cpArr[n] = cp; epArr[n] = ep; spArr[n] = sp; hArr[n] = hh; idx[n] = n; n++;
  }
  for (let i = 1; i < n; i++) {
    const t = idx[i];
    let j = i - 1;
    while (j >= 0 && (hArr[idx[j]] > hArr[t] || (hArr[idx[j]] === hArr[t] && mArr[idx[j]] > mArr[t]))) { idx[j + 1] = idx[j]; j--; }
    idx[j + 1] = t;
  }
  for (let ii = 0; ii < n; ii++) {
    const k = idx[ii];
    const m = mArr[k];
    const ocp = sCp, oep = sEp, osp = sSp;
    sCp = cpArr[k]; sEp = epArr[k]; sSp = spArr[k];
    p2Path.push(m);
    if (dfs2(d + 1, lim, (m / 3) | 0)) return true;
    p2Path.pop();
    sCp = ocp; sEp = oep; sSp = osp;
    if (aborted || runAborted || attemptAborted) return false;
  }
  return false;
}

/** Try to finish from the current subgroup state; `d1` is the phase-1 length. */
function tryPhase2(d1: number): boolean {
  sCp = cpOf(sCube);
  sEp = epUDOf(sCube);
  sSp = spOf(sCube);
  const h = h2();
  const maxD2 = Math.min(best - 1 - d1, PHASE2_MAX);
  if (h > maxD2) return false;
  attemptStart = nodes;
  attemptAborted = false;
  for (let lim = h; lim <= maxD2; lim++) {
    p2Path.length = 0;
    if (dfs2(0, lim, -1)) {
      const total = d1 + p2Path.length;
      if (total < best) {
        best = total;
        bestMoves = p1Path.slice(0, d1).concat(p2Path);
      }
      return true;
    }
    if (aborted || runAborted || attemptAborted) return false;
  }
  return false;
}

/** Phase-1 depth-first search, capped at `phase1MaxDepth` and at `best`. */
function dfs1(d: number, prevFace: number): void {
  if (aborted || runAborted) return;
  if (++nodes > globalLimit) { aborted = true; return; }
  if (nodes > runLimit) { runAborted = true; return; }
  const h = h1();
  if (h === 0) {
    tryPhase2(d);
    if (aborted || runAborted) return;
  }
  if (d + h > phase1MaxDepth) return;
  if (d + h >= best) return;
  if (d === phase1MaxDepth) return;
  const mArr = S1M[d], twArr = S1TW[d], flArr = S1FL[d], slArr = S1SL[d];
  const hArr = S1H[d], idx = S1IDX[d];
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    const tw = TWIST_MOVE[sTwist * 18 + m];
    const fl = FLIP_MOVE[sFlip * 18 + m];
    const sl = SLICE_MOVE[sSlice * 18 + m];
    const hh = Math.max(FLIP_SLICE[fl * 495 + sl], TWIST_SLICE[tw * 495 + sl]);
    if (d + 1 + hh > phase1MaxDepth) continue;
    if (d + 1 + hh >= best) continue;
    mArr[n] = m; twArr[n] = tw; flArr[n] = fl; slArr[n] = sl; hArr[n] = hh; idx[n] = n; n++;
  }
  for (let i = 1; i < n; i++) {
    const t = idx[i];
    let j = i - 1;
    while (j >= 0 && (hArr[idx[j]] > hArr[t] || (hArr[idx[j]] === hArr[t] && mArr[idx[j]] > mArr[t]))) { idx[j + 1] = idx[j]; j--; }
    idx[j + 1] = t;
  }
  for (let ii = 0; ii < n; ii++) {
    const k = idx[ii];
    const m = mArr[k];
    const otw = sTwist, ofl = sFlip, osl = sSlice;
    sCube.turn(m);
    sTwist = twArr[k]; sFlip = flArr[k]; sSlice = slArr[k];
    p1Path.push(m);
    dfs1(d + 1, (m / 3) | 0);
    p1Path.pop();
    sCube.turn(invMove(m));
    sTwist = otw; sFlip = ofl; sSlice = osl;
    if (aborted || runAborted) return;
  }
}

/** Solve one cube. Returns move numbers, or null when nothing verified. */
function solveCube(start: Cube): number[] | null {
  if (start.isSolved()) return [];
  nodes = 0;
  globalLimit = NODE_BUDGET_PER_CUBE;
  aborted = false;
  best = 99;
  bestMoves = [];
  phase1MaxDepth = PHASE1_MAX_DEPTH;
  // The cube itself may already be in the subgroup: try phase 2 at depth 0.
  sCube.copyFrom(start);
  sTwist = twistOf(start);
  sFlip = flipOf(start);
  sSlice = sliceOf(start);
  p1Path.length = 0;
  runLimit = globalLimit;
  runAborted = false;
  if (h1() === 0) tryPhase2(0);
  // One phase-1 run per opening move, for diversity; each run gets a fair
  // share of the remaining budget.
  for (let m0 = 0; m0 < 18 && !aborted; m0++) {
    const runsLeft = 18 - m0;
    const share = Math.max(1, Math.floor((globalLimit - nodes) / runsLeft));
    runLimit = nodes + share;
    runAborted = false;
    sCube.copyFrom(start);
    sCube.turn(m0);
    sTwist = TWIST_MOVE[twistOf(start) * 18 + m0];
    sFlip = FLIP_MOVE[flipOf(start) * 18 + m0];
    sSlice = SLICE_MOVE[sliceOf(start) * 18 + m0];
    p1Path.length = 0;
    p1Path.push(m0);
    dfs1(1, (m0 / 3) | 0);
    if (process.env.DEBUG_SOLVER) console.error(`  m0=${MOVE_NAMES[m0]} nodes=${nodes} best=${best} runAborted=${runAborted} aborted=${aborted}`);
  }
  if (bestMoves.length === 0 && !aborted) {
    // Deeper second pass, in case this cube needs a longer phase 1.
    phase1MaxDepth = 14;
    nodes = 0;
    globalLimit = NODE_BUDGET_PER_CUBE;
    aborted = false;
    for (let m0 = 0; m0 < 18 && !aborted; m0++) {
      const runsLeft = 18 - m0;
      const share = Math.max(1, Math.floor((globalLimit - nodes) / runsLeft));
      runLimit = nodes + share;
      runAborted = false;
      sCube.copyFrom(start);
      sCube.turn(m0);
      sTwist = TWIST_MOVE[twistOf(start) * 18 + m0];
      sFlip = FLIP_MOVE[flipOf(start) * 18 + m0];
      sSlice = SLICE_MOVE[sliceOf(start) * 18 + m0];
      p1Path.length = 0;
      p1Path.push(m0);
      dfs1(1, (m0 / 3) | 0);
    }
  }
  if (bestMoves.length === 0) return null;
  const check = start.clone();
  check.apply(bestMoves);
  return check.isSolved() ? bestMoves : null;
}

// ---------------------------------------------------------------------------
// Entry point: solve every instance in the input directory.
// ---------------------------------------------------------------------------

function main(): void {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    let moves: number[] | null = null;
    try {
      const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const cube = cubeFromFacelets(facelets);
      if (cube !== null) moves = solveCube(cube);
    } catch {
      moves = null;
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves === null ? '\n' : moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

export { Cube, cubeFromFacelets, buildTables, twistOf, flipOf, sliceOf, cpOf, epUDOf, spOf, solveCube };
export { TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, SP_MOVE };
export { FLIP_SLICE, TWIST_SLICE, CP_SP, EP_SP };

if (process.env.MAKEFUN_ENTRY !== '0') main();
