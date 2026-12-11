import protobuf from 'protobufjs';
import { GTFS_REALTIME_PROTO } from './gtfs-realtime-proto.ts';

const FeedMessageType = protobuf
  .parse(GTFS_REALTIME_PROTO)
  .root.lookupType('transit_realtime.FeedMessage');

/** Renfe's public GTFS-RT feeds (all Cercanías núcleos in one file each). No key needed. */
export const FEED_URLS = {
  alerts: 'https://gtfsrt.renfe.com/alerts.pb',
  tripUpdates: 'https://gtfsrt.renfe.com/trip_updates.pb',
  vehiclePositions: 'https://gtfsrt.renfe.com/vehicle_positions.pb',
} as const;

export type FeedKind = keyof typeof FEED_URLS;

/** Plain-object form of a GTFS-RT FeedMessage (longs as numbers, enums as strings). */
export type FeedMessage = ReturnType<typeof decodeFeed>;

export class FeedUnavailableError extends Error {
  constructor(
    readonly kind: FeedKind,
    readonly reason: string,
  ) {
    super(`feed ${kind} unavailable: ${reason}`);
    this.name = 'FeedUnavailableError';
  }
}

/** Decodes a GTFS-RT protobuf payload into a plain object. */
export function decodeFeed(bytes: Uint8Array) {
  const message = FeedMessageType.decode(bytes);
  return FeedMessageType.toObject(message, {
    longs: Number,
    enums: String,
    defaults: false,
    arrays: true,
  }) as DecodedFeed;
}

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/**
 * Downloads and decodes one feed. Any failure (network, HTTP status, timeout, bad protobuf)
 * becomes a FeedUnavailableError: callers must report "not available", never "no incidents".
 */
export async function fetchFeed(
  kind: FeedKind,
  options: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<FeedMessage> {
  const doFetch = options.fetch ?? (fetch as FetchLike);
  const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
  let response: Response;
  try {
    response = await doFetch(FEED_URLS[kind], { signal });
  } catch (error) {
    throw new FeedUnavailableError(
      kind,
      (error as Error).name === 'TimeoutError' ? 'timeout' : String(error),
    );
  }
  if (!response.ok) throw new FeedUnavailableError(kind, `HTTP ${response.status}`);
  try {
    return decodeFeed(new Uint8Array(await response.arrayBuffer()));
  } catch (error) {
    throw new FeedUnavailableError(kind, `undecodable payload: ${String(error)}`);
  }
}

// The subset of the GTFS-RT schema we read, as toObject() returns it.
export interface DecodedFeed {
  header: { gtfsRealtimeVersion: string; timestamp?: number };
  entity: DecodedEntity[];
}

export interface DecodedEntity {
  id: string;
  alert?: {
    activePeriod?: { start?: number; end?: number }[];
    informedEntity?: { routeId?: string; stopId?: string; trip?: { tripId?: string } }[];
    descriptionText?: { translation?: { text: string; language?: string }[] };
    headerText?: { translation?: { text: string; language?: string }[] };
  };
  tripUpdate?: {
    trip: { tripId?: string; scheduleRelationship?: string };
    stopTimeUpdate?: {
      stopId?: string;
      arrival?: { delay?: number; time?: number };
      departure?: { delay?: number; time?: number };
    }[];
    delay?: number;
  };
  vehicle?: {
    trip?: { tripId?: string };
    position?: { latitude: number; longitude: number };
    currentStatus?: string;
    timestamp?: number;
    stopId?: string;
    vehicle?: { id?: string; label?: string };
  };
}
