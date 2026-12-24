sub init()
    m.dialog = invalid
    m.finished = false
end sub

sub openDialog()
    request = m.top.request
    if request = invalid then return
    scene = m.top.getScene()
    if scene = invalid then
        m.top.result = { action: "failed" }
        return
    end if
    if scene.dialog <> invalid then
        if scene.dialog.id <> "smp-native-text-entry" then
            m.top.result = { action: "failed" }
            return
        end if
        scene.dialog.close = true
    end if
    m.finished = false
    ' The PIN pad takes digits into "pin". It is given only the fields
    ' StandardPinPadDialog lists (title, buttons, pin): no keyboard domain and
    ' no text edit box settings.
    if request.numeric then
        m.valueField = "pin"
        m.dialog = CreateObject("roSGNode", "StandardPinPadDialog")
    else
        m.valueField = "text"
        m.dialog = CreateObject("roSGNode", "StandardKeyboardDialog")
    end if
    m.dialog.id = "smp-native-text-entry"
    m.dialog.title = request.title
    m.dialog.buttons = [request.confirm, "Cancel"]
    if not request.numeric then
        domain = request.domain
        if domain = invalid or domain = "" then
            if request.secret then
                domain = "password"
            else
                domain = "generic"
            end if
        end if
        m.dialog.keyboardDomain = domain
        editBox = m.dialog.textEditBox
        if editBox <> invalid then
            if request.voice = false then editBox.voiceEnabled = false
            if request.maximumLength <> invalid then editBox.maxTextLength = request.maximumLength
            editBox.secureMode = request.secret
            editBox.clearOnDownKey = false
        end if
    end if
    m.dialog[m.valueField] = request.initial
    m.dialog.observeFieldScoped(m.valueField, "edited")
    m.dialog.observeFieldScoped("buttonSelected", "selected")
    m.dialog.observeFieldScoped("wasClosed", "dismissed")
    scene.dialog = m.dialog
end sub

sub edited(event as Object)
    if m.finished or m.dialog = invalid then return
    if not m.dialog.isSameNode(event.getRoSGNode()) then return
    m.top.edit = { text: event.getData() }
end sub

sub selected(event as Object)
    if m.finished or m.dialog = invalid then return
    if not m.dialog.isSameNode(event.getRoSGNode()) then return
    if event.getData() = 0 then
        finish("done")
    else
        finish("cancel")
    end if
end sub

sub dismissed(event as Object)
    if m.finished or m.dialog = invalid then return
    if not m.dialog.isSameNode(event.getRoSGNode()) then return
    finish("cancel")
end sub

sub finish(action as String)
    if m.finished or m.dialog = invalid then return
    value = m.dialog[m.valueField]
    closeDialog()
    m.top.result = { action: action, text: value }
end sub

sub closeDialog()
    m.finished = true
    dialog = m.dialog
    m.dialog = invalid
    if dialog = invalid then return
    dialog.unobserveFieldScoped(m.valueField)
    dialog.unobserveFieldScoped("buttonSelected")
    dialog.unobserveFieldScoped("wasClosed")
    scene = dialog.getScene()
    if scene <> invalid then
        if scene.dialog <> invalid then
            if scene.dialog.isSameNode(dialog) then dialog.close = true
        end if
    end if
end sub
