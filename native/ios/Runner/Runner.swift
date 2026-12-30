import Network
import XCTest

/// シミュレーターの中で動く操作役。1行の JSON で命令を受け、1行の JSON で答えます。
/// アプリには何も入れず、XCUITest の公開された機能だけを使います。例外は、画像に写るものを確かめる `Behind` と、折れた線・ウェブの画面の二度押し・ホーム画面の長押しからの操作を送る `Finger` だけです。
final class Runner: XCTestCase {
  /// XCUITest は、シートや警告が出ると、その後ろを木から黙って省く。暗くなっても見えているので、画像を残してよいかの判断には足りない。
  /// 公開された方法では、省かれたことも分からないため、読む間だけ、省かない指定を内部の設定に加える。
  /// 指定が使われなかったとき（Xcode が変わったときなど）は nil を返し、呼び出した側は「見えている」とみなす
  private enum Behind {
    nonisolated(unsafe) static var on = false; nonisolated(unsafe) static var used = false
    static let ready: Bool = {
      let name = NSSelectorFromString("defaultParameters"); typealias Original = @convention(c) (AnyObject, Selector) -> NSDictionary?
      guard let c = NSClassFromString("XCAXClient_iOS"), let m = class_getInstanceMethod(c, name) else { return false }
      let original = unsafeBitCast(method_getImplementation(m), to: Original.self)
      let block: @convention(block) (AnyObject) -> NSDictionary? = { me in
        guard on, let d = original(me, name)?.mutableCopy() as? NSMutableDictionary else { return original(me, name) }
        used = true; d["snapshotKeyHonorModalViews"] = false; return d
      }
      method_setImplementation(m, imp_implementationWithBlock(block)); return true
    }()
    static func read(_ body: () throws -> Attributes) rethrows -> Attributes? {
      guard ready else { return nil }; on = true; used = false; defer { on = false }; let d = try body(); return used ? d : nil
    }
  }
  /// 公開された操作では、折れた線をなぞれない。ホーム画面のアイコンの長押しと、それで出たメニューを押すことも、画面が落ち着くのを待ち続けて戻らない。二度押しは、ウェブの画面に1回分しか届かない。
  /// この3つだけ、指の動きをそのまま送る内部の機能を使う。Xcode が変わって使えなくなったら、押さずに失敗として知らせる
  private enum Finger {
    static func send(_ points: [CGPoint], hold: Double, lift after: Double = 0.05) throws {
      let fail = { (why: String) in NSError(domain: "anomalyhunt", code: 3, userInfo: [NSLocalizedDescriptionKey: "この版の Xcode では、折れた線を描くことと、ウェブの画面の二度押しと、ホーム画面の長押しができません（\(why)）"]) }
      let begin = NSSelectorFromString("initForTouchAtPoint:offset:"), move = NSSelectorFromString("moveToPoint:atOffset:"), lift = NSSelectorFromString("liftUpAtOffset:")
      let named = NSSelectorFromString("initWithName:interfaceOrientation:"), add = NSSelectorFromString("addPointerEventPath:"), go = NSSelectorFromString("synthesizeWithError:"), alloc = NSSelectorFromString("alloc")
      guard let path = NSClassFromString("XCPointerEventPath") as? NSObject.Type, let record = NSClassFromString("XCSynthesizedEventRecord") as? NSObject.Type else { throw fail("機能がない") }
      let get = { (c: NSObject.Type, s: Selector) throws -> IMP in guard c.instancesRespond(to: s), let i = class_getMethodImplementation(c, s) else { throw fail("\(s) がない") }; return i }
      typealias Begin = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Unmanaged<AnyObject>; typealias Named = @convention(c) (AnyObject, Selector, NSString, Int) -> Unmanaged<AnyObject>
      typealias Move = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void; typealias Lift = @convention(c) (AnyObject, Selector, Double) -> Void
      typealias Add = @convention(c) (AnyObject, Selector, AnyObject) -> Void; typealias Go = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<NSError?>) -> Bool
      let (b, m, l, n, a, g) = (unsafeBitCast(try get(path, begin), to: Begin.self), unsafeBitCast(try get(path, move), to: Move.self), unsafeBitCast(try get(path, lift), to: Lift.self), unsafeBitCast(try get(record, named), to: Named.self), unsafeBitCast(try get(record, add), to: Add.self), unsafeBitCast(try get(record, go), to: Go.self))
      guard let first = points.first, let p0 = path.perform(alloc)?.takeUnretainedValue(), let r0 = record.perform(alloc)?.takeUnretainedValue() else { throw fail("始められない") }
      let all = n(r0, named, "anomalyhunt", UIInterfaceOrientation.portrait.rawValue).takeRetainedValue(); var at = hold
      let finger = b(p0, begin, first, 0).takeRetainedValue()
      for (from, to) in zip(points, points.dropFirst()) { for k in 1...12 { at += 0.02; let f = Double(k) / 12; m(finger, move, CGPoint(x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f), at) } }
      l(finger, lift, at + after); a(all, add, finger)
      var error: NSError?; if !g(all, go, &error) { throw error ?? fail("送れない") }
    }
  }
  typealias Attributes = [XCUIElement.AttributeName: Any]
  private let lock = NSLock()
  private var jobs: [([String: Any], (Data) -> Void)] = []
  private var finished = false
  private var issue: String?
  private var cover: UIWindow?
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  /// 操作の失敗を、テストの失敗にせず、命令した側へ返す
  override func record(_ i: XCTIssue) { issue = i.compactDescription }

  @MainActor func testServe() throws {
    continueAfterFailure = true
    let env = ProcessInfo.processInfo.environment
    guard let port = env["AH_PORT"].flatMap(UInt16.init), let token = env["AH_TOKEN"], !token.isEmpty else { return }
    let options = NWParameters.tcp; options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
    let listener = try NWListener(using: options); let queue = DispatchQueue(label: "anomalyhunt")
    listener.newConnectionHandler = { [weak self] c in c.start(queue: queue); self?.receive(c, Data(), token) }
    listener.start(queue: queue)
    while true {
      lock.lock(); let job = jobs.isEmpty ? nil : jobs.removeFirst(); let end = finished; lock.unlock()
      if let (request, reply) = job { reply(answer(request)) } else if end { break } else { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
    }
    listener.cancel()
  }
  private func receive(_ c: NWConnection, _ rest: Data, _ token: String) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, error in
      guard let self else { return }
      var buffer = rest + (data ?? Data())
      while let i = buffer.firstIndex(of: 10) {
        let line = buffer[buffer.startIndex..<i]; buffer = Data(buffer[(i + 1)...])
        // 合言葉のない命令には応じない。同じ Mac のほかのプログラムに操作させないため
        guard let r = try? JSONSerialization.jsonObject(with: line) as? [String: Any], r["token"] as? String == token else { c.cancel(); return }
        self.lock.lock(); self.jobs.append((r, { c.send(content: $0 + Data([10]), completion: .contentProcessed { _ in }) })); self.lock.unlock()
      }
      // 命令する側がいなくなったら、残らずに終わる
      if done || error != nil { self.lock.lock(); self.finished = true; self.lock.unlock() } else { self.receive(c, buffer, token) }
    }
  }
  @MainActor private func answer(_ r: [String: Any]) -> Data {
    issue = nil; var out: [String: Any] = ["id": r["id"] ?? 0]
    do { out["value"] = try perform(r) ?? NSNull(); if let issue { out["error"] = issue } } catch { out["error"] = issue ?? "\(error)" }
    return (try? JSONSerialization.data(withJSONObject: out)) ?? Data("{}".utf8)
  }
  @MainActor private func perform(_ r: [String: Any]) throws -> Any? {
    let app = XCUIApplication(bundleIdentifier: r["app"] as? String ?? "")
    // 開いているダイアログ自身を基準にする。ほかのものを基準にすると、XCUITest が邪魔なダイアログとみなし、勝手に「やめる」を押して閉じる
    lazy var base: XCUIElement = [springboard.alerts.firstMatch, app.alerts.firstMatch, app.sheets.firstMatch].first { $0.exists } ?? app
    func point(_ x: String, _ y: String) -> XCUICoordinate { let o = base.frame.origin; return base.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: (r[x] as? Double ?? 0) - o.x, dy: (r[y] as? Double ?? 0) - o.y)) }
    switch r["op"] as? String {
    case "ping": return "pong"
    case "launch":
      app.launchEnvironment = r["env"] as? [String: String] ?? [:]; app.launchArguments = r["args"] as? [String] ?? []; app.launch(); return nil
    case "terminate": app.terminate(); return nil
    case "state": return app.state == .runningForeground
    case "tree":
      var roots: [Any] = []
      if app.state == .runningForeground { roots.append(node(try app.snapshot().dictionaryRepresentation)) }
      let alert = springboard.alerts.firstMatch
      if alert.exists { roots.append(node(try alert.snapshot().dictionaryRepresentation)) }
      return roots
    case "marker":
      // 位置合わせの目印だけの画面。製品のアプリとは別の、この操作役自身のアプリに出す
      if let id = Bundle.main.bundleIdentifier { let me = XCUIApplication(bundleIdentifier: id); if me.state != .runningForeground { me.activate() } }
      guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { throw NSError(domain: "anomalyhunt", code: 2, userInfo: [NSLocalizedDescriptionKey: "目印を出せません"]) }
      let all = scene.screen.bounds, mark = all.insetBy(dx: 30, dy: 120)
      if cover == nil { let w = UIWindow(windowScene: scene); w.frame = all; w.windowLevel = .alert + 1; let c = UIViewController(); c.view.backgroundColor = .white; let v = UIView(frame: mark); v.backgroundColor = UIColor(red: 1, green: 0, blue: 1, alpha: 1); c.view.addSubview(v); w.rootViewController = c; cover = w }
      cover?.isHidden = false; cover?.makeKeyAndVisible()
      // 操作役は起動画面の設定を持てないので、古い端末の大きさに縮めて、中央に表示されることがある。実際の画面での位置に直す
      let real = springboard.frame, k = min(real.width / all.width, real.height / all.height), left = (real.width - all.width * k) / 2, top = (real.height - all.height * k) / 2
      return [left + mark.minX * k, top + mark.minY * k, mark.width * k, mark.height * k, real.width, real.height]
    case "tap": point("x", "y").tap(); return nil
    case "press": point("x", "y").press(forDuration: r["seconds"] as? Double ?? 1); return nil
    case "drag": point("x", "y").press(forDuration: r["hold"] as? Double ?? 0.05, thenDragTo: point("toX", "toY"), withVelocity: r["fast"] as? Bool ?? false ? .fast : .default, thenHoldForDuration: r["fast"] as? Bool ?? false ? 0 : 0.1); return nil
    case "path": try Finger.send((r["points"] as? [[Double]] ?? []).map { CGPoint(x: $0[0], y: $0[1]) }, hold: r["hold"] as? Double ?? 0.05); return nil
    case "doubleTap":
      guard r["web"] as? Bool ?? false else { point("x", "y").doubleTap(); return nil }
      // 1つの記録に2回分を入れると、ウェブの画面には1回分しか届かない。間が空きすぎないように、触れる時間を短くして、2回送る
      let p = CGPoint(x: r["x"] as? Double ?? 0, y: r["y"] as? Double ?? 0); for _ in 0..<2 { try Finger.send([p], hold: 0, lift: 0.02) }; return nil
    case "activate": app.activate(); return app.wait(for: .runningForeground, timeout: 10)
    case "type": app.typeText(r["text"] as? String ?? ""); return nil
    case "clear":
      // 押した場所は、長い文の途中かもしれない。Cmd+↓ で末尾へ移ってから消す。選択のメニューは、出方が画面によって違うため使わない
      if #available(iOS 15.0, *) { app.typeKey(XCUIKeyboardKey.downArrow, modifierFlags: .command) }
      app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: r["count"] as? Int ?? 0)); return nil
    case "wheel":
      let wheel = app.pickerWheels.firstMatch; guard wheel.waitForExistence(timeout: 2) else { return false }
      wheel.adjust(toPickerWheelValue: r["text"] as? String ?? ""); return true
    case "open": // OS に開かせると「アプリで開きますか」と尋ねられる。アプリを指定して開けば、尋ねられない
      guard #available(iOS 16.4, *), let url = URL(string: r["url"] as? String ?? "") else { return false }; app.open(url); return true
    case "screen": // 画像に写りうるもの全部。前面の表示の後ろと、通知など OS の表示も含める。確かめられなければ null
      guard let own = try Behind.read({ try app.snapshot().dictionaryRepresentation }), let os = try Behind.read({ try self.springboard.snapshot().dictionaryRepresentation }) else { return nil }
      return [node(own), node(os)]
    case "home": XCUIDevice.shared.press(.home); return nil
    default: throw NSError(domain: "anomalyhunt", code: 1, userInfo: [NSLocalizedDescriptionKey: "知らない命令です"])
    }
  }
  private func node(_ d: Attributes) -> [String: Any] {
    let type = XCUIElement.ElementType(rawValue: (d[.elementType] as? NSNumber)?.uintValue ?? 0) ?? .other
    let f = d[.frame] as? [String: Any] ?? [:]; let n = { (k: String) -> Double in let v = (f[k] as? NSNumber)?.doubleValue ?? 0; return v.isFinite ? v : 0 }
    var out: [String: Any] = ["role": Self.role(type), "name": d[.label] as? String ?? "", "id": d[.identifier] as? String ?? "",
      "rect": [n("X"), n("Y"), n("Width"), n("Height")], "enabled": d[.enabled] as? Bool ?? true, "focused": d[.hasFocus] as? Bool ?? false, "selected": d[.selected] as? Bool ?? false]
    if let v = d[.value] { out["value"] = v as? String ?? "\(v)" }
    if let p = d[.placeholderValue] as? String { out["placeholder"] = p }
    if type == .secureTextField { out["secret"] = true }
    if [.scrollView, .table, .collectionView].contains(type) { out["clips"] = true }
    out["children"] = (d[.children] as? [Attributes] ?? []).map(node)
    return out
  }
  private static func role(_ t: XCUIElement.ElementType) -> String {
    switch t {
    case .button, .toolbarButton, .menuButton: return "button"
    case .link: return "link"
    case .textField, .secureTextField, .textView: return "textbox"
    case .searchField: return "searchbox"
    case .staticText: return "text"
    case .image, .icon: return "img"
    case .switch, .toggle: return "switch"
    case .checkBox: return "checkbox"
    case .radioButton: return "radio"
    case .popUpButton, .comboBox, .picker: return "combobox"
    case .pickerWheel, .slider: return "slider"
    case .tab: return "tab"
    case .tabBar, .tabGroup: return "tablist"
    case .alert, .sheet, .dialog, .popover: return "dialog"
    case .cell, .tableRow: return "listitem"
    case .table, .collectionView: return "list"
    case .menu: return "menu"
    case .menuItem: return "menuitem"
    case .navigationBar: return "navigation"
    case .progressIndicator, .activityIndicator: return "progressbar"
    case .webView: return "webview"
    case .keyboard, .key: return "keyboard"
    case .window: return "window"
    default: return ""
    }
  }
}
