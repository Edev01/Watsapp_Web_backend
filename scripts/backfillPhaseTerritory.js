/**
 * Pin existing property listings for one user inside the saved phase rings.
 * Does not call Google. Default user is 4.
 *
 *   node scripts/backfillPhaseTerritory.js
 *   node scripts/backfillPhaseTerritory.js 4
 */
const db = require('../db');
const { assignTerritory, ensurePhaseStore } = require('../phaseTerritory');

const userId = Number(process.argv[2] || 4);

async function main() {
  await db.initializeDb();
  const postgis = await ensurePhaseStore(db);
  console.log(`[phase] postgis ${postgis ? 'ready' : 'unavailable, phase_marks still saved'}`);
  const { rows } = await db.query(
    `SELECT n.id, n.area, n.vicinity, n.location_text, n.street_text, n.place_tags,
            n.phase, n.phase_max, n.is_property
     FROM normalized_messages n
     JOIN whatsapp_messages m ON m.id = n.whatsapp_message_id
     WHERE m.user_id = $1 AND n.is_property IS TRUE`,
    [userId]
  );
  const ids = [];
  const lats = [];
  const lngs = [];
  const marks = [];
  const counts = new Map();
  for (const row of rows) {
    const assigned = assignTerritory(row);
    ids.push(row.id);
    lats.push(assigned.lat);
    lngs.push(assigned.lng);
    marks.push(assigned.phases.length ? `{${assigned.phases.join(',')}}` : '');
    const label = assigned.phases.length ? assigned.phases.join('+') : 'none';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const size = 400;
  for (let i = 0; i < ids.length; i += size) {
    await db.query(
      `UPDATE normalized_messages n
       SET geo_lat = v.lat,
           geo_lng = v.lng,
           phase_marks = CASE WHEN v.marks = '' THEN NULL ELSE v.marks::smallint[] END
       FROM (
         SELECT unnest($1::int[]) AS id,
                unnest($2::float8[]) AS lat,
                unnest($3::float8[]) AS lng,
                unnest($4::text[]) AS marks
       ) v
       WHERE n.id = v.id`,
      [ids.slice(i, i + size), lats.slice(i, i + size), lngs.slice(i, i + size), marks.slice(i, i + size)]
    );
    console.log(`[phase] updated ${Math.min(i + size, ids.length)} / ${ids.length}`);
  }
  const summary = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  console.log(JSON.stringify({ userId, rows: rows.length, postgis, summary }, null, 2));
  await db.pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
