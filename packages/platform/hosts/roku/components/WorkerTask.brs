' Generic Task-thread worker.
'
' TypeScript cannot execute inside a SceneGraph Task (the Task thread runs
' BrightScript). The TS side (worker-task.ts) posts { op, ... } and receives
' { ok, result }. Add operations here when the host needs a BrightScript API
' the JavaScript runtime does not expose.

sub init()
    m.top.functionName = "runWorker"
end sub

sub runWorker()
    response = { ok: false, error: "invalid request", result: invalid }
    request = m.top.request

    if request = invalid then
        m.top.response = response
        return
    end if

    op = request.op

    if op = "caption-mode" then
        info = CreateObject("roDeviceInfo")
        response = { ok: true, error: "", result: info.GetCaptionsMode() }
    else if op = "network-info" then
        ' Whether the internet is reachable, and the link: "WiFiConnection",
        ' "WiredConnection", or "" without one.
        try
            info = CreateObject("roDeviceInfo")
            response = { ok: true, error: "", result: { online: info.GetInternetStatus(), connection: info.GetConnectionType() } }
        catch failure
            response = { ok: false, error: "network info: " + failure.message, result: invalid }
        end try
    else if op = "media-capabilities" then
        try
            response = { ok: true, error: "", result: mediaCapabilities() }
        catch failure
            response = { ok: false, error: "media capabilities: " + failure.message, result: invalid }
        end try
    else
        response = { ok: false, error: "unknown op: " + FormatJson(op), result: invalid }
    end if

    m.top.response = response
end sub

' What the device decodes, the DRM systems it has and the HDR formats its
' display takes, one Boolean per key (hosts/roku/media-capabilities.ts reads
' them). A key the firmware gives no Boolean for is left out.
function mediaCapabilities() as Object
    answers = {}
    info = CreateObject("roDeviceInfo")
    for each codec in ["hevc", "vp9", "av1"]
        putAnswer(answers, codec, resultOf(info.CanDecodeVideo({ codec: codec })))
    end for
    for each codec in ["aac", "ac3", "eac3"]
        putAnswer(answers, codec, resultOf(info.CanDecodeAudio({ codec: codec })))
    end for
    drm = info.GetDrmInfoEx()
    if type(drm) = "roAssociativeArray" then
        answers.playready = drm.DoesExist("playready")
        answers.widevine = drm.DoesExist("widevine")
    end if
    display = info.GetDisplayProperties()
    if type(display) = "roAssociativeArray" then
        putAnswer(answers, "hdr10", display.hdr10)
        putAnswer(answers, "dolbyvision", display.dolbyvision)
        putAnswer(answers, "hlg", display.hlg)
    end if
    return answers
end function

' The Result of a CanDecodeVideo or CanDecodeAudio answer, or invalid.
function resultOf(decode as Dynamic) as Dynamic
    if type(decode) = "roAssociativeArray" then return decode.result
    return invalid
end function

' Some firmware gives the display's flags as 0 and 1 instead of Booleans.
sub putAnswer(answers as Object, key as String, value as Dynamic)
    kind = type(value)
    if kind = "Boolean" or kind = "roBoolean" then
        answers[key] = value
    else if kind = "Integer" or kind = "roInt" or kind = "roInteger" then
        answers[key] = (value <> 0)
    end if
end sub
