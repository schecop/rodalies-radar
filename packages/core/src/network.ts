/**
 * A transit network the radar serves. Everything network-specific lives here, so another
 * Cercanías núcleo (Madrid is núcleo 10, Sevilla 30…) is a new entry, not a code change:
 * Renfe's static zip and real-time feeds already carry every núcleo.
 *
 * Launch plan (Pablo, 4 Dec): Rodalies only; other cities after real users and feedback.
 * All Renfe networks share Europe/Madrid time, so the time zone is not a field yet.
 */
export interface Network {
  id: string;
  name: string;
  /** Renfe Cercanías núcleo: the first two digits of route and trip ids. */
  nucleo: string;
  /** Words in station names that only name the city ("Barcelona-Sants"): optional in matching. */
  cityWords: string[];
  /** Languages commuters write in, first is the default. */
  languages: string[];
  /**
   * When a service day starts, seconds after midnight. Before it, "today" is still the previous
   * service day (its trains run past midnight, "24:30:00"), and a time like "00:30" means after
   * that day's midnight. Rodalies runs about 05:00 to 00:40.
   */
  serviceDayStartSec: number;
}

export const RODALIES: Network = {
  id: 'rodalies',
  name: 'Rodalies de Catalunya',
  nucleo: '51',
  cityWords: ['barcelona'],
  languages: ['es', 'ca'],
  serviceDayStartSec: 4 * 3600,
};

export const NETWORKS: Record<string, Network> = { [RODALIES.id]: RODALIES };

export function getNetwork(id: string): Network {
  const network = NETWORKS[id];
  if (!network)
    throw new Error(`unknown network "${id}" (known: ${Object.keys(NETWORKS).join(', ')})`);
  return network;
}
