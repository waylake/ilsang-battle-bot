// Original Season 3 (s3.0.1) Armor controller for battle.training.
// Strategy: two fast APCs split early flanks then rotate to the heavy centre,
// one MBT provides steady long-range overwatch, and one scout hunts drones /
// soft targets while spotting. All route planning uses precomputed fields.

const FP = 65536;
const FULL = 4096;
const TAU = Math.PI * 2;

let R, MAP, W, H, N, MY_SIDE, OP_SIDE;
let terrain, heights, passable, speedT;
let objs = [], objFields = [], homeField = null, centreIdx = -1;
let homeXY = [0, 0], enemyHomeXY = [0, 0];
let maxTicks = 4800;
let assignMap = new Map();
let prevAssign = new Map();
let navs = new Map();
let memory = new Map();
const LOS_SLOTS = 16384;
let losKeys = new Float64Array(LOS_SLOTS);
let losVals = new Uint8Array(LOS_SLOTS);
let lastRebalance = -999;
let lastSig = "";
let lastCleanup = 0;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const normAng = (a) => a & (FULL - 1);
const angDiff = (a, b) => {
  let d = (b - a) & (FULL - 1);
  if (d > FULL / 2) d -= FULL;
  return d;
};
const angleTo = (ax, ay, bx, by) => Math.round(Math.atan2(by - ay, bx - ax) / TAU * FULL) & (FULL - 1);
const tileOf = (v) => v >> 16;
const centreOf = (t) => (t << 16) + FP / 2;
const inMap = (tx, ty) => tx >= 0 && ty >= 0 && tx < W && ty < H;
const distFx = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);

function tilePass(tx, ty) {
  return inMap(tx, ty) && passable[ty * W + tx] === 1;
}
function pointPass(x, y) {
  return tilePass(tileOf(x), tileOf(y));
}

// --- hello-time navigation fields ------------------------------------------
function nearestOpenTile(cx, cy, maxR) {
  cx = clamp(Math.round(cx), 0, W - 1);
  cy = clamp(Math.round(cy), 0, H - 1);
  if (tilePass(cx, cy)) return cy * W + cx;
  for (let r = 1; r <= (maxR || 10); r++) {
    let best = -1, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx, y = cy + dy;
        if (!tilePass(x, y)) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = y * W + x; }
      }
    }
    if (best >= 0) return best;
  }
  for (let i = 0; i < N; i++) if (passable[i]) return i;
  return cy * W + cx;
}

function buildField(root) {
  const dist = new Float64Array(N);
  dist.fill(1e9);
  const nxt = new Int32Array(N);
  nxt.fill(-1);
  const cap = 5 * N + 64;
  const hD = new Float64Array(cap);
  const hI = new Int32Array(cap);
  let hn = 0;
  const push = (d, i) => {
    let k = hn++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (hD[p] <= d) break;
      hD[k] = hD[p]; hI[k] = hI[p]; k = p;
    }
    hD[k] = d; hI[k] = i;
  };
  const pop = () => {
    const topD = hD[0], topI = hI[0];
    hn--;
    if (hn > 0) {
      const d = hD[hn], i = hI[hn];
      let k = 0;
      while (true) {
        let c = k * 2 + 1;
        if (c >= hn) break;
        if (c + 1 < hn && hD[c + 1] < hD[c]) c++;
        if (hD[c] >= d) break;
        hD[k] = hD[c]; hI[k] = hI[c]; k = c;
      }
      hD[k] = d; hI[k] = i;
    }
    return [topD, topI];
  };
  dist[root] = 0;
  push(0, root);
  while (hn > 0) {
    const [d, i] = pop();
    if (d > dist[i] + 1e-9) continue;
    const x = i % W, y = (i - x) / W;
    for (let dir = 0; dir < 4; dir++) {
      let nx = x, ny = y;
      if (dir === 0) nx++; else if (dir === 1) ny++; else if (dir === 2) nx--; else ny--;
      if (!inMap(nx, ny)) continue;
      const j = ny * W + nx;
      if (!passable[j]) continue;
      // Edge cost for actually driving j -> i (uses start tile speed and uphill factor).
      const dh = heights[i] - heights[j];
      const slope = dh > 0 ? Math.max(0.3, 1 - dh / 40) : 1;
      const step = 1 / Math.max(0.01, speedT[j] * slope);
      const nd = d + step;
      if (nd + 1e-9 < dist[j]) {
        dist[j] = nd;
        nxt[j] = i;
        push(nd, j);
      }
    }
  }
  return { dist, nxt, root };
}

// Line walkability with a small hull margin and corner-cut protection.
function lineWalkable(x0, y0, x1, y1, margin) {
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1) return true;
  const steps = Math.max(2, Math.ceil(len / (FP * 0.22)));
  const m = Math.round((margin || 0) * FP);
  let ptx = tileOf(x0), pty = tileOf(y0);
  for (let s = 1; s <= steps; s++) {
    const f = s / steps;
    const x = Math.round(x0 + dx * f), y = Math.round(y0 + dy * f);
    const tx = tileOf(x), ty = tileOf(y);
    if (!tilePass(tx, ty)) return false;
    if (m > 0) {
      if (!tilePass(tileOf(x + m), tileOf(y)) || !tilePass(tileOf(x - m), tileOf(y)) ||
          !tilePass(tileOf(x), tileOf(y + m)) || !tilePass(tileOf(x), tileOf(y - m))) return false;
    }
    if (tx !== ptx && ty !== pty) {
      if (!tilePass(tx, pty) && !tilePass(ptx, ty)) return false;
    }
    ptx = tx; pty = ty;
  }
  return true;
}

function fieldWaypoint(u, fld, look) {
  let cur = tileOf(u.y) * W + tileOf(u.x);
  if (cur < 0 || cur >= N || !passable[cur]) cur = nearestOpenTile(tileOf(u.x), tileOf(u.y), 3);
  const cells = [];
  let c = cur;
  for (let k = 0; k < (look || 6); k++) {
    const n = fld.nxt[c];
    if (n < 0) break;
    cells.push(n);
    c = n;
  }
  for (let k = cells.length - 1; k >= 0; k--) {
    const idx = cells[k];
    const wx = centreOf(idx % W), wy = centreOf((idx / W) | 0);
    if (lineWalkable(u.x, u.y, wx, wy, 0.22)) return [wx, wy];
  }
  if (cells.length) {
    const idx = cells[0];
    return [centreOf(idx % W), centreOf((idx / W) | 0)];
  }
  const rx = centreOf(fld.root % W), ry = centreOf((fld.root / W) | 0);
  return [rx, ry];
}

// --- targeting and gunnery --------------------------------------------------
function shotCacheKey(x0, y0, x1, y1, eye) {
  const bx0 = clamp(Math.floor(x0 / (FP / 2)), 0, W * 2 - 1);
  const by0 = clamp(Math.floor(y0 / (FP / 2)), 0, H * 2 - 1);
  const bx1 = clamp(Math.floor(x1 / (FP / 2)), 0, W * 2 - 1);
  const by1 = clamp(Math.floor(y1 / (FP / 2)), 0, H * 2 - 1);
  return (((bx0 * H * 2 + by0) * W * 2 + bx1) * H * 2 + by1) * 4 + (eye >= 6 ? 2 : eye >= 5 ? 1 : 0);
}

function shotClear(x0, y0, x1, y1, eye) {
  const key = shotCacheKey(x0, y0, x1, y1, eye);
  const h32 = Math.imul((key % 4294967296) >>> 0 ^ Math.floor(key / 4294967296), 2246822507) >>> 0;
  const slot = h32 & (LOS_SLOTS - 1);
  if (losKeys[slot] === key) return losVals[slot] === 1;
  // Representative points at the centres of half-tile bins.
  const rx0 = clamp(Math.floor(x0 / (FP / 2)) * (FP / 2) + FP / 4, FP / 4, W * FP - FP / 4);
  const ry0 = clamp(Math.floor(y0 / (FP / 2)) * (FP / 2) + FP / 4, FP / 4, H * FP - FP / 4);
  const rx1 = clamp(Math.floor(x1 / (FP / 2)) * (FP / 2) + FP / 4, FP / 4, W * FP - FP / 4);
  const ry1 = clamp(Math.floor(y1 / (FP / 2)) * (FP / 2) + FP / 4, FP / 4, H * FP - FP / 4);
  const st = tileOf(ry0) * W + tileOf(rx0);
  const at = tileOf(ry1) * W + tileOf(rx1);
  const z0 = heights[st] + eye;
  const z1 = heights[at] + 3;
  const dx = rx1 - rx0, dy = ry1 - ry0;
  const len = Math.hypot(dx, dy);
  const steps = Math.max(2, Math.ceil(len / (FP * 0.18)));
  let ok = true;
  let ptx = tileOf(rx0), pty = tileOf(ry0);
  for (let s = 1; s <= steps; s++) {
    const f = s / steps;
    const x = rx0 + dx * f, y = ry0 + dy * f;
    const tx = clamp(tileOf(x), 0, W - 1), ty = clamp(tileOf(y), 0, H - 1);
    const ti = ty * W + tx;
    const z = z0 + (z1 - z0) * f;
    if (terrain[ti] === 6 || heights[ti] > z + 0.35) { ok = false; break; }
    if (tx !== ptx && ty !== pty) {
      const sideA = pty * W + tx, sideB = ty * W + ptx;
      const bA = terrain[sideA] === 6 || heights[sideA] > z + 0.35;
      const bB = terrain[sideB] === 6 || heights[sideB] > z + 0.35;
      if (bA && bB) { ok = false; break; }
    }
    ptx = tx; pty = ty;
  }
  losKeys[slot] = key;
  losVals[slot] = ok ? 1 : 0;
  return ok;
}

function friendlyBlocks(u, ax, ay, antiAir, units) {
  const dx = ax - u.x, dy = ay - u.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return false;
  const len = Math.sqrt(l2);
  const ux = dx / len, uy = dy / len;
  for (const f of units) {
    if (!f.alive || f.id === u.id) continue;
    const fs = R.units[f.kind];
    if (fs.air && !antiAir) continue;
    const fx = f.x - u.x, fy = f.y - u.y;
    const along = fx * ux + fy * uy;
    if (along < 0.25 * FP || along > len - 0.35 * FP) continue;
    const perp = Math.abs(fx * uy - fy * ux);
    if (perp < (fs.radius + 0.38 * FP)) return true;
  }
  return false;
}

function aimPointFor(u, s, c, lead) {
  let ax = c.x, ay = c.y;
  if (lead && c.speed && c.speed !== 0) {
    const dx = c.x - u.x, dy = c.y - u.y;
    const d = Math.hypot(dx, dy);
    const flight = d / Math.max(1, s.gun.shellSpeed);
    const ha = c.heading / FULL * TAU;
    ax += Math.round(c.speed * flight * Math.cos(ha));
    ay += Math.round(c.speed * flight * Math.sin(ha));
  }
  ax = clamp(Math.round(ax), FP, W * FP - FP);
  ay = clamp(Math.round(ay), FP, H * FP - FP);
  return [ax, ay];
}

function chooseTarget(u, s, o) {
  const eye = s.eyeHeight;
  const antiAir = s.gun.antiAir !== false;
  const maxR = s.gun.maxRange;
  const cs = o.contacts;
  if (!cs || !cs.length) return null;
  let best = null, bestScore = -Infinity;
  for (let ci = 0; ci < cs.length; ci++) {
    const c = cs[ci];
    const ts = R.units[c.kind];
    if (!ts) continue;
    if (ts.air && !antiAir) continue;
    const d = Math.hypot(c.x - u.x, c.y - u.y);
    if (d > maxR + 0.1 * FP) continue;
    if (s.gun.minRange && d < s.gun.minRange) continue;
    // Predict and verify the shot lands past terrain and past friendly hulls.
    let aim = aimPointFor(u, s, c, true);
    if (!pointPass(aim[0], aim[1]) || !shotClear(u.x, u.y, aim[0], aim[1], eye)) {
      aim = [c.x, c.y];
      if (!shotClear(u.x, u.y, aim[0], aim[1], eye)) continue;
    }
    if (friendlyBlocks(u, aim[0], aim[1], antiAir, o.units)) {
      if (aim[0] !== c.x || aim[1] !== c.y) {
        aim = [c.x, c.y];
        if (!shotClear(u.x, u.y, aim[0], aim[1], eye) || friendlyBlocks(u, aim[0], aim[1], antiAir, o.units)) continue;
      } else continue;
    }
    const toSh = angleTo(c.x, c.y, u.x, u.y);
    const rel = Math.abs(angDiff(c.heading, toSh));
    const face = rel <= FULL / 6 ? 0 : rel >= FULL / 3 ? 2 : 1;
    let raw = s.gun.damage;
    if (ts.damageTaken !== undefined) raw = Math.round(raw * ts.damageTaken / FP);
    const armor = ts.armor ? ts.armor[face] : 0;
    const dmg = Math.max(1, raw - armor);
    const fullHp = ts.hp;
    const hpEst = Math.max(1, c.hpFrac * fullHp / FP);
    const kill = dmg >= hpEst - 0.25;
    const dTiles = d / FP;
    let prio;
    if (u.kind === 'mbt') {
      prio = c.kind === 'missile' ? 115 : c.kind === 'artillery' ? 100 :
        c.kind === 'mbt' ? 88 : c.kind === 'apc' ? 78 :
        c.kind === 'engineer' ? 74 : c.kind === 'scout' ? 60 : 0;
    } else if (u.kind === 'apc') {
      prio = c.kind === 'drone' ? 145 : c.kind === 'artillery' ? 94 :
        c.kind === 'missile' ? 72 : c.kind === 'scout' ? 80 :
        c.kind === 'engineer' ? 78 : c.kind === 'apc' ? 64 : 34;
    } else if (u.kind === 'scout') {
      prio = c.kind === 'drone' ? 155 : c.kind === 'artillery' ? 100 :
        c.kind === 'missile' ? 96 : c.kind === 'engineer' ? 90 :
        c.kind === 'scout' ? 82 : c.kind === 'apc' ? 56 : 22;
    } else {
      prio = 60;
    }
    let score = prio + Math.min(dmg, hpEst) * 1.5 + (kill ? 50 + hpEst * 0.22 : 0) +
      (1 - Math.min(1, hpEst / fullHp)) * 26 - dTiles * 0.7;
    // Front armour makes some targets unattractive to light guns unless nearly dead.
    if ((u.kind === 'apc' || u.kind === 'scout') && face === 0 && (c.kind === 'mbt' || c.kind === 'apc') && !kill) score -= 22;
    if (score > bestScore) {
      bestScore = score;
      best = { c, ts, aim, dist: d, face, dmg, hpEst, kill };
    }
  }
  return best;
}

function simTurretAfter(u, s, aim) {
  const desired = angleTo(u.x, u.y, aim[0], aim[1]);
  const d = angDiff(u.turret, desired);
  return normAng(u.turret + clamp(d, -s.turretRate, s.turretRate));
}
function simHeadingAfter(u, s, steer) {
  return normAng(u.heading + Math.floor((steer / FP) * s.turnRate));
}

// --- objective allocation ---------------------------------------------------
function isInsideObj(u, ob, marginTiles) {
  const r = ob.radius - (marginTiles || 0) * FP;
  return Math.hypot(u.x - ob.x, u.y - ob.y) <= Math.max(0.5 * FP, r);
}
function isCentreLocked(ob, tick) {
  const opens = R.objectives && R.objectives.centreOpensAt;
  return centreIdx >= 0 && ob === objs[centreIdx] && opens !== undefined && tick < opens;
}

function rebalance(o, unitsAlive, positions) {
  const tick = o.tick;
  const U = unitsAlive.length;
  if (!U || !objs.length) return;
  const nO = objs.length;
  const opens = R.objectives && R.objectives.centreOpensAt;

  const eta = [];
  const capMult = [];
  const allowed = [];
  for (let i = 0; i < U; i++) {
    const u = unitsAlive[i], s = R.units[u.kind];
    eta.push([]); allowed.push([]);
    capMult.push(Math.max(1, s.captureWeight || 1));
    const tx = tileOf(u.x), ty = tileOf(u.y);
    const ti = ty * W + tx;
    for (let j = 0; j < nO; j++) {
      const ob = objs[j];
      let e;
      if (isInsideObj(u, ob, 0.25)) e = 0;
      else {
        const dd = objFields[j].dist[ti];
        e = dd >= 1e8 ? 1e8 : Math.min(5000, Math.ceil(dd * FP / Math.max(1, s.maxSpeed)));
      }
      eta[i].push(e);
      let ok = true;
      if (isCentreLocked(ob, tick)) {
        if (isInsideObj(u, ob, 0.2)) ok = tick >= opens - 140;
        else ok = e < 1e8 && tick + e >= opens - 40;
      }
      allowed[i].push(ok);
    }
  }

  // Intelligence on enemy presence around each objective.
  const enemyNear = new Array(nO).fill(0);
  const enemyIn = new Array(nO).fill(0);
  for (const c of o.contacts) {
    for (let j = 0; j < nO; j++) {
      const ob = objs[j];
      const dd = Math.hypot(c.x - ob.x, c.y - ob.y);
      if (dd <= ob.radius + 3.5 * FP) enemyNear[j]++;
      if (dd <= ob.radius + 0.2 * FP) enemyIn[j]++;
    }
  }
  const remainingAt = (start) => Math.max(0, maxTicks - Math.max(start, tick));
  const stayBonus = new Array(nO).fill(0);
  for (let j = 0; j < nO; j++) stayBonus[j] = 0.011 * (maxTicks - tick) * objs[j].weight * 2;

  const cur = new Array(U).fill(0);
  let bestScore = -Infinity;
  let bestArr = null;
  const evalLeaf = () => {
    let util = 0;
    for (let j = 0; j < nO; j++) {
      let count = 0, bestEta = Infinity, mult = 1, support = false, anyInside = false;
      for (let i = 0; i < U; i++) {
        if (cur[i] !== j) continue;
        count++;
        const u = unitsAlive[i], ob = objs[j];
        let e = eta[i][j];
        if (isInsideObj(u, ob, 0.25)) { e = 0; anyInside = true; }
        if (e < bestEta) bestEta = e;
        if (capMult[i] > mult) mult = capMult[i];
        if (u.kind === 'mbt' || u.kind === 'engineer' || u.kind === 'artillery' || u.kind === 'missile') support = true;
      }
      if (!count || bestEta >= 1e8) continue;
      const ob = objs[j];
      let start = tick + bestEta;
      if (ob === objs[centreIdx] && opens !== undefined) start = Math.max(start, opens);
      const rem = remainingAt(start);
      if (rem <= 0) continue;
      const vpt = ob.weight * mult;
      let rel = 1;
      if (ob.owner === OP_SIDE) rel *= 1.55;
      else if (ob.state === 'contested') rel *= 1.25;
      else if (ob.owner !== MY_SIDE) rel *= 0.97;
      if (enemyIn[j] > 0) rel *= support ? 0.88 : count >= 2 ? 0.82 : 0.6;
      let uj = vpt * rem * rel;
      if (count >= 2) {
        if (support && (enemyNear[j] > 0 || ob.owner === OP_SIDE || ob.state === 'contested')) uj += vpt * rem * 0.16;
        uj += vpt * rem * 0.035 * (count - 1);
      }
      util += uj;
    }
    // Hysteresis: avoid pointless reassignment near ties.
    for (let i = 0; i < U; i++) {
      const old = prevAssign.get(unitsAlive[i].id);
      if (old === cur[i] && old >= 0) util += stayBonus[cur[i]];
    }
    if (util > bestScore) { bestScore = util; bestArr = cur.slice(); }
  };
  const rec = (i) => {
    if (i === U) { evalLeaf(); return; }
    for (let j = 0; j < nO; j++) {
      if (!allowed[i][j]) continue;
      cur[i] = j;
      rec(i + 1);
    }
  };
  rec(0);

  assignMap.clear();
  prevAssign.clear();
  const used = bestArr || [];
  for (let i = 0; i < U; i++) {
    const j = used[i] !== undefined ? used[i] : 0;
    assignMap.set(unitsAlive[i].id, j);
    prevAssign.set(unitsAlive[i].id, j);
  }
  lastRebalance = tick;
}

// --- movement helpers -------------------------------------------------------
function obstacleAwayPoint(u, fromX, fromY, distTiles) {
  let away = angleTo(fromX, fromY, u.x, u.y);
  if (Math.hypot(u.x - fromX, u.y - fromY) < 8) away = (u.heading + FULL / 2) & (FULL - 1);
  const offs = [0, 300, -300, 600, -600, 900, -900, 1250, -1250, 1600, -1600, 2048];
  const len = (distTiles || 5) * FP;
  for (const off of offs) {
    const a = (away + off) & (FULL - 1);
    const rad = a / FULL * TAU;
    const tx = clamp(Math.round(u.x + Math.cos(rad) * len), FP, W * FP - FP);
    const ty = clamp(Math.round(u.y + Math.sin(rad) * len), FP, H * FP - FP);
    if (lineWalkable(u.x, u.y, tx, ty, 0.2)) return [tx, ty];
  }
  return null;
}

function driveDirect(u, s, tx, ty, slowFactor) {
  const want = angleTo(u.x, u.y, tx, ty);
  const d = angDiff(u.heading, want);
  const ad = Math.abs(d);
  const steer = clamp(Math.round(d * FP / Math.max(1, s.turnRate)), -FP, FP);
  let throttle = ad > 720 ? 0 : ad > 360 ? Math.round(FP * 0.35) : FP;
  if (slowFactor !== undefined) throttle = Math.round(throttle * slowFactor);
  return { steer, throttle };
}

function driveApproach(u, s, tx, ty) {
  const base = angleTo(u.x, u.y, tx, ty);
  const offs = [0, 300, -300, 600, -600, 900, -900, 1250, -1250];
  let chosen = base;
  for (const off of offs) {
    const a = (base + off) & (FULL - 1);
    const rad = a / FULL * TAU;
    const px = clamp(Math.round(u.x + Math.cos(rad) * 3.0 * FP), FP, W * FP - FP);
    const py = clamp(Math.round(u.y + Math.sin(rad) * 3.0 * FP), FP, H * FP - FP);
    if (lineWalkable(u.x, u.y, px, py, 0.2)) { chosen = a; break; }
  }
  const want = chosen;
  const d = angDiff(u.heading, want);
  const ad = Math.abs(d);
  const steer = clamp(Math.round(d * FP / Math.max(1, s.turnRate)), -FP, FP);
  let throttle = ad > 720 ? 0 : ad > 360 ? Math.round(FP * 0.35) : FP;
  return { steer, throttle };
}

function pickBackSteer(u, tick) {
  const sgn = ((u.id + (tick >> 4)) & 1) ? 1 : -1;
  const freeAt = (ang, len) => {
    const rad = ang / FULL * TAU;
    const x = clamp(Math.round(u.x + Math.cos(rad) * len * FP), FP, W * FP - FP);
    const y = clamp(Math.round(u.y + Math.sin(rad) * len * FP), FP, H * FP - FP);
    return lineWalkable(u.x, u.y, x, y, 0.18);
  };
  const backOK = freeAt((u.heading + FULL / 2) & (FULL - 1), 1.4);
  if (!backOK) {
    const leftOK = freeAt((u.heading - FULL / 4) & (FULL - 1), 1.5);
    const rightOK = freeAt((u.heading + FULL / 4) & (FULL - 1), 1.5);
    if (leftOK && !rightOK) return -FP;
    if (rightOK && !leftOK) return FP;
    return sgn * FP;
  }
  return sgn * FP;
}

function startBackoff(st, u, tick) {
  st.backUntil = tick + 12;
  st.backSteer = pickBackSteer(u, tick);
  st.still = 0;
}

function scoutCombatMove(u, s, tgt, assignedObj, o, st) {
  // Fixed-gun scout: aim with the hull, hold still for accurate shots, and
  // back away while keeping the gun on target if something gets too close.
  const c = tgt.c;
  const d = tgt.dist / FP;
  const aimAngle = angleTo(u.x, u.y, tgt.aim[0], tgt.aim[1]);
  const wantSteer = clamp(Math.round(angDiff(u.heading, aimAngle) * FP / Math.max(1, s.turnRate)), -FP, FP);
  const diff = Math.abs(angDiff(u.heading, aimAngle));
  let throttle = 0;
  let steer = wantSteer;
  let allowDirect = true;

  // If tasked with an objective, do not chase far outside its circle.
  const ob = assignedObj;
  let outOfObj = false;
  if (ob && !isInsideObj(u, ob, 0.6)) outOfObj = true;

  if (c.kind === 'mbt' || (c.kind === 'apc' && tgt.hpEst > 45 && !tgt.kill)) {
    // Don't duel heavy armour: keep moving toward the objective (or away if close).
    allowDirect = false;
  }

  if (allowDirect) {
    if (d > 10.5) {
      throttle = outOfObj ? FP : Math.round(FP * 0.85);
    } else if (d > 5.2) {
      throttle = 0; // stationary gives zero move dispersion
    } else {
      // Too close: back out, but only if the ground behind is clear.
      const backAng = (u.heading + FULL / 2) & (FULL - 1);
      const rad = backAng / FULL * TAU;
      const bx = clamp(Math.round(u.x + Math.cos(rad) * 1.8 * FP), FP, W * FP - FP);
      const by = clamp(Math.round(u.y + Math.sin(rad) * 1.8 * FP), FP, H * FP - FP);
      throttle = lineWalkable(u.x, u.y, bx, by, 0.18) ? -Math.round(FP * 0.8) : 0;
    }
    if (diff > 650) throttle = Math.min(throttle, 0);
    if (ob && isInsideObj(u, ob, 0.5) && d <= 10.5) {
      // Keep the hull within the point: advance only while roughly facing inward.
      const inward = angleTo(u.x, u.y, ob.x, ob.y);
      const outDir = Math.abs(angDiff(aimAngle, inward));
      if (outOfObj && d > 9) throttle = FP;
      // If facing inward we can advance, if facing outward don't walk out of the circle.
      if (throttle > 0 && isInsideObj(u, ob, 2.4)) throttle = 0;
    }
    return { steer, throttle };
  }
  return null;
}

// --- main controller --------------------------------------------------------
globalThis.controller = {
  draft(h) {
    const d = h.draft;
    const pick = ['mbt', 'mbt', 'apc'];
    if (!d) return undefined;
    const ok = pick.length >= d.min && pick.length <= d.max &&
      pick.every(k => d.roster.includes(k)) &&
      pick.reduce((sum, k) => sum + (d.costs[k] ?? 999), 0) <= d.budget;
    return ok ? pick : undefined;
  },

  hello(h) {
    R = h.rules;
    MAP = h.map;
    W = MAP.width; H = MAP.height; N = W * H;
    MY_SIDE = h.side; OP_SIDE = 1 - h.side;
    terrain = Uint8Array.from(MAP.terrain);
    heights = Uint8Array.from(MAP.heights);
    passable = new Uint8Array(N);
    speedT = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const sp = (R.terrainSpeed[terrain[i]] ?? 0) / FP;
      speedT[i] = sp;
      passable[i] = sp > 0 ? 1 : 0;
    }
    maxTicks = R.maxTicks;

    objs = (h.objectives || []).map((ob) => {
      const cx = ob.x / FP, cy = ob.y / FP;
      const root = nearestOpenTile(Math.floor(cx), Math.floor(cy), 10);
      return { ...ob, radiusTiles: ob.radius / FP, root };
    });
    centreIdx = -1;
    const midX = (W << 16) >> 1, midY = (H << 16) >> 1;
    for (let j = 0; j < objs.length; j++) {
      if (Math.abs(objs[j].x - midX) < FP && Math.abs(objs[j].y - midY) < FP) { centreIdx = j; break; }
    }
    objFields = objs.map((ob) => buildField(ob.root));
    const sp = MAP.spawns[MY_SIDE], ep = MAP.spawns[OP_SIDE];
    const homeRoot = nearestOpenTile(sp[0], sp[1], 4);
    homeField = buildField(homeRoot);
    homeXY = [centreOf(sp[0]), centreOf(sp[1])];
    enemyHomeXY = [centreOf(ep[0]), centreOf(ep[1])];

    assignMap = new Map();
    prevAssign = new Map();
    navs = new Map();
    memory = new Map();
    losKeys.fill(-1);
    losVals.fill(0);
    lastRebalance = -999;
    lastSig = '';
    lastCleanup = 0;
    for (const u of h.units || []) {
      navs.set(u.id, {
        still: 0, backUntil: 0, backSteer: FP, resupply: false,
        lastObj: -1
      });
    }
  },

  tick(o) {
    const tick = o.tick;
    const units = o.units || [];
    const alive = units.filter(u => u.alive);

    // Update contact memory.
    for (const c of o.contacts) {
      memory.set(c.id, { kind: c.kind, x: c.x, y: c.y, heading: c.heading, speed: c.speed, hpFrac: c.hpFrac, tick });
    }
    if (tick - lastCleanup >= 40) {
      lastCleanup = tick;
      for (const [id, m] of memory) if (tick - m.tick > 240) memory.delete(id);
    }
    // Make sure dead units don't hold nav/assignment entries forever.
    for (const u of units) {
      if (!u.alive) {
        assignMap.delete(u.id);
        prevAssign.delete(u.id);
      }
    }
    for (const u of alive) if (!navs.has(u.id)) {
      navs.set(u.id, { still: 0, backUntil: 0, backSteer: FP, resupply: false, lastObj: -1 });
    }

    // Reallocate objectives periodically and on important state changes.
    let sig = '';
    for (const u of alive) sig += u.id + ':' + u.kind + ';';
    for (const ob of o.objectives) sig += (ob.owner === null ? 'n' : ob.owner) + (ob.state[0]) + ';';
    const needRebal = tick === 0 || !assignMapHasAll(alive) ||
      sig !== lastSig || tick - lastRebalance >= 15 ||
      (o.objectives || []).some((ob, j) => {
        const old = objs[j];
        return old && ob.owner !== old.owner;
      });
    if (needRebal) {
      rebalance(o, alive, null);
      lastSig = sig;
    }
    // Keep our objective metadata current for owner/state checks.
    for (let j = 0; j < objs.length && j < o.objectives.length; j++) {
      objs[j].owner = o.objectives[j].owner;
      objs[j].state = o.objectives[j].state;
    }

    const orders = [];
    const splash = (((R.units.artillery && R.units.artillery.gun.splash) || 3 * FP)) / FP;
    const resupplyRadius = (((R.resupply && R.resupply.radius) || 3 * FP)) / FP;

    for (const u of alive) {
      const s = R.units[u.kind];
      const st = navs.get(u.id);
      const order = { id: u.id };
      const isFixed = !!s.fixedGun || u.kind === 'scout' || u.kind === 'engineer';
      const antiAir = s.gun.antiAir !== false;
      const assignedIdx = assignMap.has(u.id) ? assignMap.get(u.id) : 0;
      const assignedObj = objs[assignedIdx] || null;

      // --- resupply state for finite-ammo units (our MBT) ---
      if (u.kind === 'mbt' && u.ammo >= 0) {
        if (st.resupply) {
          if (u.ammo >= 5 || tick > maxTicks - 550) st.resupply = false;
        } else if (tick < maxTicks - 550) {
          let closeThreat = false;
          for (const c of o.contacts) {
            if (c.kind === 'drone') continue;
            if (Math.hypot(c.x - u.x, c.y - u.y) < 22 * FP) { closeThreat = true; break; }
          }
          if (u.ammo === 0 || (u.ammo <= 2 && !closeThreat)) st.resupply = true;
        }
      }

      // --- select a firing target (live contacts shared across the squad) ---
      let tgt = null;
      if (s.gun.mode === 'direct') tgt = chooseTarget(u, s, o);
      // Nearest live ground threat, including ones currently behind cover.
      let nearGround = null, nearGroundD = Infinity;
      for (const c of o.contacts) {
        const cs = R.units[c.kind];
        if (!cs || cs.air) continue;
        const d = Math.hypot(c.x - u.x, c.y - u.y);
        if (d < nearGroundD) { nearGroundD = d; nearGround = c; }
      }
      // Nearest in-range live contact of any kind for pre-aim / anti-air.
      let nearAny = null, nearAnyD = Infinity;
      for (const c of o.contacts) {
        const d = Math.hypot(c.x - u.x, c.y - u.y);
        if (d < nearAnyD) { nearAnyD = d; nearAny = c; }
      }

      // --- incoming artillery evasion ---
      let evade = null;
      if (o.incoming && o.incoming.length) {
        for (const inc of o.incoming) {
          if (inc.ticks > 27) continue;
          const di = Math.hypot(inc.x - u.x, inc.y - u.y) / FP;
          if (di <= splash + 1.15) {
            const p = obstacleAwayPoint(u, inc.x, inc.y, Math.min(6, Math.max(4.2, splash + 2)));
            if (p) { evade = p; break; }
          }
        }
      }

      // --- movement decision ---
      let throttle = 0, steer = 0, hasMove = false, backing = false;
      let fieldIdx = -1, goalX = u.x, goalY = u.y;

      if (evade) {
        const r = driveDirect(u, s, evade[0], evade[1]);
        throttle = r.throttle; steer = r.steer; hasMove = true;
      } else if (st.resupply) {
        const dHome = Math.hypot(u.x - homeXY[0], u.y - homeXY[1]) / FP;
        if (dHome <= Math.min(1.6, resupplyRadius * 0.65)) {
          throttle = 0; steer = 0; hasMove = true;
        } else {
          goalX = homeXY[0]; goalY = homeXY[1]; fieldIdx = -1;
          const r = driveDirect(u, s, goalX, goalY);
          if (lineWalkable(u.x, u.y, goalX, goalY, 0.2)) {
            throttle = r.throttle; steer = r.steer;
          } else {
            const wp = fieldWaypoint(u, homeField, 6);
            const r2 = driveDirect(u, s, wp[0], wp[1]);
            throttle = r2.throttle; steer = r2.steer;
          }
          hasMove = true;
        }
      } else if (assignedObj) {
        const ob = assignedObj;
        const rTiles = ob.radius / FP;
        const holdR = Math.max(1.1, rTiles - 1.25);
        const dObj = Math.hypot(ob.x - u.x, ob.y - u.y) / FP;

        if (u.kind === 'scout') {
          // A lone scout cannot hurt heavy armour; stay well clear of an MBT
          // while still spotting it for our own guns.
          let closeMbt = null, closeMbtD = 15 * FP;
          for (const c of o.contacts) {
            if (c.kind !== 'mbt') continue;
            const d = Math.hypot(c.x - u.x, c.y - u.y);
            if (d < closeMbtD) { closeMbtD = d; closeMbt = c; }
          }
          if (closeMbt) {
            const p = obstacleAwayPoint(u, closeMbt.x, closeMbt.y, 6);
            if (p) {
              const r = driveDirect(u, s, p[0], p[1]);
              throttle = r.throttle; steer = r.steer; hasMove = true;
            }
          }
          if (!hasMove && tgt) {
            const c = tgt.c;
            const canHurt = !(c.kind === 'mbt' || (c.kind === 'apc' && tgt.hpEst > 48 && !tgt.kill));
            if (canHurt && tgt.dist <= s.gun.maxRange) {
              const cm = scoutCombatMove(u, s, tgt, ob, o, st);
              if (cm) {
                throttle = cm.throttle; steer = cm.steer; hasMove = true;
              }
            }
            if (!hasMove && c.kind === 'mbt' && tgt.dist < 15 * FP) {
              const p = obstacleAwayPoint(u, c.x, c.y, 6);
              if (p) {
                const r = driveDirect(u, s, p[0], p[1]);
                throttle = r.throttle; steer = r.steer; hasMove = true;
              }
            }
          }
        }

        if (!hasMove && u.kind === 'mbt' && tgt && tgt.dist <= s.gun.maxRange) {
          // MBT: halt to fire with zero move dispersion; while reloading,
          // angle the hull toward the threat so incoming fire hits front armour.
          const want = angleTo(u.x, u.y, tgt.c.x, tgt.c.y);
          const hd = angDiff(u.heading, want);
          const speedMag = Math.abs(u.speed);
          if (u.reload > 10 && speedMag < 400 && Math.abs(hd) > 120) {
            steer = clamp(Math.round(hd * FP / Math.max(1, s.turnRate)), -FP, FP);
            throttle = 0;
          } else {
            steer = 0; throttle = 0;
          }
          hasMove = true;
        }

        if (!hasMove && u.kind === 'mbt' && !tgt && nearGround && nearGroundD <= s.gun.maxRange + 2.5 * FP && nearGroundD > 3.5 * FP) {
          // A visible threat is masked by smoke, a ridge or a corner: shift
          // position to reopen a firing lane instead of sitting blind.
          const r = driveApproach(u, s, nearGround.x, nearGround.y);
          throttle = r.throttle; steer = r.steer; hasMove = true;
        }

        if (!hasMove) {
          if (dObj <= holdR) {
            throttle = 0; steer = 0; hasMove = true;
          } else {
            // Drive along the precomputed objective field; stop just inside the ring.
            let tx = ob.x, ty = ob.y;
            let wx, wy;
            if (lineWalkable(u.x, u.y, tx, ty, 0.2) && dObj <= rTiles + 1.0) {
              wx = tx; wy = ty;
            } else {
              const wp = fieldWaypoint(u, objFields[assignedIdx], 6);
              wx = wp[0]; wy = wp[1];
            }
            const want = angleTo(u.x, u.y, wx, wy);
            const diff = angDiff(u.heading, want);
            const ad = Math.abs(diff);
            steer = clamp(Math.round(diff * FP / Math.max(1, s.turnRate)), -FP, FP);
            throttle = ad > 720 ? 0 : ad > 360 ? Math.round(FP * 0.35) : FP;
            if (dObj - holdR < 2.0) throttle = Math.round(throttle * 0.68);
            hasMove = true;
          }
        }
      }

      // --- obstacle / traffic unstick handling ---
      if (o.canMove) {
        if (tick < st.backUntil) {
          throttle = -Math.round(FP * 0.68); steer = st.backSteer; backing = true;
        } else if (throttle > 0) {
          if (u.blocked) {
            startBackoff(st, u, tick);
            throttle = -Math.round(FP * 0.68); steer = st.backSteer; backing = true;
          } else if (Math.abs(u.speed) < 220 && throttle > Math.round(FP * 0.22)) {
            st.still++;
            if (st.still > 15) {
              startBackoff(st, u, tick);
              throttle = -Math.round(FP * 0.68); steer = st.backSteer; backing = true;
            }
          } else st.still = 0;
        } else st.still = 0;
        if (!hasMove) { throttle = 0; steer = 0; }
        order.throttle = Math.round(clamp(throttle, -FP, FP));
        order.steer = Math.round(clamp(steer, -FP, FP));
      }

      // --- turret aiming / firing ---
      let aimForTurret = null;
      if (tgt) {
        aimForTurret = tgt.aim;
      } else if (s.gun.mode === 'direct' || s.gun.mode === 'indirect') {
        // Pre-aim: nearest nearby contact (even if masked), else nearby fresh
        // memory, else the expected approach lane / map centre.
        if (nearAny && nearAnyD <= s.gun.maxRange + 4 * FP) {
          aimForTurret = [nearAny.x, nearAny.y];
        } else {
          let mem = null, memD = s.gun.maxRange + 8 * FP;
          for (const m of memory.values()) {
            if (tick - m.tick >= 130) continue;
            const d = Math.hypot(m.x - u.x, m.y - u.y);
            if (d < memD) { memD = d; mem = m; }
          }
          if (mem) aimForTurret = [mem.x, mem.y];
          else {
            const midX = (W << 15), midY = (H << 15);
            const dMid = Math.hypot(midX - u.x, midY - u.y) / FP;
            let ax = midX, ay = midY;
            if (dMid < 6) { ax = enemyHomeXY[0]; ay = enemyHomeXY[1]; }
            if (Math.hypot(ax - u.x, ay - u.y) < 2 * FP) { ax = enemyHomeXY[0]; ay = enemyHomeXY[1]; }
            const a = angleTo(u.x, u.y, ax, ay);
            const rad = a / FULL * TAU;
            aimForTurret = [
              Math.round(clamp(u.x + Math.cos(rad) * 10 * FP, FP, W * FP - FP)),
              Math.round(clamp(u.y + Math.sin(rad) * 10 * FP, FP, H * FP - FP))
            ];
          }
        }
      }
      if (aimForTurret && (u.kind === 'mbt' || u.kind === 'apc' || u.kind === 'missile' || u.kind === 'scout')) {
        order.aimAt = [Math.round(aimForTurret[0]), Math.round(aimForTurret[1])];
      }

      if (tgt && s.gun.mode === 'direct' && u.reload === 0 && u.ammo !== 0 && !(backing && (u.kind === 'mbt' || u.kind === 'scout'))) {
        let canFire = false;
        if (u.kind === 'mbt') {
          // Zero hull motion and zero steer for a perfectly steady shot.
          const wantSteer = order.steer || 0;
          canFire = u.speed === 0 && wantSteer === 0 && !evade;
        } else if (u.kind === 'scout') {
          const hAfter = simHeadingAfter(u, s, order.steer || 0);
          let trAfter = normAng(hAfter + angDiff(u.heading, u.turret));
          const want = angleTo(u.x, u.y, tgt.aim[0], tgt.aim[1]);
          canFire = Math.abs(angDiff(trAfter, want)) <= (s.gun.aimTolerance - 2) && !backing;
        } else {
          const trAfter = simTurretAfter(u, s, tgt.aim);
          const want = angleTo(u.x, u.y, tgt.aim[0], tgt.aim[1]);
          canFire = Math.abs(angDiff(trAfter, want)) <= (s.gun.aimTolerance - 0.75);
        }
        if (canFire) order.fire = true;
      }

      // Keep movement orders only when movement is enabled (startup safety).
      if (!o.canMove) {
        delete order.throttle;
        delete order.steer;
      }
      orders.push(order);
    }
    return { tick: o.tick, units: orders };
  },
};

function assignMapHasAll(alive) {
  for (const u of alive) if (!assignMap.has(u.id)) return false;
  return true;
}
