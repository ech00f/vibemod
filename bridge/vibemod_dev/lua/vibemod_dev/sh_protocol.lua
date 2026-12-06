local P = {
    version = 1,
    revision = "bridge-smoke-v1",
    event_net = "vibemod_dev_event_v1",
    control_net = "vibemod_dev_control_v1",
    max_net_bytes = 2048,
    max_queue = 128,
    max_batch_events = 16,
    max_batch_bytes = 65536,
    max_files = 32,
    heartbeat_seconds = 10
}

function P.text(value, limit)
    if type(value) ~= "string" then return nil end
    return string.sub(value, 1, limit)
end

function P.token(value, limit)
    return type(value) == "string" and #value > 0 and #value <= limit
        and string.match(value, "^[%w_.-]+$") ~= nil
end

function P.integer(value, low, high)
    return type(value) == "number" and value == value and value >= low
        and value <= high and value == math.floor(value)
end

local fields = {
    version = true, session = true, client_instance = true, seq = true,
    kind = true, revision = true, observed_at = true, dropped = true,
    operation_id = true
}
local kinds = { hello = true, heartbeat = true, marker_intent = true }

-- Decode is performed only after the receiver enforces its wire-byte budget.
function P.validate_event(event)
    if type(event) ~= "table" then return false end
    for key in pairs(event) do
        if not fields[key] then return false end
    end
    return event.version == P.version and P.token(event.session, 96)
        and P.token(event.client_instance, 96)
        and P.integer(event.seq, 1, 2147483647)
        and type(event.kind) == "string" and kinds[event.kind] == true
        and P.token(event.revision, 128)
        and P.integer(event.observed_at, 0, 4102444800)
        and P.integer(event.dropped, 0, 2147483647)
        and (event.operation_id == nil or P.token(event.operation_id, 96))
        and (event.kind ~= "marker_intent" or event.operation_id ~= nil)
end

function P.accept_event(client, event, session)
    if not P.validate_event(event) then return false, "net_schema" end
    if event.session ~= session then return false, "stale_session" end
    local previous = client.seq or 0
    if event.client_instance ~= client.instance then
        if event.kind ~= "hello" then return false, "missing_hello" end
        previous = 0
    end
    if event.seq <= previous then return false, "client_sequence" end
    client.instance, client.seq = event.client_instance, event.seq
    return true
end

function P.take(bucket, now, rate, burst)
    bucket.tokens = math.min(burst, (bucket.tokens or burst)
        + math.max(0, now - (bucket.at or now)) * rate)
    bucket.at = math.max(now, bucket.at or now)
    if bucket.tokens < 1 then return false end
    bucket.tokens = bucket.tokens - 1
    return true
end

function P.push(queue, event, limit)
    if #queue >= limit then return false end
    queue[#queue + 1] = event
    return true
end

return P
