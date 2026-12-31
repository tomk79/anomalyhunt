// Windows の画面の操作役。UI オートメーションで部品を読み、本物のマウスとキーボードで操作します。
// 1行に1つの JSON を受け取り、1行で答えます。命令は native/linux/helper.py と同じです。
// Windows に始めから入っているコンパイラー（.NET Framework 4 の csc）で作るので、C# 5 までの書き方だけを使います。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Args = System.Collections.Generic.Dictionary<string, object>;

/// <summary>人に見せる、分かっている失敗</summary>
class Failure : Exception { public Failure(string message) : base(message) { } }

static class Native
{
    [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Spot { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MonitorInfo { public int Size; public Box Monitor, Work; public uint Flags; }
    [StructLayout(LayoutKind.Sequential)] public struct MouseInput { public int X, Y; public int Data; public uint Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] public struct KeyInput { public ushort Key, Scan; public uint Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)] public struct Both { [FieldOffset(0)] public MouseInput Mouse; [FieldOffset(0)] public KeyInput Key; }
    [StructLayout(LayoutKind.Sequential)] public struct Input { public uint Type; public Both Data; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct ProcessEntry
    {
        public uint Size, Usage, Id; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
    }
    public delegate bool EachWindow(IntPtr window, IntPtr more);
    public delegate bool EachMonitor(IntPtr monitor, IntPtr dc, ref Box box, IntPtr more);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EachWindow each, IntPtr more);
    [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, EachMonitor each, IntPtr more);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr w);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr w);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int how);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out Box box);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr w, uint which);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w, uint which);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr w, int which);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr w, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr w);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool on);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool PostMessage(IntPtr w, uint message, IntPtr a, IntPtr b);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr w, uint message, IntPtr a, IntPtr b, uint how, uint ms, out IntPtr got);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Spot at);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Spot at);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char c);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint how);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int which);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr w, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr o, int which, StringBuilder text, int size, out int needed);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w, int which, out Box value, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr w, int which, out int value, int size);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}

/// <summary>画面に出ている、いちばん外側のウィンドウ</summary>
class Win
{
    public IntPtr Handle, Owner; public int Pid; public string Title, Class;
    /// <summary>見た目の範囲（影を除く）</summary>
    public int[] Rect;
    /// <summary>影や、目に見えない縁を含む範囲</summary>
    public int[] Raw;
    public int Style, Extra;
    /// <summary>メニューや候補の一覧など、一時的なもの</summary>
    public bool Menu { get { return Class == "#32768" || Class == "tooltips_class32" || ((Extra & (0x08000000 | 0x80)) != 0 && (Style & 0x00C00000) != 0x00C00000); } }
    /// <summary>持ち主があるだけでは決めない。Electron の子ウィンドウなど、ふつうの画面にも持ち主がある</summary>
    public bool Dialog { get { return !Menu && (Class == "#32770" || (Owner != IntPtr.Zero && !Native.IsWindowEnabled(Owner) && !Class.StartsWith("Chrome_WidgetWin"))); } }

    public static int[] Range(Native.Box b) { return new[] { b.Left, b.Top, b.Right - b.Left, b.Bottom - b.Top }; }
    public static Win Of(IntPtr h)
    {
        int cloaked; Native.Box raw, shown;
        if (!Native.IsWindowVisible(h) || Native.IsIconic(h) || !Native.GetWindowRect(h, out raw)) return null;
        // ほかの仮想デスクトップにあるものや、止まっているストアアプリは、見えていないのに「見える」と答える
        if (Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return null;
        if (Native.DwmGetWindowAttribute(h, 9, out shown, 16) != 0 || shown.Right <= shown.Left) shown = raw;
        var rect = Range(shown); if (rect[2] <= 0 || rect[3] <= 0) return null;
        uint pid; Native.GetWindowThreadProcessId(h, out pid);
        var title = new StringBuilder(1024); Native.GetWindowText(h, title, title.Capacity);
        var name = new StringBuilder(256); Native.GetClassName(h, name, name.Capacity);
        return new Win { Handle = h, Owner = Native.GetWindow(h, 4), Pid = (int)pid, Title = title.ToString(), Class = name.ToString(), Rect = rect, Raw = Range(raw), Style = Native.GetWindowLong(h, -16), Extra = Native.GetWindowLong(h, -20) };
    }
    /// <summary>手前から順</summary>
    public static List<Win> All()
    {
        var all = new List<Win>();
        Native.EnumWindows(delegate(IntPtr h, IntPtr more) { var w = Of(h); if (w != null) all.Add(w); return true; }, IntPtr.Zero);
        return all;
    }
    public Args Outward()
    {
        var owner = ""; try { owner = Process.GetProcessById(Pid).ProcessName; } catch (Exception) { }
        return new Args { { "id", Handle.ToInt64() }, { "pid", Pid }, { "title", Title }, { "owner", owner }, { "bounds", Screen.Named(Rect) } };
    }
    /// <summary>見た目の左上が x・y に来るように動かす。画面をまたぐと、拡大の違いで大きさが変わるので、結果を見て直す</summary>
    public int[] Place(double x, double y, double width, double height)
    {
        if (Native.IsZoomed(Handle)) { Native.ShowWindow(Handle, 9); Thread.Sleep(200); }
        var now = Of(Handle) ?? this; var keep = width <= 0;
        for (var turn = 0; turn < 3; turn++)
        {
            int left = now.Raw[0] - now.Rect[0], top = now.Raw[1] - now.Rect[1], wide = now.Raw[2] - now.Rect[2], tall = now.Raw[3] - now.Rect[3];
            Native.SetWindowPos(Handle, IntPtr.Zero, (int)Math.Round(x) + left, (int)Math.Round(y) + top, (int)Math.Round(width) + wide, (int)Math.Round(height) + tall, 0x4 | 0x10 | (keep ? 0x1u : 0u));
            Thread.Sleep(100); now = Of(Handle) ?? now;
            if (Math.Abs(now.Rect[0] - x) < 2 && Math.Abs(now.Rect[1] - y) < 2 && (keep || (Math.Abs(now.Rect[2] - width) < 2 && Math.Abs(now.Rect[3] - height) < 2))) break;
        }
        return now.Rect;
    }
}

static class Screen
{
    public static Args Named(int[] r) { return new Args { { "x", r[0] }, { "y", r[1] }, { "width", r[2] }, { "height", r[3] } }; }
    public static bool Inside(int[] r, double x, double y) { return x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]; }
    static List<int[]> Monitors(bool work)
    {
        var all = new List<int[]>();
        Native.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr m, IntPtr dc, ref Native.Box box, IntPtr more)
        {
            var info = new Native.MonitorInfo(); info.Size = Marshal.SizeOf(typeof(Native.MonitorInfo));
            if (Native.GetMonitorInfo(m, ref info)) { if ((info.Flags & 1) != 0) all.Insert(0, Win.Range(work ? info.Work : info.Monitor)); else all.Add(Win.Range(work ? info.Work : info.Monitor)); }
            return true;
        }, IntPtr.Zero);
        return all;
    }
    /// <summary>タスクバーを除いた範囲。主な画面が先頭</summary>
    public static List<int[]> Works() { return Monitors(true); }
    public static List<int[]> Whole() { return Monitors(false); }
    public static bool Locked()
    {
        var desktop = Native.OpenInputDesktop(0, false, 0x0001); if (desktop == IntPtr.Zero) return true;
        try { int needed; var name = new StringBuilder(256); return Native.GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) && name.ToString() != "Default"; }
        finally { Native.CloseDesktop(desktop); }
    }
    /// <summary>ほかのウィンドウに隠れていても、そのウィンドウだけを写す</summary>
    public static void Capture(IntPtr h, string file)
    {
        var w = Win.Of(h); if (w == null) throw new Failure("ウィンドウを撮影できません");
        using (var whole = new Bitmap(w.Raw[2], w.Raw[3], PixelFormat.Format32bppRgb))
        {
            bool ok;
            using (var g = Graphics.FromImage(whole)) { var dc = g.GetHdc(); try { ok = Native.PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } }
            // 応えないウィンドウは、画面から写す
            if (!ok || Blank(whole))
            {
                // 手前に重なったほかのアプリの中身を、記録に残さない
                var mine = new Rectangle(w.Rect[0], w.Rect[1], w.Rect[2], w.Rect[3]);
                if (Win.All().TakeWhile(o => o.Handle != h).Any(o => o.Pid != w.Pid && o.Title != "anomalyhunt-frame" && mine.IntersectsWith(new Rectangle(o.Rect[0], o.Rect[1], o.Rect[2], o.Rect[3])))) throw new Failure("ほかのウィンドウが重なっているため、撮影できません");
                using (var g = Graphics.FromImage(whole)) g.CopyFromScreen(w.Raw[0], w.Raw[1], 0, 0, whole.Size);
            }
            var part = Rectangle.Intersect(new Rectangle(w.Rect[0] - w.Raw[0], w.Rect[1] - w.Raw[1], w.Rect[2], w.Rect[3]), new Rectangle(0, 0, whole.Width, whole.Height));
            using (var cut = whole.Clone(part, PixelFormat.Format32bppRgb)) cut.Save(file, ImageFormat.Bmp);
        }
    }
    static bool Blank(Bitmap b)
    {
        for (var y = b.Height / 20; y < b.Height; y += Math.Max(1, b.Height / 20)) for (var x = b.Width / 20; x < b.Width; x += Math.Max(1, b.Width / 20)) if ((b.GetPixel(x, y).ToArgb() & 0xffffff) != 0) return false;
        return true;
    }
}

static class Hand
{
    static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort> {
        { "Enter", 0x0D }, { "Tab", 0x09 }, { "Space", 0x20 }, { "Backspace", 0x08 }, { "Escape", 0x1B }, { "Delete", 0x2E }, { "Home", 0x24 }, { "End", 0x23 }, { "PageUp", 0x21 }, { "PageDown", 0x22 },
        { "ArrowLeft", 0x25 }, { "ArrowUp", 0x26 }, { "ArrowRight", 0x27 }, { "ArrowDown", 0x28 }, { "Shift", 0x10 }, { "Control", 0x11 }, { "Alt", 0x12 }, { "Meta", 0x5B } };
    static readonly HashSet<ushort> Far = new HashSet<ushort> { 0x2E, 0x24, 0x23, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28, 0x5B };
    /// <summary>押したままのキー。途中で終わっても、人のキーボードに残さない</summary>
    static readonly List<Native.Input> Held = new List<Native.Input>();
    static readonly object gate = new object(); static bool over;

    static void Send(params Native.Input[] all)
    {
        lock (gate) if (over || Native.SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(Native.Input))) != all.Length)
            throw new Failure("本物のマウスとキーボードを使えませんでした。管理者として動いているアプリが手前にあるか、画面がロックされています");
    }
    static Native.Input Mouse(uint flags, int data, int x, int y) { var i = new Native.Input(); i.Type = 0; i.Data.Mouse = new Native.MouseInput { X = x, Y = y, Data = data, Flags = flags }; return i; }
    static Native.Input Key(ushort key, ushort scan, uint flags) { var i = new Native.Input(); i.Type = 1; i.Data.Key = new Native.KeyInput { Key = key, Scan = scan, Flags = flags }; return i; }
    static Native.Input Stroke(ushort key, bool down) { return Key(key, (ushort)Native.MapVirtualKey(key, 0), (down ? 0u : 2u) | (Far.Contains(key) ? 1u : 0u)); }

    public static double[] Cursor() { Native.Spot at; Native.GetCursorPos(out at); return new double[] { at.X, at.Y }; }
    /// <summary>動きのない入力。これを送った直後は、手前に出す頼みが通りやすい</summary>
    public static void Nudge() { Send(Mouse(0x1, 0, 0, 0)); }
    public static void Move(double x, double y)
    {
        int left = Native.GetSystemMetrics(76), top = Native.GetSystemMetrics(77), width = Math.Max(2, Native.GetSystemMetrics(78)), height = Math.Max(2, Native.GetSystemMetrics(79)), px = (int)Math.Round(x), py = (int)Math.Round(y);
        Send(Mouse(0x1 | 0x8000 | 0x4000, 0, (int)Math.Round((px - left) * 65535.0 / (width - 1)), (int)Math.Round((py - top) * 65535.0 / (height - 1))));
        Native.Spot at; if (Native.GetCursorPos(out at) && (at.X != px || at.Y != py)) Native.SetCursorPos(px, py); // 端数でずれることがある
    }
    public static void Button(bool right, bool down)
    {
        if (Native.GetSystemMetrics(23) != 0) right = !right; // 左右のボタンを入れ替えて使っている
        var up = Mouse(right ? 0x10u : 0x4u, 0, 0, 0);
        lock (gate) { if (down) { Held.Add(up); Send(Mouse(right ? 0x8u : 0x2u, 0, 0, 0)); } else { Send(up); Held.RemoveAll(h => h.Type == 0 && h.Data.Mouse.Flags == up.Data.Mouse.Flags); } }
    }
    public static void Wheel(bool sideways, int amount) { Send(Mouse(sideways ? 0x1000u : 0x800u, amount, 0, 0)); }
    public static void Glide(double[] a, double[] b, int steps, int wait) { for (var i = 1; i <= steps; i++) { Move(a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps); Thread.Sleep(wait); } }

    public static void Type(string text)
    {
        foreach (var c in text.Replace("\r\n", "\n"))
        {
            // 変換を通らないように、完成した文字をそのまま送る
            if (c == '\n' || c == '\r') Send(Stroke(0x0D, true), Stroke(0x0D, false)); else if (c == '\t') Send(Stroke(0x09, true), Stroke(0x09, false)); else Send(Key(0, c, 4), Key(0, c, 4 | 2));
            Thread.Sleep(4);
        }
    }
    public static void Press(string name, IEnumerable<string> modifiers)
    {
        ushort key; Match f; var mods = modifiers.Select(m => { ushort k; if (!Keys.TryGetValue(m, out k)) throw new Failure("知らないキーです: " + m); return k; }).ToList();
        if (Keys.TryGetValue(name, out key)) { }
        else if ((f = Regex.Match(name, "^F([0-9]{1,2})$")).Success) key = (ushort)(0x6F + int.Parse(f.Groups[1].Value));
        else if (name.Length == 1)
        {
            var scan = Native.VkKeyScan(char.ToLowerInvariant(name[0]));
            if (scan == -1) { Type(name); return; }
            key = (ushort)(scan & 0xff); if ((scan & 0x100) != 0 && !mods.Contains(0x10)) mods.Add(0x10);
        }
        else throw new Failure("知らないキーです: " + name);
        try { foreach (var k in mods.Concat(new[] { key })) lock (gate) { Held.Add(Stroke(k, false)); Send(Stroke(k, true)); } Thread.Sleep(20); }
        finally { Release(); }
        Thread.Sleep(20);
    }
    public static void Release()
    {
        lock (gate) { for (var i = Held.Count - 1; i >= 0; i--) try { Send(Held[i]); } catch (Failure) { } Held.Clear(); }
    }
    /// <summary>操作の途中でも、押しているものを離し、この後は何も送らない</summary>
    public static void Quit() { lock (gate) { Release(); over = true; } }
}

/// <summary>アプリと、そこから生まれたすべてのプログラムの入れ物。間に立つものが先に終わっても、OS が覚えている。
/// この実行ファイルを「run アプリ 引数」で動かすと、アプリを入れ物に入れてから始め、終わったら、残ったものを止めてから終わる</summary>
static class Job
{
    [StructLayout(LayoutKind.Sequential)] struct Limits { public long ProcessTime, JobTime; public uint Flags; public UIntPtr Least, Most; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct Extended { public Limits Basic; public ulong A, B, C, D, E, F; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup { public int Size; public string A, Desktop, Title; public int X, Y, Width, Height, XCount, YCount, Fill, Flags; public short Show, B; public IntPtr C, In, Out, Error; }
    [StructLayout(LayoutKind.Sequential)] struct StartupMore { public Startup Basic; public IntPtr List; }
    [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr Process, Thread; public int Pid, Tid; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int which, ref Extended info, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int which, IntPtr info, int size, IntPtr needed);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr what, IntPtr value, IntPtr size, IntPtr was, IntPtr back);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string file, StringBuilder line, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr env, string dir, ref StartupMore how, out Started made);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    static string Name(int pid) { return "Local\\anomalyhunt-" + pid; }

    /// <summary>いま入っているもの</summary>
    static HashSet<int> Inside(IntPtr job)
    {
        for (var room = 256; ; room *= 4)
        {
            var size = 8 + IntPtr.Size * room; var at = Marshal.AllocHGlobal(size);
            try
            {
                if (QueryInformationJobObject(job, 3, at, size, IntPtr.Zero)) return new HashSet<int>(Enumerable.Range(0, Marshal.ReadInt32(at, 4)).Select(i => (int)Marshal.ReadIntPtr(at, 8 + IntPtr.Size * i).ToInt64()));
                if (Marshal.GetLastWin32Error() != 234 || room > 100000) throw new Failure("アプリのプロセスを調べられません"); // 234: 入りきらない
            }
            finally { Marshal.FreeHGlobal(at); }
        }
    }
    /// <summary>空になるまで待つ。止めてから待てば、true のとき、残ったものはない</summary>
    static bool Empty(IntPtr job, int ms) { for (var i = 0; ; i += 50) { if (Inside(job).Count == 0) return true; if (i >= ms) return false; Thread.Sleep(50); } }

    public static int Run()
    {
        Console.SetError(new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true });
        // 引数は、受け取った形のまま渡す。この実行ファイルの名前と「run」だけを除く
        var line = Regex.Replace(Environment.CommandLine, "^\\s*(\"[^\"]*\"|\\S+)\\s+(\"run\"|run)\\s+", "");
        var job = CreateJobObject(IntPtr.Zero, Name(Process.GetCurrentProcess().Id)); var info = new Extended(); info.Basic.Flags = 0x2000; // 持ち主がいなくなれば、中のものを止める
        var made = new Started(); var how = new StartupMore { Basic = new Startup { Size = Marshal.SizeOf(typeof(StartupMore)), Flags = 0x100, In = GetStdHandle(-10), Out = GetStdHandle(-11), Error = GetStdHandle(-12) } };
        foreach (var h in new[] { how.Basic.In, how.Basic.Out, how.Basic.Error }) SetHandleInformation(h, 1, 1);
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(Extended)))) { Console.Error.WriteLine("アプリの入れ物を作れません: " + Marshal.GetLastWin32Error()); return 1; }
        // 作るときから入れ物に入れる。作ってから入れると、その間に起動役が止められたとき、アプリが外に残る（PROC_THREAD_ATTRIBUTE_JOB_LIST。Windows 10 から）
        var room = IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref room); how.List = Marshal.AllocHGlobal(room); var jobs = Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobs, job);
        if (!InitializeProcThreadAttributeList(how.List, 1, 0, ref room) || !UpdateProcThreadAttribute(how.List, 0, (IntPtr)0x2000D, jobs, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) { Console.Error.WriteLine("アプリを入れ物に入れられません: " + Marshal.GetLastWin32Error()); return 1; }
        if (!CreateProcess(null, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 0x80000, IntPtr.Zero, null, ref how, out made)) { Console.Error.WriteLine("アプリを起動できません: " + Marshal.GetLastWin32Error()); return 1; }
        WaitForSingleObject(made.Process, 0xffffffff); uint code; GetExitCodeProcess(made.Process, out code);
        if (!Empty(job, 3000)) { TerminateJobObject(job, 1); Empty(job, 5000); }
        return (int)code;
    }

    static readonly Dictionary<int, IntPtr> held = new Dictionary<int, IntPtr>();
    /// <summary>「run」で動いている pid の入れ物を持つ。持っている間は、pid が終わっても、中のものを調べて止められる</summary>
    public static bool Hold(int pid)
    {
        if (held.ContainsKey(pid)) return true; var job = OpenJobObject(0x1F001F, false, Name(pid)); if (job == IntPtr.Zero) return false; held[pid] = job; return true;
    }
    public static HashSet<int> Pids(int pid) { IntPtr job; return held.TryGetValue(pid, out job) ? Inside(job) : null; }
    /// <summary>残っているものを止め、止めきれなかった数を答える</summary>
    public static int Sweep(int pid)
    {
        if (!Hold(pid))
        {
            // 入れ物は、もうない。持ち主と一緒になくなったのなら、中のものは OS が止めている。終わるのを待つ
            for (var i = 0; ; i++) { var left = App.Links().Count(l => l[1] == pid); if (left == 0 || i >= 50) return left; Thread.Sleep(100); }
        }
        var job = held[pid]; if (Inside(job).Count > 0) { TerminateJobObject(job, 1); if (!Empty(job, 5000)) return Inside(job).Count; }
        Native.CloseHandle(job); held.Remove(pid); return 0;
    }
}

/// <summary>操作するアプリ。起動したプロセスと、そこから生まれたもの</summary>
class App
{
    readonly int pid; HashSet<int> pids; public List<Win> Windows; public ICollection<int> Pids { get { return pids; } }
    static readonly HashSet<IntPtr> gathered = new HashSet<IntPtr>();
    public App(int id)
    {
        pid = id; try { using (var p = Process.GetProcessById(id)) if (p.HasExited) throw new ArgumentException(); } catch (Exception) { throw new Failure("アプリが動いていません"); }
        pids = Job.Pids(id) ?? Family(id); pids.Add(id); Look();
    }
    static long Born(int id) { try { using (var p = Process.GetProcessById(id)) return p.HasExited ? 0 : p.StartTime.Ticks; } catch (Exception) { return 0; } }
    public static List<int[]> Links()
    {
        var links = new List<int[]>(); var shot = Native.CreateToolhelp32Snapshot(2, 0);
        try { var e = new Native.ProcessEntry(); e.Size = (uint)Marshal.SizeOf(typeof(Native.ProcessEntry)); for (var ok = Native.Process32First(shot, ref e); ok; ok = Native.Process32Next(shot, ref e)) if (e.Id != 0) links.Add(new[] { (int)e.Id, (int)e.Parent }); }
        finally { Native.CloseHandle(shot); } return links;
    }
    /// <summary>そのプロセスと、そこから生まれたもの。親の番号は、親が終わった後も残るので、親より前に始まったものは、番号が同じだった別のプログラムの子</summary>
    static HashSet<int> Family(int root)
    {
        var links = Links(); var born = new Dictionary<int, long> { { root, Born(root) } }; var not = new HashSet<int>();
        for (var more = true; more; )
        {
            more = false;
            foreach (var l in links)
            {
                long up; if (born.ContainsKey(l[0]) || not.Contains(l[0]) || !born.TryGetValue(l[1], out up)) continue;
                var at = Born(l[0]); if (at != 0 && at >= up) { born[l[0]] = at; more = true; } else not.Add(l[0]);
            }
        }
        return new HashSet<int>(born.Keys);
    }
    public void Look()
    {
        var all = Win.All(); var mine = new HashSet<IntPtr>(all.Where(w => pids.Contains(w.Pid)).Select(w => w.Handle));
        // OS の別のプロセスが描くダイアログは、アプリのウィンドウに付いているものだけを、アプリのものとみなす
        Windows = all.Where(w => w.Class != "tooltips_class32" && (mine.Contains(w.Handle) || mine.Contains(w.Owner))).ToList();
    }
    public Win Front()
    {
        var solid = Windows.Where(w => !w.Menu).ToList(); if (solid.Count == 0) throw new Failure("アプリのウィンドウがありません");
        var now = Native.GetForegroundWindow(); return solid.FirstOrDefault(w => w.Handle == now) ?? solid.FirstOrDefault(w => Native.IsWindowEnabled(w.Handle)) ?? solid[0];
    }
    public void Activate()
    {
        for (var i = 0; i < 30; i++)
        {
            var now = Native.GetForegroundWindow(); if (Windows.Any(w => w.Handle == now)) { if (i > 0) Thread.Sleep(150); return; } // 手前に出た直後は、入力が失われることがある
            if (i % 5 == 0) Raise(Front(), now, i >= 10);
            Thread.Sleep(100); Look();
        }
        throw new Failure("アプリを手前に出せませんでした。ほかのアプリを操作していないかを確かめてください");
    }
    static void Raise(Win w, IntPtr now, bool hard)
    {
        Hand.Nudge(); uint ignored; uint me = Native.GetCurrentThreadId(), other = hard ? Native.GetWindowThreadProcessId(now, out ignored) : 0;
        // Windows は、人が使っていないプログラムからの頼みでは、ウィンドウを手前に出さないことがある。手前のアプリと入力をつないでから頼む
        var joined = other != 0 && other != me && Native.AttachThreadInput(me, other, true);
        try { Native.BringWindowToTop(w.Handle); Native.SetForegroundWindow(w.Handle); } finally { if (joined) Native.AttachThreadInput(me, other, false); }
    }
    public void Check(params double[][] points)
    {
        Activate();
        foreach (var p in points)
            for (var i = 0; ; i++)
            {
                // 押す場所を示す枠は、クリックを素通しするので、ここには出てこない
                var hit = Native.GetAncestor(Native.WindowFromPoint(new Native.Spot { X = (int)Math.Round(p[0]), Y = (int)Math.Round(p[1]) }), 2);
                if (Windows.Any(w => w.Handle == hit)) break;
                if (i >= 20) throw new Failure("押す場所が、ほかのアプリのウィンドウに隠れています");
                Thread.Sleep(100); Look();
            }
    }
    /// <summary>操作パネルの下や画面の外にはみ出したダイアログを、1度だけ、見える範囲に寄せる</summary>
    public void Gather(double[] area)
    {
        var moved = false;
        foreach (var w in Windows.Where(w => w.Dialog).ToList())
        {
            if (!gathered.Add(w.Handle)) continue; var r = w.Rect;
            if (r[0] >= area[0] && r[1] >= area[1] && r[0] + r[2] <= area[0] + area[2] && r[1] + r[3] <= area[1] + area[3]) continue;
            double width = Math.Min(r[2], area[2]), height = Math.Min(r[3], area[3]); moved = true;
            w.Place(Math.Max(area[0], Math.Min(r[0], area[0] + area[2] - width)), Math.Max(area[1], Math.Min(r[1], area[1] + area[3] - height)), width, height);
        }
        if (moved) { Thread.Sleep(200); Look(); }
    }
}

/// <summary>UI オートメーションで、部品の木を読む</summary>
static class Tree
{
    static bool unread;
    static readonly AutomationProperty[] Wanted = {
        AutomationElement.NameProperty, AutomationElement.AutomationIdProperty, AutomationElement.ControlTypeProperty, AutomationElement.LocalizedControlTypeProperty, AutomationElement.ClassNameProperty, AutomationElement.FrameworkIdProperty,
        AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty, AutomationElement.HelpTextProperty, AutomationElement.LabeledByProperty,
        AutomationElement.IsScrollPatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty,
        ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, RangeValuePattern.ValueProperty, AutomationElement.NativeWindowHandleProperty, WindowPattern.IsModalProperty, ScrollPattern.VerticallyScrollableProperty, ScrollPattern.HorizontallyScrollableProperty, SelectionPattern.SelectionProperty, ExpandCollapsePattern.ExpandCollapseStateProperty };
    /// <summary>1度の問い合わせで、中身をまとめて受け取る</summary>
    static CacheRequest Request(TreeScope scope)
    {
        var r = new CacheRequest { TreeScope = scope, TreeFilter = Automation.ControlViewCondition, AutomationElementMode = AutomationElementMode.Full };
        foreach (var p in Wanted) r.Add(p); return r;
    }
    static T Read<T>(AutomationElement e, AutomationProperty p, T otherwise)
    {
        try { var v = e.GetCachedPropertyValue(p, true); return v is T ? (T)v : otherwise; } catch (Exception) { unread = true; return otherwise; }
    }
    static string Text(AutomationElement e, AutomationProperty p) { return Read<string>(e, p, "") ?? ""; }
    static IEnumerable<AutomationElement> Kids(AutomationElement e) { try { return e.CachedChildren.Cast<AutomationElement>().ToList(); } catch (InvalidOperationException) { unread = true; return new AutomationElement[0]; } }
    static readonly Dictionary<int, string> Roles = new Dictionary<int, string> {
        { ControlType.Button.Id, "button" }, { ControlType.SplitButton.Id, "button" }, { ControlType.CheckBox.Id, "checkbox" }, { ControlType.RadioButton.Id, "radio" }, { ControlType.TabItem.Id, "tab" }, { ControlType.Tab.Id, "tablist" }, { ControlType.ComboBox.Id, "combobox" }, { ControlType.Edit.Id, "textbox" },
        { ControlType.Hyperlink.Id, "link" }, { ControlType.Image.Id, "img" }, { ControlType.List.Id, "list" }, { ControlType.ListItem.Id, "listitem" }, { ControlType.Tree.Id, "tree" }, { ControlType.TreeItem.Id, "treeitem" }, { ControlType.Table.Id, "table" }, { ControlType.DataGrid.Id, "table" }, { ControlType.DataItem.Id, "row" },
        { ControlType.Text.Id, "text" }, { ControlType.Slider.Id, "slider" }, { ControlType.ProgressBar.Id, "progressbar" }, { ControlType.Menu.Id, "menu" }, { ControlType.MenuBar.Id, "menubar" }, { ControlType.MenuItem.Id, "menuitem" }, { ControlType.ToolBar.Id, "toolbar" }, { ControlType.ToolTip.Id, "tooltip" }, { ControlType.Spinner.Id, "spinbutton" } };
    static bool Web(AutomationElement e) { var f = Text(e, AutomationElement.FrameworkIdProperty); return f == "Chrome" || f == "InternetExplorer" || f == "Edge"; }

    static string RoleOf(AutomationElement e, int type, bool web, string parent, bool top, bool dialog)
    {
        var kind = Text(e, AutomationElement.LocalizedControlTypeProperty); string role;
        if (top && type != ControlType.Menu.Id) return dialog ? "dialog" : "window";
        if (type == ControlType.Window.Id) return Read(e, WindowPattern.IsModalProperty, false) || dialog ? "dialog" : "";
        if (type == ControlType.Document.Id) return Web(e) ? (web ? "" : "webview") : "textbox";
        // 見出しは、文字の部品として伝わる。種類の名前だけで見分けられる
        if (Regex.IsMatch(kind, "^(heading|見出し)", RegexOptions.IgnoreCase)) return "heading";
        if (Regex.IsMatch(kind, "^(dialog|alert dialog|ダイアログ|警告ダイアログ)$", RegexOptions.IgnoreCase)) return "dialog";
        if (Regex.IsMatch(kind, "^(search ?box|検索ボックス)$", RegexOptions.IgnoreCase)) return "searchbox";
        if ((type == ControlType.Button.Id || type == ControlType.CheckBox.Id) && Read(e, AutomationElement.IsTogglePatternAvailableProperty, false) && (Text(e, AutomationElement.ClassNameProperty) == "ToggleSwitch" || Regex.IsMatch(kind, "switch|スイッチ", RegexOptions.IgnoreCase))) return "switch";
        if (type == ControlType.Button.Id && parent == "menubar") return "menuitem"; // Electron のメニューバーの見出しは、ボタンとして伝わる
        if (type == ControlType.ListItem.Id && parent == "combobox") return "option";
        return Roles.TryGetValue(type, out role) ? role : "";
    }
    /// <summary>別に読むウィンドウ。持ち主のあるダイアログは、持ち主の中にも出てくるので、二重に数えない</summary>
    static HashSet<int> apart = new HashSet<int>();
    /// <summary>メニューや、選択欄の一覧など、手前に開いている面の範囲</summary>
    static List<int[]> popups = new List<int[]>();
    /// <summary>最後に読んだときの、文字を打てる欄。打ち始めると候補の一覧が出るなど、道順は変わるので、部品そのものを覚えておく</summary>
    static readonly Dictionary<string, AutomationElement> fields = new Dictionary<string, AutomationElement>();
    static string typing = ""; static AutomationElement typed;
    static Args Node(AutomationElement e, List<object> path, bool skipWeb, bool web, string parent, bool dialog, int depth)
    {
        var type = Read<ControlType>(e, AutomationElement.ControlTypeProperty, null); var id = type == null ? 0 : type.Id; var top = path.Count == 1;
        var role = RoleOf(e, id, web, parent, top, dialog); web = web || role == "webview"; var name = Text(e, AutomationElement.NameProperty); var secret = Read(e, AutomationElement.IsPasswordProperty, false);
        var r = Read(e, AutomationElement.BoundingRectangleProperty, System.Windows.Rect.Empty); var none = r.IsEmpty || double.IsInfinity(r.X) || double.IsInfinity(r.Width) || double.IsNaN(r.X);
        var o = new Args { { "role", role }, { "id", Text(e, AutomationElement.AutomationIdProperty) }, { "rect", none ? new double[] { 0, 0, 0, 0 } : new[] { r.X, r.Y, r.Width, r.Height } }, { "path", path },
            { "enabled", Read(e, AutomationElement.IsEnabledProperty, true) }, { "focused", Read(e, AutomationElement.HasKeyboardFocusProperty, false) }, { "selected", Read(e, SelectionItemPattern.IsSelectedProperty, false) } };
        if (role == "textbox" || role == "searchbox") o["value"] = secret ? "" : Content(e);
        else if (role == "checkbox" || role == "switch") o["value"] = Read(e, TogglePattern.ToggleStateProperty, ToggleState.Off) == ToggleState.On ? "true" : "false";
        else if (role == "radio" || role == "tab") o["value"] = Read(e, SelectionItemPattern.IsSelectedProperty, false) ? "true" : "false";
        else if (role == "slider" || role == "progressbar" || role == "spinbutton") o["value"] = Read(e, RangeValuePattern.ValueProperty, 0.0).ToString("G", System.Globalization.CultureInfo.InvariantCulture);
        else if (role == "combobox") { var v = Text(e, ValuePattern.ValueProperty); o["value"] = v != "" ? v : Chosen(e); }
        if (secret) o["secret"] = true;
        if (role == "textbox" || role == "searchbox" || role == "combobox" || role == "slider" || role == "checkbox" || role == "switch")
        {
            var by = Read<AutomationElement>(e, AutomationElement.LabeledByProperty, null); if (by != null) try { o["label"] = by.Current.Name; } catch (Exception) { unread = true; }
            var hint = Text(e, AutomationElement.HelpTextProperty); if (hint != "") o["placeholder"] = hint;
        }
        if (Read(e, AutomationElement.IsScrollPatternAvailableProperty, false) && (Read(e, ScrollPattern.VerticallyScrollableProperty, false) || Read(e, ScrollPattern.HorizontallyScrollableProperty, false))) o["clips"] = true;
        // 題名の帯とスクロールバーの中のボタンは、アプリの部品ではない
        var kids = Kids(e).ToList(); var closed = id == ControlType.TitleBar.Id || id == ControlType.ScrollBar.Id || (skipWeb && role == "webview"); if (closed) kids.Clear();
        if (depth > 200 && kids.Count > 0) { unread = true; kids.Clear(); }
        var children = new List<object>(); var shut = role == "combobox" && Read(e, ExpandCollapsePattern.ExpandCollapseStateProperty, ExpandCollapseState.Collapsed) != ExpandCollapseState.Expanded;
        for (var i = 0; i < kids.Count; i++)
        {
            if (apart.Contains(Read(kids[i], AutomationElement.NativeWindowHandleProperty, 0))) continue;
            // 閉じた一覧の中身は、見えていないので読まない。文字を打てる欄だけは読む
            if (shut && Read<ControlType>(kids[i], AutomationElement.ControlTypeProperty, null) != ControlType.Edit) continue;
            var here = new List<object>(path) { i }; var what = Read<ControlType>(kids[i], AutomationElement.ControlTypeProperty, null); if (what == ControlType.Edit || what == ControlType.Document) fields[string.Join("/", here)] = kids[i];
            children.Add(Node(kids[i], here, skipWeb, web, role != "" ? role : parent == "menubar" ? parent : "", false, depth + 1));
        }
        // 選択欄の一覧は、別のウィンドウに開く。欄やスクロール区画の外にあっても切り取られないので、開いた面に包んで伝える
        if (role == "combobox" && !shut)
        {
            var options = children.Cast<Args>().Where(c => (string)c["role"] == "option").ToList();
            var over = popups.FirstOrDefault(b => options.Any(c => { var q = (double[])c["rect"]; return q[2] > 0 && Screen.Inside(b, q[0] + q[2] / 2, q[1] + q[3] / 2); }));
            if (over != null) children = children.Where(c => !options.Contains((Args)c)).Concat(new object[] { new Args { { "role", "" }, { "name", "" }, { "id", "" }, { "rect", over }, { "path", path }, { "enabled", true }, { "focused", false }, { "selected", false }, { "clips", true }, { "floating", true }, { "children", options.Cast<object>().ToList() } } }).ToList();
        }
        o["children"] = children; o["name"] = name; return o;
    }
    static string Content(AutomationElement e)
    {
        if (Read(e, AutomationElement.IsValuePatternAvailableProperty, false)) return Text(e, ValuePattern.ValueProperty);
        try { object p; if (e.TryGetCurrentPattern(TextPattern.Pattern, out p)) { var all = ((TextPattern)p).DocumentRange.GetText(100001); if (all.Length > 100000) unread = true; return all.TrimEnd('\r', '\n').Replace("\r\n", "\n").Replace('\r', '\n'); } } catch (Exception) { unread = true; }
        return "";
    }
    static string Chosen(AutomationElement e)
    {
        try { object p; if (e.TryGetCurrentPattern(SelectionPattern.Pattern, out p)) { var s = ((SelectionPattern)p).Current.GetSelection(); if (s.Length > 0) return s[0].Current.Name; } } catch (Exception) { unread = true; }
        return "";
    }
    /// <summary>答えないウィンドウを読むと、長く戻ってこない。先に、答えるようになるまで待つ</summary>
    static bool Answers(IntPtr w)
    {
        for (var since = Environment.TickCount; ; Thread.Sleep(50)) { IntPtr got; if (Native.SendMessageTimeout(w, 0, IntPtr.Zero, IntPtr.Zero, 0, 500, out got) != IntPtr.Zero) return true; if (!Native.IsWindow(w) || unchecked(Environment.TickCount - since) > 35000) return false; }
    }
    public static List<object> Tops(App app, bool skipWeb, bool complete)
    {
        unread = false; var all = new List<object>(); var request = Request(TreeScope.Element | TreeScope.Subtree); apart = new HashSet<int>(app.Windows.Select(w => w.Handle.ToInt32())); popups = app.Windows.Where(w => w.Menu).Select(w => w.Rect).ToList(); fields.Clear();
        // 重なったダイアログのうち、押せるのは手前のもの。その持ち主は、使えない状態になっている
        var front = app.Windows.FirstOrDefault(w => w.Dialog && Native.IsWindowEnabled(w.Handle));
        foreach (var w in app.Windows)
        {
            if (!Answers(w.Handle)) { if (!Native.IsWindow(w.Handle)) continue; throw new Failure("アプリが答えません"); }
            AutomationElement e = null;
            // 読んでいる途中で中身が変わると、失敗することがある
            for (var i = 0; e == null && i < 3; i++) try { using (request.Activate()) e = AutomationElement.FromHandle(w.Handle); } catch (Exception) { if (!Native.IsWindow(w.Handle)) break; Thread.Sleep(50); }
            if (e != null) { var n = Node(e, new List<object> { w.Handle.ToInt64() }, skipWeb, false, "", w.Dialog, 0); if (w == front) n["front"] = true; all.Add(n); } else if (Native.IsWindow(w.Handle)) unread = true;
        }
        // 伏せる値が映っていないかを調べるときは、読み残しがあれば「ない」と答えさせない
        if (unread && complete) throw new Failure("画面を、最後まで読めませんでした"); return all;
    }
    /// <summary>道順をたどり、途中も含めた部品を、外側から順に返す</summary>
    public static List<AutomationElement> Trail(App app, object[] path)
    {
        if (path == null || path.Length == 0) return null; var h = new IntPtr(Convert.ToInt64(path[0])); if (!app.Windows.Any(w => w.Handle == h)) return null;
        try
        {
            var request = Request(TreeScope.Element | TreeScope.Children); AutomationElement at; using (request.Activate()) at = AutomationElement.FromHandle(h);
            var way = new List<AutomationElement> { at };
            foreach (var i in path.Skip(1).Select(Convert.ToInt32)) { var kids = Kids(at).ToList(); if (i >= kids.Count) return null; at = kids[i].GetUpdatedCache(request); way.Add(at); }
            return way;
        }
        catch (ElementNotAvailableException) { return null; }
    }
    /// <summary>その場所に映っているのが、mine のどれかか、その中の部品か</summary>
    public static bool Lands(IList<AutomationElement> mine, double x, double y)
    {
        try
        {
            var hit = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            for (var i = 0; hit != null && i < 200; i++) { if (mine.Any(m => Automation.Compare(m, hit))) return true; hit = TreeWalker.ControlViewWalker.GetParent(hit); }
        }
        catch (Exception) { }
        return false;
    }
    public static void Do(AutomationElement e)
    {
        object p; var type = e.Current.ControlType;
        // 欄は、押す代わりにカーソルを置く
        if (type == ControlType.Edit || type == ControlType.Document) { e.SetFocus(); return; }
        if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) ((InvokePattern)p).Invoke();
        else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) ((TogglePattern)p).Toggle();
        else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select();
        else if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) { var x = (ExpandCollapsePattern)p; if (x.Current.ExpandCollapseState == ExpandCollapseState.Expanded) x.Collapse(); else x.Expand(); }
        else throw new Failure("操作を受け付けませんでした");
    }
    /// <summary>道順の先の欄に、カーソルがなければ置く。ほかの部品の中身を、消したり書き換えたりしないため</summary>
    public static void Focus(App app, object[] path, bool fresh)
    {
        if (path == null) return; var key = string.Join("/", path.Select(Convert.ToInt64));
        // 続けて打つときは、同じ欄にカーソルがあるままなら、探し直さない。打ち始め（fresh）は、画面が変わって、同じ道順が別の欄を指すことがあるので、必ず探す
        try { if (!fresh && key == typing && typed != null && typed.Current.HasKeyboardFocus) return; } catch (ElementNotAvailableException) { }
        AutomationElement e; try { if (!fields.TryGetValue(key, out e) || !app.Pids.Contains(e.Current.ProcessId)) e = null; } catch (ElementNotAvailableException) { e = null; }
        if (e == null) { var way = Trail(app, path); if (way == null) throw new Failure("文字を入れる欄が見つかりません"); e = way.Last(); }
        typing = ""; var type = e.Current.ControlType; if (type != ControlType.Edit && type != ControlType.Document) return;
        for (var i = 0; !e.Current.HasKeyboardFocus; i++) { if (i >= 10) throw new Failure("文字を入れる欄に、カーソルを置けませんでした"); if (i % 5 == 0) e.SetFocus(); Thread.Sleep(50); }
        typing = key; typed = e;
    }
    /// <summary>カーソルのある欄が、空になったか</summary>
    public static bool Emptied()
    {
        try { var f = AutomationElement.FocusedElement; object p; return f == null || f.Current.IsPassword || !f.TryGetCurrentPattern(ValuePattern.Pattern, out p) || ((ValuePattern)p).Current.Value == ""; } catch (Exception) { return true; }
    }
}

/// <summary>アプリの保存先が、テスト専用の場所かを確かめる</summary>
static class Files
{
    [StructLayout(LayoutKind.Sequential)] struct Unique { public int Pid; public System.Runtime.InteropServices.ComTypes.FILETIME Start; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Holder
    {
        public Unique Process; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public int Type; public uint Status, Session; [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
    }
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps, IntPtr app, uint services, string[] service);
    [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] Holder[] all, out uint reasons);
    [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);
    /// <summary>この環境変数で動くプログラムに、OS が答える保存先。環境変数を見ずに、OS に尋ねるアプリが多い</summary>
    public static Args Folders()
    {
        var all = new Args(); var ids = new Dictionary<string, string> { { "Roaming", "3EB685DB-65F9-4CF6-A03A-E3EF65729F3D" }, { "Local", "F1B32785-6FBA-4FCF-9D55-7B8E7F157091" }, { "LocalLow", "A520A1A4-1780-4FF6-BD18-167343C5AF16" } };
        foreach (var k in ids) { IntPtr p; all[k.Key] = SHGetKnownFolderPath(new Guid(k.Value), 0x4000, IntPtr.Zero, out p) == 0 ? Marshal.PtrToStringUni(p) : ""; Marshal.FreeCoTaskMem(p); }
        return all;
    }
    /// <summary>そのプロセスのどれかが開いているファイル。なければ null</summary>
    public static string Held(string[] files, ICollection<int> pids)
    {
        for (var i = 0; i < files.Length; i += 2000)
        {
            var some = files.Skip(i).Take(2000).ToArray(); if (!Any(some, pids)) continue;
            return some.FirstOrDefault(f => Any(new[] { f }, pids)) ?? some[0];
        }
        return null;
    }
    static bool Any(string[] files, ICollection<int> pids)
    {
        uint session; if (RmStartSession(out session, 0, new StringBuilder(33)) != 0) throw new Failure("開いているファイルを確かめられません");
        try
        {
            if (RmRegisterResources(session, (uint)files.Length, files, 0, IntPtr.Zero, 0, null) != 0) throw new Failure("開いているファイルを確かめられません");
            uint needed, count = 16, why; int code; Holder[] all;
            do { all = new Holder[count]; code = RmGetList(session, out needed, ref count, all, out why); if (code == 234) count = needed + 8; } while (code == 234); // 入りきらなければ、増やしてもう一度
            if (code != 0) throw new Failure("開いているファイルを確かめられません"); return all.Take((int)count).Any(h => pids.Contains(h.Process.Pid));
        }
        finally { RmEndSession(session); }
    }
}

static class Program
{
    static double Number(Args r, string k, double otherwise) { object v; return r.TryGetValue(k, out v) && v != null ? Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture) : otherwise; }
    static bool Flag(Args r, string k) { object v; return r.TryGetValue(k, out v) && v is bool && (bool)v; }
    static string Words(Args r, string k) { object v; return r.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }
    static object[] Items(Args r, string k)
    {
        object v; if (!r.TryGetValue(k, out v) || v == null) return null;
        var list = v as System.Collections.IEnumerable; return list == null ? null : list.Cast<object>().ToArray();
    }
    static double[] Numbers(object v) { return ((System.Collections.IEnumerable)v).Cast<object>().Select(n => Convert.ToDouble(n, System.Globalization.CultureInfo.InvariantCulture)).ToArray(); }
    static void Pause(double seconds) { Thread.Sleep((int)(seconds * 1000)); }
    /// <summary>人のカーソルを、終わったら元の場所へ戻す</summary>
    static void Restoring(Action work) { var was = Hand.Cursor(); work(); Pause(0.06); Hand.Move(was[0], was[1]); }

    static object Perform(Args r)
    {
        var op = Words(r, "op"); double x = Number(r, "x", 0), y = Number(r, "y", 0); var at = new[] { x, y };
        switch (op)
        {
            case "trusted": return true;
            case "locked": return Screen.Locked();
            case "folders": return Files.Folders();
            case "job": return Job.Hold((int)Number(r, "pid", 0));
            case "sweep": return Job.Sweep((int)Number(r, "pid", 0));
            case "list": return Win.All().Where(w => !w.Menu).Select(w => w.Outward()).ToList();
            case "screens": return Screen.Works().Select(Screen.Named).ToList();
            case "capture": Screen.Capture(new IntPtr((long)Number(r, "window", 0)), Words(r, "file")); return null;
            case "move":
                // ほかのアプリ（エミュレーターなど）のウィンドウを、大きさを変えずに動かす。1つに決まらなければ、どれも動かさない
                var from = Numbers(r["from"]); var same = Win.All().Where(w => w.Pid == (int)Number(r, "pid", 0) && w.Title == Words(r, "title") && w.Rect.Zip(from, (a, b) => Math.Abs(a - b)).All(d => d < 2)).ToList();
                if (same.Count != 1) throw new Failure(same.Count > 0 ? "同じ位置と大きさのウィンドウが重なっていて、どれを動かすか決められません" : "動かすウィンドウが見つかりません");
                return same[0].Place(x, y, 0, 0);
        }
        var app = new App((int)Number(r, "pid", 0)); List<AutomationElement> way;
        switch (op)
        {
            case "tree": object area; if (r.TryGetValue("area", out area) && area != null) app.Gather(Numbers(area)); return Tree.Tops(app, Flag(r, "skipWeb"), Flag(r, "complete"));
            case "shown":
                way = Tree.Trail(app, Items(r, "path")); if (way == null) return false;
                var above = Number(r, "above", -1); return Tree.Lands(way.Skip(above < 0 ? way.Count - 1 : (int)above).ToList(), x, y);
            case "family": return app.Pids.ToArray();
            case "holders": return Files.Held((Items(r, "files") ?? new object[0]).Select(f => f.ToString()).Where(File.Exists).ToArray(), app.Pids);
            case "action": way = Tree.Trail(app, Items(r, "path")); if (way == null) throw new Failure("対象が見つかりません"); Tree.Do(way.Last()); return null;
            case "reveal":
                way = Tree.Trail(app, Items(r, "path")); object scroller;
                if (way == null || !way.Last().TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroller)) throw new Failure("スクロールできませんでした");
                ((ScrollItemPattern)scroller).ScrollIntoView(); return null;
            case "windows": return app.Windows.Select(w => new Args { { "id", w.Handle.ToInt64() }, { "rect", w.Rect }, { "menu", w.Menu }, { "dialog", w.Dialog } }).ToList();
            case "activate": app.Activate(); return null;
            case "quit":
                // 確認のダイアログが開いていれば、そちらが先に受け取る
                var open = app.Windows.Where(w => !w.Menu && Native.IsWindowEnabled(w.Handle)).ToList(); foreach (var w in open) Native.PostMessage(w.Handle, 0x10, IntPtr.Zero, IntPtr.Zero); return open.Count > 0;
            case "bounds": // 手前のウィンドウの位置と大きさ。set があれば、変えてから答える
                var front = app.Front(); object expect, set;
                if (r.TryGetValue("expect", out expect) && expect != null && front.Rect.Zip(Numbers(expect), (a, b) => Math.Abs(a - b)).Any(d => d >= 2)) throw new Failure("SWITCHED");
                if (!r.TryGetValue("set", out set) || set == null) return front.Rect;
                var to = (Args)set; return front.Place(Number(to, "x", 0), Number(to, "y", 0), Number(to, "width", 0), Number(to, "height", 0));
            case "cursor": var was = Hand.Cursor(); Hand.Move(x, y); return was;
            case "tap":
                app.Check(at); var right = Flag(r, "right");
                Action tap = delegate { Hand.Move(x, y); Pause(0.04); for (var i = 0; i < Math.Max(1, (int)Number(r, "clicks", 1)); i++) { Hand.Button(right, true); Pause(0.06); Hand.Button(right, false); Pause(0.04); } };
                // 右クリックのメニューは、カーソルが外れると閉じることがある
                if (right) tap(); else Restoring(tap); return null;
            case "hover": app.Check(at); Hand.Glide(Hand.Cursor(), at, 12, 12); return null;
            case "press": app.Check(at); Restoring(delegate { Hand.Move(x, y); Hand.Button(false, true); Pause(Number(r, "seconds", 1)); Hand.Button(false, false); }); return null;
            case "drag":
            case "path":
                var drag = op == "drag"; var fast = Flag(r, "fast"); var points = drag ? new List<double[]> { at, new[] { Number(r, "toX", 0), Number(r, "toY", 0) } } : (Items(r, "points") ?? new object[0]).Select(Numbers).ToList();
                if (points.Count < 2) throw new Failure("点は2つ以上要ります");
                // 画面の外でボタンを離すと、アプリに届かない。始めた画面の端で止める
                var screen = Screen.Whole().FirstOrDefault(s => Screen.Inside(s, points[0][0], points[0][1]));
                if (screen != null) points = points.Select(p => new[] { Math.Min(Math.Max(p[0], screen[0] + 2), screen[0] + screen[2] - 2), Math.Min(Math.Max(p[1], screen[1] + 2), screen[1] + screen[3] - 2) }).ToList();
                app.Check(fast ? new[] { points[0] } : points.ToArray());
                Restoring(delegate
                {
                    Hand.Move(points[0][0], points[0][1]); Hand.Button(false, true); if (!fast) Pause(0.1);
                    try { for (var i = 1; i < points.Count; i++) Hand.Glide(points[i - 1], points[i], drag ? 30 : 12, fast ? 8 : 14); if (drag) Pause(0.15); } finally { Hand.Button(false, false); }
                });
                return null;
            case "scroll":
                app.Check(at); double dx = Number(r, "dx", 0), dy = Number(r, "dy", 0);
                Restoring(delegate
                {
                    Hand.Move(x, y);
                    // 上下は、正の値で上へ、左右は、正の値で右へ進む
                    foreach (var sideways in new[] { false, true })
                    {
                        var d = sideways ? -dx : dy; if (Math.Abs(d) < 1) continue;
                        for (var i = Math.Max(1, (int)Math.Round(Math.Abs(d) / 100)); i > 0; i--) { Hand.Wheel(sideways, d < 0 ? -120 : 120); Pause(0.016); }
                    }
                });
                return null;
            case "type": app.Activate(); Tree.Focus(app, Items(r, "path"), Flag(r, "fresh")); Hand.Type(Words(r, "text")); return null;
            case "key": app.Activate(); Hand.Press(Words(r, "key"), (Items(r, "modifiers") ?? new object[0]).Select(m => m.ToString())); return null;
            case "clear":
                app.Activate(); Tree.Focus(app, Items(r, "path"), true); Hand.Press("End", new[] { "Control" }); Hand.Press("Home", new[] { "Control", "Shift" }); Hand.Press("Backspace", new string[0]);
                // 消し終わる前に、次の入力へ進まない
                for (var i = 0; i < 50; i++) { Pause(0.02); if (Tree.Emptied()) break; } Pause(0.05); return null;
        }
        throw new Failure("知らない命令です");
    }

    [MTAThread]
    static int Main(string[] args)
    {
        if (args.Length > 1 && args[0] == "run") return Job.Run();
        var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 1000 }; var utf8 = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), utf8); var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true, NewLine = "\n" };
        Console.CancelKeyPress += delegate { Hand.Quit(); };
        // 長押しなどの途中でも、呼んだ側が終わったら、すぐに離して終わる
        var lines = new System.Collections.Concurrent.BlockingCollection<string>();
        new Thread(delegate() { try { for (string l; (l = input.ReadLine()) != null; ) lines.Add(l); } catch (IOException) { } Hand.Quit(); Environment.Exit(0); }) { IsBackground = true }.Start();
        foreach (var line in lines.GetConsumingEnumerable())
        {
            Args ask; try { ask = json.Deserialize<Args>(line); } catch (Exception) { continue; } if (ask == null) continue;
            object id; var answer = new Args { { "id", ask.TryGetValue("id", out id) ? id : 0 } };
            try { answer["value"] = Perform(ask); }
            catch (Failure e) { answer["error"] = e.Message; }
            catch (ElementNotAvailableException) { answer["error"] = "操作している間に、画面が変わりました"; }
            catch (Exception e) { answer["error"] = e.GetType().Name + ": " + e.Message; }
            output.WriteLine(json.Serialize(answer));
        }
        return 0;
    }
}
