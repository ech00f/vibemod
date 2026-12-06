local B = VibeModDev
if B.stop then B.stop() end
local P = B.protocol
local prefix = "vibemod_dev."
local root = "vibemod/dev/spool"
local config_path = "vibemod/dev/config.json"
local enabled = CreateConVar("vibemod_dev_enabled", "0", 0,
    "Explicit dev bridge opt-in; also requires local dev/staging config.", 0, 1)
local state = { active = false, queue = {}, seq = 0, batch_seq = 0,
    dropped = {}, clients = {}, global_bucket = {} }
local config = {}
local hooks = { OnLuaError = "errors", OnClientLuaError = "client_errors",
    PlayerDisconnected = "disconnect", ShutDown = "shutdown" }
local commands = { "vibemod_dev_reload", "vibemod_dev_status",
    "vibemod_dev_flush", "vibemod_dev_heartbeat", "vibemod_dev_test_error",
    "vibemod_dev_client_heartbeat", "vibemod_dev_client_test_error" }
local context_fields = { "project_id", "target_id", "task_id", "run_id",
    "instance_generation", "source_revision" }

local function drop(reason, count)
    state.dropped[reason] = (state.dropped[reason] or 0) + (count or 1)
end

local function authorized(ply)
    if not IsValid(ply) or not ply:IsPlayer() or ply:IsBot() then return false end
    local id = ply:SteamID64()
    for _, allowed in ipairs(config.authorized_dev_steamids or {}) do
        if allowed == id then return true end
    end
    return false
end

local function actor(ply)
    if not IsValid(ply) or not ply:IsPlayer() then return nil end
    return { steam_id64 = ply:SteamID64(), user_id = ply:UserID() }
end

local function record(source, realm, kind, payload, ply)
    if not state.active then return end
    state.seq = state.seq + 1
    if not P.take(state.global_bucket, SysTime(), 20, 40) then
        drop("event_rate")
        return
    end
    local event = {
        schema_version = P.version,
        id = state.session .. ":" .. state.seq,
        bridge_session = state.session, seq = state.seq,
        source = source, realm = realm, kind = kind,
        observed_at = os.time(), received_at = os.time(),
        bridge_revision = P.revision, actor = actor(ply), payload = payload
    }
    for _, key in ipairs(context_fields) do event[key] = config[key] end
    if not P.push(state.queue, event, P.max_queue) then drop("queue_full") end
end

local function flush()
    if not state.active or #state.queue == 0 then return end
    local files = file.Find(root .. "/batch-*.json", "DATA") or {}
    if #files >= P.max_files then
        drop("spool_full", #state.queue)
        state.queue = {}
        return
    end
    local events = {}
    for i = 1, math.min(#state.queue, P.max_batch_events) do
        events[i] = state.queue[i]
    end
    local batch = {
        schema_version = P.version, bridge_session = state.session,
        delivery = "best_effort", batch_seq = state.batch_seq + 1,
        dropped = state.dropped, events = events
    }
    local ok, json = pcall(util.TableToJSON, batch, false)
    if not ok or type(json) ~= "string" or #json > P.max_batch_bytes then
        drop("serialization", #events)
    else
        local pending = root .. "/pending.txt"
        local ready = root .. "/batch-" .. state.session .. "-"
            .. string.format("%08d", batch.batch_seq) .. ".json"
        -- One bounded staging file; workers consume only batch-*.json.
        local wrote = file.Write(pending, json)
        if wrote == false or file.Size(pending, "DATA") ~= #json
            or not file.Rename(pending, ready) then
            drop("write_failed", #events)
        else
            state.batch_seq = batch.batch_seq
        end
    end
    for _ = 1, #events do table.remove(state.queue, 1) end
end

local function control(ply, op, operation_id)
    net.Start(P.control_net)
    net.WriteString(util.TableToJSON({ version = P.version, op = op,
        session = state.session, operation_id = operation_id }, false))
    net.Send(ply)
end

local function announce()
    for _, ply in ipairs(player.GetHumans()) do
        if authorized(ply) then control(ply, "enable") end
    end
end

local function heartbeat()
    record("server.bridge", "server", "heartbeat", {
        revision = P.revision, map = game.GetMap(), dropped = state.dropped
    })
    announce()
end

local function error_payload(message, stack, name, id, reported_realm)
    local frames = {}
    if type(stack) == "table" then
        for i = 1, math.min(#stack, 8) do
            local frame = stack[i]
            if type(frame) == "table" then
                frames[#frames + 1] = {
                    file = P.text(frame.File, 256),
                    line = type(frame.Line) == "number" and frame.Line or nil,
                    ["function"] = P.text(frame.Function, 128)
                }
            end
        end
    end
    return { message = P.text(message, 2048), stack = frames,
        stack_empty = #frames == 0, stack_truncated = type(stack) == "table" and #stack > 8,
        message_truncated = type(message) == "string" and #message > 2048,
        addon = P.text(name, 128), addon_id = P.text(id, 32),
        reported_realm = P.text(reported_realm, 16) }
end

local function deactivate()
    if state.active then
        while #state.queue > 0 do flush() end
        for _, ply in ipairs(player.GetHumans()) do
            if authorized(ply) then control(ply, "disable") end
        end
    end
    state.active = false
    for event, suffix in pairs(hooks) do hook.Remove(event, prefix .. suffix) end
    timer.Remove(prefix .. "heartbeat")
    timer.Remove(prefix .. "flush")
end

local function reload()
    deactivate()
    config = {}
    if file.Size(config_path, "DATA") > 8192 then return end
    local raw = file.Read(config_path, "DATA")
    if not raw then return end
    local ok, parsed = pcall(util.JSONToTable, raw)
    if not ok or type(parsed) ~= "table" then return end
    if parsed.environment ~= "dev" and parsed.environment ~= "staging" then return end
    if parsed.enabled ~= true and not enabled:GetBool() then return end
    for _, key in ipairs(context_fields) do
        if parsed[key] ~= nil then
            if not P.token(parsed[key], 128) then return end
            config[key] = parsed[key]
        end
    end
    config.authorized_dev_steamids = {}
    if parsed.authorized_dev_steamids ~= nil then
        if type(parsed.authorized_dev_steamids) ~= "table"
            or #parsed.authorized_dev_steamids > 16 then return end
        for _, id in ipairs(parsed.authorized_dev_steamids) do
            if type(id) ~= "string" or #id ~= 17 or not string.match(id, "^%d+$") then return end
            table.insert(config.authorized_dev_steamids, id)
        end
    end
    VibeModDevEpoch = (VibeModDevEpoch or 0) + 1
    state = { active = true, queue = {}, seq = 0, batch_seq = 0, dropped = {},
        clients = {}, global_bucket = {}, session = tostring(os.time()) .. "-"
            .. tostring(math.floor(SysTime() * 1000)) .. "-" .. VibeModDevEpoch }
    file.CreateDir(root)
    util.AddNetworkString(P.event_net)
    util.AddNetworkString(P.control_net)
    hook.Add("OnLuaError", prefix .. "errors", function(message, realm, stack, name, id)
        record("server.OnLuaError", "server", "lua_error",
            error_payload(message, stack, name, id, realm))
    end)
    hook.Add("OnClientLuaError", prefix .. "client_errors", function(message, ply, stack, name)
        record("server.OnClientLuaError", "client", "lua_error",
            error_payload(message, stack, name, nil, "client"), ply)
    end)
    hook.Add("PlayerDisconnected", prefix .. "disconnect", function(ply)
        state.clients[ply] = nil
    end)
    hook.Add("ShutDown", prefix .. "shutdown", deactivate)
    timer.Create(prefix .. "heartbeat", P.heartbeat_seconds, 0, heartbeat)
    timer.Create(prefix .. "flush", 2, 0, flush)
    record("server.bridge", "server", "revision", { revision = P.revision })
    heartbeat()
end

net.Receive(P.event_net, function(bits, ply)
    if not state.active then return end
    if not authorized(ply) then drop("unauthorized"); return end
    local client = state.clients[ply]
    if not client then client = {}; state.clients[ply] = client end
    if not P.take(client, SysTime(), 1, 6) then drop("client_rate"); return end
    if bits < 16 or bits > (P.max_net_bytes + 1) * 8 then drop("net_size"); return end
    local raw = net.ReadString()
    if type(raw) ~= "string" or #raw > P.max_net_bytes then drop("net_size"); return end
    local ok, event = pcall(util.JSONToTable, raw)
    if not ok then drop("net_schema"); return end
    local accepted, reason = P.accept_event(client, event, state.session)
    if not accepted then drop(reason); return end
    record("client_reported.net", "client", event.kind, event, ply)
end)

local function console_only(ply)
    return not IsValid(ply)
end

concommand.Add("vibemod_dev_reload", function(ply)
    if not console_only(ply) then return end
    reload()
    print("[vibemod_dev] active=" .. tostring(state.active))
end)
concommand.Add("vibemod_dev_status", function(ply)
    if not console_only(ply) then return end
    print("[vibemod_dev] " .. util.TableToJSON({ active = state.active,
        bridge_session = state.session, revision = P.revision, seq = state.seq,
        queued = #state.queue, dropped = state.dropped, delivery = "best_effort" }))
end)
concommand.Add("vibemod_dev_flush", function(ply)
    if console_only(ply) then flush() end
end)
concommand.Add("vibemod_dev_heartbeat", function(ply)
    if console_only(ply) and state.active then heartbeat() end
end)
concommand.Add("vibemod_dev_test_error", function(ply)
    if not console_only(ply) or not state.active then return end
    record("server.bridge", "server", "marker_intent", { marker = "VIBEMOD_DEV_SERVER_MARKER" })
    error("VIBEMOD_DEV_SERVER_MARKER revision=" .. P.revision)
end)

local function client_command(ply, args, op)
    if not console_only(ply) or not state.active then return end
    local id = args[1]
    if type(id) ~= "string" or #id ~= 17 then return end
    for _, target in ipairs(player.GetHumans()) do
        if target:SteamID64() == id and authorized(target) then
            local operation_id = state.session .. "-op-" .. (state.seq + 1)
            record("server.bridge", "server", "client_request", {
                operation_id = operation_id, op = op }, target)
            control(target, op, operation_id)
            return
        end
    end
    print("[vibemod_dev] target is not connected/authorized")
end
concommand.Add("vibemod_dev_client_heartbeat", function(ply, _, args)
    client_command(ply, args, "heartbeat")
end)
concommand.Add("vibemod_dev_client_test_error", function(ply, _, args)
    client_command(ply, args, "test_error")
end)

cvars.AddChangeCallback("vibemod_dev_enabled", reload, prefix .. "enabled")
B.stop = function()
    deactivate()
    cvars.RemoveChangeCallback("vibemod_dev_enabled", prefix .. "enabled")
    for _, name in ipairs(commands) do concommand.Remove(name) end
    net.Receive(P.event_net, function() end)
end
reload()
