local B = VibeModDev
if B.stop then B.stop() end
local P = B.protocol
local prefix = "vibemod_dev."
local ready = IsValid(LocalPlayer())
local session
local seq = 0
local dropped = 0
local lease_until = 0
local bucket = {}
local instance = tostring(os.time()) .. "-" .. tostring(math.floor(SysTime() * 1000000))

local function active()
    return ready and session ~= nil and SysTime() < lease_until
end

local function send(kind, operation_id)
    if not active() then return end
    seq = seq + 1
    if not P.take(bucket, SysTime(), 1, 4) then dropped = dropped + 1; return end
    local json = util.TableToJSON({ version = P.version, session = session,
        client_instance = instance, seq = seq, kind = kind, revision = P.revision,
        observed_at = os.time(), dropped = dropped, operation_id = operation_id }, false)
    if not json or #json > P.max_net_bytes then dropped = dropped + 1; return end
    net.Start(P.event_net)
    net.WriteString(json)
    net.SendToServer()
end

local function heartbeat()
    if not active() then
        timer.Remove(prefix .. "client_heartbeat")
        session = nil
        return
    end
    send("heartbeat")
end

local function start()
    if not active() then return end
    send("hello")
    timer.Create(prefix .. "client_heartbeat", P.heartbeat_seconds, 0, heartbeat)
end

local last_marker = -100
local function marker(operation_id)
    if not active() or SysTime() - last_marker < 5 then return end
    last_marker = SysTime()
    operation_id = operation_id or (instance .. "-local-" .. (seq + 1))
    send("marker_intent", operation_id)
    error("VIBEMOD_DEV_CLIENT_MARKER revision=" .. P.revision .. " operation=" .. operation_id)
end

hook.Add("InitPostEntity", prefix .. "ready", function()
    ready = true
    start()
end)

net.Receive(P.control_net, function(bits)
    if bits < 16 or bits > 4096 then return end
    local raw = net.ReadString()
    if #raw > 511 then return end
    local ok, message = pcall(util.JSONToTable, raw)
    if not ok or type(message) ~= "table" or message.version ~= P.version
        or not P.token(message.session, 96) then return end
    if message.op == "disable" then
        if session == message.session then
            session = nil
            timer.Remove(prefix .. "client_heartbeat")
        end
        return
    end
    if message.op == "enable" then
        local changed = session ~= message.session or not active()
        session = message.session
        lease_until = SysTime() + 35
        if changed then start() end
    elseif active() and session == message.session then
        if not P.token(message.operation_id, 96) then return end
        if message.op == "heartbeat" then
            send("heartbeat", message.operation_id)
        elseif message.op == "test_error" then
            marker(message.operation_id)
        end
    end
end)

concommand.Add("vibemod_dev_heartbeat_cl", function() send("heartbeat") end)
concommand.Add("vibemod_dev_test_error_cl", function() marker() end)
B.stop = function()
    timer.Remove(prefix .. "client_heartbeat")
    hook.Remove("InitPostEntity", prefix .. "ready")
    concommand.Remove("vibemod_dev_heartbeat_cl")
    concommand.Remove("vibemod_dev_test_error_cl")
    net.Receive(P.control_net, function() end)
    session = nil
end
