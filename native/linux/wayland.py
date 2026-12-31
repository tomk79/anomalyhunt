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


def token(op, body=b''):
    return b'i3-ipc' + struct.pack('=II', len(body), op) + body


TILE = 32  # 写した画像を比べる、区切りの高さ


def inside(a, b):
    return a[0] >= b[0] and a[1] >= b[1] and a[0] + a[2] <= b[0] + b[2] and a[1] + a[3] <= b[1] + b[3]


def crossed(a, b):
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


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
        self.extra, self.at, self.floated, self.down, self.typed = [], None, set(), [], []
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

    def belongs(self, w, _mine, portals):
        """ファイルを選ぶダイアログなどを描く、OS の別のプロセスのもの。ウィンドウの親は分からないので、頼んだのがこのアプリかを調べる"""
        return w['app'].startswith('xdg-desktop-portal') and w['pid'] in portals()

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

    def clear(self, points):
        """どの点でも、手前にあるのがウィンドウか。通知や起動メニューなどの面は、sway の一覧に出てこない。
        自分の仮想マウスだけに効く、使われないボタンの割り当てを足して押す。割り当ては、ウィンドウの上でだけ働くので、働いた数を数える"""
        mouse = next((i['identifier'] for i in sway('-t', 'get_inputs') or [] if i.get('type') == 'pointer' and 'virtual_pointer' in i.get('identifier', '')), None)
        what, mark = f'--whole-window --border --input-device={mouse} BTN_TRIGGER_HAPPY40', f'nop anomalyhunt-{os.getpid()}'
        s, rest, out = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM), b'', self.outputs()

        def answer(op, body=b''):
            """答えが来るまでに届いた知らせと、答え"""
            nonlocal rest
            s.sendall(token(op, body))
            told = []
            while True:
                while len(rest) < 14 or len(rest) < 14 + struct.unpack_from('=I', rest, 6)[0]:
                    got = s.recv(65536)
                    if not got:
                        raise OSError('sway とのつながりが切れました')
                    rest += got
                n, kind = struct.unpack_from('=II', rest, 6)
                v, rest = json.loads(rest[14:14 + n]), rest[14 + n:]
                if kind == op:
                    return told, v
                told.append(v)
        try:
            s.settimeout(3)
            s.connect(os.environ['SWAYSOCK'])
            if not mouse or not answer(2, b'["binding"]')[1].get('success') or not all(r.get('success') for r in answer(0, f'bindsym {what} {mark}'.encode())[1]):
                raise Failure('ほかの面が重なっていないかを、sway に尋ねられません')
            try:
                for x, y in points:
                    self.point(x, y, out)
                    for down in (1, 0):
                        self.c.send(self.mouse, 2, 'uuu', self.now(), 0x2e7, down)
                        self.c.send(self.mouse, 4)
                self.c.sync()
                hits = sum(1 for t in answer(7)[0] if t.get('binding', {}).get('command') == mark)
            finally:
                answer(0, f'unbindsym {what}'.encode())
        except (OSError, ValueError, KeyError) as e:
            raise Failure(f'ほかの面が重なっていないかを、sway に尋ねられません（{e}）') from e
        finally:
            s.close()
            if self.at:
                self.point(*self.at)
                self.c.sync()
        return hits == len(points)

    # ---- マウスとキーボード
    def pointer(self):
        """人のカーソルの場所は分からない。最後に動かした場所を答える"""
        return self.at

    def move(self, x, y):
        self.point(x, y)
        self.c.sync()
        self.at = (x, y)

    def point(self, x, y, out=None):
        out = out or self.outputs()
        if not out:
            raise Failure('画面がありません')
        left, top = min(r[0] for r in out), min(r[1] for r in out)
        wide, high = max(r[0] + r[2] for r in out) - left, max(r[1] + r[3] for r in out) - top
        # 細かく動かせるように、画素の 16 分の 1 で伝える
        self.c.send(self.mouse, 1, 'uuuuu', self.now(), max(0, round((x - left) * 16)), max(0, round((y - top) * 16)), wide * 16, high * 16)
        self.c.send(self.mouse, 4)

    def button(self, n, down):
        if n >= 4:  # ホイール。押す・離すの組で1目盛り
            if down:
                self.c.send(self.mouse, 5, 'u', 0)
                self.c.send(self.mouse, 7, 'uufi', self.now(), 0 if n < 6 else 1, 15 if n % 2 else -15, 1 if n % 2 else -1)
        else:
            if down:
                self.down.append(n)  # 途中で止められても、押したままにしない
            self.c.send(self.mouse, 2, 'uuu', self.now(), {1: 0x110, 2: 0x112, 3: 0x111}[n], 1 if down else 0)
        self.c.send(self.mouse, 4)
        self.c.sync()
        if not down and n in self.down:
            self.down.remove(n)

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
            self.typed = [k for k, _ in held] + [code]
            for k, bit in held:
                mask |= bit
                self.c.send(self.keys, 1, 'uuu', self.now(), k, 1)
            self.c.send(self.keys, 2, 'uuuu', mask, 0, 0, 0)
            self.c.send(self.keys, 1, 'uuu', self.now(), code, 1)
            self.c.sync()
            time.sleep(0.008)
        finally:
            self.lift()

    def lift(self):
        for k in reversed(self.typed):
            self.c.send(self.keys, 1, 'uuu', self.now(), k, 0)
        self.c.send(self.keys, 2, 'uuuu', 0, 0, 0, 0)
        self.c.sync()
        self.typed = []

    def release(self):
        for n in self.down[:]:
            self.button(n, False)
        if self.typed:
            self.lift()

    def restore(self):
        """借りたものはない。つながりを切れば、足したマウスとキーボードもなくなる"""

    # ---- 撮影
    def capture(self, which, file):
        """画面の、そのウィンドウの場所を写す。ほかのウィンドウが重なっていれば、それが写らないように断る。BMP で書く。
        通知やバーなどの面は、sway の一覧に出てこず、入力を通すものは押しても分からない。横と縦に少しだけ動かして写し直し、ウィンドウと一緒に動かなかった所を、その高さの端から端まで、黒く塗る。大きな文字は、違いの出る輪郭だけを塗っても、形で読めるため。
        動かす幅は、画面の1画素か、その数倍にする。動かない面のうち、どちらに動かしても同じに見えるのは、その幅でくり返す細かい模様か、単色だけで、文字の行は残らない"""
        def find():
            all_ = self.windows()
            w = next((w for w in all_ if w['id'] == which), None)
            if not w:
                raise Failure('ウィンドウが見えません')
            return w, all_[:all_.index(w)]
        w, above = find()
        if any(o['pid'] != w['pid'] and crossed(o['rect'], w['rect']) for o in above):
            self.raise_(w)
            time.sleep(0.3)
            w, above = find()
            if any(o['pid'] != w['pid'] and crossed(o['rect'], w['rect']) for o in above):
                raise Failure('ほかのウィンドウが重なっているため、撮影できません')
        x, y, width, height = w['rect']
        nth, out = next(((n, o) for n, o in enumerate(self.outputs()) if inside(w['rect'], o)), (0, None))
        by = out and self.step(out)
        spots = [next((s for s in pair if inside([*s, width, height], out)), None) for pair in (((x + by, y), (x - by, y)), ((x, y + by), (x, y - by)))] if by else [None]
        if not w['floating'] or not all(spots):
            raise Failure('ウィンドウを動かせる余地がなく、ほかの面が重なっていないかを確かめられないため、撮影できません')
        best = None
        for _ in range(4):  # 点滅するカーソルなど、たまたま変わっただけなら、やり直すとそろう
            wide, high, rows = self.shot(out, nth, w['rect'])
            try:
                moved = []
                for tx, ty in spots:
                    if self.place(w, tx, ty) != [tx, ty, width, height]:
                        raise Failure('ウィンドウを動かせず、ほかの面が重なっていないかを確かめられないため、撮影できません')
                    moved.append(self.shot(out, nth, [tx, ty, width, height])[2])
            finally:
                self.place(w, x, y)
            if any(len(m) != high or len(m[0]) != len(rows[0]) for m in moved):
                raise Failure('ウィンドウの大きさが変わったため、撮影できません')
            off = {b // TILE for again in moved for b in range(high) if rows[b] != again[b]}
            if best is None or len(off) < len(best[3]):
                best = wide, high, rows, off
            if not off:
                break
        wide, high, rows, off = best
        for b in off:
            for r in range(b * TILE, min(high, (b + 1) * TILE)):
                rows[r] = b'\0\0\0\xff' * wide
        with open(file, 'wb') as f:
            f.write(b'BM' + struct.pack('<IHHI', 54 + wide * high * 4, 0, 0, 54) + struct.pack('<IiiHHIIiiII', 40, wide, -high, 1, 32, 0, wide * high * 4, 0, 0, 0, 0))
            f.write(b''.join(rows))

    @staticmethod
    def step(out):
        """画面の拡大率を掛けても、ちょうど画素の境目に来る、いちばん小さい幅。なければ None。ずれると、ウィンドウの描かれ方まで変わる"""
        scale = next((o.get('scale') or 1 for o in sway('-t', 'get_outputs') or [] if o.get('active') and [o['rect'][k] for k in ('x', 'y', 'width', 'height')] == out), 1)
        return next((n for n in range(1, 21) if abs(n * scale - round(n * scale)) < 0.01), None)

    def shot(self, out, nth, rect):
        """画面の範囲を写し、幅・高さと、上からの行を答える"""
        x, y, width, height = rect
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
        data[3::4] = b'\xff' * (wide * high)
        rows = [data[r * wide * 4:(r + 1) * wide * 4] for r in range(high)]
        return wide, high, rows[::-1] if dict(state).get('flip') else rows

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
