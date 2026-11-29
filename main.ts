// rubiks-cube-solver-01-run-20261129: a two-phase solver in the style of
// Kociemba's algorithm, written from scratch for this bounty.
//
// One program answers all 10 cubes of a set in a single run. For each cube
// it searches phase 1 (orientation of every cubie + the middle slice back
// in place) with iterative deepening over a few pruning tables, then phase 2
// (the rest, inside the phase-1 subgroup) the same way, and keeps the
// shortest total it finds. Every search budget is counted in nodes, never
// in wall time, so two runs write the same bytes.
//
// Cube model: cubie form. Corner slots 0..7 are URF UFL ULB UBR DFR DLF DBL
// DRB; edge slots 0..11 are UR UF UL UB DR DF DL DB FR FL BL BR. A move is a
// face turn; 18 moves, face * 3 + power (0 quarter, 1 half, 2 counter).
// Facelet strings follow Kociemba's order, faces U R F D L B.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// The six face turns, as cubie permutation + orientation deltas. Convention:
// applying move m to a cube gives newcp[to] = oldcp[m.cp[to]] and
// newco[to] = (oldco[m.cp[to]] + m.co[to]) % 3, same for edges mod 2.
// Derived from the geometry of the cube: a clockwise quarter turn of the
// face as seen looking straight at it.
// ---------------------------------------------------------------------------
type MoveDef = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const BASE_TURNS: MoveDef[] = [
  // U: UBR->URF->UFL->ULB, UB->UR->UF->UL, no twist.
  {
    cp: [3, 0, 1, 2, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // R: UBR->URF->DFR->DRB, BR->UR->FR->DR.
  {
    cp: [4, 1, 2, 0, 7, 5, 6, 3],
    co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // F: UFL->URF->DFR->DLF, FL->UF->FR->DF.
  {
    cp: [1, 5, 2, 3, 0, 4, 6, 7],
    co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
    eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  // D: DFR->DRB->DBL->DLF, DR->DB->DL->DF, no twist.
  {
    cp: [0, 1, 2, 3, 5, 6, 7, 4],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // L: ULB->UFL->DLF->DBL, BL->UL->FL->DL.
  {
    cp: [0, 2, 6, 3, 4, 1, 5, 7],
    co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  // B: UBR->ULB->DBL->DRB, BR->UB->BL->DB.
  {
    cp: [0, 1, 3, 7, 4, 5, 2, 6],
    co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
    eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

/** Compose two moves: the move that applies `a` first, then `b`. */
function composeMove(a: MoveDef, b: MoveDef): MoveDef {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: face * 3 + power.
const MOVES: MoveDef[] = [];
for (let f = 0; f < 6; f++) {
  const q = BASE_TURNS[f];
  const h = composeMove(q, q);
  MOVES.push(q, h, composeMove(h, q));
}
const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFace = (m: number): number => (m / 3) | 0;

// Phase-2 moves: quarter turns of U/D only, half turns of the rest.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ---------------------------------------------------------------------------
// Facelet string <-> cubie form. Facelet index of a slot: face base 9 * face
// index + position 0..8, read row by row as seen from outside.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], // URF: U9 R1 F3
  [6, 18, 38], // UFL: U7 F1 L3
  [0, 36, 47], // ULB: U1 L1 B3
  [2, 45, 11], // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];
const EDGE_FACELET = [
  [5, 10], // UR
  [7, 19], // UF
  [3, 37], // UL
  [1, 46], // UB
  [32, 16], // DR
  [28, 25], // DF
  [30, 43], // DL
  [34, 52], // DB
  [23, 12], // FR
  [21, 41], // FL
  [50, 39], // BL
  [48, 14], // BR
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function cubeFromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[fl[ori]];
    const b = s[fl[(ori + 1) % 3]];
    const c = s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

/** Apply move numbers to a cubie cube, in place. */
function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) {
    const mv = MOVES[m];
    const cp = new Array(8);
    const co = new Array(8);
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 8; to++) {
      cp[to] = c.cp[mv.cp[to]];
      co[to] = (c.co[mv.cp[to]] + mv.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      ep[to] = c.ep[mv.ep[to]];
      eo[to] = (c.eo[mv.ep[to]] + mv.eo[to]) % 2;
    }
    c.cp = cp;
    c.co = co;
    c.ep = ep;
    c.eo = eo;
  }
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates. twist 0..2186 (corner orientation, base 3 over 7 corners),
// flip 0..2047 (edge orientation, base 2 over 11 edges), slice 0..494
// (positions of the 4 middle edges, combinatorial), corner perm 0..40319,
// UD-edge perm 0..40319, middle-edge perm 0..23 (factorial number system).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}

function twistFromCo(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function coFromTwist(t: number): number[] {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipFromEo(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] << i;
  return f;
}
function eoFromFlip(f: number): number[] {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f & 1;
    f >>= 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}
function sliceFromPositions(pos: number[]): number {
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function positionsFromSlice(s: number): number[] {
  const pos = new Array(4);
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (BINOM[p + 1][k] <= rem) p++;
    pos[k - 1] = p;
    rem -= BINOM[p][k];
  }
  return pos;
}
function sliceFromEp(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return sliceFromPositions(pos);
}
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number): number[] {
  const elems: number[] = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = elems.splice(q, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables, built once at startup from the move definitions above.
// ---------------------------------------------------------------------------
const TWIST_N = 2187;
const FLIP_N = 2048;
const SLICE_N = 495;
const PERM_N = 40320;

const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
const cpMove = new Uint16Array(PERM_N * 18);
const epMove = new Uint16Array(PERM_N * 10); // phase-2 moves only
const spMove = new Uint8Array(24 * 10); // phase-2 moves only

function buildMoveTables(): void {
  for (let t = 0; t < TWIST_N; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nt = 0;
      for (let i = 0; i < 7; i++) nt += ((co[mv.cp[i]] + mv.co[i]) % 3) * POW3[i];
      twistMove[t * 18 + m] = nt;
    }
  }
  for (let f = 0; f < FLIP_N; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nf = 0;
      for (let i = 0; i < 11; i++) nf += (eo[mv.ep[i]] ^ mv.eo[i]) << i;
      flipMove[f * 18 + m] = nf;
    }
  }
  for (let s = 0; s < SLICE_N; s++) {
    const pos = positionsFromSlice(s);
    const isMid = new Array(12).fill(false);
    for (const p of pos) isMid[p] = true;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const np: number[] = [];
      for (let i = 0; i < 12; i++) if (isMid[mv.ep[i]]) np.push(i);
      sliceMove[s * 18 + m] = sliceFromPositions(np);
    }
  }
  for (let p = 0; p < PERM_N; p++) {
    const cp = permFromIndex(p, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = cp[mv.cp[i]];
      cpMove[p * 18 + m] = permIndex(np);
    }
    const ep = permFromIndex(p, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const np = new Array(8);
      for (let i = 0; i < 8; i++) np[i] = ep[mv.ep[i]];
      epMove[p * 10 + k] = permIndex(np);
    }
  }
  for (let p = 0; p < 24; p++) {
    const sp = permFromIndex(p, 4);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      // middle slots are 8..11; sp[j] is the middle edge in slot 8+j.
      const np = new Array(4);
      for (let j = 0; j < 4; j++) np[j] = sp[mv.ep[8 + j] - 8];
      spMove[p * 10 + k] = permIndex(np);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built once at startup by breadth-first search from the
// solved state. Each entry is the fewest moves that solve that coordinate.
// ---------------------------------------------------------------------------
/**
 * Breadth-first search over a coordinate space, from the solved state's
 * index `start` (0 for twist/flip and the permutations; the solved slice
 * sits at index 494, so the slice tables start there, not at 0).
 * Every move is expanded from every state: tracking only one incoming face
 * per state would overestimate depths (a state reached by another face
 * admits successors this one forbids), and an overestimate here would prune
 * real solutions out of the search below, so no move is skipped.
 */
function bfsPrune(
  size: number,
  start: number,
  moveCount: number,
  step: (state: number, move: number) => number,
): Int8Array {
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  depth[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    for (let m = 0; m < moveCount; m++) {
      const ns = step(s, m);
      if (depth[ns] < 0) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return depth;
}

let tfPrun: Int8Array;
let stPrun: Int8Array;
let sfPrun: Int8Array;
let cpPrun: Int8Array;
let epPrun: Int8Array;
let spPrun: Int8Array;

function buildPruneTables(): void {
  tfPrun = bfsPrune(
    TWIST_N * FLIP_N,
    0,
    18,
    (s, m) => twistMove[(s >> 11) * 18 + m] * 2048 + flipMove[(s & 2047) * 18 + m],
  );
  stPrun = bfsPrune(
    SLICE_N * TWIST_N,
    494 * TWIST_N,
    18,
    (s, m) => {
      const sl = (s / TWIST_N) | 0;
      const tw = s % TWIST_N;
      return sliceMove[sl * 18 + m] * TWIST_N + twistMove[tw * 18 + m];
    },
  );
  sfPrun = bfsPrune(
    SLICE_N * FLIP_N,
    494 * FLIP_N,
    18,
    (s, m) => sliceMove[(s >> 11) * 18 + m] * 2048 + flipMove[(s & 2047) * 18 + m],
  );
  cpPrun = bfsPrune(PERM_N, 0, 10, (s, k) => cpMove[s * 18 + P2_MOVES[k]]);
  epPrun = bfsPrune(PERM_N, 0, 10, (s, k) => epMove[s * 10 + k]);
  spPrun = bfsPrune(24, 0, 10, (s, k) => spMove[s * 10 + k]);
}

// ---------------------------------------------------------------------------
// Search. Node budgets are fixed counts, so the result never depends on
// the clock.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = 0;

// Node budgets for one cube. Phase-1 enumeration is cheap; phase 2 is
// where the work goes, so it gets the lion's share, split across the most
// promising states first. The fallback budget is large on purpose: it only
// runs when nothing else produced a solution, and a long solution still
// beats an unsolved cube.
const P1_ENUM_PER_DEPTH_BUDGET = 3_000_000;
const P1_ENUM_PER_DEPTH_SOLUTIONS = 300;
const P1_MAX_STATES = 250;
const P2_MAX_CANDIDATES = 20;
const P2_GLOBAL_BUDGET = 35_000_000;
const P2_PER_DEPTH_BUDGET = 2_500_000;
const P2_FALLBACK_BUDGET = 100_000_000;

function phase1Heuristic(tw: number, fl: number, sl: number): number {
  const a = tfPrun[tw * 2048 + fl];
  const b = stPrun[sl * TWIST_N + tw];
  const c = sfPrun[sl * 2048 + fl];
  return a > b ? (a > c ? a : c) : b > c ? b : c;
}

/** Depth-first phase-1 search, collecting up to `want` solutions of exactly `depth` moves. */
function dfsPhase1(
  tw: number,
  fl: number,
  sl: number,
  depth: number,
  lastFace: number,
  path: number[],
  out: number[][],
  want: number,
): void {
  if (nodes >= nodeLimit || out.length >= want) return;
  nodes++;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 494) out.push(path.slice());
    return;
  }
  if (phase1Heuristic(tw, fl, sl) > depth) return;
  for (let m = 0; m < 18; m++) {
    const f = moveFace(m);
    if (f === lastFace) continue;
    path.push(m);
    dfsPhase1(
      twistMove[tw * 18 + m],
      flipMove[fl * 18 + m],
      sliceMove[sl * 18 + m],
      depth - 1,
      f,
      path,
      out,
      want,
    );
    path.pop();
    if (nodes >= nodeLimit || out.length >= want) return;
  }
}

function phase2Heuristic(cp: number, ep: number, sp: number): number {
  const a = cpPrun[cp];
  const b = epPrun[ep];
  const c = spPrun[sp];
  return a > b ? (a > c ? a : c) : b > c ? b : c;
}

/** Depth-first phase-2 search; true when a solution of exactly `depth` moves was found. */
function dfsPhase2(
  cp: number,
  ep: number,
  sp: number,
  depth: number,
  lastFace: number,
  path: number[],
): boolean {
  if (nodes >= nodeLimit) return false;
  nodes++;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  if (phase2Heuristic(cp, ep, sp) > depth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const f = moveFace(m);
    if (f === lastFace) continue;
    path.push(m);
    if (
      dfsPhase2(cpMove[cp * 18 + m], epMove[ep * 10 + k], spMove[sp * 10 + k], depth - 1, f, path)
    ) {
      return true;
    }
    path.pop();
    if (nodes >= nodeLimit) return false;
  }
  return false;
}

/**
 * Shortest phase-2 solution up to `maxDepth`. Each depth gets at most
 * `perDepth` nodes: a candidate whose proving tree is bigger than that is
 * abandoned, so the budget reaches more candidates instead of sinking into
 * one expensive state. `budget` is the shared pool across candidates and is
 * mutated (remaining nodes). Returns the moves, or null when a budget runs out.
 */
function solvePhase2Budgeted(
  cp: number,
  ep: number,
  sp: number,
  maxDepth: number,
  budget: { remaining: number },
  perDepth: number,
): number[] | null {
  const h = phase2Heuristic(cp, ep, sp);
  for (let d = h; d <= maxDepth; d++) {
    const path: number[] = [];
    nodes = 0;
    nodeLimit = Math.min(perDepth, budget.remaining);
    const found = dfsPhase2(cp, ep, sp, d, -1, path);
    budget.remaining -= nodes;
    if (found) return path;
    if (nodes >= nodeLimit || budget.remaining <= 0) return null;
  }
  return null;
}

/** Solve one cube; returns the move numbers, shortest found within budget. */
function solveCube(cube: Cubie): number[] {
  const tw = twistFromCo(cube.co);
  const fl = flipFromEo(cube.eo);
  const sl = sliceFromEp(cube.ep);
  const h1 = phase1Heuristic(tw, fl, sl);

  // Phase 1: gather distinct G1 states, cheapest depths first, across every
  // depth up to 12. States are deduped by their G1 coordinates: several
  // phase-1 paths can land on the same state, and re-solving it is waste.
  const seen = new Set<number>();
  const cands: { p1: number[]; cp: number; ep: number; sp: number; h2: number }[] = [];
  for (let d = h1; d <= 12 && cands.length < P1_MAX_STATES; d++) {
    const sols: number[][] = [];
    nodes = 0;
    nodeLimit = P1_ENUM_PER_DEPTH_BUDGET;
    dfsPhase1(tw, fl, sl, d, -1, [], sols, P1_ENUM_PER_DEPTH_SOLUTIONS);
    for (const p1 of sols) {
      const g1: Cubie = {
        cp: cube.cp.slice(),
        co: cube.co.slice(),
        ep: cube.ep.slice(),
        eo: cube.eo.slice(),
      };
      applyMoves(g1, p1);
      const cpI = permIndex(g1.cp);
      const epI = permIndex(g1.ep.slice(0, 8));
      const spI = permIndex(g1.ep.slice(8, 12).map((e) => e - 8));
      const key = cpI * 967680 + epI * 24 + spI;
      if (seen.has(key)) continue;
      seen.add(key);
      cands.push({ p1, cp: cpI, ep: epI, sp: spI, h2: phase2Heuristic(cpI, epI, spI) });
      if (cands.length >= P1_MAX_STATES) break;
    }
  }

  // Most promising first: shortest phase 1 plus the phase-2 lower bound.
  // The tie-breaks only pin the order down, so the run is deterministic.
  cands.sort((a, b) => {
    const sa = a.p1.length + a.h2;
    const sb = b.p1.length + b.h2;
    if (sa !== sb) return sa - sb;
    if (a.p1.length !== b.p1.length) return a.p1.length - b.p1.length;
    if (a.cp !== b.cp) return a.cp - b.cp;
    if (a.ep !== b.ep) return a.ep - b.ep;
    return a.sp - b.sp;
  });

  // Phase 2: shortest phase-2 for the most promising states first.
  let best: number[] | null = null;
  let bestLen = 99;
  const globalBudget = { remaining: P2_GLOBAL_BUDGET };
  for (const cand of cands.slice(0, P2_MAX_CANDIDATES)) {
    if (globalBudget.remaining <= 0) break;
    if (cand.p1.length + cand.h2 >= bestLen) continue;
    const p2 = solvePhase2Budgeted(cand.cp, cand.ep, cand.sp, 18, globalBudget, P2_PER_DEPTH_BUDGET);
    if (p2 !== null) {
      const total = cand.p1.length + p2.length;
      if (total < bestLen) {
        bestLen = total;
        best = cand.p1.concat(p2);
        if (bestLen <= 19) break;
      }
    }
  }

  // Fallback: nothing produced a solution yet. Spend a large budget on the
  // single most promising state; a long solution still beats an unsolved cube.
  if (best === null && cands.length > 0) {
    const cand = cands[0];
    const budget = { remaining: P2_FALLBACK_BUDGET };
    const p2 = solvePhase2Budgeted(cand.cp, cand.ep, cand.sp, 18, budget, P2_FALLBACK_BUDGET);
    if (p2 !== null) best = cand.p1.concat(p2);
  }
  return best ?? [];
}

/**
 * Merge consecutive turns of the same face. Quarter-turn amounts add mod 4:
 * power 0 = 1 quarter, 1 = 2 quarters, 2 = 3 quarters. A sum of 0 cancels.
 * Phase 1 and phase 2 are searched independently, so the join of the two
 * halves can hold same-face neighbours (e.g. "B' B2"); this pass folds
 * them into one turn. A stack handles chains in a single left-to-right pass.
 */
function mergeSameFace(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const f = moveFace(m);
    const q = (m % 3) + 1;
    const top = out.length > 0 ? out[out.length - 1] : -1;
    if (top >= 0 && moveFace(top) === f) {
      const sum = (((top % 3) + 1 + q) % 4);
      out.pop();
      if (sum !== 0) out.push(f * 3 + (sum - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry point: read every cube under the input dir, solve, write solutions.
// ---------------------------------------------------------------------------
function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruneTables();
  for (const id of readdirSync(inputDir).sort()) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(text);
    const moves = cube === null ? [] : mergeSameFace(solveCube(cube));
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
