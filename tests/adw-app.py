#!/usr/bin/env python3
"""A libadwaita window with cards, and a dialog and a toast above them."""
import gi

gi.require_version('Adw', '1')
from gi.repository import Adw, GLib, Gtk


def activate(app):
    page = Adw.PreferencesPage()

    for title in ('Cards', 'More'):
        group = Adw.PreferencesGroup(title=title)
        group.add(Adw.SwitchRow(title='Switch', subtitle='A row in a card', active=True))
        group.add(Adw.EntryRow(title='Entry row', text='Text'))
        group.add(Adw.ComboRow(title='Choice', model=Gtk.StringList.new(['One', 'Two'])))
        page.add(group)

    box = Gtk.Box(spacing=12, homogeneous=True, margin_start=18, margin_end=18, margin_bottom=18)
    box.append(Gtk.Button(label='Button'))
    box.append(Gtk.Button(label='Suggested', css_classes=['suggested-action']))
    box.append(Gtk.Entry(text='Entry'))

    header = Adw.HeaderBar()
    header.pack_start(Gtk.Button(icon_name='list-add-symbolic'))
    header.pack_end(Gtk.MenuButton(icon_name='open-menu-symbolic'))

    view = Adw.ToolbarView(content=page)
    view.add_top_bar(header)
    view.add_bottom_bar(box)

    toasts = Adw.ToastOverlay(child=view)
    window = Adw.ApplicationWindow(application=app, title='Adwaita', content=toasts, default_width=560, default_height=620)
    window.present()

    def cover():
        toasts.add_toast(Adw.Toast(title='A toast above the cards', button_label='Undo', timeout=0))
        dialog = Adw.AlertDialog(heading='Dialog', body='Text on glass has to stay readable.')
        dialog.add_response('cancel', 'Cancel')
        dialog.add_response('ok', 'OK')
        dialog.present(window)
        return GLib.SOURCE_REMOVE

    GLib.timeout_add(4000, cover)


app = Adw.Application(application_id='org.example.GlassAdw')
app.connect('activate', activate)
app.run()
