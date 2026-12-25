#!/usr/bin/env python3
# A stand-in for the desktop portal's Settings interface, for run.mjs: it
# owns org.freedesktop.portal.Desktop on the session bus named in the
# environment (the test's own) and answers the one setting its argument
# names, the way that desktop's portal would:
#
#   gnome       org.gnome.desktop.interface enable-animations (false: reduced)
#   kde         org.kde.kdeglobals.KDE AnimationDurationFactor (0: reduced)
#   appearance  org.freedesktop.appearance reduced-motion (1: reduced)
#   old         GNOME's setting through version 1 of the interface, which
#               has only Read, and wraps the value in one more variant
#   slow        GNOME's setting, answered a second after it was asked, as
#               a portal that has to be started first answers
#
# It starts with motion reduced; SIGUSR1 turns it back on. Any other setting
# is not found, as on a portal that does not have it.
import signal
import sys

from gi.repository import Gio, GLib

NAME = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
KIND = sys.argv[1]
READ_ONE = "" if KIND == "old" else """
    <method name='ReadOne'>
      <arg type='s' name='namespace' direction='in'/>
      <arg type='s' name='key' direction='in'/>
      <arg type='v' name='value' direction='out'/>
    </method>"""
INTERFACE = Gio.DBusNodeInfo.new_for_xml(
    f"""
<node>
  <interface name='org.freedesktop.portal.Settings'>
    <method name='Read'>
      <arg type='s' name='namespace' direction='in'/>
      <arg type='s' name='key' direction='in'/>
      <arg type='v' name='value' direction='out'/>
    </method>{READ_ONE}
    <property name='version' type='u' access='read'/>
  </interface>
</node>
"""
).interfaces[0]

reduced = True


def setting():
    """(namespace, key, value) of this desktop's setting as it is now."""
    if KIND == "kde":
        return ("org.kde.kdeglobals.KDE", "AnimationDurationFactor", GLib.Variant("d", 0.0 if reduced else 1.0))
    if KIND == "appearance":
        return ("org.freedesktop.appearance", "reduced-motion", GLib.Variant("u", 1 if reduced else 0))
    return ("org.gnome.desktop.interface", "enable-animations", GLib.Variant("b", not reduced))


def call(connection, sender, path, interface, method, parameters, invocation):
    namespace, key = parameters.unpack()
    print(f"{method} {namespace} {key}", flush=True)
    wanted_namespace, wanted_key, value = setting()
    if (namespace, key) != (wanted_namespace, wanted_key):
        invocation.return_dbus_error("org.freedesktop.portal.Error.NotFound", "Requested setting not found")
        return
    if method == "Read":
        value = GLib.Variant("v", value)
    reply = GLib.Variant("(v)", (value,))
    if KIND == "slow":
        GLib.timeout_add(1000, lambda: invocation.return_value(reply) or GLib.SOURCE_REMOVE)
        return
    invocation.return_value(reply)


def get_property(connection, sender, path, interface, name):
    return GLib.Variant("u", 1 if KIND == "old" else 2)


def flip():
    global reduced
    reduced = not reduced
    print("FLIPPED", flush=True)
    return GLib.SOURCE_CONTINUE


def connected(connection, name):
    connection.register_object(PATH, INTERFACE, call, get_property, None)


def owned(connection, name):
    print("READY", flush=True)


def lost(connection, name):
    sys.exit(1)


try:
    # GLib 2.80 moved it, and newer PyGObject warns about the old name.
    from gi.repository import GLibUnix

    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, flip)
except ImportError:
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, flip)
Gio.bus_own_name(Gio.BusType.SESSION, NAME, Gio.BusNameOwnerFlags.NONE, connected, owned, lost)
GLib.MainLoop().run()
