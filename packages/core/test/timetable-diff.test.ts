import { describe, expect, it } from 'vitest';
import {
  changeForTrip,
  createTimetableBuilder,
  diffTimetables,
  usualTrainOn,
  type Timetable,
} from '../src/index.ts';

// Train 25484 (R2S) runs Castelldefels → Gavà → Sants on 4, 5 and 6 Dec. In the new file, works
// make it start at Gavà on the 5th and 6th; train 25490 appears on the 6th; 7 Dec is new data.
const CALENDAR = `service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
5137V,0,0,0,0,1,0,0,20261204,20261204
5138S,0,0,0,0,0,1,0,20261205,20261205
5139D,0,0,0,0,0,0,1,20261206,20261206
5140L,1,0,0,0,0,0,0,20261207,20261207
`;
const STOPS = `stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding
71705,Castelldefels,0,0,1
71706,Gavà,0,0,1
71801,Barcelona-Sants,0,0,1
`;
const normal = (svc: string, train = '25484') =>
  [
    `${svc}${train}R2S,09:25:00,09:25:00,71705,1`,
    `${svc}${train}R2S,09:29:00,09:29:00,71706,2`,
    `${svc}${train}R2S,09:50:00,09:50:00,71801,3`,
  ].join('\n');
const fromGava = (svc: string) =>
  [`${svc}25484R2S,09:29:00,09:29:00,71706,1`, `${svc}25484R2S,09:50:00,09:50:00,71801,2`].join(
    '\n',
  );

function build(services: string[], stopTimes: string, route = '51T0007R2S,R2S,x,2,x,x'): Timetable {
  const b = createTimetableBuilder();
  b.routes(`route_id,route_short_name,route_long_name,route_type,route_color,route_text_color
${route}
`);
  b.calendar(CALENDAR);
  b.stops(STOPS);
  b.trips(
    'route_id,service_id,trip_id\n' +
      services.map((t) => `${route.split(',')[0]},${t.slice(0, 5)},${t}`).join('\n'),
  );
  b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
  for (const line of stopTimes.split('\n')) b.stopTimeLine(line);
  return b.build();
}

const yesterday = build(
  ['5137V25484R2S', '5138S25484R2S', '5139D25484R2S'],
  [normal('5137V'), normal('5138S'), normal('5139D')].join('\n'),
);
const today = build(
  ['5137V25484R2S', '5138S25484R2S', '5139D25484R2S', '5139D25490R2S', '5140L25484R2S'],
  [
    normal('5137V'),
    fromGava('5138S'),
    fromGava('5139D'),
    normal('5139D', '25490'),
    normal('5140L'),
  ].join('\n'),
);

describe('daily timetable comparison', () => {
  const changes = diffTimetables(yesterday, today, { fromDate: '20261204' });

  it('groups a variant switch over consecutive dates into one change', () => {
    expect(changes.map((c) => [c.kind, c.trainNumber, c.dates])).toEqual([
      ['changed', '25484', ['20261205', '20261206']],
      ['added', '25490', ['20261206']],
    ]);
  });

  it('ignores the date Renfe appended (new data, not a change) and dates before fromDate', () => {
    expect(changes.flatMap((c) => c.dates)).not.toContain('20261207');
    expect(diffTimetables(yesterday, today, { fromDate: '20261206' })[0]?.dates).toEqual([
      '20261206',
    ]);
  });

  it('tells each commuter what it means for their section, or nothing', () => {
    const [changed, added] = changes;
    expect(changeForTrip(changed!, '71705', '71801')).toEqual({ kind: 'no_longer_serves' });
    expect(changeForTrip(changed!, '71706', '71801')).toEqual({ kind: 'unaffected' });
    expect(changeForTrip(added!, '71705', '71801')).toEqual({ kind: 'new_option' });
  });

  it('reports no changes between identical files', () => {
    expect(diffTimetables(today, today, { fromDate: '20261204' })).toEqual([]);
  });

  it('a train that only changes line label (R2S → R2) is not a change; a moved one still is (F37)', () => {
    const relabel = (tt: string) => tt.replaceAll('R2S', 'R2');
    const asR2 = (services: string[], stopTimes: string) =>
      build(services.map(relabel), relabel(stopTimes), '51T0013R2,R2,x,2,x,x');
    const svc = ['5137V25484R2S', '5138S25484R2S', '5139D25484R2S'];
    const same = asR2(svc, [normal('5137V'), normal('5138S'), normal('5139D')].join('\n'));
    expect(diffTimetables(yesterday, same, { fromDate: '20261204' })).toEqual([]);
    const moved = asR2(svc, [normal('5137V'), fromGava('5138S'), normal('5139D')].join('\n'));
    expect(
      diffTimetables(yesterday, moved, { fromDate: '20261204' }).map((c) => [
        c.kind,
        c.line,
        c.dates,
      ]),
    ).toEqual([
      ['added', 'R2', ['20261205']],
      ['removed', 'R2S', ['20261205']],
    ]);
  });

  it('the saved R2S train relabelled as R2 is still the usual train, not a substitute (F37)', () => {
    const relabel = (tt: string) => tt.replaceAll('R2S', 'R2');
    const svc = ['5137V25484R2S', '5138S25484R2S', '5139D25484R2S'];
    const asR2 = build(
      svc.map(relabel),
      relabel([normal('5137V'), normal('5138S'), normal('5139D')].join('\n')),
      '51T0013R2,R2,x,2,x,x',
    );
    const commute = {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '25484',
      departureMin: 9 * 60 + 25,
      weekdays: 127,
      watchBeforeMin: 60,
    };
    expect(usualTrainOn(asR2, commute, '20261204')).toMatchObject({
      match: 'usual',
      departure: { trip: { line: 'R2', trainNumber: '25484' } },
    });
  });
});
