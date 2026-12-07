import { describe, expect, it } from 'vitest';
import {
  buildSnapshot,
  createTimetableBuilder,
  findTrip,
  findStations,
  formatMadridTime,
  madridClock,
  nextTrains,
  parseGtfsTime,
  planJourneys,
  resolveStation,
  serviceTimeToEpoch,
  tripCount,
  withLive,
  type Snapshot,
  type Station,
  type Timetable,
} from '../src/index.ts';

// A tiny GTFS in Renfe's shape (space padding, one service id per day, a Seville núcleo row).
// Line R2S: Castelldefels → Gavà → Sants. Line R2N: Sants → Aeroport. R1: Clot → Sants.
const ROUTES = `route_id,route_short_name,route_long_name,route_type,route_color,route_text_color
51T0007R2S ,R2S ,Sant Vicenc de Calders -Barcelona-Estació de França ,2,146520,FFFFFF
51T0003R2N ,R2N ,Maçanet-Massanes -Aeroport ,2,D0DF00,FFFFFF
51T0001R1  ,R1  ,Molins de Rei -Maçanet-Massanes ,2,7DBCEC,FFFFFF
30T0001C1  ,C1  ,Sevilla -Lora ,2,000000,FFFFFF
`;
const CALENDAR = `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
5137V,0,0,0,0,1,0,0,20261204,20261204
5138S,0,0,0,0,0,1,0,20261205,20261205
5139D,0,0,0,0,0,0,1,20261206,20261206
3037V,0,0,0,0,1,0,0,20261204,20261204
`;
const STOPS = `stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding
71705,Castelldefels,41.27,1.97,1
71706,Gavà,41.30,2.01,1
71801,Barcelona-Sants,41.37,2.14,1
72400,El Prat Aeroport,41.29,2.07,1
79009,Barcelona El Clot,41.40,2.18,1
51111,Bellavista,37.3,-5.9,1
`;
const TRIPS = `route_id,service_id,trip_id,trip_headsign,wheelchair_accessible,block_id,shape_id
51T0007R2S,5137V,5137V28382R2S,       ,1,x,x
51T0003R2N,5137V,5137V28460R2N,       ,1,x,x
51T0001R1,5137V,5137V25681R1,       ,1,x,x
51T0007R2S,5138S,5138S28382R2S,       ,1,x,x
51T0007R2S,5139D,5139D28382R2S,       ,1,x,x
30T0001C1,3037V,3037V11111C1,       ,1,x,x
`;
// Rows deliberately out of sequence order. Train 28382 runs the same schedule on Friday 4 and
// Sunday 6, and a different one on Saturday 5 (past midnight, skipping Gavà): two variants.
const STOP_TIMES = `trip_id,arrival_time,departure_time,stop_id,stop_sequence
5137V28382R2S,20:12:00,20:12:00,71706,002
5137V28382R2S,20:02:00,20:02:00,71705,001
5137V28382R2S,20:25:00,20:25:00,71801,003
5137V28460R2N,20:39:00,20:39:00,71801,001
5137V28460R2N,20:56:00,20:56:00,72400,002
5137V25681R1,20:10:00,20:10:00,79009,001
5137V25681R1,20:30:00,20:31:00,71801,002
5138S28382R2S,24:05:00,24:06:00,71705,001
5138S28382R2S,24:20:00,24:20:00,71801,002
5139D28382R2S,20:02:00,20:02:00,71705,001
5139D28382R2S,20:12:00,20:12:00,71706,002
5139D28382R2S,20:25:00,20:25:00,71801,003
3037V11111C1,10:00:00,10:00:00,51111,001
`;

function timetable(): Timetable {
  const b = createTimetableBuilder();
  b.routes(ROUTES);
  b.calendar(CALENDAR);
  b.stops(STOPS);
  b.trips(TRIPS);
  for (const line of STOP_TIMES.split('\n')) if (line) b.stopTimeLine(line);
  return b.build();
}

// 4 Dec 2026, 20:00 in Madrid (CET, UTC+1).
const AT_8PM = new Date('2026-12-04T19:00:00Z');

describe('static timetable', () => {
  const tt = timetable();

  it('keeps only Rodalies trips and their stations, with the lines that serve them', () => {
    expect([...tt.tripIndex.keys()].every((id) => id.startsWith('51'))).toBe(true);
    expect(tripCount(tt)).toBe(5);
    expect(tt.stations.has('51111')).toBe(false);
    expect(tt.stations.get('71801')?.lines).toEqual(['R1', 'R2N', 'R2S']);
    expect([tt.firstServiceDate, tt.lastServiceDate]).toEqual(['20261204', '20261206']);
  });

  it('stores a train that repeats as one schedule with its dates, and changes as variants', () => {
    const variants = [...tt.schedules.values()].filter((s) => s.trainNumber === '28382');
    expect(variants.map((v) => [...v.dates])).toEqual([['20261204', '20261206'], ['20261205']]);
    expect(tt.schedules.size).toBe(4); // 5 trips, 4 distinct schedules
    // Real-time trip ids still resolve, to the right schedule and date.
    expect(findTrip(tt, '5139D28382R2S')).toMatchObject({
      scheduleId: variants[0]!.id,
      serviceDate: '20261206',
    });
    expect(findTrip(tt, '5199X99999R2S')).toBeNull();
  });

  it('gives schedules content ids that are stable across loads (for daily comparisons)', () => {
    expect([...timetable().schedules.keys()]).toEqual([...tt.schedules.keys()]);
  });

  it('orders stops by sequence and names the headsign after the last stop', () => {
    const trip = findTrip(tt, '5137V28382R2S')!;
    expect(trip.stops.map((s) => s.stopId)).toEqual(['71705', '71706', '71801']);
    expect(trip.headsign).toBe('Barcelona-Sants');
    expect(trip.serviceDate).toBe('20261204');
  });

  it('accepts the files in any order (the zip lists stop_times before trips)', () => {
    const b = createTimetableBuilder();
    for (const line of STOP_TIMES.split('\n')) if (line) b.stopTimeLine(line);
    b.trips(TRIPS);
    b.stops(STOPS);
    b.calendar(CALENDAR);
    b.routes(ROUTES);
    expect([...b.build().schedules.keys()]).toEqual([...tt.schedules.keys()]);
  });

  it('parses GTFS times past midnight', () => {
    expect(parseGtfsTime('24:05:00')).toBe(86700);
  });
});

describe('Madrid time', () => {
  it('converts service times to instants, across DST and past midnight', () => {
    expect(new Date(serviceTimeToEpoch('20261204', 20 * 3600)).toISOString()).toBe(
      '2026-12-04T19:00:00.000Z',
    );
    expect(new Date(serviceTimeToEpoch('20260704', 20 * 3600)).toISOString()).toBe(
      '2026-07-04T18:00:00.000Z',
    );
    expect(new Date(serviceTimeToEpoch('20261205', 86700)).toISOString()).toBe(
      '2026-12-05T23:05:00.000Z',
    );
    expect(madridClock(AT_8PM)).toEqual({ date: '20261204', seconds: 72000 });
    expect(formatMadridTime(AT_8PM.getTime())).toBe('20:00');
  });
});

describe('next trains and journeys', () => {
  const tt = timetable();

  it('plans for another day the same way as for now', () => {
    const sunday = new Date('2026-12-06T18:55:00Z'); // 19:55 in Madrid
    const [d] = nextTrains(tt, '71705', '71801', sunday);
    expect(d?.trip.tripId).toBe('5139D28382R2S');
  });

  it('lists direct trains that call at the destination after the origin', () => {
    const d = nextTrains(tt, '71705', '71801', AT_8PM);
    expect(d.map((x) => x.trip.tripId)).toEqual(['5137V28382R2S']);
    expect(formatMadridTime(d[0]!.arrivesAt!)).toBe('20:25');
    // Wrong direction: Sants → Castelldefels has no train in this file.
    expect(nextTrains(tt, '71801', '71705', AT_8PM)).toEqual([]);
  });

  it('finds a journey with one change when there is no direct train', () => {
    const [j] = planJourneys(tt, '71705', '72400', AT_8PM);
    expect(j?.changeAt).toBe('71801');
    expect(j?.legs.map((l) => l.trip.line)).toEqual(['R2S', 'R2N']);
    expect(formatMadridTime(j!.arrivesAt)).toBe('20:56');
  });

  it('layers live delays on top, and never reports "on time" when the feed is down', () => {
    const departures = nextTrains(tt, '71705', '71801', AT_8PM);
    const snapshot: Snapshot = {
      feedTimestamp: 0,
      alerts: new Map(),
      trains: new Map([
        [
          '5137V28382R2S',
          {
            tripId: '5137V28382R2S',
            trainNumber: '28382',
            line: 'R2S',
            delaySec: 300,
            cancelled: false,
            nextStopId: '71705',
            nextStopTime: null,
          },
        ],
      ]),
    };
    const [live] = withLive(departures, snapshot, AT_8PM);
    expect(live?.live).toEqual({ kind: 'live', delaySec: 300, cancelled: false });
    expect(formatMadridTime(live!.expectedArrival!)).toBe('20:30');

    snapshot.trains.get('5137V28382R2S')!.delaySec = null;
    expect(withLive(departures, snapshot, AT_8PM)[0]?.live).toEqual({ kind: 'no_data' });

    const [down] = withLive(departures, null, AT_8PM, 123);
    expect(down?.live).toEqual({ kind: 'feed_unavailable', since: 123 });

    const empty = buildSnapshot(
      { header: {}, entity: [] } as never,
      {
        header: {},
        entity: [],
      } as never,
    );
    const late = new Date(AT_8PM.getTime() + 10 * 60_000); // 20:10: should have started at 20:02
    const [missing] = withLive(nextTrains(tt, '71706', '71801', late), empty, late);
    expect(missing?.live).toEqual({ kind: 'no_data' });
  });
});

describe('station search', () => {
  // Real Rodalies names, as in Renfe's file.
  const names = [
    'Barcelona-Sants',
    'Barcelona Plaça de Catalunya',
    'Barcelona-Passeig de Gràcia',
    'Barcelona El Clot',
    'Barcelona Estació de França',
    'El Prat Aeroport',
    'El Prat de Llobregat',
    'Castelldefels',
    'Platja de Castelldefels',
    "L'Hospitalet de Llobregat",
    "L'Hospitalet de l'Infant",
    'Granollers Centre',
    'Granollers-Canovelles',
    'Sabadell Centre',
    'Sabadell Nord',
    'Cerdanyola Universitat',
    'Vilanova i la Geltrú',
  ];
  const stations: Station[] = names.map((name, i) => ({
    id: String(i),
    name,
    lat: 0,
    lon: 0,
    lines: [],
  }));
  const resolve = (q: string) => resolveStation(stations, q)?.name ?? null;

  it.each([
    ['sants', 'Barcelona-Sants'],
    ['Sants', 'Barcelona-Sants'],
    ['pl catalunya', 'Barcelona Plaça de Catalunya'],
    ['Plaza Cataluña', 'Barcelona Plaça de Catalunya'],
    ['passeig de gracia', 'Barcelona-Passeig de Gràcia'],
    ['Paseo de Gracia', 'Barcelona-Passeig de Gràcia'],
    ['clot', 'Barcelona El Clot'],
    ['estacion de francia', 'Barcelona Estació de França'],
    ['aeropuerto', 'El Prat Aeroport'],
    ['castelldefels', 'Castelldefels'],
    ['castelldefells', 'Castelldefels'],
    ['universidad cerdanyola', 'Cerdanyola Universitat'],
    ['vilanova', 'Vilanova i la Geltrú'],
  ])('"%s" → %s', (query, expected) => {
    expect(resolve(query)).toBe(expected);
  });

  it('returns null (so the bot asks) when a name is ambiguous or unknown', () => {
    expect(resolve('hospitalet')).toBeNull();
    expect(resolve('granollers')).toBeNull();
    expect(resolve('sabadell')).toBeNull();
    expect(resolve('madrid')).toBeNull();
    expect(findStations(stations, 'granollers').map((m) => m.station.name)).toEqual([
      'Granollers Centre',
      'Granollers-Canovelles',
    ]);
  });
});
