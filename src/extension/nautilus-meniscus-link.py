# Meniscus Link - Nautilus / Nemo context menu integration.
# Talks asynchronously to org.meniscus.Link over session D-Bus with zero UI blocking
# and degrades silently when Meniscus Link is disabled or stopped.

import os
import sys

import gi

gi.require_version("Gio", "2.0")
gi.require_version("GLib", "2.0")
gi.require_version("GObject", "2.0")
from gi.repository import Gio, GLib, GObject

if "nemo" in sys.argv[0].lower():
    gi.require_version("Nemo", "3.0")
    from gi.repository import Nemo as FileManager
else:
    for _ver in ("4.1", "4.0", "3.0"):
        try:
            gi.require_version("Nautilus", _ver)
            break
        except ValueError:
            continue
    from gi.repository import Nautilus as FileManager

SERVICE_NAME = "org.meniscus.Link"
SERVICE_PATH = "/org/meniscus/Link"
SERVICE_IFACE = "org.meniscus.Link"

import json


class MeniscusLinkExtension(GObject.GObject, FileManager.MenuProvider):
    """Adds Meniscus Link file/folder sharing and storage browsing to Nautilus/Nemo."""

    def __init__(self):
        super().__init__()
        self._devices = []
        self._proxy = None

        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            None,
            SERVICE_NAME,
            SERVICE_PATH,
            SERVICE_IFACE,
            None,
            self._on_proxy_ready,
            None,
        )

    def _on_proxy_ready(self, _source, result, _user_data):
        try:
            self._proxy = Gio.DBusProxy.new_for_bus_finish(result)
        except GLib.Error:
            return

        self._proxy.connect("notify::g-name-owner", self._on_owner_changed)
        self._proxy.connect("g-signal", self._on_signal)
        self._on_owner_changed(self._proxy, None)

    def _on_owner_changed(self, proxy, _pspec):
        if proxy.props.g_name_owner is None:
            self._devices = []
            return

        proxy.call(
            "ListDevices",
            None,
            Gio.DBusCallFlags.NO_AUTO_START,
            1500,
            None,
            self._on_list_devices_done,
            None,
        )

    def _on_list_devices_done(self, proxy, result, _user_data):
        try:
            res = proxy.call_finish(result)
            if res:
                self._update_devices_json(res.unpack()[0])
        except GLib.Error:
            self._devices = []

    def _on_signal(self, _proxy, _sender, signal_name, parameters):
        if signal_name == "DevicesChanged":
            try:
                self._update_devices_json(parameters.unpack()[0])
            except Exception:
                pass

    def _update_devices_json(self, raw_json):
        try:
            items = json.loads(raw_json)
            if isinstance(items, list):
                self._devices = [
                    d for d in items
                    if isinstance(d, dict) and d.get("connected") and d.get("paired")
                ]
            else:
                self._devices = []
        except Exception:
            self._devices = []

    def _connected_devices(self):
        if self._proxy is None or self._proxy.props.g_name_owner is None:
            return []
        return list(self._devices)

    def _call_async(self, method, variant):
        if self._proxy is None or self._proxy.props.g_name_owner is None:
            return
        self._proxy.call(
            method,
            variant,
            Gio.DBusCallFlags.NO_AUTO_START,
            5000,
            None,
            None,
            None,
        )

    def _device_label(self, dev):
        name = dev.get("name") or "Phone"
        battery = dev.get("battery")
        if isinstance(battery, (int, float)) and 0 <= battery <= 100:
            return f"{name} ({int(battery)}%)"
        return name

    def _on_send_files(self, _item, device_id, paths):
        self._call_async("SendFiles", GLib.Variant("(sas)", (device_id, paths)))

    def _on_push_clipboard(self, _item, device_id, text):
        self._call_async("SendClipboard", GLib.Variant("(ss)", (device_id, text)))

    def _on_browse_storage(self, _item, device_id):
        self._call_async("MountSftp", GLib.Variant("(sb)", (device_id, True)))

    def get_file_items(self, *args):
        files = args[-1]
        if not files:
            return ()

        devices = self._connected_devices()
        if not devices:
            return ()

        paths = []
        for f in files:
            if f.get_uri_scheme() != "file":
                return ()
            uri = f.get_uri()
            try:
                path, _host = GLib.filename_from_uri(uri)
                if path and os.path.exists(path):
                    paths.append(path)
            except GLib.Error:
                return ()

        if not paths:
            return ()

        if len(devices) == 1:
            dev = devices[0]
            dev_id = dev.get("id", "")
            label_name = self._device_label(dev)
            send_item = FileManager.MenuItem(
                name=f"MeniscusLink::Send::{dev_id}",
                label=f"Send to {label_name}",
                tip="Send selected files or folders via Meniscus Link",
            )
            send_item.connect("activate", self._on_send_files, dev_id, paths)
            return (send_item,)

        root = FileManager.MenuItem(
            name="MeniscusLink::Devices",
            label="Send to Device (Meniscus Link)",
            tip="Choose a paired device connected through Meniscus Link",
        )
        submenu = FileManager.Menu()
        root.set_submenu(submenu)

        for dev in devices:
            dev_id = dev.get("id", "")
            item = FileManager.MenuItem(
                name=f"MeniscusLink::Send::{dev_id}",
                label=self._device_label(dev),
            )
            item.connect("activate", self._on_send_files, dev_id, paths)
            submenu.append_item(item)

            clip = FileManager.MenuItem(
                name=f"MeniscusLink::Clip::{dev_id}",
                label=f"Copy Path to {dev.get('name', 'Phone')} Clipboard",
            )
            clip.connect("activate", self._on_push_clipboard, dev_id, "\n".join(paths))
            submenu.append_item(clip)

        return (root,)

    def get_background_items(self, *args):
        devices = self._connected_devices()
        if not devices:
            return ()

        if len(devices) == 1:
            dev = devices[0]
            dev_id = dev.get("id", "")
            name = dev.get("name") or "Phone"
            item = FileManager.MenuItem(
                name=f"MeniscusLink::Browse::{dev_id}",
                label=f"Browse {name} Storage",
                tip="Mount and open device storage over SFTP",
            )
            item.connect("activate", self._on_browse_storage, dev_id)
            return (item,)

        root = FileManager.MenuItem(
            name="MeniscusLink::BrowseDevices",
            label="Browse Device Storage (Meniscus Link)",
        )
        submenu = FileManager.Menu()
        root.set_submenu(submenu)

        for dev in devices:
            dev_id = dev.get("id", "")
            item = FileManager.MenuItem(
                name=f"MeniscusLink::Browse::{dev_id}",
                label=self._device_label(dev),
            )
            item.connect("activate", self._on_browse_storage, dev_id)
            submenu.append_item(item)

        return (root,)
