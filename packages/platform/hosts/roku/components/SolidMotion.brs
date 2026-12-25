' Native motion for the renderer (renderer/roku/motion/driver.ts has the
' protocol). Each op names a field of an app node, by id: translation or
' opacity. A start plays it with a pair (an Animation and its interpolator)
' from a pool under `holder`, with the keys JS baked; the pair that played the
' field before is pinned where it is and stopped. A pair that stopped cools
' before it goes back to the pool: one started again right after its stop never
' reports. It goes back in a request, not in a callback of its own field, once
' its state says stopped and 100 ms have passed. Its state is read, not waited
' for: a pair stopped before its first frame may never have changed it. The
' device keeps no curves and plays nothing by a clock of its own; JS composes
' what needs them.
sub init()
    m.nodes = {}
    m.active = {}
    m.byId = {}
    m.free = { f: [], v2: [] }
    m.cooling = []
    m.clock = createObject("roTimespan")
    m.count = 0
    m.done = []
    m.serial = 0
    m.ran = -1
    m.handled = 0
    m.inRequest = false
end sub

' An app node by id, found once from the root group the holder is in.
function nodeOf(id as string) as dynamic
    node = m.nodes[id]
    if node = invalid then
        node = m.top.holder.getParent().findNode(id)
        if node <> invalid then m.nodes[id] = node
    end if
    return node
end function

' A pair from the pool, or a new one, observed from now on.
function take(kind as string) as object
    free = m.free[kind]
    if free.count() > 0 then return free.pop()
    m.count = m.count + 1
    anim = createObject("roSGNode", "Animation")
    anim.id = "m" + m.count.toStr()
    anim.easeFunction = "linear"
    anim.delay = 0
    if kind = "v2" then
        interp = createObject("roSGNode", "Vector2DFieldInterpolator")
    else
        interp = createObject("roSGNode", "FloatFieldInterpolator")
    end if
    anim.appendChild(interp)
    m.top.holder.appendChild(anim)
    pair = { anim: anim, interp: interp, kind: kind, key: "", r: 0, stoppedAt: 0 }
    m.byId[anim.id] = pair
    anim.observeFieldScoped("state", "onPairState")
    return pair
end function

' The pair plays its field no more, and cools from now on.
sub retire(pair as object)
    m.active.delete(pair.key)
    pair.stoppedAt = m.clock.totalMilliseconds()
    m.cooling.push(pair)
end sub

' The pairs that have cooled go back to the pool.
sub cool()
    now = m.clock.totalMilliseconds()
    cooling = []
    for each pair in m.cooling
        if pair.anim.state = "stopped" and now - pair.stoppedAt >= 100 then
            release(pair)
        else
            cooling.push(pair)
        end if
    end for
    m.cooling = cooling
end sub

' Back to the pool; past 32 idle pairs of its kind, gone.
sub release(pair as object)
    free = m.free[pair.kind]
    if free.count() < 32 then
        free.push(pair)
        return
    end if
    pair.anim.unobserveFieldScoped("state")
    m.byId.delete(pair.anim.id)
    m.top.holder.removeChild(pair.anim)
end sub

' Puts the op's field at `value`, taking it from the pair that plays it. Stop
' puts a field back to the pair's first key value, so both keys are pinned at
' `value` first; and an Animation writes its field from its next frame on, so
' the field is written here.
sub place(node as object, op as object, value as dynamic)
    pair = m.active[op.id + "." + op.field]
    if pair <> invalid then
        retire(pair)
        pair.interp.key = [0, 1]
        pair.interp.keyValue = [value, value]
        pair.anim.control = "stop"
    end if
    node.setField(op.field, value)
end sub

' Where a component starts: `from`, or the live value moved by `shift`.
function startOf(comp as object, live as float) as dynamic
    if comp.from <> invalid then return comp.from
    if comp.shift <> invalid then return live + comp.shift
    return live
end function

' A component at the op's n keys: to + (start - to) * a[i] + v * b[i], in its
' clamp. With no `a` it holds its start.
function values(comp as object, live as float, n as integer) as object
    origin = startOf(comp, live)
    out = []
    a = comp.a
    if a = invalid then
        for i = 0 to n - 1
            out.push(origin)
        end for
        return out
    end if
    b = comp.b
    v = comp.v
    if v = invalid then v = 0
    goal = comp.to
    d = origin - goal
    clamp = comp.clamp
    for i = 0 to n - 1
        value = goal + d * a[i]
        if b <> invalid then value = value + v * b[i]
        if clamp <> invalid then
            if value < clamp[0] then value = clamp[0]
            if value > clamp[1] then value = clamp[1]
        end if
        out.push(value)
    end for
    return out
end function

' The field's values at n keys: floats, or [x, y] from two components.
function keyValues(op as object, live as dynamic, n as integer) as object
    if op.kind <> "v2" then return values(op.comps[0], live, n)
    xs = values(op.comps[0], live[0], n)
    ys = values(op.comps[1], live[1], n)
    out = []
    for i = 0 to n - 1
        out.push([xs[i], ys[i]])
    end for
    return out
end function

sub start(op as object)
    node = nodeOf(op.id)
    if node = invalid then return
    span = keyValues(op, node.getField(op.field), op.key.count())
    place(node, op, span[0])
    pair = take(op.kind)
    pair.key = op.id + "." + op.field
    pair.r = op.r
    m.active[pair.key] = pair
    pair.interp.fieldToInterp = pair.key
    pair.interp.key = op.key
    pair.interp.keyValue = span
    pair.anim.duration = op.ms / 1000
    pair.anim.repeat = op.loop
    pair.anim.control = "start"
end sub

' set: the field takes its values (a component with no `from` keeps the
' device's); stop: it stays where it is. Either way its pair lets go.
sub land(op as object)
    node = nodeOf(op.id)
    if node = invalid then return
    value = node.getField(op.field)
    if op.o = "set" then value = keyValues(op, value, 1)[0]
    place(node, op, value)
end sub

sub control(op as object)
    pair = m.active[op.id + "." + op.field]
    if pair <> invalid then pair.anim.control = op.o
end sub

' The nodes are gone: their pairs stop, and their handles go.
sub forget(ids as object)
    for each id in ids
        for each field in ["translation", "opacity"]
            pair = m.active[id + "." + field]
            if pair <> invalid then
                retire(pair)
                pair.anim.control = "stop"
            end if
        end for
        m.nodes.delete(id)
    end for
end sub

sub onRequest()
    request = m.top.request
    if request = invalid or request.ops = invalid then return
    m.inRequest = true
    cool()
    ' A request written again in its transaction repeats the ops that ran.
    first = 0
    if request.s = m.ran then first = m.handled
    ops = request.ops
    for i = first to ops.count() - 1
        op = ops[i]
        o = op.o
        if o = "start" then
            start(op)
        else if o = "set" or o = "stop" then
            land(op)
        else if o = "pause" or o = "resume" then
            control(op)
        else if o = "forget" then
            forget(op.ids)
        end if
    end for
    m.ran = request.s
    m.handled = ops.count()
    m.inRequest = false
    report()
end sub

sub onPairState(event as object)
    if event.getData() <> "stopped" then return
    pair = m.byId[event.getNode()]
    if pair = invalid then return
    ' Only a pair that plays a field reached its end; an op stopped the others.
    playing = m.active[pair.key]
    if playing = invalid or playing.r <> pair.r then return
    retire(pair)
    m.done.push(pair.r)
    if not m.inRequest then report()
end sub

' At most one report per callback: the ops whose pairs ended.
sub report()
    if m.done.count() = 0 then return
    m.serial = m.serial + 1
    m.top.report = { s: m.serial, done: m.done }
    m.done = []
end sub
