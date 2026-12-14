import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.8";
import { applyMove, createGame, type GameState, type Side } from "../../../src/game/engine.ts";
import { compactBoard, multiplayerView } from "../../../src/multiplayer/privateView.ts";
import { isBrowserApiKey, multiplayerActions, multiplayerDatabaseProtocol, multiplayerProtocol, readMultiplayerRequest } from "../../../src/multiplayer/protocol.ts";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
function browserApiKey() {
  try {
    const named = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}")?.default;
    if (typeof named === "string" && named.startsWith("sb_publishable_") && isBrowserApiKey(named)) return named;
  } catch { /* Local and legacy runtimes may only have the anon key. */ }
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  return isBrowserApiKey(anon) ? anon : undefined;
}

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const issuanceKey = crypto.subtle.importKey(
  "raw", new TextEncoder().encode(serviceKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
);
const issue = async (scope: string, attempt: string) => hex(new Uint8Array(
  await crypto.subtle.sign("HMAC", await issuanceKey, new TextEncoder().encode("fair-seat:" + scope + ":" + attempt)),
));
const code = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), byte => alphabet[byte & 31]).join("");
const reply = (value: object, status = 200) => new Response(JSON.stringify({ ...value, apiProtocol: multiplayerProtocol }), { headers, status });
const denied = () => reply({ error: "Invalid or expired seat credential." }, 401);
const conflict = () => reply({ error: "The room changed. Review the latest position and try again." }, 409);

type Meta = { id: string; code: string | null; topic: string; version: number; status: string; deadline: string;
  winner: Side | null; reason: string | null; draw_offer?: Side | null };
type Room = Meta & { board: GameState; moves?: unknown[] };
const active = (row: Meta) => row.status === "waiting" || row.status === "active";

function snapshot(row: Room, side: Side, timing: Record<string, number>, token?: string) {
  const viewStarted = performance.now();
  const view = multiplayerView(row.board, side, row.status === "active");
  const viewMs = performance.now() - viewStarted;
  return reply({
    gameId: row.id, joinCode: row.code, topic: row.topic, stateVersion: row.version,
    deadline: row.deadline, side, ...(token ? { token } : {}),
    ...view,
    status: row.status, winner: row.winner, reason: row.reason,
    drawOffer: active(row) ? row.draw_offer : null, moves: row.moves ?? [], timing: { ...timing, viewMs, edgeMs: timing.edgeMs + viewMs },
  });
}

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

Deno.serve(async request => {
  const started = performance.now();
  const timing = (stage: Record<string, number> = {}) => ({ ...stage, edgeMs: performance.now() - started });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply({ error: "Use POST." }, 405);
  const body = await readMultiplayerRequest(request);
  if (!body) return reply({ error: "Invalid multiplayer request." }, 400);
  try {
    if (body.action === "health") {
      const databaseProtocol = await rpc("fair_protocol_health", {}).catch(() => null);
      return reply({ databaseProtocol, ready: databaseProtocol === multiplayerDatabaseProtocol, actions: multiplayerActions, browserKey: browserApiKey() });
    }
    if (body.action === "create" || body.action === "join") {
      // The global bucket bounds database work even if a proxy header is spoofable.
      const scope = body.action;
      const ip = (request.headers.get("x-forwarded-for") ?? "").split(",").at(-1)?.trim() || "unknown";
      const ipScope = `${scope}:${await hash(ip.slice(0, 128))}`;
      if (!await rpc("fair_limit", { p_scope: scope, p_limit: 120 }) ||
          !await rpc("fair_limit", { p_scope: ipScope, p_limit: scope === "create" ? 8 : 15 })) {
        return reply({ error: "Too many room requests. Try again in a minute." }, 429);
      }
      const credential = await issue(body.action === "join" ? "join:" + body.joinCode : "create", body.attempt);
      const digest = await hash(credential);
      const openSnapshot = async (row: Room, side: Side) => {
        if (row.version > 1) {
          const current = await rpc("fair_read", { p_id: row.id, p_hash: digest, p_since: null }) as Room | null;
          return current ? snapshot(current, side, timing(), credential) : denied();
        }
        return snapshot(row, side, timing(), credential);
      };
      if (body.action === "join") {
        const row = await rpc("fair_join", { p_code: body.joinCode, p_hash: digest }) as Room | null;
        return row?.id ? await openSnapshot(row, "black") : reply({ error: "Room unavailable." }, 404);
      }
      const board = compactBoard(createGame());
      for (let attempt = 0; attempt < 4; attempt++) {
        const row = await rpc("fair_create", { p_code: code(), p_hash: digest, p_board: board }) as Room | null;
        if (row?.id) return await openSnapshot(row, "white");
      }
      return reply({ error: "Could not reserve a room. Try again." }, 503);
    }

    const digest = await hash(body.token);
    const credentials = { p_id: body.gameId, p_hash: digest };
    const read = async (since?: number) => {
      let row = await rpc("fair_read", { ...credentials, p_since: since ?? null });
      if (row && !row.unchanged && active(row) && Date.parse(row.deadline) <= Date.now()) {
        await rpc("fair_expire", { p_id: body.gameId });
        row = await rpc("fair_read", { ...credentials, p_since: since ?? null });
      }
      return row as (Room & { side: Side; unchanged?: true }) | null;
    };
    if (body.action === "state") {
      const row = await read(body.knownVersion);
      if (!row) return denied();
      return row.unchanged ? reply({ unchanged: true, stateVersion: row.version }) : snapshot(row, row.side, timing());
    }

    const prepareStarted = performance.now();
    const row = await rpc("fair_prepare", credentials) as (Room & { side: Side; limited?: true }) | null;
    const prepareMs = performance.now() - prepareStarted;
    if (!row) return denied();
    if (row.limited) return reply({ error: "Too many match requests. Try again in a minute." }, 429);
    const refereeStarted = performance.now();
    let next: GameState | undefined;
    if (body.action === "move" && row.version === body.expectedVersion) {
      if (row.status !== "active" || row.board.turn !== row.side) return conflict();
      next = applyMove(row.board, body.move) ?? undefined;
      if (!next || next.lastMove?.promotion !== body.move.promotion) return reply({ error: "Illegal move or promotion." }, 422);
      next = compactBoard(next);
    }
    const refereeMs = performance.now() - refereeStarted;
    const commitStarted = performance.now();
    const result = await rpc("fair_commit_v2", {
      ...credentials, p_request: body.requestId, p_version: body.expectedVersion,
      p_intent: body.action === "move" ? body.move : { action: body.action },
      p_board: next ?? null, p_winner: next?.winner ?? null, p_reason: next?.reason ?? null,
    });
    const stages = { prepareMs, refereeMs, commitMs: performance.now() - commitStarted };
    if (result.result === "retry") {
      const current = await read(body.expectedVersion);
      return current ? snapshot(current, current.side, timing(stages)) : denied();
    }
    if (result.result !== "ok") return result.result === "unauthorized" ? denied() : conflict();
    return snapshot({ ...result, board: next ?? row.board }, row.side,
      timing({ ...stages, committedAt: result.committedAt }));
  } catch {
    return reply({ error: "Multiplayer is temporarily unavailable." }, 503);
  }
});
