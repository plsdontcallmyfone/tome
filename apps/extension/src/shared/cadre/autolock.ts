// Auto-lock choices shown in the settings menu (the background side is background/cadre/autolock.ts).

/** Minutes of system idle before the wallet locks itself; 0 = never. */
const AUTO_LOCK_CHOICES = [5, 15, 60, 240, 0] as const;

export function nextAutoLock(current: number): number {
  const i = AUTO_LOCK_CHOICES.indexOf(current as (typeof AUTO_LOCK_CHOICES)[number]);
  return AUTO_LOCK_CHOICES[(i + 1) % AUTO_LOCK_CHOICES.length];
}

export function autoLockLabel(minutes: number): string {
  if (minutes <= 0) return 'Never (only when the browser closes)';
  if (minutes < 60) return `After ${minutes} min idle or screen lock`;
  const h = minutes / 60;
  return `After ${h} hour${h === 1 ? '' : 's'} idle or screen lock`;
}
