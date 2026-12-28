import SwiftUI
import UserNotifications

@main struct FixtureApp: App { var body: some Scene { WindowGroup { Notes() } } }
struct Notes: View {
  @AppStorage("notes") private var saved = "本を返す\n電球を買う"
  @State private var text = ""; @State private var pin = ""; @State private var card = 0; @State private var long = (1...30).map { "\($0)行目の長い文" }.joined(separator: "\n"); @State private var asking: String?; @State private var on = false; @State private var color = "青"; @State private var place = "ホーム"
  @State private var permission = "未確認"; @State private var moved = "なし"; @State private var top = 0.0
  private func write() { try? saved.write(to: URL.documentsDirectory.appending(path: "notes.txt"), atomically: true, encoding: .utf8) }
  private var notes: [String] { saved.isEmpty ? [] : saved.components(separatedBy: "\n") }
  var body: some View {
    List {
      Text("メモ帳").font(.title).accessibilityAddTraits(.isHeader)
      Text("場所: \(place)")
      HStack { Color(red: 0, green: 0.6, blue: 0).frame(width: 120, height: 60).accessibilityElement().accessibilityLabel("緑の四角").onTapGesture(count: 2) { moved = "二度" }.highPriorityGesture(DragGesture(minimumDistance: 5, coordinateSpace: .global).onChanged { g in top = min(top, g.translation.height) }.onEnded { g in let (x, y) = (g.translation.width, g.translation.height), peak = top; top = 0; moved = peak < min(0, y) - 20 ? "山形" : abs(x) > abs(y) ? (x < 0 ? "左" : "右") : (y < 0 ? "上" : "下") }); Spacer(); Text("印") }
      Text("動き: \(moved)")
      HStack { TextField("メモの内容", text: $text); Button("追加") { saved = ([text] + notes).joined(separator: "\n"); text = "" }.buttonStyle(.borderless) }
      ForEach(notes, id: \.self) { n in HStack { Text(n); Spacer(); Button("削除") { asking = n }.buttonStyle(.borderless) } }
      Text("\(notes.count) 件")
      Toggle("知らせる", isOn: $on); Text(on ? "知らせます" : "知らせません")
      Picker("色", selection: $color) { ForEach(["青", "赤", "緑"], id: \.self) { Text($0) } }.accessibilityIdentifier("color"); Text("いまの色: \(color)")
      Button("許可を求める") { UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { ok, _ in DispatchQueue.main.async { permission = ok ? "許可" : "拒否" } } }; Text("許可の状態: \(permission)")
      Text("暗証は \(pin.count) 文字"); SecureField("暗証", text: $pin)
      Text("選んだ札: \(card)"); ScrollView(.horizontal) { HStack { ForEach(1..<21) { n in Button("札 \(n)") { card = n }.buttonStyle(.bordered) } } }
      Text("長い文は \(long.count) 文字"); TextEditor(text: $long).frame(height: 90).accessibilityLabel("長い文")
      ForEach(1..<41) { Text("行 \($0)") }
    }
    .alert("「\(asking ?? "")」を削除しますか", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { n in
      Button("削除する", role: .destructive) { saved = notes.filter { $0 != n }.joined(separator: "\n") }; Button("やめる", role: .cancel) {}
    }
    .onAppear { write() }.onChange(of: saved) { _ in write() }
    .onOpenURL { place = $0.host() ?? "" }
  }
}
