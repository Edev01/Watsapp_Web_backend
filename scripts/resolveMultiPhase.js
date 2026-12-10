/**
 * Give every multi-phase property listing one phase.
 * Geocodes the place with Google and keeps the phase ring that contains the pin.
 *
 *   node scripts/resolveMultiPhase.js
 *   node scripts/resolveMultiPhase.js 4
 */
const db = require('../db');
const { needsSinglePhase, resolveMultiPhaseRows } = require('../phaseTerritory');

const userId = Number(process.argv[2] || 4);

async function main() {
  await db.initializeDb();
  const { rows } = await db.query(
    `SELECT n.id, n.area, n.vicinity, n.city, n.location_text, n.street_text, n.place_tags,
            n.phase, n.phase_max, n.phase_marks, n.geo_lat, n.geo_lng, n.is_property
     FROM normalized_messages n
     JOIN whatsapp_messages m ON m.id = n.whatsapp_message_id
     WHERE m.user_id = $1 AND n.is_property IS TRUE`,
    [userId]
  );
  const before = new Map(rows.map((row) => [row.id, {
    phase: row.phase == null ? null : Number(row.phase),
    phase_max: row.phase_max == null ? null : Number(row.phase_max),
    marks: Array.isArray(row.phase_marks) ? row.phase_marks.map(Number).join(',') : ''
  }]));
  const multi = rows.filter((row) => needsSinglePhase(row)).length;
  const summary = await resolveMultiPhaseRows(rows);
  const changed = rows.filter((row) => {
    const prev = before.get(row.id);
    const marks = Array.isArray(row.phase_marks) ? row.phase_marks.map(Number).join(',') : '';
    return prev.phase !== (row.phase == null ? null : Number(row.phase))
      || prev.phase_max !== (row.phase_max == null ? null : Number(row.phase_max))
      || prev.marks !== marks;
  });
  const size = 200;
  for (let i = 0; i < changed.length; i += size) {
    const chunk = changed.slice(i, i + size);
    await db.query(
      `UPDATE normalized_messages AS n
       SET phase = v.phase,
           phase_max = v.phase,
           phase_marks = ARRAY[v.phase]::smallint[],
           geo_lat = v.lat,
           geo_lng = v.lng
       FROM (
         SELECT * FROM unnest($1::int[], $2::smallint[], $3::float8[], $4::float8[])
           AS t(id, phase, lat, lng)
       ) AS v
       WHERE n.id = v.id`,
      [
        chunk.map((row) => row.id),
        chunk.map((row) => Number(row.phase)),
        chunk.map((row) => row.geo_lat == null ? null : Number(row.geo_lat)),
        chunk.map((row) => row.geo_lng == null ? null : Number(row.geo_lng))
      ]
    );
  }
  const left = rows.filter((row) => needsSinglePhase(row)).length;
  console.log(JSON.stringify({
    userId,
    properties: rows.length,
    multiBefore: multi,
    ...summary,
    updated: changed.length,
    multiAfter: left
  }));
  await db.pool.end();
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
