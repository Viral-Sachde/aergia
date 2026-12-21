// GET: the totals, today and the last 14 days. POST {kind: "visit" | "use", id}: count one website visit or one app open.
import {db, totals, cors, day, key, KEEP} from './_db.js';

const ID = /^[a-z0-9]{16,40}$/;

export default async function handler(req, res) {
  cors(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({error: 'GET or POST'});
  try {
    const r = await db();
    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') try { body = JSON.parse(body); } catch { body = {}; }
      const {kind, id} = body || {};
      if (!ID.test(String(id)) || (kind !== 'visit' && kind !== 'use')) return res.status(400).json({error: 'kind must be visit or use, with a random id'});
      const d = day();
      if (kind === 'visit') await r.multi().incr('aergia:visits').pfAdd('aergia:visitors', id)
        .incr(key(d, 'visits')).expire(key(d, 'visits'), KEEP).pfAdd(key(d, 'visitors'), id).expire(key(d, 'visitors'), KEEP).exec();
      else await r.multi().incr('aergia:opens').pfAdd('aergia:users', id).pfAdd(key(d, 'users'), id).expire(key(d, 'users'), KEEP).exec();
    }
    res.status(200).json(await totals(r));
  } catch {
    res.status(503).json({error: 'The counter is resting. Try again soon.'});
  }
}
