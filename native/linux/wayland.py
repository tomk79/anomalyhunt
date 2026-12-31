"""XWayland のない sway で、本物のマウスとキーボードの入力を送り、ウィンドウの位置を知るためのもの。

helper.py の X11 と同じ口を持ちます。入力と撮影は、wlroots の画面が持つ口（virtual pointer・virtual keyboard・screencopy）を、
ライブラリを足さずに直に使います。ウィンドウの位置は、Wayland では調べられないので、sway に swaymsg で尋ねます。
"""
import array
import json
import mmap
import os
import socket
import struct
import subprocess
import time

# いつもの配列（US）で、そのまま・Shift 付きで打てる文字と、Linux のキーの番号
ROWS = ((2, '1234567890-=', '!@#$%^&*()_+'), (16, 'qwertyuiop[]', 'QWERTYUIOP{}'), (30, "asdfghjkl;'`", 'ASDFGHJKL:"~'), (43, '\\zxcvbnm,./', '|ZXCVBNM<>?'))
CODES = {ord(c): (at + i, shift) for at, plain, upper in ROWS for shift, row in ((False, plain), (True, upper)) for i, c in enumerate(row)}
CODES.update({sym: (code, False) for sym, code in {
    0x20: 57, 0xff1b: 1, 0xff08: 14, 0xff09: 15, 0xff0d: 28, 0xff50: 102, 0xff52: 103, 0xff55: 104, 0xff51: 105, 0xff53: 106, 0xff57: 107, 0xff54: 108, 0xff56: 109, 0xff63: 110, 0xffff: 111,
    0xffc8: 87, 0xffc9: 88, 0xffe1: 42, 0xffe3: 29, 0xffe9: 56, 0xffeb: 125, **{0xffbe + i: 59 + i for i in range(10)}}.items()})
MASKS = {'Shift': (42, 1), 'Control': (29, 4), 'Alt': (56, 8), 'Meta': (125, 64)}
EXTRA = 300  # 配列にない文字を割り当てる、最初の番号（xkb の数え方。Linux の番号より 8 大きい）


class Failure(Exception):
    pass


def sway(*args):
    """答えを読めなければ None"""
    try:
        r = subprocess.run(('swaymsg', '-r', *args), capture_output=True, text=True, timeout=3)
        return json.loads(r.stdout) if r.stdout.strip() else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


class Connection:
    """Wayland の画面とのやり取り。1つの頼みは、相手の番号・頼みの番号・長さと、中身からなる"""

    def __init__(self):
        name = os.environ.get('WAYLAND_DISPLAY') or 'wayland-0'
        self.s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.s.settimeout(5)
        self.s.connect(name if name.startswith('/') else os.path.join(os.environ.get('XDG_RUNTIME_DIR', ''), name))
        self.last, self.rest, self.on, self.names = 1, b'', {1: self.display}, {}
        try:
            self.registry = self.create(self.listed)
            self.send(1, 1, 'n', self.registry)
            self.sync()
        except Failure:
            self.s.close()
            raise

    def create(self, heard=None):
        """番号は、作った順に画面へ伝えないと断られる。作ったら、次を作る前に送る"""
        self.last += 1
        self.on[self.last] = heard
        return self.last

    def send(self, to, op, form='', *values, fd=None):
        """form: n・u は正の整数、i は整数、f は小数、s は文字列"""
        body = b''
        for kind, v in zip(form, values):
            if kind == 's':
                b = v.encode() + b'\0'
                body += struct.pack('=I', len(b)) + b + b'\0' * (-len(b) % 4)
            else:
                body += struct.pack('=i', round(v * 256)) if kind == 'f' else struct.pack('=i' if kind == 'i' else '=I', int(v))
        data = struct.pack('=II', to, (len(body) + 8) << 16 | op) + body
        try:
            if fd is None:
                self.s.sendall(data)
            else:
                self.s.sendmsg([data], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [fd]))])
        except OSError as e:
            self.read()  # 断られた理由が届いていれば、それを伝える
            raise Failure(f'Wayland の画面とのやり取りが切れました（{e}）') from e

    def read(self):
        try:
            got = self.s.recv(65536)
        except OSError as e:
            raise Failure(f'Wayland の画面が答えません（{e}）') from e
        if not got:
            raise Failure('Wayland の画面とのつながりが切れました')
        self.rest += got
        while len(self.rest) >= 8:
            who, head = struct.unpack_from('=II', self.rest)
            size = head >> 16
            if len(self.rest) < size:
                break
            body, self.rest = self.rest[8:size], self.rest[size:]
            heard = self.on.get(who)
            if heard:
                heard(head & 0xffff, body)

    def display(self, op, body):
        if op == 0:
            n = struct.unpack_from('=I', body, 8)[0]
            raise Failure(f"Wayland の画面が、頼みを断りました（{body[12:12 + n - 1].decode('utf-8', 'replace')}）")
        if op == 1:
            self.on.pop(struct.unpack('=I', body)[0], None)

    def listed(self, op, body):
        if op == 0:
            name, n = struct.unpack_from('=II', body)
            what = body[8:8 + n - 1].decode()
            self.names.setdefault(what, []).append((name, struct.unpack_from('=I', body, 8 + n + (-n % 4))[0]))

    def sync(self):
        """ここまでの頼みを、画面が受け取り終えるまで待つ"""
        done = []
        self.send(1, 0, 'n', self.create(lambda *_: done.append(True)))
        while not done:
            self.read()

    def bind(self, what, version, heard=None, nth=0):
        if len(self.names.get(what, [])) <= nth:
            raise Failure(f'この画面には {what} がありません')
        name, newest = self.names[what][nth]
        it = self.create(heard)
        self.send(self.registry, 0, 'usun', name, what, min(version, newest), it)
        return it


class Sway:
    def __init__(self):
        if not os.environ.get('SWAYSOCK') or not sway('-t', 'get_version'):
            raise Failure('sway の画面ではありません')
        self.c = Connection()
        seat = self.c.bind('wl_seat', 1)
        mice, boards = self.c.bind('zwlr_virtual_pointer_manager_v1', 1), self.c.bind('zwp_virtual_keyboard_manager_v1', 1)
        self.mouse = self.c.create()
        self.c.send(mice, 0, 'nn', seat, self.mouse)
        self.keys = self.c.create()
        self.c.send(boards, 0, 'nn', seat, self.keys)
        self.extra, self.at, self.floated = [], None, set()
        self.keymap()
        self.c.sync()

    @staticmethod
    def now():
        return int(time.monotonic() * 1000) & 0xffffffff

    # ---- ウィンドウ
    def windows(self):
        """見えているウィンドウ。手前から順"""
        front, back = [], []

        def walk(n, floating):
            for k in n.get('nodes', []):
                walk(k, floating)
            for k in n.get('floating_nodes', []):  # 後ろのものほど手前に描かれる
                walk(k, True)
            if n.get('pid') and n.get('visible') and not n.get('nodes'):
                r, i = n['rect'], n['window_rect']
                bar = n.get('deco_rect', {}).get('height', 0) if n.get('border') == 'normal' else 0  # 題名の帯は、rect に入っていない
                whole = [r['x'], r['y'] - bar, r['width'], r['height'] + bar]
                inner = [r['x'] + i['x'], r['y'] + i['y'], i['width'], i['height']]
                (front if floating or n.get('fullscreen_mode') else back).append({
                    'id': n['id'], 'xid': n['id'], 'pid': n['pid'], 'title': n.get('name') or '', 'app': n.get('app_id') or '', 'client': inner, 'frame': whole, 'rect': whole, 'csd': n.get('border') == 'csd',
                    'menu': False, 'floating': floating, 'focused': bool(n.get('focused'))})
        walk(sway('-t', 'get_tree') or {}, False)
        return front[::-1] + back

    def active(self):
        return next((w['id'] for w in self.windows() if w['focused']), 0)

    def managed(self):
        return True

    def tell(self, w, command):
        sway(f"[con_id={w['id']}] {command}")

    def raise_(self, w):
        self.tell(w, 'focus')

    focus = raise_

    def close(self, w):
        self.tell(w, 'kill')

    def dialog(self, w):
        """sway が自分から浮かせるのは、親のあるウィンドウと、大きさを変えられないウィンドウ"""
        return w['floating'] and w['id'] not in self.floated

    def belongs(self, w, mine):
        """ファイルを選ぶダイアログなどを描く、OS の別のプロセスのもの。親は分からないので、開いていればアプリのものとみなす"""
        return bool(mine) and w['app'].startswith('xdg-desktop-portal')

    def classes(self, w):
        return [w['app']]

    def place(self, w, x, y, width=None, height=None):
        if not w['floating']:
            self.floated.add(w['id'])
            self.tell(w, 'floating enable')
            time.sleep(0.1)
        now = w
        for _ in range(4):
            if width is not None:
                self.tell(w, f'resize set width {int(width)} px height {int(height)} px')
            self.tell(w, f'move absolute position {int(x)} {int(y)}')
            time.sleep(0.15)
            now = next((n for n in self.windows() if n['id'] == w['id']), now)
            if abs(now['rect'][0] - x) <= 1 and abs(now['rect'][1] - y) <= 1 and (width is None or abs(now['rect'][2] - width) <= 1 and abs(now['rect'][3] - height) <= 1):
                break
        return now['rect']

    def screens(self):
        """バーを除いた範囲"""
        return [[r['x'], r['y'], r['width'], r['height']] for r in (w['rect'] for w in sway('-t', 'get_workspaces') or [] if w.get('visible'))]

    def outputs(self):
        return [[r['x'], r['y'], r['width'], r['height']] for r in (o['rect'] for o in sway('-t', 'get_outputs') or [] if o.get('active'))]

    # ---- マウスとキーボード
    def pointer(self):
        """人のカーソルの場所は分からない。最後に動かした場所を答える"""
        return self.at

    def move(self, x, y):
        out = self.outputs()
        if not out:
            raise Failure('画面がありません')
        left, top = min(r[0] for r in out), min(r[1] for r in out)
        wide, high = max(r[0] + r[2] for r in out) - left, max(r[1] + r[3] for r in out) - top
        # 細かく動かせるように、画素の 16 分の 1 で伝える
        self.c.send(self.mouse, 1, 'uuuuu', self.now(), max(0, round((x - left) * 16)), max(0, round((y - top) * 16)), wide * 16, high * 16)
        self.c.send(self.mouse, 4)
        self.c.sync()
        self.at = (x, y)

    def button(self, n, down):
        if n >= 4:  # ホイール。押す・離すの組で1目盛り
            if down:
                self.c.send(self.mouse, 5, 'u', 0)
                self.c.send(self.mouse, 7, 'uufi', self.now(), 0 if n < 6 else 1, 15 if n % 2 else -15, 1 if n % 2 else -1)
        else:
            self.c.send(self.mouse, 2, 'uuu', self.now(), {1: 0x110, 2: 0x112, 3: 0x111}[n], 1 if down else 0)
        self.c.send(self.mouse, 4)
        self.c.sync()

    def keymap(self):
        """いつもの配列に、ほかの文字を足したものを伝える"""
        names = ''.join(f'<Z{i}> = {EXTRA + i};' for i in range(len(self.extra)))
        syms = ''.join(f'key <Z{i}> {{ [ 0x{s:x} ] }};' for i, s in enumerate(self.extra))
        text = ('xkb_keymap {\n'
                f'xkb_keycodes "anomalyhunt" {{ include "evdev+aliases(qwerty)" maximum = {EXTRA + 400}; {names} }};\n'
                'xkb_types "anomalyhunt" { include "complete" };\nxkb_compatibility "anomalyhunt" { include "complete" };\n'
                f'xkb_symbols "anomalyhunt" {{ include "pc+us+inet(evdev)" {syms} }};\n}};\n').encode() + b'\0'
        fd = os.memfd_create('anomalyhunt-keymap')
        try:
            os.write(fd, text)
            self.c.send(self.keys, 0, 'uu', 1, len(text), fd=fd)
            self.c.sync()
        finally:
            os.close(fd)

    def prepare(self, syms):
        """これから打つ文字を、まとめて割り当てる"""
        new = [s for s in dict.fromkeys(syms) if s not in CODES and s not in self.extra]
        if not new:
            return
        self.extra = (self.extra if len(self.extra) + len(new) <= 400 else []) + new
        if len(self.extra) > 400:
            raise Failure('一度に打つ文字の種類が多すぎます')
        self.keymap()
        time.sleep(0.05)

    def press(self, sym, modifiers=()):
        self.prepare([sym])
        code, shift = CODES[sym] if sym in CODES else (EXTRA - 8 + self.extra.index(sym), False)
        held = [MASKS[m] for m in modifiers] + ([MASKS['Shift']] if shift and 'Shift' not in modifiers else [])
        mask = 0
        try:
            for k, bit in held:
                mask |= bit
                self.c.send(self.keys, 1, 'uuu', self.now(), k, 1)
            self.c.send(self.keys, 2, 'uuuu', mask, 0, 0, 0)
            self.c.send(self.keys, 1, 'uuu', self.now(), code, 1)
            self.c.sync()
            time.sleep(0.008)
            self.c.send(self.keys, 1, 'uuu', self.now(), code, 0)
        finally:
            for k, _ in reversed(held):
                self.c.send(self.keys, 1, 'uuu', self.now(), k, 0)
            self.c.send(self.keys, 2, 'uuuu', 0, 0, 0, 0)
            self.c.sync()

    def restore(self):
        """借りたものはない。つながりを切れば、足したマウスとキーボードもなくなる"""

    # ---- 撮影
    def capture(self, which, file):
        """画面の、そのウィンドウの場所を写す。ほかのウィンドウが重なっていれば、それが写らないように断る。BMP で書く"""
        def find():
            all_ = self.windows()
            w = next((w for w in all_ if w['id'] == which), None)
            if not w:
                raise Failure('ウィンドウが見えません')
            return w, all_[:all_.index(w)]

        def crossed(a, b):
            return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]
        w, above = find()
        if any(o['pid'] != w['pid'] and crossed(o['rect'], w['rect']) for o in above):
            self.raise_(w)
            time.sleep(0.3)
            w, above = find()
            if any(o['pid'] != w['pid'] and crossed(o['rect'], w['rect']) for o in above):
                raise Failure('ほかのウィンドウが重なっているため、撮影できません')
        nth, out = next(((i, o) for i, o in enumerate(self.outputs()) if crossed(o, w['rect'])), (0, None))
        if not out:
            raise Failure('ウィンドウが画面の外にあります')
        x, y = max(w['rect'][0], out[0]), max(w['rect'][1], out[1])
        width, height = min(w['rect'][0] + w['rect'][2], out[0] + out[2]) - x, min(w['rect'][1] + w['rect'][3], out[1] + out[3]) - y
        found, state = [], []

        def heard(op, body):
            if op == 0:
                found.append(struct.unpack('=IIII', body))
            elif op == 1:
                state.append(('flip', struct.unpack('=I', body)[0] & 1))
            elif op in (2, 3):
                state.append(('end', op == 2))
        c = Connection()  # 途中でつまずいても、入力のつながりは残す
        try:
            display = self.output(c, out, nth)
            copier, shm = c.bind('zwlr_screencopy_manager_v1', 1), c.bind('wl_shm', 1)
            frame = c.create(heard)
            c.send(copier, 1, 'niniiii', frame, 0, display, x - out[0], y - out[1], width, height)
            while not found and not state:
                c.read()
            if not found:
                raise Failure('ウィンドウを撮影できません')
            form, wide, high, line = found[0]
            if form not in (0, 1, 0x34324258, 0x34324241):  # ARGB・XRGB・XBGR・ABGR
                raise Failure(f'この色の形式（{form:#x}）の画面は撮影できません')
            fd = os.memfd_create('anomalyhunt-capture')
            try:
                os.ftruncate(fd, line * high)
                pool = c.create()
                c.send(shm, 0, 'ni', pool, line * high, fd=fd)
                buffer = c.create()
                c.send(pool, 0, 'niiiiu', buffer, 0, wide, high, line, form)
                c.send(frame, 0, 'n', buffer)
                while not any(k == 'end' for k, _ in state):
                    c.read()
                if not dict(state)['end']:
                    raise Failure('ウィンドウを撮影できません')
                with mmap.mmap(fd, line * high) as m:
                    data = bytearray(b''.join(m[r * line:r * line + wide * 4] for r in range(high)))
            finally:
                os.close(fd)
        finally:
            c.s.close()
        if form > 1:  # 赤と青の並びが逆
            data[0::4], data[2::4] = data[2::4], data[0::4]
        with open(file, 'wb') as f:
            f.write(b'BM' + struct.pack('<IHHI', 54 + len(data), 0, 0, 54) + struct.pack('<IiiHHIIiiII', 40, wide, high if dict(state).get('flip') else -high, 1, 32, 0, len(data), 0, 0, 0, 0))
            f.write(data)

    @staticmethod
    def output(c, rect, nth):
        """swaymsg の答えと同じ場所にある画面。並び順は同じとは限らない"""
        for i in range(len(c.names.get('wl_output', []))):
            at = []
            it = c.bind('wl_output', 1, lambda op, body, at=at: at.append(struct.unpack_from('=ii', body)) if op == 0 else None, i)
            c.sync()
            if at and at[0] == (rect[0], rect[1]):
                return it
        return c.bind('wl_output', 1, None, nth)
