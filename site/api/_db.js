// Counts for the website, kept in Redis. Nothing personal is stored: a visit or an app open
// sends only a random id made in the browser, and unique ids are counted with HyperLogLog,
// which keeps no list of them.
import {createClient} from 'redis';

let client;
export const db = () => client ??= createClient({url: process.env.REDIS_URL, socket: {connectTimeout: 4000}})
  .on('error', () => { client = undefined; }).connect();

// Daily counts use the UTC date, and each day's keys are dropped after 400 days.
export const DAYS = 14, KEEP = 400 * 86400;
export const day = (ago = 0) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
export const key = (d, what) => `aergia:d:${d}:${what}`;

export async function totals(r) {
  const dates = Array.from({length: DAYS}, (_, i) => day(DAYS - 1 - i));
  const [visits, visitors, users, opens, ...daily] = await Promise.all([
    r.get('aergia:visits'), r.pfCount('aergia:visitors'), r.pfCount('aergia:users'), r.get('aergia:opens'),
    ...dates.flatMap(d => [r.get(key(d, 'visits')), r.pfCount(key(d, 'visitors')), r.pfCount(key(d, 'users'))])]);
  const days = dates.map((d, i) => ({day: d, visits: Number(daily[i * 3]) || 0, visitors: daily[i * 3 + 1], users: daily[i * 3 + 2]}));
  const {day: _, ...today} = days.at(-1);
  return {visits: Number(visits) || 0, visitors, users, opens: Number(opens) || 0, today, days};
}

export function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
}
