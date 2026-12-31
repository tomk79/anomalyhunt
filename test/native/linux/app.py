#!/usr/bin/env python3
"""Tauri と同じく、WebKitGTK に画面を映し、確認には OS のダイアログを使うアプリ。画面は macOS のもの（../macos/main.swift）と同じ"""
import os
import sys
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
gi.require_version('JavaScriptCore', '4.1')
from gi.repository import GLib, Gtk, JavaScriptCore, WebKit2  # noqa: E402

GLib.set_prgname('Fixture')
# ホームフォルダの差し替えに従わず、普段の場所に書くアプリの代わり
if os.environ.get('AH_ELSEWHERE'):
    os.makedirs(os.environ['AH_ELSEWHERE'], exist_ok=True)
    with open(os.path.join(os.environ['AH_ELSEWHERE'], 'new.txt'), 'w') as f:
        f.write('x')
# 普段の場所のファイルを、開くだけで変えないアプリの代わり
kept = open(os.environ['AH_KEEP_OPEN']) if os.environ.get('AH_KEEP_OPEN') else None  # noqa: SIM115
# 自分が終わっても、下のプログラムを残すアプリの代わり
if os.environ.get('AH_LEAVE'):
    left = GLib.spawn_async(['/bin/sh', '-c', f"echo $$ > {os.environ['AH_LEAVE']}; trap '' TERM; while :; do sleep 1; done"], flags=GLib.SpawnFlags.DEFAULT)
window = Gtk.Window(title='Fixture')
window.set_default_size(560, 620)
manager = WebKit2.UserContentManager()


def ask(_m, value, reply):
    d = Gtk.MessageDialog(transient_for=window, modal=True, text=f'「{value.to_string()}」を削除しますか')
    d.add_button('やめる', 0)
    d.add_button('削除する', 1)

    def done(_d, answer):
        d.destroy()
        reply.return_value(JavaScriptCore.Value.new_boolean(value.get_context(), answer == 1))
    d.connect('response', done)
    d.show()
    return True


manager.connect('script-message-with-reply-received::ask', ask)
manager.register_script_message_handler_with_reply('ask', None)
# 保存場所は、起動のときのホームフォルダから決まる
data = os.path.join(GLib.get_user_data_dir(), 'jp.tomk79.anomalyhunt.fixture')
web = WebKit2.WebView(user_content_manager=manager, web_context=WebKit2.WebContext(website_data_manager=WebKit2.WebsiteDataManager(base_data_directory=data, base_cache_directory=os.path.join(GLib.get_user_cache_dir(), 'jp.tomk79.anomalyhunt.fixture'))))
bar, box = Gtk.MenuBar(), Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
top, menu = Gtk.MenuItem(label='メモ'), Gtk.Menu()
for label, script in (('例を足す', "save(['メニューから',...read()])"), ('終了', None)):
    item = Gtk.MenuItem(label=label)
    item.connect('activate', lambda _i, s: web.evaluate_javascript(s, -1, None, None, None, None) if s else Gtk.main_quit(), script)
    menu.append(item)
top.set_submenu(menu)
bar.append(top)
box.pack_start(bar, False, False, 0)
box.pack_start(web, True, True, 0)
window.add(box)
window.connect('destroy', Gtk.main_quit)
with open(os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), 'page.html'), encoding='utf-8') as f:
    web.load_html(f.read(), 'https://fixture.example/')
window.show_all()
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 15, Gtk.main_quit)  # 終わるように頼まれたら、すぐに終わる
Gtk.main()
