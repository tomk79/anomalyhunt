import AppKit
import ApplicationServices

// macOS のアプリの操作役。標準入力で1行の JSON を受け、標準出力へ1行の JSON で答えます。
// 命令で渡された PID のアプリだけを読み、押す前には、その場所にあるのがそのアプリかを必ず確かめます。
struct Failure: Error { let message: String; init(_ m: String) { message = m } }
/// 「値がない」のではなく「読めなかった」ものがあったか
var unread = false
func get(_ e: AXUIElement, _ k: String) -> AnyObject? {
  var v: CFTypeRef?; let x = AXUIElementCopyAttributeValue(e, k as CFString, &v); if x == .success { return v }
  // 見出し役の部品への参照は、画面の文字ではない。Electron では、いつも読めない
  if x != .noValue && x != .attributeUnsupported && k != "AXTitleUIElement" { unread = true }; return nil
}
func text(_ e: AXUIElement, _ k: String) -> String { get(e, k) as? String ?? "" }
func frame(_ e: AXUIElement) -> CGRect {
  var p = CGPoint.zero, s = CGSize.zero
  if let v = get(e, "AXPosition") { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
  if let v = get(e, "AXSize") { AXValueGetValue(v as! AXValue, .cgSize, &s) }
  return CGRect(origin: p, size: s)
}
func role(_ e: AXUIElement) -> String {
  let sub = text(e, "AXSubrole")
  switch text(e, "AXRole") {
  case "AXButton", "AXMenuButton": return sub.hasSuffix("Button") && ["AXCloseButton", "AXMinimizeButton", "AXFullScreenButton", "AXZoomButton"].contains(sub) ? "windowbutton" : "button"
  case "AXLink": return "link"
  case "AXTextField", "AXTextArea": return sub == "AXSearchField" ? "searchbox" : "textbox"
  case "AXStaticText": return "text"
  case "AXHeading": return "heading"
  case "AXCheckBox": return sub == "AXSwitch" || sub == "AXToggle" ? "switch" : "checkbox"
  case "AXRadioButton": return sub == "AXTabButton" ? "tab" : "radio"
  case "AXPopUpButton", "AXComboBox": return "combobox"
  case "AXSlider": return "slider"
  case "AXImage": return "img"
  case "AXSheet": return "dialog"
  case "AXWindow": return sub == "AXDialog" || sub == "AXSystemDialog" ? "dialog" : "window"
  case "AXMenu": return "menu"
  case "AXMenuItem": return "menuitem"
  case "AXMenuBar": return "menubar"
  case "AXMenuBarItem": return "menuitem"
  case "AXList", "AXOutline", "AXTable": return "list"
  case "AXRow": return "listitem"
  case "AXProgressIndicator", "AXBusyIndicator": return "progressbar"
  case "AXWebArea": return "webview"
  case "AXGroup": return sub == "AXApplicationDialog" || sub == "AXApplicationAlertDialog" ? "dialog" : text(e, "AXRoleDescription") == "list item" || sub == "AXListItem" ? "listitem" : ""
  default: return ""
  }
}
var skipWeb = false
func node(_ e: AXUIElement, _ path: [Int], _ depth: Int = 0, _ parent: String = "") -> [String: Any] {
  // WebKit は、一覧の行に役割の名前を付けない
  let own = role(e), r = own.isEmpty && parent == "list" ? "listitem" : own, f = frame(e), secret = text(e, "AXSubrole") == "AXSecureTextField"
  var name = text(e, "AXTitle"); if name.isEmpty { name = text(e, "AXDescription") }
  var o: [String: Any] = ["role": r, "id": text(e, "AXDOMIdentifier").isEmpty ? text(e, "AXIdentifier") : text(e, "AXDOMIdentifier"), "rect": [f.minX, f.minY, f.width, f.height], "enabled": get(e, "AXEnabled") as? Bool ?? true, "focused": get(e, "AXFocused") as? Bool ?? false, "selected": get(e, "AXSelected") as? Bool ?? false, "path": path]
  if let v = get(e, "AXValue") {
    if ["checkbox", "radio", "switch", "tab"].contains(r) { o["value"] = (v as? Int ?? 0) != 0 ? "true" : "false" }
    else if r == "text" { if name.isEmpty { name = v as? String ?? "" } }
    else if let s = v as? String { o["value"] = secret ? "" : s } else if let n = v as? NSNumber { o["value"] = n.stringValue }
  }
  if let t = get(e, "AXTitleUIElement") { let l = t as! AXUIElement; let s = text(l, "AXValue"); o["label"] = s.isEmpty ? text(l, "AXTitle") : s }
  if let p = get(e, "AXPlaceholderValue") as? String { o["placeholder"] = p }
  if secret { o["secret"] = true }
  if text(e, "AXRole") == "AXScrollArea" { o["clips"] = true }
  o["name"] = name
  // 閉じているメニューの中身は、見えていないので読まない
  let closed = text(e, "AXRole") == "AXMenuBarItem" && !(get(e, "AXSelected") as? Bool ?? false)
  let kids = closed || (skipWeb && r == "webview") ? [] : get(e, "AXChildren") as? [AXUIElement] ?? []; if depth > 60 && !kids.isEmpty { unread = true }
  o["children"] = (depth > 60 ? [] : kids).enumerated().map { node($1, path + [$0], depth + 1, r) }
  return o
}
func roots(_ app: AXUIElement) -> [AXUIElement] { (get(app, "AXWindows") as? [AXUIElement] ?? []).filter { text($0, "AXRole") != "AXApplication" } + (get(app, "AXMenuBar").map { [$0 as! AXUIElement] } ?? []) }
/// 道順をたどり、途中も含めた部品を、外側から順に返す
func trail(_ app: AXUIElement, _ path: [Int]) -> [AXUIElement]? {
  let all = roots(app); guard let first = path.first, all.indices.contains(first) else { return nil }; var out = [all[first]]
  for i in path.dropFirst() { let c = get(out.last!, "AXChildren") as? [AXUIElement] ?? []; guard c.indices.contains(i) else { return nil }; out.append(c[i]) }
  return out
}
func owner(_ e: AXUIElement) -> pid_t { var p: pid_t = 0; AXUIElementGetPid(e, &p); return p }
/// ウェブの画面は別のプロセスが持つことがあるので、親をたどった先の窓の持ち主も見る
func belongs(_ e: AXUIElement, _ pid: pid_t) -> Bool { if owner(e) == pid { return true }; if let w = get(e, "AXWindow") { return owner(w as! AXUIElement) == pid }; return false }
/// ファイルの保存や選択のダイアログは、OS の別のプロセスが描いていて、アプリ宛てのキー入力が届かない。そこにカーソルがあれば、その部品を返す
func panelFocus(_ app: AXUIElement) -> AXUIElement? {
  guard let f = get(app, "AXFocusedUIElement") else { return nil }; let focused = f as! AXUIElement; var e = focused
  for _ in 0..<40 { if ["save-panel", "open-panel"].contains(text(e, "AXIdentifier")) { return focused }; guard let p = get(e, "AXParent") else { return nil }; e = p as! AXUIElement }
  return nil
}
let keys: [String: CGKeyCode] = ["Enter": 36, "Tab": 48, "Space": 49, "Backspace": 51, "Escape": 53, "Delete": 117, "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121, "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "'": 39, ";": 41, "\\": 42, "`": 50,
  "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100, "F9": 101, "F10": 109, "F11": 103, "F12": 111]
let source = CGEventSource(stateID: .privateState)

func perform(_ r: [String: Any]) throws -> Any? {
  if r["op"] as? String == "trusted" { return AXIsProcessTrusted() }
  if (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false { throw Failure("LOCKED") }
  let pid = pid_t(r["pid"] as? Int ?? 0); guard pid > 0, kill(pid, 0) == 0 else { throw Failure("アプリが動いていません") }
  // OS のアプリの一覧は、動いているアプリを一時的に答えないことがある。読むだけなら要らないので、手前に出すときだけ尋ねる
  func running() throws -> NSRunningApplication {
    for _ in 0..<30 { if let a = NSRunningApplication(processIdentifier: pid) { return a }; usleep(100_000); RunLoop.current.run(until: Date()) }
    throw Failure(kill(pid, 0) == 0 ? "アプリは動いていますが、OS のアプリの一覧に見つかりません" : "アプリが動いていません")
  }
  let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 5)
  let at = CGPoint(x: r["x"] as? Double ?? 0, y: r["y"] as? Double ?? 0), to = CGPoint(x: r["toX"] as? Double ?? 0, y: r["toY"] as? Double ?? 0)
  func check(_ p: CGPoint) throws {
    let running = try running()
    // 手前にないウィンドウへの最初のクリックは、手前に出すだけで終わる
    for i in 0..<30 where !running.isActive {
      // 手前のアプリが譲らないと、頼むだけでは切り替わらないことがある。続くときは、読み上げの権限で手前に出す
      if i > 4 { AXUIElementSetAttributeValue(app, "AXFrontmost" as CFString, true as CFTypeRef) }
      running.activate(); usleep(100_000); RunLoop.current.run(until: Date()) }
    guard running.isActive else { throw Failure("アプリを手前に出せませんでした。ほかのアプリを操作していないかを確かめてください") }
    // 手前に出た直後は、ウィンドウがまだ入力を受け取れず、最初のクリックが失われる
    var waited = false
    for _ in 0..<20 { if let f = get(app, "AXFocusedWindow"), get(f as! AXUIElement, "AXMain") as? Bool ?? true, let front = get(AXUIElementCreateSystemWide(), "AXFocusedApplication"), owner(front as! AXUIElement) == pid { break }; waited = true; usleep(100_000) }
    if waited { usleep(200_000) }
    for i in 0..<20 {
      var hit: AXUIElement?; AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &hit)
      if let hit, belongs(hit, pid) { return }
      if i == 0 { running.activate() }; usleep(100_000)
    }
    throw Failure("押す場所が、ほかのアプリのウィンドウに隠れています")
  }
  func mouse(_ t: CGEventType, _ p: CGPoint, _ clicks: Int = 1) { let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: p, mouseButton: t == .rightMouseDown || t == .rightMouseUp ? .right : .left); e?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks)); e?.post(tap: .cghidEventTap) }
  /// 人のカーソルを、終わったら元の場所へ戻す
  func restoring(_ f: () -> Void) { let was = CGEvent(source: nil)?.location; f(); if let was { usleep(60_000); CGWarpMouseCursorPosition(was) } }
  func press(_ code: CGKeyCode, _ flags: CGEventFlags) { for down in [true, false] { let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down); e?.flags = flags; e?.postToPid(pid) } }
  switch r["op"] as? String {
  case "tree":
    let menus = r["menus"] as? Bool ?? false; skipWeb = r["skipWeb"] as? Bool ?? false
    unread = false; let all = roots(app).enumerated().filter { !menus || text($1, "AXRole") == "AXMenuBar" }.map { node($1, [$0]) }
    // 伏せる値が映っていないかを調べるときは、読み残しがあれば「ない」と答えさせない
    if unread && r["complete"] as? Bool ?? false { throw Failure("画面を、最後まで読めませんでした") }; return all
  case "shown": // その場所に映っているのが、道順の先の部品か、そこへ至る途中（above 段より下）の部品か。ほかのアプリが手前にあるときは、押す直前の確認に任せる
    guard let path = r["path"] as? [Int], let way = trail(app, path) else { return false }; let mine = way.dropFirst(r["above"] as? Int ?? way.count - 1)
    var hit: AXUIElement?; AXUIElementCopyElementAtPosition(app, Float(at.x), Float(at.y), &hit)
    for _ in 0..<60 { guard let e = hit else { return false }; if mine.contains(where: { CFEqual($0, e) }) { return true }; hit = get(e, "AXParent").map { $0 as! AXUIElement } }
    return false
  case "tap": try check(at); let right = r["right"] as? Bool ?? false; restoring { mouse(.mouseMoved, at); usleep(40_000); for n in 1...max(1, r["clicks"] as? Int ?? 1) { mouse(right ? .rightMouseDown : .leftMouseDown, at, n); usleep(60_000); mouse(right ? .rightMouseUp : .leftMouseUp, at, n); usleep(40_000) } }; return nil
  case "hover": // 重ねている間だけ現れるものを見せるので、カーソルは戻さない
    try check(at); let from = CGEvent(source: nil)?.location ?? at
    for i in 1...12 { let k = CGFloat(i) / 12; mouse(.mouseMoved, CGPoint(x: from.x + (at.x - from.x) * k, y: from.y + (at.y - from.y) * k)); usleep(12_000) }; return nil
  case "cursor": let was = CGEvent(source: nil)?.location ?? .zero; CGWarpMouseCursorPosition(at); return [was.x, was.y]
  case "path": // 押したまま、点を順に通る
    var points = (r["points"] as? [[Double]] ?? []).map { CGPoint(x: $0[0], y: $0[1]) }; let fast = r["fast"] as? Bool ?? false; guard points.count > 1 else { throw Failure("点は2つ以上要ります") }
    // 画面の外でボタンを離すと、アプリに届かない。始めた画面の端で止める
    var id = CGDirectDisplayID(), found: UInt32 = 0; CGGetDisplaysWithPoint(points[0], 1, &id, &found)
    if found > 0 { let s = CGDisplayBounds(id).insetBy(dx: 2, dy: 2); points = points.map { CGPoint(x: min(max($0.x, s.minX), s.maxX), y: min(max($0.y, s.minY), s.maxY)) } }
    for p in fast ? [points[0]] : points { try check(p) } // 払う動きは、ウィンドウの外で終わってもよい
    restoring { var from = points[0]; mouse(.leftMouseDown, from); if !fast { usleep(100_000) }
      for to in points.dropFirst() { for i in 1...12 { let k = CGFloat(i) / 12; mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k)); usleep(fast ? 8_000 : 14_000) }; from = to }
      mouse(.leftMouseUp, from) }; return nil
  case "bounds": // 手前のウィンドウの位置と大きさ。set があれば、変えてから答える。expect があれば、手前のウィンドウがその位置と大きさのときだけ変える
    let front = get(app, "AXFocusedWindow") ?? get(app, "AXMainWindow") ?? (get(app, "AXWindows") as? [AXUIElement])?.first
    guard let front else { throw Failure("アプリのウィンドウがありません") }; let w = front as! AXUIElement
    if let e = r["expect"] as? [Double] { let f = frame(w); guard zip([f.minX, f.minY, f.width, f.height], e).allSatisfy({ abs($0 - $1) < 2 }) else { throw Failure("SWITCHED") } }
    if let s = r["set"] as? [String: Double] {
      var p = CGPoint(x: s["x"] ?? 0, y: s["y"] ?? 0), size = CGSize(width: s["width"] ?? 0, height: s["height"] ?? 0)
      // 画面の端では、大きさを変える間に押し戻されることがあるので、位置を後からもう一度決める
      for _ in 0..<2 { AXUIElementSetAttributeValue(w, "AXPosition" as CFString, AXValueCreate(.cgPoint, &p)!); AXUIElementSetAttributeValue(w, "AXSize" as CFString, AXValueCreate(.cgSize, &size)!) }
    }
    let f = frame(w); return [f.minX, f.minY, f.width, f.height]
  case "press": try check(at); restoring { mouse(.leftMouseDown, at); usleep(UInt32((r["seconds"] as? Double ?? 1) * 1_000_000)); mouse(.leftMouseUp, at) }; return nil
  case "drag": try check(at); try check(to); restoring { mouse(.leftMouseDown, at); usleep(150_000); for i in 1...30 { let k = CGFloat(i) / 30; mouse(.leftMouseDragged, CGPoint(x: at.x + (to.x - at.x) * k, y: at.y + (to.y - at.y) * k)); usleep(15_000) }; usleep(150_000); mouse(.leftMouseUp, to) }; return nil
  case "scroll": try check(at); restoring { mouse(.mouseMoved, at); for _ in 0..<12 { let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32((r["dy"] as? Double ?? 0) / 12), wheel2: Int32((r["dx"] as? Double ?? 0) / 12), wheel3: 0); e?.location = at; e?.post(tap: .cghidEventTap); usleep(16_000) } }; return nil
  case "action":
    guard let path = r["path"] as? [Int], let e = trail(app, path)?.last else { throw Failure("対象が見つかりません") }
    // 押した先でダイアログが開くと、閉じるまで答えが返らないことがある。届いてはいるので、失敗とはみなさない
    AXUIElementSetMessagingTimeout(e, 0.5); let x = AXUIElementPerformAction(e, (r["action"] as? String ?? "AXPress") as CFString); guard [.success, .cannotComplete].contains(x) else { throw Failure("操作を受け付けませんでした（\(x.rawValue)）") }; return nil
  // ほかのアプリに文字が入らないように、キーではなく、確かめた部品の値として入れる
  case "type" where panelFocus(app) != nil:
    let e = panelFocus(app)!; guard AXUIElementSetAttributeValue(e, "AXValue" as CFString, (text(e, "AXValue") + (r["text"] as? String ?? "")) as CFString) == .success else { throw Failure("このダイアログの欄には、入力できませんでした") }; return nil
  case "key" where panelFocus(app) != nil: throw Failure("ファイルの保存や選択のダイアログには、キーを送れません。ボタンを押してください")
  case "clear":
    if let e = panelFocus(app) { guard AXUIElementSetAttributeValue(e, "AXValue" as CFString, "" as CFString) == .success else { throw Failure("このダイアログの欄には、入力できませんでした") }; return nil }
    // Cmd+A は「すべてを選択」のメニューがないアプリでは効かない。末尾へ移り、先頭まで選んで消す
    press(125, .maskCommand); press(126, [.maskCommand, .maskShift]); press(51, [])
    // 日本語入力が有効だと、消し終わる前に送った文字が失われる。空になるのを待ってから、次の入力へ進む
    for _ in 0..<50 { usleep(20_000); guard let f = get(app, "AXFocusedUIElement"), !text(f as! AXUIElement, "AXValue").isEmpty else { break } }
    usleep(50_000); return nil
  case "type": // 文字は、このアプリだけに送る。ほかのアプリの入力欄には入らない
    for c in r["text"] as? String ?? "" { for down in [true, false] { let u = Array(String(c).utf16); let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down); e?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u); e?.flags = []; e?.postToPid(pid) }; usleep(4_000) }; return nil
  case "key":
    guard let name = r["key"] as? String, let code = keys[name.count == 1 ? name.lowercased() : name] else { throw Failure("知らないキーです: \(r["key"] ?? "")") }
    var flags: CGEventFlags = []; for m in r["modifiers"] as? [String] ?? [] { flags.insert(["Meta": .maskCommand, "Shift": .maskShift, "Alt": .maskAlternate, "Control": .maskControl][m] ?? []) }
    // ファンクションキーには、本物のキーボードと同じ印を付ける
    if name.count > 1 && name.hasPrefix("F") { flags.insert(.maskSecondaryFn) }
    press(code, flags); return nil
  case "move": // ほかのアプリ（シミュレーターなど）のウィンドウを、大きさを変えずに動かす。どのウィンドウかは、いまの位置と大きさと題名で決める。1つに決まらなければ、どれも動かさない
    guard let from = r["from"] as? [Double], from.count == 4 else { throw Failure("動かすウィンドウの位置がありません") }
    var hits = (get(app, "AXWindows") as? [AXUIElement] ?? []).filter { let f = frame($0); return zip([f.minX, f.minY, f.width, f.height], from).allSatisfy { abs($0 - $1) < 2 } }
    // 探す間に目当てのウィンドウが動き、別のウィンドウが元の場所にあることもある。1つだけ合っても、題名を確かめる
    // Device Hub は、ウィンドウの一覧では「名前」、読み上げの情報では「名前 – iOS 26.5」のように、OS の版を添えて答える
    if let title = r["title"] as? String { hits = hits.filter { let t = text($0, "AXTitle"); return t == title || t.hasPrefix(title + " – ") } }
    guard hits.count == 1, let w = hits.first else { throw Failure(hits.isEmpty ? "動かすウィンドウが見つかりません" : "同じ位置と大きさのウィンドウが重なっていて、どれを動かすか決められません") }
    var p = at; guard AXUIElementSetAttributeValue(w, "AXPosition" as CFString, AXValueCreate(.cgPoint, &p)!) == .success else { throw Failure("ウィンドウを動かせませんでした") }
    usleep(100_000); let f = frame(w); return [f.minX, f.minY, f.width, f.height]
  case "quit": return try running().terminate()
  case "activate": try running().activate(); return nil
  case "windows":
    return (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).filter { $0["kCGWindowOwnerPID"] as? Int == Int(pid) && $0["kCGWindowLayer"] as? Int == 0 }.map { w in let b = w["kCGWindowBounds"] as? [String: Double] ?? [:]; return ["id": w["kCGWindowNumber"] ?? 0, "rect": [b["X"] ?? 0, b["Y"] ?? 0, b["Width"] ?? 0, b["Height"] ?? 0]] }
  default: throw Failure("知らない命令です")
  }
}
while let line = readLine() {
  guard let r = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
  var out: [String: Any] = ["id": r["id"] ?? 0]
  autoreleasepool { do { out["value"] = try perform(r) ?? NSNull() } catch let f as Failure { out["error"] = f.message } catch { out["error"] = "\(error)" } }
  FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: out)) ?? Data("{}".utf8)); FileHandle.standardOutput.write(Data([10]))
}
