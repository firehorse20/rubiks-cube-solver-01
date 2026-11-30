// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from
// scratch in this file. One program answers 10 cube instances in a single run.
// Deterministic: the search is budgeted by node count, never by the clock, and
// it reads no clock, no environment value and no file outside /bot, /input,
// /output and /tmp as a source of variation. No dependencies, Node 22 only.
//
// Cube model: cubie form (cp, co, ep, eo). Moves are numbered face*3+power
// (faces U R F D L B, power 0 quarter, 1 half, 2 counter-quarter).
//
// The six quarter turns are derived from 3D geometry: each facelet has a
// position and an outward normal in cube coordinates (x right, y up, z front),
// and a turn is a 90-degree rotation about its face axis. The cubie move
// tables are then computed by applying those facelet permutations to a
// solved cube and reading the cubie coordinates back.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_BASE = [0, 9, 18, 27, 36, 45];

// ---- facelet geometry ----------------------------------------------------
// position of facelet (face 0..5, row 0..2, col 0..2), seen from outside the
// face, U up for the side faces, F at the bottom of U's picture, F at the
// top of D's picture.
function faceletPos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1];      // U
    case 1: return [1, 1 - row, 1 - col];      // R
    case 2: return [col - 1, 1 - row, 1];      // F
    case 3: return [col - 1, -1, 1 - row];     // D
    case 4: return [-1, 1 - row, col - 1];     // L
    case 5: return [1 - col, 1 - row, -1];     // B
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

// Quarter turn of a face, clockwise seen from outside it, as a rotation of
// (x, y, z). U: front -> left; D: front -> right; R: up -> back;
// L: up -> front; F: up -> right; B: up -> left.
function rot(face, p) {
  const [x, y, z] = p;
  switch (face) {
    case 0: return [-z, y, x];
    case 1: return [x, z, -y];
    case 2: return [y, -x, z];
    case 3: return [z, y, -x];
    case 4: return [x, -z, y];
    case 5: return [-y, x, z];
  }
}

const FACELET_POS = new Array(54);
const FACELET_KEY = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const i = 9 * f + 3 * r + c;
      const p = faceletPos(f, r, c);
      FACELET_POS[i] = p;
      FACELET_KEY.set(p.join(',') + '|' + FACE_NORMAL[f].join(','), i);
    }
  }
}

// FACE_PERM[f][i] = where the sticker at facelet i goes under a quarter
// turn of face f. Only the facelets on that face's layer move.
const LAYER_TEST = [
  (p) => p[1] === 1, (p) => p[0] === 1, (p) => p[2] === 1,
  (p) => p[1] === -1, (p) => p[0] === -1, (p) => p[2] === -1,
];
const FACE_PERM = [];
for (let f = 0; f < 6; f++) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    if (!LAYER_TEST[f](FACELET_POS[i])) { perm[i] = i; continue; }
    const p2 = rot(f, FACELET_POS[i]);
    const n2 = rot(f, FACE_NORMAL[(i / 9) | 0]);
    perm[i] = FACELET_KEY.get(p2.join(',') + '|' + n2.join(','));
  }
  FACE_PERM.push(perm);
}

// ---- cubie coordinates ---------------------------------------------------
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB; edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR. Each entry lists the facelet indices
// of that position, in the order of the cubie's colours.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// A facelet string as cubie coordinates, or null when it names no cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Cubie multiplication: this * m (m a move table). New corner at position
// `to` is the old corner from m.cp[to], twisted by m.co[to]; same for edges.
function cubieMultiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = a.eo[b.ep[i]] ^ b.eo[i]; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// The 18 move tables, derived from the facelet permutations.
const MOVE = [];
for (let f = 0; f < 6; f++) {
  const perm = FACE_PERM[f];
  const facelets = new Array(54);
  for (let i = 0; i < 54; i++) facelets[perm[i]] = SOLVED_FACELETS[i];
  const q = fromFacelets(facelets.join(''));
  MOVE.push(q);
  MOVE.push(cubieMultiply(q, q));
  MOVE.push(cubieMultiply(MOVE[MOVE.length - 1], q));
}
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACES[f] + ['', '2', "'"][p]);

// Apply a list of move numbers to a cubie state.
function applyMoves(cube, moves) {
  let c = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of moves) c = cubieMultiply(c, MOVE[m]);
  return c;
}

// ---- Kociemba coordinates ------------------------------------------------
// twist: corner orientations as a base-3 number over the first 7 corners.
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCo(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
// flip: edge orientations as a base-2 number over the first 11 edges.
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
// Binomial coefficients C(n, k), n <= 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) CNK[n][k] = 1;
    else if (n < k) CNK[n][k] = 0;
    else if (n === k) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}
// slice: combination index of the 4 middle-slice edges (FR FL BL BR, edges
// 8..11) among the 12 edge slots. Solved = 494.
function sliceOf(ep) {
  let idx = 0, k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { idx += CNK[i][k + 1]; k++; }
  }
  return idx;
}
function sliceToEp(s) {
  // Unrank: positions of the 4 middle edges, then fill the rest in order.
  const pos = [];
  let rem = s, k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) {
    if (rem >= CNK[i][k]) { pos.push(i); rem -= CNK[i][k]; k--; }
  }
  pos.reverse();
  const ep = new Array(12);
  let mid = 8, other = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) { ep[i] = mid++; }
    else { while (other >= 8) other++; ep[i] = other++; }
  }
  return ep;
}
// Factorial number system for permutations.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permToIndex(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}
function cornPermOf(cp) { return permToIndex(cp); }
function edgePermOf(ep) { return permToIndex(ep.slice(0, 8)); } // U/D edges 0..7
function slicePermOf(ep) { return permToIndex(ep.slice(8, 12).map((v) => v - 8)); }

// ---- coordinate move tables ----------------------------------------------
function buildMoveTables() {
  const twistMove = new Int16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  const flipMove = new Int16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = eo[mv.ep[i]] ^ mv.eo[i];
      flipMove[f * 18 + m] = flipOf(ne);
    }
  }
  const sliceMove = new Int16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = ep[mv.ep[i]];
      sliceMove[s * 18 + m] = sliceOf(ne);
    }
  }
  const cornMove = new Int32Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cp = indexToPerm(c, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cp[mv.cp[i]];
      cornMove[c * 18 + m] = permToIndex(nc);
    }
  }
  const edgeMove = new Int32Array(40320 * 18);
  for (let e = 0; e < 40320; e++) {
    const ep = indexToPerm(e, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = ep[mv.ep[i]];
      edgeMove[e * 18 + m] = permToIndex(ne);
    }
  }
  const slicePermMove = new Uint8Array(24 * 18);
  for (let p = 0; p < 24; p++) {
    const sp = indexToPerm(p, 4);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ns = new Array(4);
      for (let i = 0; i < 4; i++) ns[i] = sp[mv.ep[i + 8] - 8];
      slicePermMove[p * 18 + m] = permToIndex(ns);
    }
  }
  return { twistMove, flipMove, sliceMove, cornMove, edgeMove, slicePermMove };
}

// ---- pruning tables (breadth-first, deterministic) -----------------------
// Phase 1: (flip, slice) and (twist, slice). Phase 2: (corner perm, slice
// perm) and (UD edge perm, slice perm), over the ten phase-2 moves only.
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const OPP = [3, 4, 5, 0, 1, 2];

function buildPrun2(nA, nB, moveA, moveB, moves, startA, startB) {
  const size = nA * nB;
  const tab = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  const start = startA * nB + startB;
  tab[start] = 0;
  q[0] = start;
  let qh = 0, qt = 1;
  while (qh < qt) {
    const cur = q[qh++];
    const d = tab[cur];
    const a = (cur / nB) | 0, b = cur % nB;
    const ab = a * 18, bb = b * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const ni = moveA[ab + m] * nB + moveB[bb + m];
      if (tab[ni] === 255) { tab[ni] = d + 1; q[qt++] = ni; }
    }
  }
  return tab;
}

// ---- search ---------------------------------------------------------------
const BUDGET = Symbol('budget');
const COLLECTED = Symbol('collected');
const FOUND = Symbol('found');

let T; // move tables
let P; // pruning tables
let nodes = 0;
let nodeBudget = 0;

// Phase 1 depth-first search. Records first-entry G1 states (h == 0) up to
// `collectMax` solutions; in `deep` mode it keeps walking through G1 states
// and only records states reached at exactly `limit` depth.
let p1Sols = [];
let p1CollectMax = 0;
let p1Deep = false;
function dfs1(depth, limit, prevFace, tw, fl, sl, path) {
  if (++nodes > nodeBudget) throw BUDGET;
  const h = Math.max(P.flipSlice[fl * 495 + sl], P.twistSlice[tw * 495 + sl]);
  if (h === 0) {
    if (!p1Deep || depth === limit) {
      p1Sols.push(path.slice(0, depth));
      if (p1Sols.length >= p1CollectMax) throw COLLECTED;
    }
    if (!p1Deep) return;
  }
  if (depth + h > limit) return;
  if (depth >= limit) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path[depth] = m;
    dfs1(depth + 1, limit, f, T.twistMove[tw * 18 + m], T.flipMove[fl * 18 + m], T.sliceMove[sl * 18 + m], path);
  }
}

// Phase 2 depth-first search over the ten G1 moves. Throws FOUND with the
// solution in p2Sol.
let p2Sol = null;
function dfs2(depth, limit, prevFace, cp, ep, sp, path) {
  if (++nodes > nodeBudget) throw BUDGET;
  const h = Math.max(P.cornSlice[cp * 24 + sp], P.edgeSlice[ep * 24 + sp]);
  if (h === 0) { p2Sol = path.slice(0, depth); throw FOUND; }
  if (depth + h > limit) return;
  if (depth >= limit) return;
  for (let k = 0; k < 10; k++) {
    const m = G1_MOVES[k];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && OPP[f] === prevFace && f < prevFace) continue;
    path[depth] = m;
    dfs2(depth + 1, limit, f, T.cornMove[cp * 18 + m], T.edgeMove[ep * 18 + m], T.slicePermMove[sp * 18 + m], path);
  }
}

// Collect up to maxCollect phase-1 solutions at depth limit (iterative
// deepening happens in the caller). Returns the solutions found.
function collectPhase1(limit, maxCollect, tw, fl, sl, deep) {
  p1Sols = [];
  p1CollectMax = maxCollect;
  p1Deep = deep;
  try {
    dfs1(0, limit, -1, tw, fl, sl, new Array(13));
  } catch (e) {
    if (e !== COLLECTED && e !== BUDGET) throw e;
  }
  return p1Sols;
}

// Phase 2 on one phase-1 solution: iterative deepening from its heuristic
// up to maxD2. Returns the phase-2 moves, or null.
function solvePhase2(cube, s1, maxD2) {
  const c = applyMoves(cube, s1);
  const cp = cornPermOf(c.cp), ep = edgePermOf(c.ep), sp = slicePermOf(c.ep);
  const h2 = Math.max(P.cornSlice[cp * 24 + sp], P.edgeSlice[ep * 24 + sp]);
  for (let L2 = h2; L2 <= maxD2; L2++) {
    p2Sol = null;
    try {
      dfs2(0, L2, -1, cp, ep, sp, new Array(13));
    } catch (e) {
      if (e !== FOUND && e !== BUDGET) throw e;
    }
    if (p2Sol) return p2Sol;
    if (nodes > nodeBudget) return null;
  }
  return null;
}

// Tunables: per-cube node budget, phase-1 solutions per batch, target length.
const NODE_BUDGET = 20000000;
const K1 = 200;
const TARGET_LEN = 19;
const MAX_TOTAL = 22;

function solveCube(cube) {
  const tw = twistOf(cube.co), fl = flipOf(cube.eo), sl = sliceOf(cube.ep);
  nodes = 0;
  nodeBudget = NODE_BUDGET;
  let best = null, bestLen = MAX_TOTAL + 3; // first accept a total up to 24
  const h1 = Math.max(P.flipSlice[fl * 495 + sl], P.twistSlice[tw * 495 + sl]);
  // Minimal phase-1 depth.
  let d1min = -1;
  for (let L1 = h1; L1 <= 12; L1++) {
    const sols = collectPhase1(L1, K1, tw, fl, sl, false);
    if (sols.length > 0) { d1min = L1; break; }
    if (nodes > nodeBudget) break;
  }
  if (d1min < 0) return fallback(cube);
  // Sweep phase-1 depths from d1min upward, in batches, running phase 2 on
  // each fresh solution with a limit derived from the current best total.
  // tried[d1] counts the phase-1 solutions already put through phase 2 at
  // that depth, so a later pass never re-tries one: a state that failed at
  // a looser limit fails at a tighter one too. Deeper phase-1 depths are
  // essential: a minimal-depth phase-1 state can leave a long phase 2.
  const tried = {};
  for (let pass = 0; pass < 10 && nodes <= nodeBudget; pass++) {
    let anyFresh = false;
    for (let d1 = d1min; d1 <= 12 && nodes <= nodeBudget; d1++) {
      const already = tried[d1] || 0;
      const sols = collectPhase1(d1, already + K1, tw, fl, sl, d1 > d1min);
      const fresh = sols.slice(already);
      if (fresh.length === 0) continue;
      anyFresh = true;
      tried[d1] = already + fresh.length;
      for (const s1 of fresh) {
        if (nodes > nodeBudget || bestLen <= TARGET_LEN) break;
        const maxD2 = Math.min(12, bestLen - 1 - s1.length);
        if (maxD2 < 0) continue;
        const s2 = solvePhase2(cube, s1, maxD2);
        if (s2 && s1.length + s2.length < bestLen) {
          best = s1.concat(s2);
          bestLen = best.length;
        }
      }
      if (bestLen <= TARGET_LEN) break;
    }
    if (!anyFresh) break;
    if (best && bestLen <= TARGET_LEN) break;
  }
  if (best) return best;
  return fallback(cube);
}

// Last resort: first phase-1 solution, then first phase-2 solution, both
// with a fresh small budget. Almost always succeeds quickly.
function fallback(cube) {
  const tw = twistOf(cube.co), fl = flipOf(cube.eo), sl = sliceOf(cube.ep);
  nodes = 0;
  nodeBudget = 500000;
  for (let L1 = Math.max(P.flipSlice[fl * 495 + sl], P.twistSlice[tw * 495 + sl]); L1 <= 12; L1++) {
    const sols = collectPhase1(L1, 1, tw, fl, sl, false);
    if (sols.length === 0) continue;
    const s2 = solvePhase2(cube, sols[0], 12);
    if (s2) return sols[0].concat(s2);
  }
  return []; // valid format, solves nothing; only if everything else failed
}

function init() {
  T = buildMoveTables();
  P = {
    flipSlice: buildPrun2(2048, 495, T.flipMove, T.sliceMove, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], 0, 494),
    twistSlice: buildPrun2(2187, 495, T.twistMove, T.sliceMove, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], 0, 494),
    cornSlice: buildPrun2(40320, 24, T.cornMove, T.slicePermMove, G1_MOVES, 0, 0),
    edgeSlice: buildPrun2(40320, 24, T.edgeMove, T.slicePermMove, G1_MOVES, 0, 0),
  };
  // Sanity: every pruning table must be fully reachable.
  for (const [name, tab] of Object.entries(P)) {
    let missing = 0;
    for (let i = 0; i < tab.length; i++) if (tab[i] === 255) missing++;
    if (missing) throw new Error(`pruning table ${name} has ${missing} unreachable states`);
  }
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  init();
  const ids = readdirSync(I).sort();
  const lens = [];
  for (const id of ids) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
    lens.push(`${id}:${moves.length}`);
  }
  console.log(`solved ${ids.length} cubes, lengths ${lens.join(' ')}`);
}

main();
