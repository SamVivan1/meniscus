#!/usr/bin/env python3
"""Small GTK 4 window without libadwaita, for tests/readable.sh."""
import gi

gi.require_version('Gtk', '4.0')
from gi.repository import Gtk


def activate(app):
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin_top=14, margin_bottom=14, margin_start=14, margin_end=14)
    for widget in (Gtk.CheckButton(label='Check', active=True), Gtk.Button(label='Button'), Gtk.Entry(text='Entry')):
        box.append(widget)
    text = Gtk.TextView(vexpand=True)
    text.get_buffer().set_text('Text on glass has to stay readable.')
    box.append(text)
    Gtk.ApplicationWindow(application=app, title='GTK 4', titlebar=Gtk.HeaderBar(), child=box, default_width=360, default_height=420).present()


app = Gtk.Application(application_id='org.example.GlassGtk4')
app.connect('activate', activate)
app.run()
