import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.8";
import { applyMove, createGame, type GameState, type Side } from "../../../src/game/engine.ts";
import { compactBoard, multiplayerView } from "../../../src/multiplayer/privateView.ts";
import { readMultiplayerRequest } from "../../../src/multiplayer/protocol.ts";

const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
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
const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { headers, status });
const denied = () => reply({ error: "Invalid or expired seat credential." }, 401);
const conflict = () => reply({ error: "The room changed. Review the latest position and try again." }, 409);

type Meta = { id: string; code: string | null; topic: string; version: number; status: string; deadline: string; winner: Side | null; reason: string | null };
type Room = Meta & { board: GameState };
const meta = "id,code,topic,version,status,deadline,winner,reason";
const active = (row: Meta) => row.status === "waiting" || row.status === "active";

function snapshot(row: Room, side: Side, token?: string) {

  return reply({
    gameId: row.id, joinCode: row.code, topic: row.topic, stateVersion: row.version,
    deadline: row.deadline, side, ...(token ? { token } : {}),
    ...multiplayerView(row.board, side, row.status === "active"),
    status: row.status, winner: row.winner, reason: row.reason,
  });
}

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

async function lookup(gameId: string, digest: string, columns: string) {
  const { data, error } = await admin.from("fair_rooms")
    .select(columns + ",white_hash").eq("id", gameId)
    .or(`white_hash.eq.${digest},black_hash.eq.${digest}`).maybeSingle();
  if (error) throw error;
  if (!data) return;
  const { white_hash, ...row } = data as unknown as Room & { white_hash: string };
  return { row, side: (white_hash === digest ? "white" : "black") as Side };
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply({ error: "Use POST." }, 405);
  const body = await readMultiplayerRequest(request);
  if (!body) return reply({ error: "Invalid multiplayer request." }, 400);
  try {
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
      if (body.action === "join") {
        const row = await rpc("fair_join", { p_code: body.joinCode, p_hash: digest }) as Room | null;
        return row?.id ? snapshot(row, "black", credential) : reply({ error: "Room unavailable." }, 404);
      }
      const board = compactBoard(createGame());
      for (let attempt = 0; attempt < 4; attempt++) {
        const row = await rpc("fair_create", { p_code: code(), p_hash: digest, p_board: board }) as Room | null;
        if (row?.id) return snapshot(row, "white", credential);
      }
      return reply({ error: "Could not reserve a room. Try again." }, 503);
    }

    const digest = await hash(body.token);
    const fresh = async (columns: string) => {
      let match = await lookup(body.gameId, digest, columns);
      if (match && active(match.row) && Date.parse(match.row.deadline) <= Date.now()) {
        await rpc("fair_expire", { p_id: body.gameId });
        match = await lookup(body.gameId, digest, columns);
      }
      return match;
    };
    if (body.action === "state") {
      const match = await fresh(meta);
      if (!match) return denied();
      if (match.row.version === body.knownVersion) return reply({ unchanged: true, stateVersion: match.row.version });
      const full = await fresh(meta + ",board");
      return full ? snapshot(full.row, full.side) : denied();
    }

    const match = await fresh(meta + ",board");
    if (!match) return denied();
    const { row, side } = match;
    if (!await rpc("fair_limit", { p_scope: "seat:" + digest, p_limit: 60 })) {
      return reply({ error: "Too many move requests. Try again in a minute." }, 429);
    }
    let next: GameState | undefined;
    if (body.action === "move" && row.version === body.expectedVersion) {
      if (row.status !== "active" || row.board.turn !== side) return conflict();
      next = applyMove(row.board, body.move) ?? undefined;
      if (!next || next.lastMove?.promotion !== body.move.promotion) return reply({ error: "Illegal move or promotion." }, 422);
      next = compactBoard(next);
    }
    const result = await rpc("fair_commit", {
      p_id: body.gameId, p_hash: digest, p_request: body.requestId, p_version: body.expectedVersion,
      p_intent: body.action === "move" ? body.move : { action: "resign" },
      p_board: next ?? null, p_winner: next?.winner ?? null, p_reason: next?.reason ?? null,
    });
    if (result !== "ok") return result === "unauthorized" ? denied() : conflict();
    const committed = await lookup(body.gameId, digest, meta);
    if (!committed) return denied();
    if (row.version === body.expectedVersion && committed.row.version === body.expectedVersion + 1) {
      return snapshot({ ...committed.row, board: next ?? row.board }, side);
    }
    const current = await lookup(body.gameId, digest, meta + ",board");
    return current ? snapshot(current.row, current.side) : denied();
  } catch {
    return reply({ error: "Multiplayer is temporarily unavailable." }, 503);
  }
});
