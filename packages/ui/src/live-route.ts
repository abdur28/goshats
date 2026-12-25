import { useEffect, useRef, useState } from "react";

/**
 * A driving route that follows someone moving along it.
 *
 * Asking Google for a new route at every GPS update costs money each time, for
 * an answer that hardly changes. Instead the route is fetched once, trimmed as
 * they move, and only fetched again when they leave it.
 */

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface Route {
  coordinates: LatLng[];
  distanceMeters: number;
  durationSeconds: number;
}

/** Further from the line than this means they took another road. */
const OFF_ROUTE_M = 80;
/** Further still, and what is left of the old route means nothing. */
const LOST_M = 500;
/** However lost they get, never ask more often than this. */
const MIN_REFETCH_MS = 20_000;
/** Traffic changes, so refresh the arrival time now and then anyway. */
const MAX_AGE_MS = 5 * 60_000;

const M_PER_DEG = 111_320;

/** Flat-earth metres around `origin`; exact enough at the size of a city. */
function toMetres(origin: LatLng, p: LatLng) {
  return {
    x: (p.longitude - origin.longitude) * M_PER_DEG * Math.cos((origin.latitude * Math.PI) / 180),
    y: (p.latitude - origin.latitude) * M_PER_DEG,
  };
}

export function metresBetween(a: LatLng, b: LatLng): number {
  const { x, y } = toMetres(a, b);
  return Math.hypot(x, y);
}

/** What is left of `route` for someone at `position`, and how far off it they are. */
export function followRoute(
  route: Route,
  position: LatLng,
): { remaining: Route; offRouteMeters: number } {
  const { coordinates } = route;
  if (coordinates.length < 2) return { remaining: route, offRouteMeters: 0 };

  let best = { distance: Infinity, index: 0, point: coordinates[0] };
  for (let i = 0; i < coordinates.length - 1; i++) {
    const a = toMetres(position, coordinates[i]);
    const b = toMetres(position, coordinates[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t = length2 ? Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / length2)) : 0;
    const distance = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (distance < best.distance) {
      const from = coordinates[i];
      const to = coordinates[i + 1];
      best = {
        distance,
        index: i,
        point: {
          latitude: from.latitude + t * (to.latitude - from.latitude),
          longitude: from.longitude + t * (to.longitude - from.longitude),
        },
      };
    }
  }

  const left = [best.point, ...coordinates.slice(best.index + 1)];
  const lengthOf = (line: LatLng[]) =>
    line.reduce((sum, p, i) => (i ? sum + metresBetween(line[i - 1], p) : 0), 0);
  const total = lengthOf(coordinates);
  const share = total ? lengthOf(left) / total : 0;

  return {
    remaining: {
      coordinates: left,
      distanceMeters: route.distanceMeters * share,
      durationSeconds: route.durationSeconds * share,
    },
    offRouteMeters: best.distance,
  };
}

export function useLiveRoute(
  position: LatLng | null | undefined,
  target: LatLng | null | undefined,
  fetchRoute: (from: LatLng, to: LatLng) => Promise<Route | null>,
): Route | null {
  const targetKey = target ? `${target.latitude},${target.longitude}` : null;
  const [fetched, setFetched] = useState<{ key: string; route: Route; at: number } | null>(null);
  const attempt = useRef({ key: "", at: 0 });

  const route = fetched && fetched.key === targetKey ? fetched : null;
  const progress = route && position ? followRoute(route.route, position) : null;
  const needsRoute =
    !progress ||
    progress.offRouteMeters > OFF_ROUTE_M ||
    Date.now() - route!.at > MAX_AGE_MS;

  // No dependency list on purpose: every new position is a chance to refetch,
  // and the checks below make the other renders free.
  useEffect(() => {
    if (!position || !target || !targetKey || !needsRoute) return;
    const last = attempt.current;
    if (last.key === targetKey && Date.now() - last.at < MIN_REFETCH_MS) return;

    const mine = { key: targetKey, at: Date.now() };
    attempt.current = mine;
    fetchRoute(position, target)
      .then((result) => {
        // A newer request, or another destination, has taken over.
        if (result && attempt.current === mine) {
          setFetched({ key: targetKey, route: result, at: Date.now() });
        }
      })
      .catch(() => {});
  });

  return progress && progress.offRouteMeters <= LOST_M ? progress.remaining : null;
}
