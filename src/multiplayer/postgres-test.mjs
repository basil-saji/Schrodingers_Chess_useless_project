import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './.validation/node_modules/@electric-sql/pglite/dist/index.js';

// Real PostgreSQL executed locally in WASM. The cron and Realtime service hooks
// are stand-ins; deployed-test.mjs exercises actual delivery and public ACLs.
const db = new PGlite();
const migration = await readFile(new URL('../../supabase/migrations/20261214000100_fair_multiplayer.sql', import.meta.url), 'utf8');
await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema cron; create function cron.schedule(text, text, text) returns int language sql as 'select 1';
  create schema realtime; create table realtime.notices(payload jsonb, event text, topic text, private boolean);
  create function realtime.send(jsonb, text, text, boolean) returns void language sql as
    'insert into realtime.notices values ($1, $2, $3, $4)';
`);
await db.exec(migration.replace('create extension if not exists pg_cron;', ''));
const sql = async (text, params) => (await db.query(text, params)).rows;
const board = JSON.stringify({ turn: 'white', status: 'playing' });
const next = JSON.stringify({ turn: 'black', status: 'playing' });
const create = async (code, hash) => (await sql('select * from fair_create($1,$2,$3)', [code, hash, board]))[0];
const white = 'a'.repeat(64);
const black = 'b'.repeat(64);
const game = await create('ABCDE', white);
assert.equal(game.status, 'waiting');
assert.equal(game.white_hash, white);
assert.equal((await create('ZYXWV', white)).id, game.id);
assert.equal((await create('ABCDE', 'collision')).id, null);
const join = hash => sql('select * from fair_join($1,$2)', ['ABCDE', hash]);
assert.equal(await Promise.all([join(black), join('collision')]).then(rows => rows.flat().filter(row => row.id).length), 1);
assert.equal((await join(black))[0].version, 1);

const rid = crypto.randomUUID();
const intent = JSON.stringify({ from: { row: 6, col: 1 }, to: { row: 5, col: 1 } });
const commit = async (hash, id, version, move, replacement) => (await sql(
  'select fair_commit($1,$2,$3,$4,$5,$6,null,null) as result',
  [game.id, hash, id, version, move, replacement],
))[0].result;
assert.equal(await commit('fake', rid, 1, intent, next), 'unauthorized');
assert.equal(await commit(black, rid, 1, intent, next), 'conflict');
assert.equal(await commit(white, crypto.randomUUID(), 2, intent, next), 'conflict');
assert.equal(await commit(white, rid, 1, intent, next), 'ok');
assert.equal(await commit(white, rid, 1, intent, null), 'ok');
assert.equal(await commit(white, rid, 1, '{}', null), 'conflict');
assert.equal(await commit(white, crypto.randomUUID(), 1, intent, next), 'conflict');
const notices = await sql('select * from realtime.notices order by (payload->>\'version\')::int');
assert.deepEqual(notices, [1, 2].map(version => ({
  payload: { version }, event: 'version', topic: 'fair:' + game.topic, private: false,
})));
await db.exec("create or replace function realtime.send(jsonb,text,text,boolean) returns void language plpgsql as 'begin raise exception ''offline''; end'");
assert.equal(await commit(black, crypto.randomUUID(), 2, '{"action":"resign"}', null), 'ok');
assert.deepEqual((await sql('select status, winner, reason, version from fair_rooms where id=$1', [game.id]))[0],
  { status: 'finished', winner: 'white', reason: 'Resignation', version: 3 });

await db.exec('set role anon');
await assert.rejects(sql('select board from fair_rooms'), /permission denied/);
await assert.rejects(sql("select fair_join('ABCDE','fake')"), /permission denied/);
await db.exec('reset role');
assert.deepEqual(await sql("select fair_limit('test',2) as allowed"), [{ allowed: true }]);
assert.deepEqual(await sql("select fair_limit('test',2) as allowed"), [{ allowed: true }]);
assert.deepEqual(await sql("select fair_limit('test',2) as allowed"), [{ allowed: false }]);

const waiting = await create('FGHJK', 'waiting');
const active = await create('LMNPQ', 'active');
await sql("select fair_join('LMNPQ','guest')");
await sql("update fair_rooms set deadline=now()-interval '1 second' where id in ($1,$2)", [waiting.id, active.id]);
assert.equal((await sql("select * from fair_join('FGHJK','too-late')"))[0].id, null);
await db.exec('select fair_cleanup()');
assert.deepEqual((await sql('select status from fair_rooms order by status')).map(row => row.status), ['abandoned', 'expired', 'finished']);
await db.exec("update fair_rooms set deadline=now()-interval '1 second'; select fair_cleanup()");
assert.deepEqual(await sql('select * from fair_receipts'), []);
assert.deepEqual(await sql('select * from fair_rooms'), []);
const legacy = await create('WXYZ2', 'white-v2');
const additive = await readFile(new URL('../../supabase/migrations/20261214000200_fair_match_actions.sql', import.meta.url), 'utf8');
await db.exec(additive);
await sql("select fair_join('WXYZ2','black-v2')");
const mutate = async (seat, version, action, { id = crypto.randomUUID(), board = null, room = legacy.id } = {}) =>
  (await sql('select fair_commit_v2($1,$2,$3,$4,$5,$6,null,null) as r',
    [room, seat, id, version, JSON.stringify(action), board]))[0].r;
const action = (value) => ({ action: value });
const read = async (seat, since) => (await sql('select fair_read($1,$2,$3) as data', [legacy.id, seat, since]))[0].data;
const offerId = crypto.randomUUID();
assert.equal((await mutate('white-v2', 1, action('draw-offer'), { id: offerId })).draw_offer, 'white');
assert.equal((await mutate('white-v2', 1, action('draw-offer'), { id: offerId })).result, 'retry');
assert.equal((await mutate('black-v2', 1, action('draw-offer'))).result, 'conflict');
assert.equal((await mutate('white-v2', 2, action('draw-accept'))).result, 'conflict');
assert.equal((await mutate('black-v2', 2, action('draw-withdraw'))).result, 'conflict');
assert.equal((await mutate('black-v2', 2, action('draw-decline'))).draw_offer, null);
assert.equal((await mutate('black-v2', 3, action('draw-offer'))).draw_offer, 'black');
assert.equal((await mutate('black-v2', 4, action('draw-withdraw'))).draw_offer, null);
assert.equal((await mutate('white-v2', 5, action('draw-offer'))).draw_offer, 'white');
const played = { from: { row: 6, col: 0 }, to: { row: 5, col: 0 }, pieceId: 'white-pawn-0' };
const persisted = JSON.stringify({ ...JSON.parse(next), lastMove: played });
const moveResult = await mutate('white-v2', 6, JSON.parse(intent), { board: persisted });
assert.equal(moveResult.draw_offer, 'white');
assert.deepEqual(moveResult.moves, [played]);
assert(!Object.hasOwn(moveResult, 'board'));
assert.deepEqual((await read('black-v2', 6)).moves, [played]);
assert.deepEqual(await read('black-v2', 7), { unchanged: true, version: 7 });
assert.equal(await read('fake', null), null);
const counter = { ...played, pieceId: 'black-pawn-0' };
assert.equal((await mutate('black-v2', 7, JSON.parse(intent), {
  board: JSON.stringify({ ...JSON.parse(board), lastMove: counter }),
})).draw_offer, null);
assert.equal((await mutate('white-v2', 8, action('draw-offer'))).result, 'ok');
const accepted = await mutate('black-v2', 9, action('draw-accept'));
assert.equal(accepted.winner, null);
assert.equal(accepted.reason, 'Draw by agreement');
assert.equal(accepted.status, 'finished');
assert.deepEqual((await read('white-v2', null)).moves, [played, counter]);
assert.equal((await mutate('white-v2', 10, action('resign'))).result, 'conflict');

for (const [code, player, winner] of [['AAAAA','white','black'], ['BBBBB','black','white']]) {
  const room = await create(code, code + 'white');
  await sql('select fair_join($1,$2)', [code, code + 'black']);
  const result = await mutate(code + player, 1, action('resign'), { room: room.id });
  assert.equal(result.winner, winner);
  assert.equal(result.reason, 'Resignation');
}
const waitingV2 = await create('KKKKK','host');
assert.equal((await mutate('host', 0, action('close'), { room: waitingV2.id })).status, 'abandoned');
assert.equal((await sql("select * from fair_join('KKKKK','late')"))[0].id, null);
await db.exec('set role anon');
await assert.rejects(read('white-v2', 0), /permission denied/);
await db.exec('reset role');
const health = await readFile(new URL('../../supabase/migrations/20261214000300_fair_protocol_health.sql', import.meta.url), 'utf8');
await db.exec(health);
assert.deepEqual(await sql('select fair_protocol_health() as version'), [{ version: 3 }]);
await db.exec('alter table fair_rooms disable trigger fair_version');
assert.deepEqual(await sql('select fair_protocol_health() as version'), [{ version: null }]);
await db.exec('alter table fair_rooms enable trigger fair_version; set role anon');
await assert.rejects(sql('select fair_protocol_health()'), /permission denied/);
await db.exec('reset role');
console.log('PostgreSQL migration, mutations, permissions, and cleanup passed (local PostgreSQL WASM)');
await db.close();
