// A badge for the README, in the format shields.io reads: /api/badge/?show=visits|visitors|users|today
import {db, totals, cors} from './_db.js';

const LABEL = {visits: 'visits', visitors: 'unique visitors', users: 'people sweeping', today: 'visits today'};
const COLOR = {visits: 'bdeefa', visitors: 'd4c6f7', users: 'dcf7a0', today: 'f4f1ea'};

export default async function handler(req, res) {
  cors(res);
  const show = LABEL[req.query.show] ? req.query.show : 'visits';
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300');
  try {
    const t = await totals(await db());
    res.status(200).json({schemaVersion: 1, label: LABEL[show], message: (show === 'today' ? t.today.visits : t[show]).toLocaleString('en-US'), color: COLOR[show], labelColor: '1a1a1a'});
  } catch {
    res.status(200).json({schemaVersion: 1, label: LABEL[show], message: 'resting', color: 'lightgrey', labelColor: '1a1a1a'});
  }
}
