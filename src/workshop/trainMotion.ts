/** World-space railway geometry. The rear straight shares the printer's landing point. */
export const TRAIN_DOCK = Object.freeze({ x: -1.44, y: 0.2448, z: 1.312 });
export const TRACK = Object.freeze({ left: -3.2, right: 3.2, back: TRAIN_DOCK.z, front: 4.6, radius: 0.75, gauge: 0.48 });
const horizontal = TRACK.right - TRACK.left - TRACK.radius * 2;
const vertical = TRACK.front - TRACK.back - TRACK.radius * 2;
const corner = Math.PI * TRACK.radius / 2;
export const TRACK_LENGTH = 2 * horizontal + 2 * vertical + 4 * corner;
const dockOffset = TRAIN_DOCK.x - (TRACK.left + TRACK.radius);
export const FRONT_STOP_DISTANCE = horizontal + corner + vertical + corner + horizontal / 2 - dockOffset;
export const UNLOAD_DISTANCE = horizontal * 2 + corner * 3 + vertical + (TRACK.front - TRACK.radius - 2.95) - dockOffset;
// The spacing includes the body widths on the tightest turn, not just center distance.
export const ENGINE_AHEAD = 2.3;
export const TAIL_BEHIND = 2.3;
export const TAIL_PARK_DISTANCE = UNLOAD_DISTANCE - TRACK_LENGTH;
export const TAIL_COUPLING_SECONDS = 3;
export const GIFT_LOADING_SECONDS = 2.6;
export const GIFT_LOAD_START = 2.8;
export const GIFT_LOAD_END = GIFT_LOAD_START + GIFT_LOADING_SECONDS;
export const GIFT_LOAD_DISTANCE = 4.01 + TAIL_BEHIND;
export const STATION = Object.freeze({ x: -3.2, z: 2.95, front: 3.9, back: 2.0, clearHeight: 2.45, clearWidth: 2.0 });
export const STATION_ROOF = Object.freeze({ x: STATION.x, y: 2.70, z: STATION.z });
// The leading locomotive's complete body remains at least .1 in front of the closed door.
export const STATION_STOP_DISTANCE = 10.76;
export const GIFT_RECEIVE_DISTANCE = UNLOAD_DISTANCE + TAIL_BEHIND;
export const FRONT_SHOWCASE_END = 5.15;
export const STATION_OPEN_START = 5.5;
export const STATION_ENTRY_START = STATION_OPEN_START + .32;
export const STATION_ENTRY_END = STATION_ENTRY_START + 2.8;
export const TRAIN_TRIP_SECONDS = STATION_ENTRY_END;
export const GIFT_TRIP_SECONDS = STATION_ENTRY_END + 1.1 + GIFT_LOADING_SECONDS;

export interface RailPose { x: number; z: number; tangentX: number; tangentZ: number; yaw: number }
export const smooth = (v: number) => { const t = Math.max(0, Math.min(1, v)); return t * t * t * (t * (t * 6 - 15) + 10); };

/** Fill an optional result to avoid per-frame allocations in the renderer. */
export function railPose(distance: number, result: RailPose = { x: 0, z: 0, tangentX: 1, tangentZ: 0, yaw: 0 }): RailPose {
  let s = ((distance + dockOffset) % TRACK_LENGTH + TRACK_LENGTH) % TRACK_LENGTH;
  const left = TRACK.left + TRACK.radius, right = TRACK.right - TRACK.radius;
  const back = TRACK.back + TRACK.radius, front = TRACK.front - TRACK.radius;
  const line = (x: number, z: number, dx: number, dz: number) => {
    result.x = x + dx * s; result.z = z + dz * s; result.tangentX = dx; result.tangentZ = dz;
  };
  const arc = (x: number, z: number, angle: number) => {
    const a = angle + s / TRACK.radius;
    result.x = x + Math.cos(a) * TRACK.radius; result.z = z + Math.sin(a) * TRACK.radius;
    result.tangentX = -Math.sin(a); result.tangentZ = Math.cos(a);
  };
  if (s <= horizontal) line(left, TRACK.back, 1, 0);
  else if ((s -= horizontal) <= corner) arc(right, back, -Math.PI / 2);
  else if ((s -= corner) <= vertical) line(TRACK.right, back, 0, 1);
  else if ((s -= vertical) <= corner) arc(right, front, 0);
  else if ((s -= corner) <= horizontal) line(right, TRACK.front, -1, 0);
  else if ((s -= horizontal) <= corner) arc(left, front, Math.PI / 2);
  else if ((s -= corner) <= vertical) line(TRACK.left, front, 0, -1);
  else { s -= vertical; arc(left, back, Math.PI); }
  result.yaw = -Math.atan2(result.tangentZ, result.tangentX);
  return result;
}

export interface TripPose { distance: number; phase: 'travelling' | 'gift-loading' | 'showcase' | 'approaching' | 'opening' | 'entering' | 'returning' | 'docked'; progress: number }

// A brief acceleration into cruising speed avoids the old, near-stationary
// quintic start after the shutter has already opened.
const entryMotion = (p: number) => p < .08 ? p * p / (.16 * .96) : (p - .04) / .96;

/** Stop outside the closed door; the first frame after opening immediately enters. */
export function tripPose(elapsed: number, result: TripPose = { distance: 0, phase: 'docked', progress: 0 }, gift = false): TripPose {
  const rawTime = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
  const time = gift ? Math.max(0, rawTime - GIFT_LOADING_SECONDS) : rawTime;
  const duration = gift ? GIFT_TRIP_SECONDS : TRAIN_TRIP_SECONDS;
  result.progress = Math.min(1, rawTime / duration);
  if (gift && rawTime < GIFT_LOAD_START) { result.distance = GIFT_LOAD_DISTANCE * smooth(rawTime / GIFT_LOAD_START); result.phase = 'travelling'; }
  else if (gift && rawTime < GIFT_LOAD_END) { result.distance = GIFT_LOAD_DISTANCE; result.phase = 'gift-loading'; }
  else if (time < 4.5) { result.distance = gift ? GIFT_LOAD_DISTANCE + (FRONT_STOP_DISTANCE - GIFT_LOAD_DISTANCE) * smooth((time - GIFT_LOAD_START) / (4.5 - GIFT_LOAD_START)) : FRONT_STOP_DISTANCE * smooth(time / 4.5); result.phase = 'travelling'; }
  else if (time < FRONT_SHOWCASE_END) { result.distance = FRONT_STOP_DISTANCE; result.phase = 'showcase'; }
  else if (time < STATION_OPEN_START) { result.distance = FRONT_STOP_DISTANCE + (STATION_STOP_DISTANCE - FRONT_STOP_DISTANCE) * smooth((time - FRONT_SHOWCASE_END) / (STATION_OPEN_START - FRONT_SHOWCASE_END)); result.phase = 'approaching'; }
  else if (time < STATION_ENTRY_START) { result.distance = STATION_STOP_DISTANCE; result.phase = 'opening'; }
  else if (time < STATION_ENTRY_END) { result.distance = STATION_STOP_DISTANCE + ((gift ? GIFT_RECEIVE_DISTANCE : TRACK_LENGTH) - STATION_STOP_DISTANCE) * entryMotion((time - STATION_ENTRY_START) / (STATION_ENTRY_END - STATION_ENTRY_START)); result.phase = 'entering'; }
  else if (rawTime < duration) { result.distance = GIFT_RECEIVE_DISTANCE + (TRACK_LENGTH - GIFT_RECEIVE_DISTANCE) * smooth((time - STATION_ENTRY_END) / 1.1); result.phase = 'returning'; }
  else { result.distance = TRACK_LENGTH; result.phase = 'docked'; }
  return result;
}

export function advanceTripTime(elapsed: number, deltaSeconds: number, paused: boolean, duration = TRAIN_TRIP_SECONDS): number {
  if (paused || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return elapsed;
  return Math.min(duration, elapsed + Math.min(deltaSeconds, 0.1));
}

export function tailLoadingDistance(elapsed: number) {
  return TAIL_PARK_DISTANCE + (-TAIL_BEHIND - TAIL_PARK_DISTANCE) * smooth((elapsed - .5) / 2.5);
}
