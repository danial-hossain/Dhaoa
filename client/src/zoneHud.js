const bn = n => String(n).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);

export function mmssBn(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60), r = s % 60;
  return `${bn(m)}:${r < 10 ? '০' : ''}${bn(r)}`;
}

export function isFinalZonePhase(ph) {
  return !ph || (ph.key === 'hunt' && (!!ph.final || ph.n > 3));
}

/**
 * Computes the zone pill state and checks the invariant:
 * whenever the HUD displays "জোন ছোট হবে <time>" or "জোন ছোট হচ্ছে",
 * s.next must be non-null. Only the final zone phase (hunt 4 / final)
 * may have s.next == null, and then ztimeText is "শেষ জোন".
 */
export function computeZoneHudState(s, phases, nowMs, snapAt) {
  if (!s || !Array.isArray(phases)) return null;
  const ph = phases[s.pi];
  if (!ph) return null;
  const pl = Math.max(0, (s.pleft || 0) - Math.max(0, (nowMs - snapAt) / 1000));
  let t = null, mode = 'countdown';
  if (isFinalZonePhase(ph)) {
    t = null;
    mode = 'final';
  } else if ((s.next && s.next.sh) || ph.key === 'shrink') {
    t = pl;
    mode = 'shrinking';
  } else if (ph.key === 'hunt') {
    t = pl;
    mode = 'countdown';
  } else if (ph.key === 'hide') {
    t = pl + (phases[1] ? phases[1].dur : 0);
    mode = 'countdown';
  }

  const invariantViolation = (t != null) && !s.next;
  const ztimeText = t == null
    ? 'শেষ জোন'
    : (mode === 'shrinking' ? `জোন ছোট হচ্ছে ${mmssBn(t)}` : `জোন ছোট হবে ${mmssBn(t)}`);

  return { ph, pl, t, mode, ztimeText, invariantViolation };
}
