import { haversineDistance } from "./geo";

/**
 * Decides which GPS fixes are worth sending, and sends them one at a time.
 *
 * No React, Expo or Firebase in here, so it can be tested on its own.
 */

export interface Fix {
  latitude: number;
  longitude: number;
  /** Radius in metres the phone is confident about. */
  accuracy: number | null;
  /** Degrees; negative or null when unknown. */
  heading: number | null;
  /** Metres per second; negative or null when unknown. */
  speed: number | null;
  timestamp: number;
}

export interface Report {
  latitude: number;
  longitude: number;
  headingDegrees: number;
  speedKmh: number;
}

export type TrackingMode = "idle" | "delivery";

const RULES = {
  // Waiting for work: enough to be found, light on battery and data.
  idle: { minGapMs: 15_000, minMoveM: 50, heartbeatMs: 60_000, maxAccuracyM: 250 },
  // A customer is watching the map.
  delivery: { minGapMs: 4_000, minMoveM: 10, heartbeatMs: 15_000, maxAccuracyM: 100 },
} as const;

/** 250 km/h. Faster than this is the GPS jumping, not the rider moving. */
const MAX_SPEED_MPS = 70;
/** After this many "jumps" in a row the old position was the wrong one. */
const JUMPS_BEFORE_BELIEVING = 3;

const metresBetween = (a: Fix, b: Fix) =>
  haversineDistance(a.latitude, a.longitude, b.latitude, b.longitude) * 1000;

export class LocationReporter {
  mode: TrackingMode = "idle";
  /** When the server last confirmed a report. */
  lastConfirmedAt: number | null = null;

  private lastSentAt = -Infinity;
  private lastPositionAt = -Infinity;
  private lastSentFix: Fix | null = null;
  private jumps = 0;
  private sending = false;
  private waiting: Fix | null = null;

  constructor(
    private readonly send: (report: Report | undefined) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Start of a session: the next fix goes out immediately. */
  reset(): void {
    this.lastSentAt = -Infinity;
    this.lastPositionAt = -Infinity;
    this.lastSentFix = null;
    this.lastConfirmedAt = null;
    this.jumps = 0;
    this.waiting = null;
  }

  async push(fix: Fix): Promise<void> {
    // Without a connection a report stays open until it gets through. Keep only
    // the newest fix meanwhile: replaying a backlog would draw the rider where
    // they were, not where they are.
    if (this.sending) {
      this.waiting = fix;
      return;
    }

    const rules = RULES[this.mode];
    const heartbeatDue = this.now() - this.lastSentAt >= rules.heartbeatMs;
    // Counted from the last position, so that a report without one never holds
    // back the first real fix.
    const gapPassed = this.now() - this.lastPositionAt >= rules.minGapMs;

    if (!this.isTrustworthy(fix)) {
      if (heartbeatDue) await this.deliver(undefined);
      return;
    }

    const moved = this.lastSentFix ? metresBetween(this.lastSentFix, fix) : Infinity;
    if (heartbeatDue || (gapPassed && moved >= rules.minMoveM)) {
      await this.deliver(fix);
    }
  }

  /** Says "still here" when no fix has come in for a while. */
  async tick(minGapMs: number = RULES[this.mode].heartbeatMs): Promise<void> {
    if (this.sending || this.now() - this.lastSentAt < minGapMs) return;
    await this.deliver(undefined);
  }

  private isTrustworthy(fix: Fix): boolean {
    if (fix.accuracy != null && fix.accuracy > RULES[this.mode].maxAccuracyM) return false;

    const last = this.lastSentFix;
    if (!last) return true;
    if (fix.timestamp <= last.timestamp) return false;

    const seconds = (fix.timestamp - last.timestamp) / 1000;
    if (metresBetween(last, fix) / Math.max(seconds, 1) <= MAX_SPEED_MPS) {
      this.jumps = 0;
      return true;
    }
    this.jumps += 1;
    if (this.jumps < JUMPS_BEFORE_BELIEVING) return false;
    this.jumps = 0;
    return true;
  }

  private async deliver(fix: Fix | undefined): Promise<void> {
    const previousFix = this.lastSentFix;
    this.sending = true;
    this.lastSentAt = this.now();
    if (fix) {
      this.lastSentFix = fix;
      this.lastPositionAt = this.lastSentAt;
    }

    try {
      await this.send(
        fix && {
          latitude: fix.latitude,
          longitude: fix.longitude,
          headingDegrees: fix.heading != null && fix.heading >= 0 ? fix.heading : 0,
          speedKmh: fix.speed != null && fix.speed > 0 ? fix.speed * 3.6 : 0,
        },
      );
      this.lastConfirmedAt = this.now();
    } catch {
      // Never arrived, so it must not count as the last known position. The
      // time does count: a failing server is retried at the normal pace.
      this.lastSentFix = previousFix;
    } finally {
      this.sending = false;
    }

    const next = this.waiting;
    this.waiting = null;
    if (next) await this.push(next);
  }
}
