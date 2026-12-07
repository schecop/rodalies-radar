# ADR-0008: Confirm operational notifications with a second read

- **Date:** 2026-12-07
- **Status:** accepted

## Context

A delay warning and a recovery warning arrived 30 seconds apart for the same train. A single feed
reading can produce a short-lived change, and Pablo chose more reliable warnings even when they
arrive later.

## Decision

Keep each potential operational change pending until a subsequent independent read confirms it.
Apply this to train and line alerts, cancellation and restoration, delay thresholds, feed outages
and recovery, timetable changes and the observed passage of a watched train. Persist pending state
across restarts and discard a candidate if the next relevant reading no longer supports it. A delay
notification reports the smaller of the two readings, with times calculated from that delay.
The train and line cards may show the latest reading with a pending-confirmation label.

Record detection at the first reading, so the warning latency includes confirmation time. A stale
feed, missing freshness timestamp or repeated use of the same fetch does not confirm a change. Static timetable
notices and substitute-train warnings wait for the next daily timetable download, including when
that file is unchanged. The card identifies the substitute as pending while waiting.

## Alternatives considered

- Notify on the first reading, which delivers warnings sooner but can repeat contradictory changes.
- Confirm only recoveries, which leaves initial incidents, cancellations and delay increases exposed
  to the same transient readings.

## Consequences

Live warnings take at least one additional successful poll. A feed outage or stale feed can extend
the wait, and a timetable notice can take a day or expire before confirmation. The dashboard should
measure the full delay and real users' feedback should inform future adjustments to the policy.
