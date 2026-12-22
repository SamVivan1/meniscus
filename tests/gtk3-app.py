#!/usr/bin/env python3
"""Small GTK 3 window with the usual widgets, for tests/shell.sh."""
import gi

gi.require_version('Gtk', '3.0')
from gi.repository import Gtk

window = Gtk.Window(title='GTK 3')
header = Gtk.HeaderBar(title='GTK 3', show_close_button=True)
window.set_titlebar(header)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10, margin=14)
window.add(box)
row = Gtk.Box(spacing=10)
radio = Gtk.RadioButton(label='Radio')
for widget in (Gtk.CheckButton(label='Check', active=True), radio, Gtk.RadioButton.new_from_widget(radio), Gtk.Switch(active=True)):
    row.add(widget)
box.add(row)
scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, 0, 10, 1)
scale.set_value(5)
suggested = Gtk.Button(label='Suggested')
suggested.get_style_context().add_class('suggested-action')
for widget in (scale, suggested, Gtk.Button(label='Button'), Gtk.Entry(text='Entry')):
    box.add(widget)
text = Gtk.TextView(vexpand=True)
text.get_buffer().set_text('Text on glass has to stay readable.')
box.add(text)
window.connect('destroy', Gtk.main_quit)
window.show_all()
Gtk.main()
