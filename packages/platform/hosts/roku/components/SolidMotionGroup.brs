' One Animation + FloatFieldInterpolator per animated axis. A new run gets a
' FRESH Animation node: re-arming a reused node after `control = "stop"` can
' leave its `state` field unchanged (stopped -> stopped), so no state change
' is observed and the run never reports that it stopped. The id the
' interpolators address is written by the host (`setProp(dom, "id", ...)`)
' before any request arrives; init stays free of work so a screen full of
' nodes does not pay for motion it never uses.
sub init()
    m.channels = {}
end sub

sub onXValue()
    position = m.top.translation
    m.top.translation = [m.top.motionX, position[1]]
end sub

sub onYValue()
    position = m.top.translation
    m.top.translation = [position[0], m.top.motionY]
end sub

function currentValue(key as string) as float
    if key = "alpha" then return m.top.opacity
    if key = "x" then return m.top.translation[0]
    return m.top.translation[1]
end function

' A request's value lands in translation even when motionX/motionY already
' holds it: JS may have written translation itself since.
sub writeValue(key as string, value as float)
    if key = "alpha" then
        m.top.opacity = value
    else if key = "x" then
        m.top.motionX = value
        position = m.top.translation
        m.top.translation = [value, position[1]]
    else
        m.top.motionY = value
        position = m.top.translation
        m.top.translation = [position[0], value]
    end if
end sub

sub publishState(key as string, state as string)
    channel = m.channels[key]
    m.top[key + "State"] = { serial: channel.request.serial, state: state, value: currentValue(key) }
end sub

function stateCallback(key as string) as string
    if key = "x" then return "onXState"
    if key = "y" then return "onYState"
    return "onAlphaState"
end function

' Removes the channel's Animation, if any, from the render tree.
sub releaseAnimation(channel as object)
    if channel.anim = invalid then return
    channel.anim.unobserveFieldScoped("state")
    channel.anim.control = "stop"
    parent = channel.anim.getParent()
    if parent <> invalid then parent.removeChild(channel.anim)
    channel.anim = invalid
    channel.interp = invalid
end sub

' A fresh Animation + FloatFieldInterpolator for one run of `key`, observed.
sub armAnimation(key as string, channel as object)
    releaseAnimation(channel)
    anim = createObject("roSGNode", "Animation")
    interp = createObject("roSGNode", "FloatFieldInterpolator")
    interp.key = [0, 1]
    field = "opacity"
    if key = "x" then field = "motionX"
    if key = "y" then field = "motionY"
    interp.fieldToInterp = m.top.id + "." + field
    anim.appendChild(interp)
    m.top.appendChild(anim)
    channel.anim = anim
    channel.interp = interp
    ' The observer is attached before the run starts, so the transition to
    ' "stopped" is seen even when the run is shorter than a frame.
    anim.observeFieldScoped("state", stateCallback(key))
end sub

' The run's values at its keys: keyValue[i] = to + (from - to) * a[i] + v * b[i]
' (renderer/roku/motion/curve.ts). Opacity stays in 0..1: a spring or a back
' curve overshoots.
function keyValues(key as string, request as object, origin as float) as object
    values = []
    a = request.a
    b = request.b
    v = request.v
    if v = invalid then v = 0
    d = origin - request.to
    for i = 0 to a.count() - 1
        value = request.to + d * a[i]
        if b <> invalid then value = value + v * b[i]
        if key = "alpha" then
            if value < 0 then value = 0
            if value > 1 then value = 1
        end if
        values.push(value)
    end for
    return values
end function

sub requestMotion(key as string, request as object)
    if request = invalid then return
    channel = m.channels[key]
    if channel = invalid then
        channel = { anim: invalid, interp: invalid, request: request, changing: false }
        m.channels[key] = channel
    end if
    channel.changing = true
    channel.request = request
    value = currentValue(key)
    action = request.action
    immediate = false
    if action = "start" then
        ' JS says where the run starts (request.from); without it the run
        ' takes over from what is on screen now.
        if request.from <> invalid then value = request.from
        armAnimation(key, channel)
        ' After the old run was released: stopping it put the field back to
        ' its first key.
        writeValue(key, value)
        ' The curve comes baked: delays, repeats and the way back are in its
        ' keys, played linearly; a loop is one lap, repeated.
        channel.interp.key = request.key
        channel.interp.keyValue = keyValues(key, request, value)
        channel.anim.duration = request.ms / 1000
        channel.anim.easeFunction = "linear"
        channel.anim.repeat = request.loop
        channel.anim.delay = 0
        if request.ms <= 0 then
            immediate = true
            channel.interp.key = [0, 1]
            channel.interp.keyValue = [request.to, request.to]
            writeValue(key, request.to)
        else
            channel.anim.control = "start"
        end if
    else if action = "pause" then
        if channel.anim <> invalid and channel.anim.state = "running" then channel.anim.control = "pause"
    else if action = "resume" then
        if channel.anim <> invalid and channel.anim.state = "paused" then channel.anim.control = "resume"
    else if action = "snap" then
        ' A JS write: it lands whether or not this axis has animated.
        value = request.to
        if channel.anim <> invalid then
            ' Pin both keys before stop, which otherwise resets to the span's start.
            channel.interp.key = [0, 1]
            channel.interp.keyValue = [value, value]
            channel.anim.control = "stop"
        end if
        writeValue(key, value)
    else if action = "stop" then
        ' Held where it is on screen.
        if channel.anim <> invalid then
            channel.interp.key = [0, 1]
            channel.interp.keyValue = [value, value]
            channel.anim.control = "stop"
            writeValue(key, value)
        end if
    end if
    channel.changing = false
    ' A snap is JS's own write: there is nothing to report. A running start
    ' is reported by the state observer; publishing the pre-start state here
    ' would settle the JS controller before the run.
    if action = "snap" then return
    if channel.anim <> invalid and (action <> "start" or immediate) then
        publishState(key, channel.anim.state)
    end if
end sub

sub onXRequest()
    requestMotion("x", m.top.xRequest)
end sub
sub onYRequest()
    requestMotion("y", m.top.yRequest)
end sub
sub onAlphaRequest()
    requestMotion("alpha", m.top.alphaRequest)
end sub

sub animationState(key as string, event as object)
    channel = m.channels[key]
    if channel = invalid or channel.anim = invalid then return
    if channel.changing then return
    if event.getData() <> channel.anim.state then return
    publishState(key, channel.anim.state)
end sub
sub onXState(event as object)
    animationState("x", event)
end sub
sub onYState(event as object)
    animationState("y", event)
end sub
sub onAlphaState(event as object)
    animationState("alpha", event)
end sub
