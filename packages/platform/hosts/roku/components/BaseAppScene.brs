' Copyright (c) 2026 Roku, Inc.
' SPDX-License-Identifier: MIT

sub init()
    ' Set a simple background color for the scene
    m.top.backgroundColor = "0x000000FF"

    ' The Scene template ships a Geneva-theme background Poster. Point the
    ' Scene's background at a black asset instead of the purple wash.
    m.top.backgroundUri = "pkg:/assets/black.png"

    m.solidApp = m.top.findNode("solidApp")
    ' The video bridge, in SolidVideo.brs.
    initSolidVideo()

    if m.solidApp <> invalid
        m.solidApp.setFocus(true) ' Set initial focus to the SolidApp component
        ' The app sets exitApp when Back was pressed and nothing handled it.
        m.solidApp.observeField("exitApp", "onExitApp")
    end if
end sub

sub onExitApp()
    m.top.exitApp = true
end sub
