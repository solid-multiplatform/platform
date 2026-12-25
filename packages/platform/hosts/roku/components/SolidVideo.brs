' The video bridge: the app's player (packages/video/roku.mjs) drives the
' scene's Video layer through two fields of the SolidApp anchor.
'
' - videocommand: one JSON array of commands per write, each with a number
'   that only grows (seq). The callback reads the event's own data, so every
'   command of every write runs, in order.
' - videoevent: each handler writes one JSON array of events.
'
' A source is the seq of its open. Every other command names the source it is
' for and does nothing once that source is gone; every event names the source
' it is about. A `bounds` command is the app's video surface
' (hosts/roku/video-surface.ts): where the node is, and whether any of it is
' seen; it names no source. BaseAppScene.xml includes this script; init()
' calls initSolidVideo().

sub initSolidVideo()
    m.video = m.top.findNode("videoLayer")
    m.videoApp = m.top.findNode("solidApp")
    ' tests/roku-device/run-video.mjs reads this line: the Video layer must be
    ' the Scene child under the app surface.
    if m.top.getChildCount() >= 2
        print "VIDEOBS order first="; m.top.getChild(0).id; "/"; m.top.getChild(0).subtype(); " second="; m.top.getChild(1).id; "/"; m.top.getChild(1).subtype()
    end if
    m.videoSeq = 0
    ' The source in place: 0 for none.
    m.videoSource = 0
    m.videoContent = invalid
    ' "paused" or "playing" while a source opens, "" once it is ready.
    m.videoOpening = ""
    ' Playback has started: a play resumes, where `play` would start over.
    m.videoStarted = false
    ' The source reached its end: a play starts it again from videoRestartAt.
    m.videoFinished = false
    m.videoRestartAt = 0
    m.videoWantsPlay = false
    ' The mute the app asked for; a paused open is silent until it is ready.
    m.videoMute = false
    m.videoDevice = CreateObject("roDeviceInfo")
    m.videoCaptionMode = "Off"
    ' invalid: captions follow the device setting; true or false: the app chose.
    m.videoCaptions = invalid
    ' The node is seen when both are true: the surface placed it where some of
    ' it is seen, and the source has a picture to show.
    m.videoShown = false
    m.videoPicture = false
    if m.video = invalid or m.videoApp = invalid then return
    m.video.notificationInterval = 1
    m.video.enableUI = false
    m.video.observeField("state", "onVideoState")
    m.video.observeField("position", "onVideoPosition")
    m.video.observeField("duration", "onVideoDuration")
    m.video.observeField("availableAudioTracks", "onVideoTracks")
    m.video.observeField("availableSubtitleTracks", "onVideoTracks")
    m.video.observeField("currentAudioTrack", "onVideoTracks")
    m.video.observeField("currentSubtitleTrack", "onVideoTracks")
    m.videoApp.observeField("videocommand", "onVideoCommand")
end sub

' The source has a picture to show, or not: the node is seen when the surface
' shows it too.
sub showPicture(picture as boolean)
    m.videoPicture = picture
    m.video.visible = picture and m.videoShown
end sub

' Where the app's surface is, in the scene's UI coordinates (the renderer's
' units). The video plane cannot be clipped: a node partly cut off by the app
' shows whole, and one with nothing of it seen is hidden.
sub placeVideo(cmd as object)
    m.video.translation = [cmd.x, cmd.y]
    m.video.width = cmd.width
    m.video.height = cmd.height
    m.videoShown = (cmd.shown = true)
    m.video.visible = m.videoPicture and m.videoShown
    ' tests/roku-device/run-video.mjs reads this line.
    print "VIDEOBS bounds translation="; m.video.translation[0]; ","; m.video.translation[1]; " width="; m.video.width; " height="; m.video.height; " shown="; m.videoShown; " visible="; m.video.visible
end sub

' ---- events -----------------------------------------------------------------

sub sendVideoEvents(events as object)
    for each event in events
        m.videoSeq = m.videoSeq + 1
        event.seq = m.videoSeq
        event.source = m.videoSource
    end for
    m.videoApp.videoevent = FormatJson(events)
end sub

function isText(value as dynamic) as boolean
    kind = type(value)
    return kind = "String" or kind = "roString"
end function

function trackLabel(track as object, id as string) as string
    for each key in ["Description", "Name", "Language"]
        if isText(track[key])
            if track[key] <> "" then return track[key]
        end if
    end for
    return id
end function

function trackList(list as dynamic, idField as string) as object
    out = []
    if type(list) <> "roArray" then return out
    for each track in list
        if type(track) = "roAssociativeArray"
            id = track[idField]
            if isText(id)
                if id <> ""
                    item = { id: id, label: trackLabel(track, id) }
                    if isText(track.Language) then item.language = track.Language
                    out.push(item)
                end if
            end if
        end if
    end for
    return out
end function

function selected(chosen as dynamic, current as dynamic) as string
    if isText(chosen)
        if chosen <> "" then return chosen
    end if
    if isText(current) then return current
    return ""
end function

' The tracks, and the captions shown: the app's choice, else the device's
' caption setting.
function videoTracks() as object
    shown = false
    if m.videoCaptions <> invalid
        shown = m.videoCaptions
    else if m.videoCaptionMode = "On"
        shown = true
    else if m.videoCaptionMode = "When mute"
        shown = m.videoMute
    end if
    text = ""
    if shown then text = selected(m.video.subtitleTrack, m.video.currentSubtitleTrack)
    return {
        type: "tracks",
        audio: trackList(m.video.availableAudioTracks, "Track"),
        text: trackList(m.video.availableSubtitleTracks, "TrackName"),
        audiotrack: selected(m.video.currentAudioTrack, m.video.audioTrack),
        texttrack: text,
        captionmode: m.videoCaptionMode
    }
end function

sub onVideoState(event as object)
    if m.videoSource = 0 then return
    ' The state this change set: the field may have moved on since.
    state = event.getData()
    ' tests/roku-device/run-video.mjs reads the VIDEOBS lines.
    print "VIDEOBS state "; state; " source="; m.videoSource; " opening="; m.videoOpening; " mute="; m.video.mute; " visible="; m.video.visible
    if state = "error"
        m.videoOpening = ""
        m.video.mute = m.videoMute
        event = { type: "error", code: m.video.errorCode, message: m.video.errorMsg }
        if m.video.hasField("errorStr") then event.detail = m.video.errorStr
        if m.video.hasField("errorInfo") then event.info = m.video.errorInfo
        sendVideoEvents([event])
        return
    end if
    if state = "playing" then m.videoStarted = true
    if m.videoOpening <> ""
        ' Opening: nothing but ready (or an error) reaches the app.
        if state = "playing" and m.videoOpening = "paused"
            m.video.control = "pause"
        else if state = "playing" or (state = "paused" and m.videoOpening = "paused")
            videoReady(state)
        end if
        return
    end if
    if state = "finished"
        m.videoStarted = false
        m.videoFinished = true
        m.videoRestartAt = 0
        m.videoWantsPlay = false
    end if
    sendVideoEvents([{ type: "state", state: state, position: m.video.position, duration: m.video.duration }])
end sub

' The source can play, paused or playing where it starts: it is seen and heard
' from now on.
sub videoReady(state as string)
    print "VIDEOBS ready "; state; " source="; m.videoSource; " position="; m.video.position; " mute="; m.video.mute; " visible="; m.video.visible
    m.videoOpening = ""
    m.video.mute = m.videoMute
    showPicture(true)
    sendVideoEvents([{ type: "ready", state: state, position: m.video.position, duration: m.video.duration }, videoTracks()])
end sub

sub onVideoPosition()
    if m.videoSource = 0 or m.videoOpening <> "" then return
    sendVideoEvents([{ type: "position", position: m.video.position }])
end sub

sub onVideoDuration()
    if m.videoSource = 0 then return
    sendVideoEvents([{ type: "duration", duration: m.video.duration }])
end sub

sub onVideoTracks()
    if m.videoSource = 0 then return
    sendVideoEvents([videoTracks()])
end sub

' ---- commands ---------------------------------------------------------------

sub onVideoCommand(event as object)
    raw = event.getData()
    if not isText(raw) then return
    if raw = "" then return
    commands = ParseJson(raw)
    if type(commands) <> "roArray" then return
    for each command in commands
        if type(command) = "roAssociativeArray" then runVideoCommand(command)
    end for
end sub

sub runVideoCommand(cmd as object)
    print "VIDEOBS cmd seq="; cmd.seq; " op="; cmd.op; " source="; cmd.source
    if cmd.op = "bounds"
        placeVideo(cmd)
        return
    end if
    if cmd.op = "open"
        openVideo(cmd)
        return
    end if
    if cmd.source = invalid then return
    if cmd.source <> m.videoSource or m.videoSource = 0 then return
    op = cmd.op
    if op = "play"
        m.videoWantsPlay = true
        if m.videoFinished
            ' `play` starts the content from its playStart.
            m.videoFinished = false
            m.videoContent.playStart = m.videoRestartAt
            print "VIDEOBS restart playStart="; m.videoRestartAt
            m.video.control = "play"
        else if m.videoStarted
            m.video.control = "resume"
        else
            m.video.control = "play"
        end if
    else if op = "pause"
        m.videoWantsPlay = false
        m.video.control = "pause"
    else if op = "seek"
        if m.videoFinished
            m.videoRestartAt = cmd.seconds
        else
            ' A paused source stays paused after the seek.
            m.video.autoplayAfterSeek = m.videoWantsPlay
            m.video.seek = cmd.seconds
        end if
    else if op = "mute"
        m.videoMute = (cmd.value = true)
        if m.videoOpening <> "paused" then m.video.mute = m.videoMute
        if m.videoCaptionMode = "When mute" then sendVideoEvents([videoTracks()])
    else if op = "audioTrack"
        if isText(cmd.id) then m.video.audioTrack = cmd.id
        sendVideoEvents([videoTracks()])
    else if op = "textTrack"
        selectCaptions(cmd.id)
        sendVideoEvents([videoTracks()])
    else if op = "stop"
        stopVideo()
    end if
end sub

' A track shows captions, as Roku's own player does: the device's caption
' setting becomes On, and stays so. None hides them for this source only.
sub selectCaptions(id as dynamic)
    if isText(id)
        m.videoCaptions = true
        m.video.subtitleTrack = id
        m.video.globalCaptionMode = "On"
        m.videoCaptionMode = "On"
        m.video.suppressCaptions = false
    else
        m.videoCaptions = false
        m.video.suppressCaptions = true
    end if
    print "VIDEOBS captions mode="; m.video.globalCaptionMode; " track="; m.video.subtitleTrack; " suppress="; m.video.suppressCaptions
end sub

sub openVideo(cmd as object)
    if m.videoSource <> 0 then m.video.control = "stop"
    content = CreateObject("roSGNode", "ContentNode")
    content.url = cmd.url
    content.streamFormat = cmd.streamFormat
    if cmd.httpHeaders <> invalid then content.httpHeaders = cmd.httpHeaders
    if cmd.drmParams <> invalid then content.drmParams = cmd.drmParams
    if cmd.live = true then content.live = true
    ' The firmware starts there: no seek after the open.
    if cmd.startAt <> invalid
        if cmd.startAt > 0 then content.playStart = cmd.startAt
    end if
    m.videoSource = cmd.seq
    m.videoContent = content
    m.videoMute = (cmd.mute = true)
    m.videoStarted = false
    m.videoFinished = false
    m.videoWantsPlay = (cmd.paused <> true)
    ' Captions follow the device setting until the app chooses.
    m.videoCaptions = invalid
    m.videoCaptionMode = m.videoDevice.GetCaptionsMode()
    m.video.suppressCaptions = false
    m.video.autoplayAfterSeek = true
    if cmd.paused = true
        ' The firmware opens no stream for `prebuffer`: the source plays,
        ' unseen and unheard, until it has paused where it starts.
        m.videoOpening = "paused"
        m.video.mute = true
        showPicture(false)
    else
        m.videoOpening = "playing"
        m.video.mute = m.videoMute
        showPicture(true)
    end if
    m.video.content = content
    m.video.control = "play"
end sub

sub stopVideo()
    m.videoSource = 0
    m.videoOpening = ""
    m.videoContent = invalid
    m.video.control = "stop"
    m.video.content = invalid
    showPicture(false)
    m.video.mute = m.videoMute
end sub
