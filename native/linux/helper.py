#!/usr/bin/env python3
"""Linux のアプリの操作役。標準入力で1行の JSON を受け、標準出力へ1行の JSON で答えます。

部品は読み上げの情報（AT-SPI）から読み、押す・打つは X11 の XTEST で本物の入力として送ります。
Wayland の画面でも、アプリを XWayland の上で動かせば、同じ方法で動きます。XWayland のない sway では、
wayland.py が X11 の代わりをします。どちらもなければ、読み上げの情報だけで動かします（direct）。命令で渡された PID のアプリと、その子のプロセスだけを扱います。
"""
import ctypes
import ctypes.util
import json
import os
import re
import signal
import struct
import subprocess
import sys
import time
from pairs import missed, pair, same
from wayland import Failure, Sway, crossed


# ---------------------------------------------------------------- 読み上げの情報（AT-SPI）
AT_ERROR = ''
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi, Gio, GLib
    if Atspi.init() not in (0, 1):
        AT_ERROR = '読み上げの仕組み（AT-SPI）につながりません'
    else:
        Atspi.set_timeout(3000, 5000)
except Exception as e:  # noqa: BLE001  入っていない場合も、つながらない場合もある
    Atspi = None
    AT_ERROR = str(e).splitlines()[0]

ROLES = {
    'push-button': 'button', 'button': 'button', 'link': 'link', 'entry': 'textbox', 'text': 'textbox', 'password-text': 'textbox', 'spin-button': 'textbox',
    'search-box': 'searchbox', 'label': 'text', 'static': 'text', 'caption': 'text', 'heading': 'heading', 'check-box': 'checkbox', 'switch': 'switch',
    'radio-button': 'radio', 'page-tab': 'tab', 'combo-box': 'combobox', 'slider': 'slider', 'image': 'img', 'icon': 'img', 'dialog': 'dialog', 'alert': 'dialog', 'file-chooser': 'dialog',
    'color-chooser': 'dialog', 'font-chooser': 'dialog', 'frame': 'window', 'window': 'window', 'menu': 'menu', 'popup-menu': 'menu', 'menu-item': 'menuitem', 'check-menu-item': 'menuitem',
    'radio-menu-item': 'menuitem', 'tearoff-menu-item': 'menuitem', 'menu-bar': 'menubar', 'list': 'list', 'list-box': 'list', 'tree': 'list', 'list-item': 'listitem', 'tree-item': 'listitem',
    'table': 'table', 'tree-table': 'table', 'table-row': 'row', 'table-cell': 'cell', 'progress-bar': 'progressbar', 'document-web': 'webview', 'document-frame': 'webview',
}
FIELDS = {'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'slider'}
unread = False


def attempt(f, *a, default=None):
    """読めなかったことを覚えておき、読めたことにはしない"""
    global unread
    try:
        v = f(*a)
        return default if v is None else v
    except Exception:  # noqa: BLE001
        unread = True
        return default


memo = {}  # 1回の読み取りの間だけ、同じことを二度尋ねないための控え


def nick(a):
    k = (hash(a), 'role')
    if k not in memo:
        r = attempt(a.get_role)
        memo[k] = (a, r.value_nick if r is not None else '')
    return memo[k][1]


def states_of(a):
    k = (hash(a), 'states')
    if k not in memo:
        memo[k] = (a, attempt(a.get_state_set))
    return memo[k][1]


def attributes_of(a):
    k = (hash(a), 'attributes')
    if k not in memo:
        memo[k] = (a, attempt(a.get_attributes, default={}) or {})
    return memo[k][1]


def has(a, state, states=None):
    s = states or states_of(a)
    return bool(s and s.contains(state))


def content(a):
    """文字の中身。入れ子の部品の場所に入る印は除く"""
    i = attempt(a.get_text_iface)
    if not i:
        return ''
    n = attempt(Atspi.Text.get_character_count, i, default=0)
    return (attempt(Atspi.Text.get_text, i, 0, n, default='') if n > 0 else '').replace('\ufffc', '')


def role(a, nk, states, name):
    if nk == 'toggle-button':
        return 'button' if name else 'switch'
    if nk in ('text', 'entry') and not has(a, Atspi.StateType.EDITABLE, states) and nk == 'text':
        return 'text'
    if nk in ('push-button', 'button', 'toggle-button') and nick(attempt(a.get_parent) or a) == 'menu-bar':
        return 'menuitem'  # Electron のメニューバーの見出しは、ボタンとして伝わる
    if nk == 'file-chooser' and nick(attempt(a.get_parent) or a) != 'application':
        return ''  # ダイアログの中の、ファイルを選ぶ部分。二重のダイアログにしない
    if nk == 'menu':
        # メニューバーに並ぶ見出しも「menu」と伝わる
        p = attempt(a.get_parent)
        return 'menuitem' if p is not None and nick(p) in ('menu-bar', 'menu', 'popup-menu') else 'menu'
    return ROLES.get(nk, '')


def extents(a, kind):
    c = attempt(a.get_component_iface)
    if not c:
        return None
    r = attempt(Atspi.Component.get_extents, c, kind)
    if r is None or r.x < -100000 or r.y < -100000 or r.width < 0 or r.height < 0:
        return None
    return [r.x, r.y, r.width, r.height]


class Space:
    """部品の位置を、画面の画素に直す決まり。ツールキットによって、窓の中の位置しか答えなかったり、拡大の前の値で答えたりする"""

    def __init__(self, top, win):
        self.kind, self.dx, self.dy, self.k, self.web = Atspi.CoordType.SCREEN, 0, 0, 1, (0, 0)
        s, w = extents(top, Atspi.CoordType.SCREEN), extents(top, Atspi.CoordType.WINDOW)
        if win and win.get('popup'):  # Wayland で開いた一覧やメニュー。位置は、元のウィンドウの左上から数えて答える
            self.dx, self.dy = win['client'][:2]
            return
        if not win:
            if not s and w:
                self.kind = Atspi.CoordType.WINDOW
            return
        size = s or w
        if win.get('csd') and w and not same(w, win['client']):
            # 自分で飾りと影を描くウィンドウ。部品の位置には、影の分が入る。中身の左上が、見た目の左上になる
            inner = [r for r in (extents(c, Atspi.CoordType.WINDOW) for _, c in children(top)) if r and r[2] > 0 and r[3] > 0]
            self.kind = Atspi.CoordType.WINDOW
            self.dx, self.dy = (win['client'][i] - min([r[i] for r in inner] or [w[i]]) for i in (0, 1))
            self.plug(top)
            return
        for k in (1, 1.25, 1.5, 1.75, 2, 3):
            if size and any(abs(size[2] * k - r[2]) <= 4 and abs(size[3] * k - r[3]) <= 4 for r in (win['client'], win['rect'], win['frame'])):
                self.k = k
                break
        # 画面の中の位置が、窓の本当の位置と合っていれば、そのまま使う。Wayland では、いつも窓の中の位置なので、比べない
        if s and not wayland and any(abs(s[0] * self.k - r[0]) <= 3 and abs(s[1] * self.k - r[1]) <= 3 for r in (win['client'], win['rect'], win['frame'])):
            return
        # 飾りの付いた窓では、窓の中の位置の原点が、中身の左上のときと、飾りも含めた左上のときがある
        base = win['frame'] if size and abs(size[2] * self.k - win['frame'][2]) <= 2 and abs(size[3] * self.k - win['frame'][3]) <= 2 and win['frame'] != win['client'] else win['client']
        self.kind, self.dx, self.dy = Atspi.CoordType.WINDOW, base[0], base[1]
        if w:
            self.dx, self.dy = base[0] - w[0] * self.k, base[1] - w[1] * self.k
        if wayland:
            self.plug(top)

    def plug(self, top):
        """Wayland の WebKitGTK は、ウェブの画面の左上から数えた位置を答える。その画面を入れる枠の場所の分を、足せるようにする"""
        global unread
        was, stack = unread, [(top, 0)]
        while stack:
            a, depth = stack.pop()
            kids = [(i, c) for i, c in children(a) if showing(c)]
            for _, c in kids:
                hit = socket(c, self.rect(a), kids, self)
                if hit:
                    self.web, unread = (hit[0] - self.dx, hit[1] - self.dy), was
                    return
                if depth < 20 and attributes_of(c).get('toolkit') != 'WebKitGTK' and nick(c) not in ('table', 'tree-table', 'tree', 'list', 'list-box', 'menu-bar'):
                    stack.append((c, depth + 1))
        unread = was  # 読めなかったものは、中身を読むときに、もう一度確かめる

    def origin(self, a):
        """その部品の位置の、数え始めの場所"""
        x, y = self.web if self.web != (0, 0) and attributes_of(a).get('toolkit') == 'WebKitGTK' else (0, 0)
        return self.dx + x, self.dy + y

    def rect(self, a):
        r = extents(a, self.kind)
        x, y = self.origin(a)
        return [r[0] * self.k + x, r[1] * self.k + y, r[2] * self.k, r[3] * self.k] if r else [0, 0, 0, 0]


def related(a, kind):
    for r in attempt(a.get_relation_set, default=[]) or []:
        if r.get_relation_type() == kind and r.get_n_targets():
            return r.get_target(0)
    return None


def children(a):
    global unread
    out, n = [], attempt(a.get_child_count, default=0)
    if n > 2000:
        unread = True  # 時間がかかりすぎるので、残りは読まない
    for i in range(min(n, 2000)):
        c = attempt(a.get_child_at_index, i)
        if c is not None:
            out.append((i, c))
    return out


def showing(a):
    s = states_of(a)
    if has(a, Atspi.StateType.VISIBLE, s) or has(a, Atspi.StateType.SHOWING, s):
        return True
    # WebKit の画面を入れる枠は、見えているかどうかを伝えない。本当に隠れているものは、中の部品が大きさを持たない
    return s is not None and (not s.get_states() or nick(a) == 'scroll-pane')


def socket(a, room, kids, space):
    """WebKitGTK の画面を入れる枠の、本当の場所。枠も中の区画も、画面を送ると一緒に動いたと答えるので、大きさだけを使い、GTK の部品の空いている所に当てはめる"""
    if nick(a) != 'filler' or attempt(a.get_child_count, default=0) != 1 or states_of(a) is None or states_of(a).get_states():
        return None
    inner = attempt(a.get_child_at_index, 0)
    if attributes_of(a).get('toolkit') == 'WebKitGTK':
        return room  # 枠の中の入れ物は、枠と同じ大きさ
    if inner is None or attributes_of(inner).get('toolkit') != 'WebKitGTK':
        return None
    x, y, w, h = room
    _, _, iw, ih = space.rect(inner)
    others = [r for r in (space.rect(c) for _, c in kids if c != a) if r[2] > 0 and r[3] > 0]
    xs, ys = [x, x + w - iw] + [r[0] + r[2] for r in others], [y, y + h - ih] + [r[1] + r[3] for r in others]
    for top in ys:
        for left in xs:
            if x - 1 <= left and y - 1 <= top and left + iw <= x + w + 1 and top + ih <= y + h + 1 and all(left + iw <= r[0] + 1 or r[0] + r[2] <= left + 1 or top + ih <= r[1] + 1 or r[1] + r[3] <= top + 1 for r in others):
                return [left, top, iw, ih]
    return None


def node(a, path, space, skip_web, depth=0, web=False, outer=None):
    global unread
    states = states_of(a)
    nk = nick(a)
    name = attempt(a.get_name, default='')
    r = role(a, nk, states, name)
    secret = nk == 'password-text'
    attrs = attributes_of(a)
    web = web or r == 'webview'
    o = {'role': r, 'id': attrs.get('id', '') or ('' if attrs.get('toolkit') == 'WebKitGTK' else attempt(a.get_accessible_id, default='')), 'rect': space.rect(a), 'path': path,
         'enabled': has(a, Atspi.StateType.ENABLED, states) or has(a, Atspi.StateType.SENSITIVE, states),
         'focused': has(a, Atspi.StateType.FOCUSED, states), 'selected': has(a, Atspi.StateType.SELECTED, states)}
    if outer:
        o['rect'] = outer
    body = ''
    if r in ('textbox', 'searchbox'):
        o['value'] = '' if secret else content(a)
    elif r in ('checkbox', 'radio', 'switch', 'tab'):
        on = Atspi.StateType.SELECTED if r == 'tab' else Atspi.StateType.CHECKED
        o['value'] = 'true' if has(a, on, states) or (nk == 'toggle-button' and has(a, Atspi.StateType.PRESSED, states)) else 'false'
    elif r in ('slider', 'progressbar'):
        v = attempt(a.get_value_iface)
        if v:
            o['value'] = '%g' % attempt(Atspi.Value.get_current_value, v, default=0)
    elif r == 'combobox':
        s = attempt(a.get_selection_iface)
        c = attempt(Atspi.Selection.get_selected_child, s, 0) if s and attempt(Atspi.Selection.get_n_selected_children, s, default=0) else None
        o['value'] = (attempt(c.get_name, default='') or content(c)) if c is not None else content(a)
        if not web and not o['value']:
            o['value'], name = name, ''  # GTK は、選んでいるものを名前として答える
    elif r != 'webview':
        body = content(a)
    if secret:
        o['secret'] = True
    label = related(a, Atspi.RelationType.LABELLED_BY) if r in FIELDS else None
    if label is not None:
        o['label'] = (content(label) or attempt(label.get_name, default='')).strip()
        # WebKitGTK は、見出しで囲んだ欄の名前に、見出しと欄の説明の両方をつなげて答える
        if web and o['label']:
            name = o['label']
    hint = attrs.get('placeholder-text') or attrs.get('placeholder')
    if hint:
        o['placeholder'] = hint
    if nk == 'scroll-pane':
        o['clips'] = True
    # 閉じているメニューや、選んでいないタブの中身は、見えていないので読まない
    closed = nk in ('menu', 'popup-menu') and not has(a, Atspi.StateType.SHOWING, states) or r == 'combobox' or (nk == 'menu' and r == 'menuitem' and not has(a, Atspi.StateType.SELECTED, states) and not has(a, Atspi.StateType.EXPANDED, states) and not any(has(c, Atspi.StateType.SHOWING) for _, c in children(a)[:1])) \
        or (nk == 'page-tab' and not has(a, Atspi.StateType.SELECTED, states))
    kids = [] if closed or (skip_web and r == 'webview') else children(a)
    if depth > 60 and kids:
        unread, kids = True, []
    kids = [(i, c) for i, c in kids if showing(c)]
    o['children'] = [node(c, path + [i], space, skip_web, depth + 1, web, outer if outer and nick(c) == 'scroll-pane' else socket(c, o['rect'], kids, space)) for i, c in kids]
    # ウェブの画面では、文字を直に持つ入れ物が、文字の部品を挟まずに中身を伝える
    if not r and body.strip():
        o['role'] = 'text'
    if not name and body.strip():
        name = body if not o['children'] or r in ('text', 'heading', 'listitem', 'cell', '') else ''
    o['name'] = name
    return o


# ---------------------------------------------------------------- X11
ulong, cint, ptr = ctypes.c_ulong, ctypes.c_int, ctypes.c_void_p


class Attributes(ctypes.Structure):
    _fields_ = [('x', cint), ('y', cint), ('width', cint), ('height', cint), ('border_width', cint), ('depth', cint), ('visual', ptr), ('root', ulong), ('c_class', cint), ('bit_gravity', cint),
                ('win_gravity', cint), ('backing_store', cint), ('backing_planes', ulong), ('backing_pixel', ulong), ('save_under', cint), ('colormap', ulong), ('map_installed', cint),
                ('map_state', cint), ('all_event_masks', ctypes.c_long), ('your_event_mask', ctypes.c_long), ('do_not_propagate_mask', ctypes.c_long), ('override_redirect', cint), ('screen', ptr)]


class Image(ctypes.Structure):
    _fields_ = [('width', cint), ('height', cint), ('xoffset', cint), ('format', cint), ('data', ptr), ('byte_order', cint), ('bitmap_unit', cint), ('bitmap_bit_order', cint), ('bitmap_pad', cint),
                ('depth', cint), ('bytes_per_line', cint), ('bits_per_pixel', cint), ('red_mask', ulong), ('green_mask', ulong), ('blue_mask', ulong)]


class Monitor(ctypes.Structure):
    _fields_ = [('name', ulong), ('primary', cint), ('automatic', cint), ('noutput', cint), ('x', cint), ('y', cint), ('width', cint), ('height', cint), ('mwidth', cint), ('mheight', cint), ('outputs', ptr)]


class KeyState(ctypes.Structure):
    _fields_ = [('group', ctypes.c_ubyte), ('locked_group', ctypes.c_ubyte), ('base_group', ctypes.c_ushort), ('latched_group', ctypes.c_ushort), ('mods', ctypes.c_ubyte), ('base_mods', ctypes.c_ubyte),
                ('latched_mods', ctypes.c_ubyte), ('locked_mods', ctypes.c_ubyte), ('compat_state', ctypes.c_ubyte), ('grab_mods', ctypes.c_ubyte), ('compat_grab_mods', ctypes.c_ubyte),
                ('lookup_mods', ctypes.c_ubyte), ('compat_lookup_mods', ctypes.c_ubyte), ('ptr_buttons', ctypes.c_ushort)]


class ClientMessage(ctypes.Structure):
    _fields_ = [('type', cint), ('serial', ulong), ('send_event', cint), ('display', ptr), ('window', ulong), ('message_type', ulong), ('format', cint), ('data', ctypes.c_long * 5), ('pad', ctypes.c_long * 24)]


KEYS = {'Enter': 0xff0d, 'Tab': 0xff09, 'Space': 0x20, 'Backspace': 0xff08, 'Escape': 0xff1b, 'Delete': 0xffff, 'Home': 0xff50, 'End': 0xff57, 'PageUp': 0xff55, 'PageDown': 0xff56,
        'ArrowLeft': 0xff51, 'ArrowUp': 0xff52, 'ArrowRight': 0xff53, 'ArrowDown': 0xff54, **{f'F{i}': 0xffbd + i for i in range(1, 13)}}
MODIFIERS = {'Shift': 0xffe1, 'Control': 0xffe3, 'Alt': 0xffe9, 'Meta': 0xffeb}
OURS = 'anomalyhunt-frame'  # 押す場所を示す枠。クリックを素通しするので、手前にあっても隠れたとはみなさない


def library(name, required=True):
    found = ctypes.util.find_library(name)
    try:
        return ctypes.CDLL(found or f'lib{name}.so.6')
    except OSError:
        if required:
            raise
        return None


class X11:
    def __init__(self):
        self.x = x = library('X11')
        self.t = library('Xtst')
        self.c = library('Xcomposite', False)
        self.r = library('Xrandr', False)
        for f, res, args in [
            (x.XOpenDisplay, ptr, [ctypes.c_char_p]), (x.XDefaultRootWindow, ulong, [ptr]), (x.XInternAtom, ulong, [ptr, ctypes.c_char_p, cint]), (x.XFree, cint, [ptr]), (x.XSync, cint, [ptr, cint]),
            (x.XGetWindowProperty, cint, [ptr, ulong, ulong, ctypes.c_long, ctypes.c_long, cint, ulong, ctypes.POINTER(ulong), ctypes.POINTER(cint), ctypes.POINTER(ulong), ctypes.POINTER(ulong), ctypes.POINTER(ptr)]),
            (x.XQueryTree, cint, [ptr, ulong, ctypes.POINTER(ulong), ctypes.POINTER(ulong), ctypes.POINTER(ptr), ctypes.POINTER(ctypes.c_uint)]),
            (x.XGetWindowAttributes, cint, [ptr, ulong, ctypes.POINTER(Attributes)]), (x.XTranslateCoordinates, cint, [ptr, ulong, ulong, cint, cint, ctypes.POINTER(cint), ctypes.POINTER(cint), ctypes.POINTER(ulong)]),
            (x.XQueryPointer, cint, [ptr, ulong] + [ctypes.POINTER(ulong)] * 2 + [ctypes.POINTER(cint)] * 4 + [ctypes.POINTER(ctypes.c_uint)]),
            (x.XGetImage, ctypes.POINTER(Image), [ptr, ulong, cint, cint, ctypes.c_uint, ctypes.c_uint, ulong, cint]), (x.XFreePixmap, cint, [ptr, ulong]),
            (x.XSendEvent, cint, [ptr, ulong, cint, ctypes.c_long, ptr]), (x.XRaiseWindow, cint, [ptr, ulong]), (x.XSetInputFocus, cint, [ptr, ulong, cint, ulong]), (x.XGetInputFocus, cint, [ptr, ctypes.POINTER(ulong), ctypes.POINTER(cint)]),
            (x.XMoveResizeWindow, cint, [ptr, ulong, cint, cint, ctypes.c_uint, ctypes.c_uint]), (x.XDisplayKeycodes, cint, [ptr, ctypes.POINTER(cint), ctypes.POINTER(cint)]),
            (x.XGetKeyboardMapping, ctypes.POINTER(ulong), [ptr, ctypes.c_ubyte, cint, ctypes.POINTER(cint)]), (x.XChangeKeyboardMapping, cint, [ptr, cint, cint, ctypes.POINTER(ulong), cint]),
            (x.XkbKeycodeToKeysym, ulong, [ptr, ctypes.c_ubyte, cint, cint]), (x.XkbGetState, cint, [ptr, ctypes.c_uint, ctypes.POINTER(KeyState)]), (x.XkbLockModifiers, cint, [ptr, ctypes.c_uint, ctypes.c_uint, ctypes.c_uint]),
            (self.t.XTestFakeKeyEvent, cint, [ptr, ctypes.c_uint, cint, ulong]), (self.t.XTestFakeButtonEvent, cint, [ptr, ctypes.c_uint, cint, ulong]), (self.t.XTestFakeMotionEvent, cint, [ptr, cint, cint, cint, ulong]),
        ]:
            f.restype, f.argtypes = res, args
        if self.c:
            self.c.XCompositeNameWindowPixmap.restype, self.c.XCompositeNameWindowPixmap.argtypes = ulong, [ptr, ulong]
            for f in (self.c.XCompositeRedirectWindow, self.c.XCompositeUnredirectWindow):
                f.restype, f.argtypes = None, [ptr, ulong, cint]
        if self.r:
            self.r.XRRGetMonitors.restype, self.r.XRRGetMonitors.argtypes = ctypes.POINTER(Monitor), [ptr, ulong, cint, ctypes.POINTER(cint)]
            self.r.XRRFreeMonitors.restype, self.r.XRRFreeMonitors.argtypes = None, [ctypes.POINTER(Monitor)]
        self.d = x.XOpenDisplay(None)
        if not self.d:
            raise Failure('X11 の画面につながりません')
        # 既定では、消えたばかりのウィンドウを読んだだけで、プログラムごと終わってしまう
        self.failed = False
        handler = ctypes.CFUNCTYPE(cint, ptr, ptr)

        def on_error(_d, _e):
            self.failed = True
            return 0
        self.handler = handler(on_error)
        x.XSetErrorHandler.argtypes = [handler]
        x.XSetErrorHandler(self.handler)
        self.root = x.XDefaultRootWindow(self.d)
        self.atoms = {}
        self.spare = None
        self.down, self.caps = [], False
        self.lent = {}
        self.turn = 0

    def sync(self):
        self.x.XSync(self.d, 0)

    def atom(self, name):
        if name not in self.atoms:
            self.atoms[name] = self.x.XInternAtom(self.d, name.encode(), 0)
        return self.atoms[name]

    def prop(self, w, name):
        kind, fmt, n, rest, data = ulong(), cint(), ulong(), ulong(), ptr()
        if self.x.XGetWindowProperty(self.d, w, self.atom(name), 0, 1 << 20, 0, 0, ctypes.byref(kind), ctypes.byref(fmt), ctypes.byref(n), ctypes.byref(rest), ctypes.byref(data)) or not data.value:
            return None
        try:
            if fmt.value == 32:
                return list(ctypes.cast(data, ctypes.POINTER(ulong))[:n.value])
            return ctypes.string_at(data, n.value) if fmt.value == 8 else None
        finally:
            self.x.XFree(data)

    def number(self, w, name):
        v = self.prop(w, name)
        return v[0] if isinstance(v, list) and v else 0

    def title(self, w):
        v = self.prop(w, '_NET_WM_NAME') or self.prop(w, 'WM_NAME')
        return v.decode('utf-8', 'replace') if isinstance(v, bytes) else ''

    def tree(self, w):
        root, parent, kids, n = ulong(), ulong(), ptr(), ctypes.c_uint()
        if not self.x.XQueryTree(self.d, w, ctypes.byref(root), ctypes.byref(parent), ctypes.byref(kids), ctypes.byref(n)):
            return 0, []
        out = list(ctypes.cast(kids, ctypes.POINTER(ulong))[:n.value]) if kids.value else []
        if kids.value:
            self.x.XFree(kids)
        return parent.value, out

    def attributes(self, w):
        a = Attributes()
        return a if self.x.XGetWindowAttributes(self.d, w, ctypes.byref(a)) else None

    def rect(self, w, a=None):
        a = a or self.attributes(w)
        if not a:
            return None
        x, y, c = cint(), cint(), ulong()
        self.x.XTranslateCoordinates(self.d, w, self.root, 0, 0, ctypes.byref(x), ctypes.byref(y), ctypes.byref(c))
        return [x.value, y.value, a.width, a.height]

    def frame_of(self, w):
        """飾りも含めた、いちばん外側のウィンドウ"""
        for _ in range(20):
            parent, _kids = self.tree(w)
            if not parent or parent == self.root:
                return w
            w = parent
        return w

    def client_of(self, w, depth=0):
        """飾りの中にある、アプリのウィンドウ"""
        if self.prop(w, 'WM_STATE') is not None:
            return w
        if depth < 4:
            for k in reversed(self.tree(w)[1]):
                hit = self.client_of(k, depth + 1)
                if hit:
                    return hit
        return 0

    def describe(self, top, client=None):
        a = self.attributes(top)
        if not a or a.map_state != 2 or a.c_class == 2:  # 見えていないものと、入力を受けるだけのもの
            return None
        client = client or self.client_of(top) or top
        frame, inner = self.rect(top, a), self.rect(client)
        if not frame or not inner:
            return None
        # 自分で飾りを描くアプリは、影の分だけ、見た目より大きいウィンドウを作る
        e = self.prop(client, '_GTK_FRAME_EXTENTS') or self.prop(top, '_GTK_FRAME_EXTENTS') or []
        shown = [frame[0] + e[0], frame[1] + e[2], frame[2] - e[0] - e[1], frame[3] - e[2] - e[3]] if len(e) == 4 else frame
        return {'id': top, 'xid': client, 'pid': self.number(client, '_NET_WM_PID'), 'title': self.title(client), 'client': inner, 'frame': frame, 'rect': shown, 'menu': bool(a.override_redirect)}

    def windows(self):
        """見えているウィンドウ。手前から順"""
        self.sync()
        out = [w for w in (self.describe(t) for t in reversed(self.tree(self.root)[1])) if w]
        listed = self.prop(self.root, '_NET_CLIENT_LIST')
        if listed:
            # ウィンドウの管理役が知らない、通常の大きなウィンドウ（合成のための下地など）は除く
            out = [w for w in out if w['xid'] in listed or w['menu'] or w['pid']]
        return out

    def active(self):
        w = self.number(self.root, '_NET_ACTIVE_WINDOW')
        if w:
            return w
        f, r = ulong(), cint()
        self.x.XGetInputFocus(self.d, ctypes.byref(f), ctypes.byref(r))
        return f.value

    def managed(self):
        w = self.number(self.root, '_NET_SUPPORTING_WM_CHECK')
        return bool(w and self.number(w, '_NET_SUPPORTING_WM_CHECK') == w)

    def tell(self, w, message, *data):
        e = ClientMessage(type=33, window=w, message_type=self.atom(message), format=32)
        for i, v in enumerate(data):
            e.data[i] = v
        self.x.XSendEvent(self.d, self.root, 0, (1 << 19) | (1 << 20), ctypes.byref(e))
        self.sync()

    def raise_(self, w):
        # sway と i3 は、ほかのプログラムからの頼みでは、目印を付けるだけで手前に出さない
        for sock, command in (('SWAYSOCK', 'swaymsg'), ('I3SOCK', 'i3-msg')):
            if os.environ.get(sock):
                run(command, f"[id={w['xid']}] focus")
                self.x.XRaiseWindow(self.d, w['xid'])
                return self.sync()
        if self.managed():
            self.tell(w['xid'], '_NET_ACTIVE_WINDOW', 2, 0, 0)
        else:
            self.focus(w)

    def close(self, w):
        self.tell(w['xid'], '_NET_CLOSE_WINDOW', 0, 2)

    def dialog(self, w):
        return self.atom('_NET_WM_WINDOW_TYPE_DIALOG') in (self.prop(w['xid'], '_NET_WM_WINDOW_TYPE') or [])

    def belongs(self, w, mine, _portals):
        """ファイルを選ぶダイアログなどは、OS の別のプロセスが描く。アプリのウィンドウに付いているものだけを、アプリのものとみなす"""
        return self.number(w['xid'], 'WM_TRANSIENT_FOR') in mine

    def classes(self, w):
        v = self.prop(w['xid'], 'WM_CLASS')
        return v.decode('utf-8', 'replace').strip('\0').split('\0') if isinstance(v, bytes) else []

    def focus(self, w):
        self.x.XRaiseWindow(self.d, w['id'])
        self.x.XSetInputFocus(self.d, w['xid'], 2, 0)
        self.sync()

    def place(self, w, x, y, width=None, height=None):
        """見た目の左上が x・y に来るように動かす。管理役によって、影や飾りの数え方が違うので、結果を見て直す"""
        ax, ay = x, y
        if os.environ.get('SWAYSOCK'):
            # 画面いっぱいに並べる管理役では、浮かせないと、位置も大きさも変えられない
            run('swaymsg', f"[id={w['xid']}] floating enable")
            time.sleep(0.1)
            w = self.describe(w['id'], w['xid']) or w
        elif os.environ.get('I3SOCK'):
            run('i3-msg', f"[id={w['xid']}] floating enable")
            time.sleep(0.1)
            w = self.describe(self.frame_of(w['xid']), w['xid']) or w
        dw, dh = w['client'][2] - w['rect'][2], w['client'][3] - w['rect'][3]
        now = w
        for turn in range(4):
            if os.environ.get('SWAYSOCK'):
                if width is not None:
                    run('swaymsg', f"[id={w['xid']}] resize set width {int(width + dw)} px height {int(height + dh)} px")
                run('swaymsg', f"[id={w['xid']}] move absolute position {int(ax)} {int(ay)}")
            elif self.managed() and not (turn and now['rect'] == w['rect']):  # この頼み方に応えない管理役もある
                sized = width is not None
                self.tell(w['xid'], '_NET_MOVERESIZE_WINDOW', 1 | (1 << 8) | (1 << 9) | ((1 << 10) | (1 << 11) if sized else 0) | (2 << 12), int(ax), int(ay), int((width or 0) + dw), int((height or 0) + dh))
            else:
                self.x.XMoveResizeWindow(self.d, w['xid'] if self.managed() else w['id'], int(ax), int(ay), int(width + dw if width else w['client'][2]), int(height + dh if height else w['client'][3]))
            # 混んでいると、反映が遅れる。動く前の位置をもとに直すと、行き過ぎる
            was = last = now['rect']
            for _ in range(6):
                time.sleep(0.15)
                self.sync()
                now = self.describe(w['id'], w['xid']) or now
                there = abs(x - now['rect'][0]) <= 1 and abs(y - now['rect'][1]) <= 1 and (width is None or abs(width - now['rect'][2]) <= 1 and abs(height - now['rect'][3]) <= 1)
                if there or now['rect'] == last != was:
                    break
                last = now['rect']
            ex, ey = x - now['rect'][0], y - now['rect'][1]
            ew, eh = (width - now['rect'][2], height - now['rect'][3]) if width is not None else (0, 0)
            if max(abs(ex), abs(ey), abs(ew), abs(eh)) <= 1:
                break
            ax, ay, dw, dh = ax + ex, ay + ey, dw + ew, dh + eh
        return now['rect']

    # ---- マウスとキーボード
    def pointer(self):
        r, c, x, y, a, b, m = ulong(), ulong(), cint(), cint(), cint(), cint(), ctypes.c_uint()
        self.x.XQueryPointer(self.d, self.root, *map(ctypes.byref, (r, c, x, y, a, b, m)))
        return x.value, y.value

    def move(self, x, y):
        self.t.XTestFakeMotionEvent(self.d, -1, int(round(x)), int(round(y)), 0)
        self.sync()

    def button(self, n, down):
        self.hold(self.t.XTestFakeButtonEvent, n, down)

    def raw_key(self, code, down):
        self.hold(self.t.XTestFakeKeyEvent, code, down)

    def hold(self, send, n, down):
        """押したままのものを覚えておく。途中で止められても、人の操作に残さない"""
        if down:
            self.down.append((send, n))
        send(self.d, n, 1 if down else 0, 0)
        self.sync()
        if not down and (send, n) in self.down:
            self.down.remove((send, n))

    def release(self):
        for send, n in reversed(self.down[:]):
            self.hold(send, n, False)
        if self.caps:
            self.x.XkbLockModifiers(self.d, 0x100, 2, 2)
            self.caps = False
            self.sync()

    def state(self):
        s = KeyState()
        self.x.XkbGetState(self.d, 0x100, ctypes.byref(s))
        return s

    def code(self, sym):
        """その文字を打つキーと、Shift が要るか。いまの配列にない文字は、使われていないキーに割り当てる"""
        lo, hi = cint(), cint()
        self.x.XDisplayKeycodes(self.d, ctypes.byref(lo), ctypes.byref(hi))
        group = self.state().group
        for level in (0, 1):
            for c in range(lo.value, hi.value + 1):
                if self.x.XkbKeycodeToKeysym(self.d, c, group, level) == sym and c not in self.lent.values():
                    return c, bool(level)
        if sym in self.lent:
            return self.lent[sym], False
        if self.spare is None:
            per = cint()
            n = hi.value - lo.value + 1
            m = self.x.XGetKeyboardMapping(self.d, lo.value, n, ctypes.byref(per))
            self.spare = [lo.value + i for i in range(n) if not any(m[i * per.value + j] for j in range(per.value))][-12:]
            self.x.XFree(m)
        if not self.spare:
            raise Failure('この文字を打つための、空いているキーがありません')
        # 前に打った文字を、アプリが読み終える前に、同じキーの意味を変えない
        c = self.spare[self.turn % len(self.spare)]
        self.turn += 1
        if c in self.lent.values():
            time.sleep(0.05)
            self.lent = {k: v for k, v in self.lent.items() if v != c}
        self.assign(c, sym)
        self.lent[sym] = c
        time.sleep(0.05)
        return c, False

    def prepare(self, syms):
        """打つたびに割り当てるので、先にすることはない"""

    def assign(self, code, sym):
        syms = (ulong * 2)(sym, sym)
        self.x.XChangeKeyboardMapping(self.d, code, 2, syms, 1)
        self.sync()

    def restore(self):
        for c in set(self.lent.values()):
            self.assign(c, 0)
        self.lent = {}

    def press(self, sym, modifiers=()):
        code, shift = self.code(sym)
        held = [self.code(MODIFIERS[m])[0] for m in modifiers]
        if shift and 'Shift' not in modifiers:
            held.append(self.code(MODIFIERS['Shift'])[0])
        # Caps Lock が入ったままだと、大文字と小文字が入れ替わる
        self.caps = bool(self.state().locked_mods & 2)
        if self.caps:
            self.x.XkbLockModifiers(self.d, 0x100, 2, 0)
        try:
            for h in held:
                self.raw_key(h, True)
            self.raw_key(code, True)
            time.sleep(0.008)
            self.raw_key(code, False)
        finally:
            self.release()

    # ---- 撮影
    def capture(self, w, file):
        """ほかのウィンドウの下に隠れていても、そのウィンドウの中身を写す。BMP で書く"""
        a = self.attributes(w)
        if not a or a.map_state != 2:
            raise Failure('ウィンドウが見えません')
        redirected, pix = False, 0
        if self.c:
            self.failed = False
            pix = self.c.XCompositeNameWindowPixmap(self.d, w)
            self.sync()
            if self.failed:
                pix, self.failed = 0, False
                self.c.XCompositeRedirectWindow(self.d, w, 0)
                self.sync()
                redirected = not self.failed
                time.sleep(0.25)  # 描き直されるのを待つ
                self.failed = False
                pix = self.c.XCompositeNameWindowPixmap(self.d, w)
                self.sync()
                if self.failed:
                    pix = 0
        try:
            self.failed = False
            if not pix:
                # 画面をそのまま写すことになるので、手前に重なったほかのアプリの中身を、記録に残さない
                all_ = self.windows()
                at = next((i for i, o in enumerate(all_) if w in (o['id'], o['xid'])), None)
                if at is None or any(o['pid'] != all_[at]['pid'] and o['title'] != OURS and crossed(o['frame'], all_[at]['frame']) for o in all_[:at]):
                    raise Failure('ほかのウィンドウが重なっているため、撮影できません')
            img = self.x.XGetImage(self.d, pix or w, 0, 0, a.width, a.height, 0xffffffff, 2)
            if not img:
                raise Failure('ウィンドウを撮影できません')
            i = img.contents
            try:
                if i.bits_per_pixel != 32:
                    raise Failure(f'この色の深さ（{i.bits_per_pixel}）の画面は撮影できません')
                data = ctypes.string_at(i.data, i.bytes_per_line * i.height)
                # 自分で描いた影は、ウィンドウの外側。位置の答え方とそろえる
                d = self.describe(w)
                cut = [d['rect'][0] - d['frame'][0], d['rect'][1] - d['frame'][1], d['rect'][2], d['rect'][3]] if d else [0, 0, i.width, i.height]
                left, top, width, height = max(0, cut[0]), max(0, cut[1]), min(cut[2], i.width), min(cut[3], i.height)
                data = b''.join(data[y * i.bytes_per_line + left * 4:y * i.bytes_per_line + (left + width) * 4] for y in range(top, top + height))
            finally:
                self.x.XFree(i.data)
                self.x.XFree(img)
            with open(file, 'wb') as f:
                f.write(b'BM' + struct.pack('<IHHI', 54 + len(data), 0, 0, 54) + struct.pack('<IiiHHIIiiII', 40, width, -height, 1, 32, 0, len(data), 0, 0, 0, 0))
                f.write(data)
        finally:
            if pix:
                self.x.XFreePixmap(self.d, pix)
            if redirected:
                self.c.XCompositeUnredirectWindow(self.d, w, 0)
            self.sync()

    def pixels(self, w):
        """ウィンドウの中身と、1行の長さ・高さ"""
        a = self.attributes(w)
        img = a and self.x.XGetImage(self.d, w, 0, 0, a.width, a.height, 0xffffffff, 2)
        if not img:
            raise Failure('ウィンドウを撮影できません')
        i = img.contents
        try:
            return ctypes.string_at(i.data, i.bytes_per_line * i.height), i.bytes_per_line, i.height
        finally:
            self.x.XFree(i.data)
            self.x.XFree(img)

    def buttons(self, w, count):
        """OS のダイアログの、下に並んだボタンの場所。部品として読めないので、カーソルを重ねて、色が変わった範囲から求める"""
        d = self.describe(w)
        if not d:
            raise Failure('ダイアログがありません')
        fx, fy, fw, fh = d['frame']
        x, y, width, height = d['client']
        was, out = self.pointer(), []
        try:
            self.move(x + width / 2, y + 3)
            time.sleep(0.3)
            base, line, rows = self.pixels(w)
            at = x + 8
            while at < x + width - 4 and len(out) < count:
                self.move(at, y + height - 16)
                time.sleep(0.3)
                now, _, _ = self.pixels(w)
                box = None
                for row in range(max(0, rows - 80), min(rows, len(now) // line)):
                    a, b = base[row * line:(row + 1) * line], now[row * line:(row + 1) * line]
                    if a != b:
                        cols = [i // 4 for i in range(0, line, 4) if a[i:i + 4] != b[i:i + 4]]
                        box = [min(cols[0], box[0]), box[1], max(cols[-1], box[2]), row] if box else [cols[0], row, cols[-1], row]
                if box and box[2] - box[0] > 8 and box[3] - box[1] > 8:
                    out.append([fx + box[0], fy + box[1], box[2] - box[0] + 1, box[3] - box[1] + 1])
                    at = max(at + 8, fx + box[2] + 8)
                else:
                    at += 12
        finally:
            self.move(*was)
        # 色の変わらない見た目の設定では、同じ幅で並んでいるとみなす
        return out if len(out) == count else [[x + width * i / count, y + height - 34, width / count, 34] for i in range(count)]

    def screens(self):
        n = cint()
        m = self.r.XRRGetMonitors(self.d, self.root, 1, ctypes.byref(n)) if self.r else None
        out = [[m[i].x, m[i].y, m[i].width, m[i].height] for i in range(n.value)] if m else [self.rect(self.root)]
        if m:
            self.r.XRRFreeMonitors(m)
        area = self.prop(self.root, '_NET_WORKAREA')
        if isinstance(area, list) and len(area) >= 4:
            at = self.number(self.root, '_NET_CURRENT_DESKTOP') * 4
            wx, wy, ww, wh = area[at:at + 4] if len(area) >= at + 4 else area[:4]
            cut = []
            for x, y, w, h in out:
                l, t = max(x, wx), max(y, wy)
                r, b = min(x + w, wx + ww), min(y + h, wy + wh)
                cut.append([l, t, r - l, b - t] if r > l and b > t else [x, y, w, h])
            out = cut
        return out


x11 = None
X_ERROR = ''
try:
    if not os.environ.get('DISPLAY'):
        raise Failure('環境変数 DISPLAY がありません')
    x11 = X11()
except (Failure, OSError) as e:
    X_ERROR = str(e)
wayland = False  # x11 が、X11 ではなく sway を指しているか
if not x11:
    try:
        x11, wayland = Sway(), True
    except (Failure, OSError):
        pass


# ---------------------------------------------------------------- アプリ
def family(pid):
    """アプリと、その子のプロセス"""
    kids = {}
    for d in os.listdir('/proc'):
        if d.isdigit():
            try:
                with open(f'/proc/{d}/stat') as f:
                    kids.setdefault(int(f.read().rsplit(')', 1)[1].split()[1]), []).append(int(d))
            except (OSError, IndexError, ValueError):
                pass
    out, queue = {pid}, [pid]
    while queue:
        for k in kids.get(queue.pop(), []):
            if k not in out:
                out.add(k)
                queue.append(k)
    return out


def portals(pids):
    """ファイルを選ぶダイアログなどを描く OS のプロセス（ポータル）のうち、いま、このアプリの頼みだけに応えているもの。
    ダイアログからは持ち主が分からないので、ポータルが頼みごとに出している、頼んだ側のつながりの番号が入った名前から調べる"""
    if 'portals' in memo:
        return memo['portals']
    out = memo['portals'] = set()
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION)

        def ask(to, path, what, name, *a):
            return bus.call_sync(to, path, what, name, GLib.Variant('(s)', a) if a else None, None, 0, 2000, None).unpack()[0]
        dbus = ('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus')
        names = [n for n in ask(*dbus, 'ListNames') if n.startswith('org.freedesktop.impl.portal.')]
    except Exception:  # noqa: BLE001
        memo['blurred'] = True
        return out
    for n in names:
        try:
            tree = ask(n, '/org/freedesktop/portal/desktop/request', 'org.freedesktop.DBus.Introspectable', 'Introspect')
            who = {ask(*dbus, 'GetConnectionUnixProcessID', ':' + c.replace('_', '.')) for c in re.findall(r'<node name="(\d+_\d+)"', tree)}
            if who and who <= pids:
                out.add(ask(*dbus, 'GetConnectionUnixProcessID', n))
            elif who & pids:
                memo['blurred'] = True  # どれがこのアプリのダイアログか、見分けられない
        except Exception:  # noqa: BLE001  持ち主を確かめられなければ、このアプリのものとはみなさない
            memo['blurred'] = True
    return out


gathered = set()  # 位置を確かめ終えたダイアログ


class App:
    def __init__(self, pid):
        if pid <= 0 or not os.path.exists(f'/proc/{pid}'):
            raise Failure('アプリが動いていません')
        self.pid, self.pids = pid, family(pid)
        self.windows, self.others = [], []
        if x11:
            self.others = [w for w in x11.windows() if w['title'] != OURS]
            mine = {w['xid'] for w in self.others if w['pid'] in self.pids}
            # 保存先のダイアログに、上書きの確認が付くなど、ダイアログにさらにダイアログが付くことがある
            more = bool(mine)
            while more:
                more = {w['xid'] for w in self.others if w['xid'] not in mine and x11.belongs(w, mine, lambda: portals(self.pids))}
                mine |= more
            self.windows = [w for w in self.others if w['pid'] in self.pids or w['xid'] in mine]

    def gather(self, area):
        """操作パネルの下や画面の外にはみ出したダイアログを、1度だけ、見える範囲に寄せる"""
        main = {w['pid'] for w in self.windows if w['pid'] in self.pids}
        for w in self.windows:
            x, y, width, height = w['rect']
            ax, ay, aw, ah = area
            if w['menu'] or w['xid'] in gathered or not (w['pid'] not in main or x11.dialog(w)):
                continue
            gathered.add(w['xid'])
            if x >= ax and y >= ay and x + width <= ax + aw and y + height <= ay + ah:
                continue
            nw, nh = min(width, aw), min(height, ah)
            attempt(x11.place, w, max(ax, min(x, ax + aw - nw)), max(ay, min(y, ay + ah - nh)), nw, nh)
            time.sleep(0.3)
            self.__init__(self.pid)

    def tops(self):
        """手前から順の、画面に出ているいちばん外側の部品"""
        global unread
        if Atspi is None or AT_ERROR:
            raise Failure(f'読み上げの仕組み（AT-SPI）を使えません（{AT_ERROR}）')
        foreign = {w['pid']: {v['title'] for v in self.windows if v['pid'] == w['pid']} for w in self.windows if w['pid'] and w['pid'] not in self.pids}
        found = []
        desk = Atspi.get_desktop(0)
        desk.clear_cache()
        for i in range(attempt(desk.get_child_count, default=0)):
            try:
                a = desk.get_child_at_index(i)
                pid = a.get_process_id() if a is not None else 0
            except Exception:  # noqa: BLE001  ほかのアプリが答えなくても、かまわない
                continue
            # ウィンドウの一覧が分からない画面でも、ファイルを選ぶダイアログ（ポータル）は、このアプリが頼んだものだけを扱う
            portal = not x11 and pid not in self.pids and str(attempt(a.get_name, default='')).startswith('xdg-desktop-portal') and pid in portals(self.pids)
            if pid not in self.pids and pid not in foreign and not portal:
                continue
            # 前に読んだ値が残らないように、毎回、控えを捨てる。控えを使わない設定（Cache.NONE）は、読む途中で止まることがある
            attempt(a.clear_cache)
            for j, t in children(a):
                states = states_of(t)
                if not (has(t, Atspi.StateType.SHOWING, states) or has(t, Atspi.StateType.VISIBLE, states)):
                    continue
                name = attempt(t.get_name, default='')
                if portal and nick(t) not in ('file-chooser', 'dialog', 'alert'):
                    continue
                # 題名のないダイアログ（上書きの確認など）は、部品の側にだけ名前が付く。どのウィンドウのものかは、pair が決める
                if pid in foreign and name not in foreign[pid] and not ('' in foreign[pid] and nick(t) in ('dialog', 'alert')):
                    continue
                found.append((pid, j, t, name, extents(t, Atspi.CoordType.SCREEN) or extents(t, Atspi.CoordType.WINDOW) or [0, 0, 0, 0]))
        out, items = [], [(pid, name, r) for pid, _, _, name, r in found]
        hits = pair(items, self.windows, self.pids, not wayland)
        if missed(items, self.windows, self.pids, hits):
            memo['blurred'] = True  # 扱えないダイアログが映っている。伏せる値がないとは言えない
        for (pid, j, t, _, r), k in zip(found, hits):
            if k is False:
                continue
            best = None if k is None else (k, self.windows[k])
            if not best and self.windows and not has(t, Atspi.StateType.SHOWING):
                continue
            if not best and wayland and self.windows and pid in self.pids:
                # sway は、一覧やメニューをウィンドウとして数えない。いつも、いちばん手前にある
                base = next((w for w in self.windows if w['focused']), self.windows[0])
                out.append((-1, [pid, j], t, {**base, 'popup': True, 'rect': [base['client'][0] + r[0], base['client'][1] + r[1], r[2], r[3]]}))
                continue
            out.append((best[0] if best else 1000 + j, [pid, j], t, best[1] if best else None))
        return sorted(out, key=lambda v: v[0])

    def trail(self, path):
        """道順をたどり、途中も含めた部品を、外側から順に返す"""
        if not path or len(path) < 2:
            return None
        top = next((t for _, p, t, _ in self.tops() if p == path[:2]), None)
        if top is None:
            return None
        out = [top]
        for i in path[2:]:
            c = attempt(out[-1].get_child_at_index, i)
            if c is None:
                return None
            out.append(c)
        return out

    def front(self):
        """手前のウィンドウ。メニューなどの、一時的なものは除く"""
        solid = [w for w in self.windows if not w['menu']]
        if not solid:
            raise Failure('アプリのウィンドウがありません')
        now = x11.active()
        return next((w for w in solid if now in (w['xid'], w['id'])), solid[0])

    def activate(self):
        need_x()
        w = self.front()
        for i in range(30):
            now = x11.active()
            if any(now in (m['xid'], m['id']) for m in self.windows):
                if i:
                    time.sleep(0.15)  # 手前に出た直後は、入力が失われることがある
                return
            if i % 5 == 0:
                x11.raise_(w)
            if i == 10:  # 頼みに応えない管理役では、入力先を直に移す
                x11.focus(w)
            time.sleep(0.1)
        raise Failure('アプリを手前に出せませんでした。ほかのアプリを操作していないかを確かめてください')

    def check(self, *points):
        self.activate()
        for x, y in points:
            for i in range(20):
                self.__init__(self.pid)
                hit = next((w for w in self.others if inside(w['rect'], x, y)), None)
                if hit and any(hit['id'] == w['id'] for w in self.windows):
                    break
                if wayland and any(w and w.get('popup') and inside(w['rect'], x, y) for _, _, _, w in self.tops()):
                    break
                if i == 0:
                    x11.raise_(self.front())
                time.sleep(0.1)
            else:
                raise Failure('押す場所が、ほかのアプリのウィンドウに隠れています')
        # 通知などの面は、ウィンドウの一覧に出てこない。消えるのを少し待つ
        for i in range(20) if wayland else []:
            if x11.clear(points):
                break
            time.sleep(0.1)
        else:
            if wayland:
                raise Failure('押す場所が、通知など、ほかの面に隠れています')

    def settle(self, path):
        """道順の先の欄に、カーソルがなければ置く。ダイアログの後ろの画面など、ほかの欄に打たないため"""
        if not path:
            return
        top, way = next((w for _, p, _, w in self.tops() if p == path[:2]), None), self.trail(path)
        if not way:
            raise Failure('文字を入れる欄が見つかりません')
        f = way[-1]
        for i in range(20):
            front = top is None or x11.active() in (top['xid'], top['id'])
            attempt(f.clear_cache)
            if front and has(f, Atspi.StateType.FOCUSED, attempt(f.get_state_set)):
                return
            if i % 5 == 0:
                if not front:
                    x11.raise_(top)
                c = attempt(f.get_component_iface)
                if c:
                    attempt(Atspi.Component.grab_focus, c)
            time.sleep(0.1)
        raise Failure('文字を入れる欄に、カーソルを置けませんでした')

    def focus(self):
        """カーソルのある部品"""
        memo.clear()
        for _, _, t, _ in self.tops():
            stack = [t]
            while stack:
                a = stack.pop()
                if has(a, Atspi.StateType.FOCUSED) and (nick(a) in ('text', 'entry', 'password-text', 'spin-button', 'search-box') or has(a, Atspi.StateType.EDITABLE)):
                    return a
                stack.extend(c for _, c in children(a) if has(c, Atspi.StateType.VISIBLE))
        return None


def inside(r, x, y):
    return r[0] <= x < r[0] + r[2] and r[1] <= y < r[1] + r[3]


def need_x():
    if not x11:
        raise Failure('NO_X11')


def symbol(name):
    if name in KEYS:
        return KEYS[name]
    if len(name) == 1:
        return char(name.lower())
    raise Failure(f'知らないキーです: {name}')


def char(c):
    n = ord(c)
    return {'\n': 0xff0d, '\t': 0xff09}.get(c) or (n if 0x20 <= n < 0x7f or 0xa0 <= n < 0x100 else 0x01000000 | n)


def restoring(f):
    """人のカーソルを、終わったら元の場所へ戻す"""
    was = x11.pointer()
    f()
    time.sleep(0.06)
    if not wayland:  # 人のカーソルの場所が分からない画面では、動かした先に残す
        x11.move(*was)


def glide(a, b, steps, wait):
    for i in range(1, steps + 1):
        x11.move(a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps)
        time.sleep(wait)


def locked():
    return run('loginctl', 'show-session', os.environ.get('XDG_SESSION_ID', 'auto'), '-p', 'LockedHint', '--value').strip() == 'yes'


def outward(w):
    x, y, width, height = w['rect']
    return {'id': w['id'], 'pid': w['pid'], 'title': w['title'], 'owner': owner(w), 'bounds': {'x': x, 'y': y, 'width': width, 'height': height}}


def owner(w):
    try:
        with open(f"/proc/{w['pid']}/comm") as f:
            name = f.read().strip()
    except OSError:
        name = ''
    return ' '.join([name] + x11.classes(w))


def run(*args):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return ''


def lands(top, s, at, mine):
    """その場所を押したときに当たるのが、mine のどれかか、その中の部品か"""
    hit = top
    for _ in range(20):
        c = attempt(hit.get_component_iface)
        x, y = s.origin(hit)
        deeper = attempt(Atspi.Component.get_accessible_at_point, c, int((at[0] - x) / s.k), int((at[1] - y) / s.k), s.kind) if c else None
        if deeper is None or deeper == hit:
            # 別のプロセスが描く部分の手前で止まるので、その入れ物の中から続ける
            kids = children(hit)
            deeper = kids[0][1] if len(kids) == 1 and nick(hit) == 'filler' else None
        if deeper is None or deeper == hit:
            break
        hit = deeper
    for _ in range(60):
        if hit is None:
            return False
        if any(hit == m for m in mine):
            return True
        hit = attempt(hit.get_parent)
    return False


def set_text(a, text):
    i = attempt(a.get_editable_text_iface)
    return bool(i and attempt(Atspi.EditableText.set_text_contents, i, text))


def perform(r):
    global unread
    op = r.get('op')
    memo.clear()
    if op == 'trusted':
        return {'x11': x11 is not None and not wayland, 'wayland': wayland, 'x11Error': X_ERROR, 'atspi': Atspi is not None and not AT_ERROR, 'atspiError': AT_ERROR, 'managed': bool(x11 and x11.managed())}
    if op == 'locked':
        return locked()
    if op in ('list', 'screens', 'capture', 'move'):
        need_x()
        if op == 'list':
            return [outward(w) for w in x11.windows() if not w['menu']]
        if op == 'screens':
            return [{'x': a, 'y': b, 'width': c, 'height': d} for a, b, c, d in x11.screens()]
        if op == 'capture':
            return x11.capture(r['window'], r['file'])
        # ほかのアプリ（エミュレーターなど）のウィンドウを、大きさを変えずに動かす。1つに決まらなければ、どれも動かさない
        hits = [w for w in x11.windows() if w['pid'] == r['pid'] and w['title'] == r.get('title') and all(abs(a - b) < 2 for a, b in zip(w['rect'], r['from']))]
        if len(hits) != 1:
            raise Failure('同じ位置と大きさのウィンドウが重なっていて、どれを動かすか決められません' if hits else '動かすウィンドウが見つかりません')
        return x11.place(hits[0], r['x'], r['y'])
    if op == 'float':  # 並べて表示する管理役（sway・i3）では、浮かせないと、位置も大きさも変えられない。owner は、持ち主の名前に含まれる目印
        sock = next((s for s in ('SWAYSOCK', 'I3SOCK') if os.environ.get(s)), None)
        hits = [w for w in (x11.windows() if x11 and not wayland and sock else []) if not w['menu'] and (w['xid'] == r.get('xid') or w['pid'] == r.get('pid') or (r.get('owner') and r['owner'] in owner(w)))]
        # 同じブラウザが、ウィンドウを2つ以上開いていることがある。題名で絞り、まだ2つ以上あれば、いまの位置と大きさがいちばん近いものだけを動かす
        hits = [w for w in hits if r.get('title') and w['title'].startswith(r['title'])] or hits
        if len(hits) > 1 and r.get('near'):
            hits = [min(hits, key=lambda w: sum(abs(a - b) for a, b in zip(w['rect'], r['near'])))]
        for w in hits:
            run('swaymsg' if sock == 'SWAYSOCK' else 'i3-msg', f"[id={w['xid']}] floating enable")
            if r.get('to'):
                x11.place(x11.describe(w['id'], w['xid']) or w, *r['to'])
        return [w['xid'] for w in hits] if sock else False
    app = App(int(r.get('pid') or 0))
    at = (r.get('x', 0), r.get('y', 0))
    if op == 'tree' and x11 and r.get('area'):
        app.gather(r['area'])
    if op == 'tree':
        unread = False
        tops = app.tops()
        out = [node(t, p, Space(t, w), r.get('skipWeb', False)) for _, p, t, w in tops]
        # 重なったダイアログのうち、押せるのは手前のもの。並び順が分かる画面だけで印を付ける
        front = next((o for o, (k, *_) in zip(out, tops) if k < 1000 and o['role'] == 'dialog'), None)
        if front:
            front['front'] = True
        unread = unread or 'blurred' in memo  # 持ち主の分からないダイアログがある
        if r.get('menus'):
            return out
        # 伏せる値が映っていないかを調べるときは、読み残しがあれば「ない」と答えさせない
        if unread and r.get('complete'):
            raise Failure('画面を、最後まで読めませんでした')
        return out
    if op == 'shown':  # その場所に映っているのが、道順の先の部品か、そこへ至る途中（above 段より下）の部品か
        way = app.trail(r.get('path'))
        if not way:
            return False
        mine = way[r.get('above', len(way) - 1):] if r.get('above') is None else way[max(0, r['above'] - 1):]
        # loose: 囲んでいる見出しなどに当たっても、よしとする。ウェブの画面の地に当たれば、切り取られて見えていない
        web = next((i for i, a in enumerate(way) if ROLES.get(nick(a)) == 'webview'), None)
        if r.get('loose'):
            if web is None:
                return True
            mine = way[web + 1:]
        w = next((w for _, p, _, w in app.tops() if p == r['path'][:2]), None)
        s = Space(way[0], w)
        return lands(way[0], s, at, mine)
    if op == 'action':
        way = app.trail(r.get('path'))
        if not way:
            raise Failure('対象が見つかりません')
        # 欄は、押す代わりにカーソルを置く
        if has(way[-1], Atspi.StateType.EDITABLE) or nick(way[-1]) in ('entry', 'password-text'):
            c = attempt(way[-1].get_component_iface)
            if c and attempt(Atspi.Component.grab_focus, c):
                return None
        i = attempt(way[-1].get_action_iface)
        n = attempt(Atspi.Action.get_n_actions, i, default=0) if i else 0
        if not n or not attempt(Atspi.Action.do_action, i, 0):
            raise Failure('操作を受け付けませんでした')
        return None
    if op == 'spot':
        # 真ん中に、重なって出るスクロールバーなどがあると、押しても届かない。対象に当たる点を選ぶ
        way = app.trail(r.get('path'))
        if way and any(ROLES.get(nick(a)) == 'webview' for a in way):
            s = Space(way[0], next((w for _, p, _, w in app.tops() if p == r['path'][:2]), None))
            x, y, width, height = r['rect']
            for a, b in ((0.5, 0.5), (0.5, 0.25), (0.5, 0.75), (0.2, 0.5), (0.8, 0.5), (0.2, 0.25)):
                if lands(way[0], s, (x + width * a, y + height * b), way[-1:]):
                    return [x + width * a, y + height * b]
        return None
    if op == 'reveal':
        way = app.trail(r.get('path'))
        c = attempt(way[-1].get_component_iface) if way else None
        if not c or not attempt(Atspi.Component.scroll_to, c, Atspi.ScrollType.ANYWHERE):
            raise Failure('スクロールできませんでした')
        return None
    if op == 'windows':
        return [{'id': w['id'], 'rect': w['rect'], 'menu': w['menu'], 'dialog': x11.dialog(w)} for w in app.windows]
    if op == 'buttons':
        app.activate()
        return x11.buttons(r['window'], r['count'])
    if op in ('type', 'clear') and not x11:
        # キーを送れないので、確かめた部品の値として入れる
        f = app.focus()
        if f is None and r.get('path'):
            f = (app.trail(r['path']) or [None])[-1]
        if f is None or not set_text(f, '' if op == 'clear' else content(f) + r.get('text', '')):
            raise Failure('この画面では、欄に文字を入れられませんでした（X11 につながらないため、読み上げの情報だけで動かしています）')
        return None
    need_x()
    if op == 'activate':
        return app.activate()
    if op == 'quit':
        w = app.front()
        if not x11.managed():
            return False
        x11.close(w)
        return True
    if op == 'bounds':  # 手前のウィンドウの位置と大きさ。set があれば、変えてから答える
        w = app.front()
        if r.get('expect') and any(abs(a - b) >= 2 for a, b in zip(w['rect'], r['expect'])):
            raise Failure('SWITCHED')
        s = r.get('set')
        return x11.place(w, s['x'], s['y'], s['width'], s['height']) if s else w['rect']
    if op == 'cursor':
        was = x11.pointer()
        x11.move(*at)
        return list(was or at)
    if op == 'tap':
        app.check(at)
        n = 3 if r.get('right') else 1

        def tap():
            x11.move(*at)
            time.sleep(0.04)
            for _ in range(max(1, r.get('clicks', 1))):
                x11.button(n, True)
                time.sleep(0.06)
                x11.button(n, False)
                time.sleep(0.04)
        # 右クリックのメニューは、カーソルが外れると閉じることがある
        return tap() if r.get('right') else restoring(tap)
    if op == 'hover':
        app.check(at)
        return glide(x11.pointer() or (at[0] - 24, at[1] - 24), at, 12, 0.012)
    if op == 'press':
        app.check(at)

        def hold():
            x11.move(*at)
            try:
                x11.button(1, True)
                time.sleep(r.get('seconds', 1))
            finally:
                x11.button(1, False)
        return restoring(hold)
    if op in ('drag', 'path'):
        points = [at, (r['toX'], r['toY'])] if op == 'drag' else [tuple(p) for p in r.get('points', [])]
        fast = r.get('fast', False)
        if len(points) < 2:
            raise Failure('点は2つ以上要ります')
        area = next((s for s in x11.screens() if inside(s, *points[0])), None)
        if area:  # 画面の外でボタンを離すと、アプリに届かない。始めた画面の端で止める
            points = [(min(max(x, area[0] + 2), area[0] + area[2] - 2), min(max(y, area[1] + 2), area[1] + area[3] - 2)) for x, y in points]
        app.check(*(points[:1] if fast else points))

        def trace():
            x11.move(*points[0])
            x11.button(1, True)
            if not fast:
                time.sleep(0.1)
            try:
                for a, b in zip(points, points[1:]):
                    glide(a, b, 30 if op == 'drag' else 12, 0.008 if fast else 0.014)
                if op == 'drag':
                    time.sleep(0.15)
            finally:
                x11.button(1, False)
        return restoring(trace)
    if op == 'scroll':
        app.check(at)

        def wheel():
            x11.move(*at)
            for d, minus, plus in ((r.get('dy', 0), 5, 4), (r.get('dx', 0), 7, 6)):
                for _ in range(max(1, round(abs(d) / 60)) if abs(d) >= 1 else 0):
                    x11.button(minus if d < 0 else plus, True)
                    x11.button(minus if d < 0 else plus, False)
                    time.sleep(0.016)
        return restoring(wheel)
    if op == 'type':
        app.activate()
        if r.get('fresh'):  # 続けて打つ間は、入力の候補などで道順が変わるので、打ち始めだけ確かめる
            app.settle(r.get('path'))
        x11.prepare([char(c) for c in r.get('text', '')])
        for c in r.get('text', ''):
            x11.press(char(c))
            time.sleep(0.004)
        return None
    if op == 'key':
        app.activate()
        return x11.press(symbol(r.get('key', '')), r.get('modifiers', []))
    if op == 'clear':
        app.activate()
        app.settle(r.get('path'))
        x11.press(KEYS['End'], ['Control'])
        x11.press(KEYS['Home'], ['Control', 'Shift'])
        x11.press(KEYS['Backspace'])
        # 消し終わる前に、次の入力へ進まない
        for _ in range(50):
            time.sleep(0.02)
            f = app.focus()
            if f is None or not content(f):
                break
        return time.sleep(0.05)
    raise Failure('知らない命令です')


def finish(*_):
    try:
        if x11:
            x11.release()
            x11.restore()
    finally:
        os._exit(0)


for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(s, finish)
for line in sys.stdin:
    try:
        q = json.loads(line)
    except ValueError:
        continue
    out = {'id': q.get('id', 0)}
    try:
        out['value'] = perform(q)
    except Failure as e:
        out['error'] = str(e)
    except Exception as e:  # noqa: BLE001
        out['error'] = f'{type(e).__name__}: {e}'
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + '\n')
    sys.stdout.flush()
finish()
