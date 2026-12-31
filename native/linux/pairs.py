"""読み上げの仕組みが伝える部品と、画面のウィンドウを対応付ける決まり。

ファイルを選ぶダイアログなどは、OS の別のプロセスが、いくつものアプリの分をまとめて描く。題名だけでは、どのアプリのものか決まらない
"""


def same(r, q):
    return abs(r[2] - q[2]) <= 4 and abs(r[3] - q[3]) <= 4


def fits(r, w):
    """大きさが合うか。自分で題名の帯と影を描くウィンドウ（csd）では、部品の側に影の分が入る"""
    return any(same(r, q) for q in (w['client'], w['rect'], w['frame'])) or bool(w.get('csd') and all(0 <= r[i] - w['client'][i] <= 120 for i in (2, 3)))


def near(r, w):
    """真ん中の位置が合うか。影の幅は、上下で少し違う"""
    return any(all(abs(r[i] + r[i + 2] / 2 - q[i] - q[i + 2] / 2) <= 24 for i in (0, 1)) for q in (w['client'], w['rect'], w['frame']))


# 拡大した画面では、部品の側が、拡大する前の値を答えることがある
SCALES = (1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 4)


def pair(items, windows, mine, placed):
    """items は (pid, 名前, 範囲)。それぞれに当たるウィンドウの番号を返す。分からなければ None、このアプリのものと言えなければ False。
    mine はアプリ自身のプロセス。placed は、画面の中の位置が分かるか"""
    if not windows:  # ウィンドウを調べられない画面。アプリのものかは、呼ぶ側が別の方法（portals）で確かめてある
        return [None] * len(items)

    def spot(i, w):
        """大きさと、分かるなら位置も合うか"""
        r = items[i][2]
        return any(fits(q, w) and near(q, w) for q in ([v * k for v in r] for k in SCALES)) if placed else fits(r, w)

    def ours(i, w):
        """外部のプロセスの部品 i が、ウィンドウ w のものか。題名のないダイアログ（上書きの確認など）は、部品の側にだけ名前が付く"""
        pid, name, _ = items[i]
        titled = any(v['pid'] == pid and v['title'] == name for v in windows)
        return w['pid'] == pid and w['title'] == (name if titled else '') and spot(i, w)
    out, used = [None] * len(items), set()
    for i, (pid, name, r) in enumerate(items):
        free = [(k, w) for k, w in enumerate(windows) if k not in used]
        titled = [c for c in free if c[1]['title'] == name and c[1]['pid'] == pid]
        # 位置の分からない画面では、ほかのアプリのものは混ざっていない（portals が確かめる）ので、題名が合えばよい
        if pid not in mine and (placed or not titled):
            # 同じプロセスが、ほかのアプリの分も描いている。部品とウィンドウが、1対1に決まるときだけ扱う
            hits = [k for k, w in enumerate(windows) if ours(i, w)]
            best = hits[0] if len(hits) == 1 and sum(items[j][0] not in mine and ours(j, windows[hits[0]]) for j in range(len(items))) == 1 else False
        else:
            size = [c for c in free if fits(r, c[1])]
            best = next(iter([c for c in titled if spot(i, c[1])] + [c for c in titled if c in size] + (titled if name else []) + [c for c in size if c[1]['pid'] == pid] + size), (None,))[0]
        out[i] = best
        if best is not None and best is not False:
            used.add(best)
    return out


def missed(items, windows, mine, hits):
    """アプリに付いているのに、部品と対応付けられなかった、外部のプロセスのダイアログがあるか。画面には映っているので、中身を読めたとは言えない"""
    read = {k for (pid, *_), k in zip(items, hits) if k is not None and k is not False and windows[k]['pid'] in (pid, 0)}
    return any(w['pid'] not in mine and not w.get('menu') and k not in read for k, w in enumerate(windows))
