if VibeModDev and VibeModDev.stop then VibeModDev.stop() end

if SERVER then
    AddCSLuaFile()
    AddCSLuaFile("vibemod_dev/sh_protocol.lua")
    AddCSLuaFile("vibemod_dev/cl_bridge.lua")
end

local protocol = include("vibemod_dev/sh_protocol.lua")
VibeModDev = { protocol = protocol }
if SERVER then
    include("vibemod_dev/sv_bridge.lua")
else
    include("vibemod_dev/cl_bridge.lua")
end
