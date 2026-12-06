local P = dofile("bridge/vibemod_dev/lua/vibemod_dev/sh_protocol.lua")
local checks = 0
local function check(value, label)
    checks = checks + 1
    assert(value, label)
end
local function event(overrides)
    local result = { version = 1, session = "server-1", client_instance = "client-1",
        seq = 1, kind = "hello", revision = "bridge-smoke-v1", observed_at = 1700000000,
        dropped = 0 }
    for key, value in pairs(overrides or {}) do result[key] = value end
    return result
end

check(P.validate_event(event()), "valid hello")
for _, bad in ipairs({ {}, false, "json", 1 }) do
    check(not P.validate_event(bad), "reject non-envelope")
end
for _, patch in ipairs({
    { version = 2 }, { kind = "eval" }, { kind = {} }, { kind = false },
    { seq = 0 }, { seq = 1.5 }, { seq = 0 / 0 }, { seq = math.huge },
    { session = "../config" }, { revision = string.rep("x", 129) },
    { observed_at = -1 }, { dropped = "0" }, { player_id = "spoof" },
    { source = "server.OnLuaError" }, { task_id = "spoof" }, { payload = {} },
    { kind = "marker_intent" }, { operation_id = "../bad" }
}) do
    check(not P.validate_event(event(patch)), "reject malformed/untrusted fields")
end
check(P.validate_event(event({ kind = "marker_intent", operation_id = "op-1" })), "fixed marker")
local client = {}
local accepted, reason = P.accept_event(client, event({ session = "stale" }), "server-1")
check(not accepted and reason == "stale_session" and client.seq == nil, "stale doesn't mutate")
accepted, reason = P.accept_event(client, event({ kind = "heartbeat" }), "server-1")
check(not accepted and reason == "missing_hello", "hello before heartbeat")
check(P.accept_event(client, event(), "server-1"), "accept initial hello")
accepted, reason = P.accept_event(client, event(), "server-1")
check(not accepted and reason == "client_sequence", "replay rejected")
check(P.accept_event(client, event({ seq = 3, kind = "heartbeat" }), "server-1"), "gaps are allowed")
accepted, reason = P.accept_event(client, event({ seq = 2 }), "server-1")
check(not accepted and reason == "client_sequence", "out of order rejected")
check(P.accept_event(client, event({ client_instance = "client-2" }), "server-1"), "refresh hello")
local bucket = {}
for _ = 1, 6 do check(P.take(bucket, 100, 1, 6), "burst budget") end
check(not P.take(bucket, 100, 1, 6), "burst limited")
check(not P.take(bucket, 99, 1, 6), "clock reversal gives no refill")
check(P.take(bucket, 101, 1, 6), "one-second refill")
local queue = {}
for i = 1, P.max_queue do check(P.push(queue, i, P.max_queue), "bounded enqueue") end
check(not P.push(queue, "overflow", P.max_queue), "overflow rejected")
check(#queue == P.max_queue and queue[1] == 1, "unread records retained")
print("PASS " .. checks .. " pure protocol/buffer checks (NOT GMod runtime tests)")
