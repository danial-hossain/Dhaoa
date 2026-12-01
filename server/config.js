// All gameplay values live here so they can be tuned without touching game logic.

// Phase lists. Each mode keeps the same structure:
// hide -> hunt1 -> shrink1 -> hunt2 -> shrink2 -> hunt3 -> shrinkFinal -> huntFinal
// Durations are seconds. Every list adds up exactly to the mode's total length.
const timeline = (hide, h1, s1, h2, s2, h3, s3, h4) => [
  { key: 'hide', dur: hide, zone: 0 },
  { key: 'hunt', n: 1, dur: h1, zone: 0 },
  { key: 'shrink', n: 1, dur: s1, from: 0, to: 1 },
  { key: 'hunt', n: 2, dur: h2, zone: 1 },
  { key: 'shrink', n: 2, dur: s2, from: 1, to: 2 },
  { key: 'hunt', n: 3, dur: h3, zone: 2 },
  { key: 'shrink', n: 3, dur: s3, from: 2, to: 3, final: true },
  { key: 'hunt', n: 4, dur: h4, zone: 3, final: true },
];

export const MODES = {
  quick:    { name: 'Quick Match',    total: 180, announce: 12, phases: timeline(10, 18, 32, 16, 30, 14, 30, 30) },
  classic:  { name: 'Classic Match',  total: 360, announce: 20, phases: timeline(15, 75, 25, 65, 25, 60, 25, 70) },
  extended: { name: 'Extended Match', total: 600, announce: 30, phases: timeline(15, 155, 20, 140, 20, 130, 20, 100) },
};
export const DEFAULT_MODE = 'classic';

for (const [k, m] of Object.entries(MODES)) {
  const s = m.phases.reduce((a, p) => a + p.dur, 0);
  if (s !== m.total) throw new Error(`mode ${k}: phases add to ${s}, expected ${m.total}`);
}

export const CFG = {
  tickHz: 20,
  snapshotHz: 15,
  minPlayers: 2,
  maxPlayers: 24,
  hunterShare: 0.5,           // max hunters = floor(starting players * 0.5), at least 1
  // safe zone radii (metres) for zone stages 0..3, and damage per second outside each stage.
  // These are the defaults / test values: a real match rolls its own radii
  // from ZONE_RADIUS_RANGE (see rollZoneRadii) so no two matches play the same.
  zoneRadius: [450, 280, 160, 70],
  zoneDps: [2, 4, 6, 10],
  maxHp: 100,
  // movement (metres / second), identical for both teams
  speed: { walk: 3.5, run: 6.0, sprint: 8.5, crouch: 2.0 },
  stamina: { max: 100, drain: 20, regen: 15, regenDelay: 1.0 },
  // heartbeat proximity: [distance upper bound, hider speed factor]
  proximity: [[5, 0.65], [10, 0.75], [20, 0.85], [30, 0.93]],
  heartbeatRange: 30,
  sprintPenaltyScale: 0.5,    // a sprinting hider only receives half the slowdown
  proximitySmoothing: 2.5,    // how fast the slowdown follows its target (per second)
  // capture
  captureDistance: 2.0,       // metres between centres (accounts for body + network latency)
  captureHeight: 1.8,
  captureCooldown: 1.0,       // seconds, per hunter
  convertGrace: 1.0,          // a freshly converted hunter cannot capture for this long
  // anti-cheat movement validation
  moveTolerance: 1.35,        // allowed speed multiplier over the rule speed (lag, jitter)
  moveSlack: 1.0,             // metres of burst allowance (network jitter)
  reconnectGrace: 30,         // seconds a disconnected player is kept
  hunterMinSpawnDistance: 120,
  publicCountdown: 15,        // seconds before a quick-play room starts (bots fill empty slots)
};

// Test-only overrides (never set in production): GAME_TEST='{"spawn":"cluster","zoneRadius":[...],...}'
export const TEST = process.env.GAME_TEST ? JSON.parse(process.env.GAME_TEST) : {};
for (const k of Object.keys(TEST)) if (k in CFG) CFG[k] = TEST[k];

// Playable areas a match can start in (lat, lon, label). Chosen at random.
export const AREAS = [
  { name: 'Mirpur 10', bn: 'মিরপুর ১০', lat: 23.8069, lon: 90.3687 },
  { name: 'Dhanmondi', bn: 'ধানমন্ডি', lat: 23.7465, lon: 90.3760 },
  { name: 'Gulshan', bn: 'গুলশান', lat: 23.7925, lon: 90.4155 },
  { name: 'Banani', bn: 'বনানী', lat: 23.7937, lon: 90.4043 },
  { name: 'Uttara', bn: 'উত্তরা', lat: 23.8700, lon: 90.3980 },
  { name: 'Mohammadpur', bn: 'মোহাম্মদপুর', lat: 23.7625, lon: 90.3590 },
  { name: 'Old Dhaka', bn: 'পুরান ঢাকা', lat: 23.7175, lon: 90.4010 },
  { name: 'Motijheel', bn: 'মতিঝিল', lat: 23.7330, lon: 90.4175 },
  { name: 'Farmgate', bn: 'ফার্মগেট', lat: 23.7570, lon: 90.3895 },
  { name: 'Badda', bn: 'বাড্ডা', lat: 23.7805, lon: 90.4260 },
];

export const maxHunters = (startPlayers) => Math.max(1, Math.floor(startPlayers * CFG.hunterShare));

// Per-match zone unpredictability. Every match rolls its own radii inside
// these ranges (around the classic 450/280/160/70) and its own phase
// lengths, so players cannot memorise where the zone goes or when it
// shrinks. The fairness contract never changes: every next zone lies fully
// inside the previous one, the next zone is always announced before it
// shrinks, and zone damage is never randomised.
export const ZONE_RADIUS_RANGE = [[320, 420], [180, 250], [90, 135], [28, 45]];
export const QUICK_ZONE_RADIUS_RANGE = [[220, 300], [130, 180], [65, 100], [22, 35]];
export const EXTENDED_ZONE_RADIUS_RANGE = [[480, 620], [270, 360], [130, 190], [35, 60]];

export function rollZoneRadii(rnd = Math.random, mode = DEFAULT_MODE) {
  const ranges = mode === 'quick'
    ? QUICK_ZONE_RADIUS_RANGE
    : mode === 'extended'
      ? EXTENDED_ZONE_RADIUS_RANGE
      : ZONE_RADIUS_RANGE;
  return ranges.map(([lo, hi]) => Math.round(lo + rnd() * (hi - lo)));
}

// Vary each phase length by up to ±25%, then rescale so the phases still
// add up exactly to the mode's total length — except the opening hide phase,
// which is the hunter's fixed 15 s wait and must stay exactly 15 s (hiders
// get the same 15 s to run and hide; the freed seconds went to hunt1 in MODES).
export function jitterPhases(phases, total, rnd = Math.random) {
  const hide = phases[0];
  const rest = phases.slice(1);
  const restTotal = total - hide.dur;
  const js = rest.map(p => ({ ...p, dur: Math.max(5, Math.round(p.dur * (0.75 + rnd() * 0.5))) }));
  const sum = js.reduce((a, p) => a + p.dur, 0);
  let acc = 0;
  const out = js.map((p, i) => {
    const dur = i === js.length - 1 ? restTotal - acc : Math.max(5, Math.round(p.dur * restTotal / sum));
    acc += dur;
    return { ...p, dur };
  });
  return [hide, ...out];
}

export function proximityFactor(dist) {
  for (const [d, f] of CFG.proximity) if (dist < d) return f;
  return 1;
}
