/**
 * Worker entry: loads the static GTFS off the main thread, under its own memory limits, and
 * sends the timetable back (Maps, Sets and shared references survive structured cloning).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { getNetwork } from '@rodalies-radar/core';
import { loadTimetable } from './gtfs.ts';

const { zipPath, networkId } = workerData as { zipPath: string; networkId: string };
const timetable = await loadTimetable(zipPath, getNetwork(networkId));
parentPort!.postMessage(timetable);
