// FloatAI Windows helper. Reads one JSON request per line on stdin and writes one JSON reply per line on stdout.
// It is started by the FloatAI main process only and never opens a network port.
// C# 5: built with the csc.exe that ships with .NET Framework 4.8.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace FloatAI
{
    internal static partial class Native
    {
        public const uint INPUT_KEYBOARD = 1;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;
        public const uint KEYEVENTF_SCANCODE = 0x0008;
        public const uint GMEM_MOVEABLE = 0x0002;
        public const int SW_RESTORE = 9;

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public InputUnion U; }

        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
        [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll", SetLastError = true)] public static extern bool OpenClipboard(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool CloseClipboard();
        [DllImport("user32.dll")] public static extern bool EmptyClipboard();
        [DllImport("user32.dll")] public static extern uint EnumClipboardFormats(uint format);
        [DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint format);
        [DllImport("user32.dll")] public static extern IntPtr SetClipboardData(uint format, IntPtr mem);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClipboardFormatName(uint format, StringBuilder name, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint RegisterClipboardFormat(string name);
        [DllImport("kernel32.dll")] public static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
        [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr mem);
        [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr mem);
        [DllImport("kernel32.dll")] public static extern UIntPtr GlobalSize(IntPtr mem);
        [DllImport("kernel32.dll")] public static extern IntPtr GlobalFree(IntPtr mem);
        [DllImport("gdi32.dll")] public static extern IntPtr CopyEnhMetaFile(IntPtr hemf, IntPtr name);
        [DllImport("gdi32.dll")] public static extern bool DeleteEnhMetaFile(IntPtr hemf);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr CreateWindowEx(uint exStyle, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
        [StructLayout(LayoutKind.Sequential)]
        public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int ptX; public int ptY; }
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG msg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG msg);
        [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("advapi32.dll")] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int len, out int retLen);
    }

    internal sealed class HelperError : Exception
    {
        public readonly string Code;
        public HelperError(string code, string message) : base(message) { Code = code; }
    }

    internal sealed class SavedFormat
    {
        public uint Id;
        public string Name;
        public byte[] Data;      // global memory formats
        public IntPtr Emf;       // CF_ENHMETAFILE copy
    }

    internal sealed class ClipSnapshot
    {
        public List<SavedFormat> Formats = new List<SavedFormat>();
        public List<string> Skipped = new List<string>();
        public uint Seq;
        public long Bytes;
    }

    internal static partial class Program
    {
        const uint CF_TEXT = 1, CF_BITMAP = 2, CF_METAFILEPICT = 3, CF_OEMTEXT = 7, CF_DIB = 8, CF_PALETTE = 9,
            CF_UNICODETEXT = 13, CF_ENHMETAFILE = 14, CF_LOCALE = 16, CF_DIBV5 = 17, CF_OWNERDISPLAY = 0x80,
            CF_DSPTEXT = 0x81, CF_DSPBITMAP = 0x82, CF_DSPMETAFILEPICT = 0x83, CF_DSPENHMETAFILE = 0x8E;
        const long CLIP_MAX_BYTES = 64L * 1024 * 1024;
        const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_LWIN = 0x5B, VK_RWIN = 0x5C;

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
        static IntPtr clipOwner = IntPtr.Zero;

        [MTAThread]
        static int Main(string[] args)
        {
            try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
            var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            stdout.WriteLine(Json.Serialize(new Dictionary<string, object> { { "ready", true }, { "version", 1 } }));
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                object id = null;
                Dictionary<string, object> reply;
                try
                {
                    var req = Json.Deserialize<Dictionary<string, object>>(line);
                    req.TryGetValue("id", out id);
                    reply = Handle(req);
                    reply["ok"] = true;
                }
                catch (HelperError e)
                {
                    reply = new Dictionary<string, object> { { "ok", false }, { "error", e.Code }, { "message", e.Message } };
                }
                catch (Exception e)
                {
                    reply = new Dictionary<string, object> { { "ok", false }, { "error", "internal" }, { "message", e.GetType().Name } };
                }
                reply["id"] = id;
                stdout.WriteLine(Json.Serialize(reply));
            }
            return 0;
        }

        static Dictionary<string, object> Handle(Dictionary<string, object> req)
        {
            string cmd = Str(req, "cmd");
            switch (cmd)
            {
                case "ping": return new Dictionary<string, object> { { "pong", true } };
                case "foreground": return Foreground();
                case "snapshot": return Snapshot(Bool(req, "selection"), Int(req, "maxChars", 20000));
                case "modifiers": return Modifiers();
                case "windowAlive": return WindowAlive(Hwnd(req), (uint)Int(req, "pid", 0));
                case "clipSeq": return new Dictionary<string, object> { { "seq", (long)Native.GetClipboardSequenceNumber() } };
                case "copySelection": return CopySelection(Hwnd(req), Int(req, "timeoutMs", 800), Int(req, "maxChars", 20000), Bool(req, "allowPartialClipboard"));
                case "insert": return Insert(req);
                case "dumpTree": return DumpTree(Hwnd(req), Int(req, "maxDepth", 40), Int(req, "maxNodes", 3000));
                case "clipTest": return ClipTest(req);
                case "activate": return new Dictionary<string, object> { { "active", Activate(Hwnd(req)) } };
                case "act": return Act(Hwnd(req), Str(req, "runtimeId"), Str(req, "action"), Str(req, "value"));
                case "moodleRead": return MoodleRead(req);
                case "moodleApply": return MoodleApply(req);
                case "moodleImage": return MoodleImage(req);
                case "mouseWatch": return MouseWatch(Bool(req, "enabled"));
                case "mousePoll": return MousePoll();
                case "testClick": return TestClick(req);
                case "testEscape":
                    if (Environment.GetEnvironmentVariable("FLOATAI_TEST") != "1") throw new HelperError("bad_command", "Test-only command");
                    Native.SendInput(2, new [] { Key(0x1B, false), Key(0x1B, true) }, Marshal.SizeOf(typeof(Native.INPUT)));
                    return new Dictionary<string, object> { { "sent", true } };
                default: throw new HelperError("bad_command", "Unknown command");
            }
        }

        // ---------- small helpers ----------
        static string Str(Dictionary<string, object> d, string k)
        {
            object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : "";
        }
        static bool Bool(Dictionary<string, object> d, string k)
        {
            object v; return d.TryGetValue(k, out v) && v is bool && (bool)v;
        }
        static int Int(Dictionary<string, object> d, string k, int def)
        {
            object v; if (!d.TryGetValue(k, out v) || v == null) return def;
            try { return Convert.ToInt32(v); } catch { return def; }
        }
        static IntPtr Hwnd(Dictionary<string, object> d)
        {
            long v; if (!long.TryParse(Str(d, "hwnd"), out v) || v == 0) throw new HelperError("bad_args", "hwnd is required");
            return new IntPtr(v);
        }
        static string Clip(string s, int n)
        {
            if (s == null) return "";
            return s.Length > n ? s.Substring(0, n) : s;
        }
        static string Fnv(string s)
        {
            ulong h = 14695981039346656037UL;
            foreach (char c in s) { h ^= c; h *= 1099511628211UL; }
            return h.ToString("x16");
        }

        static string WindowText(IntPtr h)
        {
            var sb = new StringBuilder(512); Native.GetWindowText(h, sb, sb.Capacity); return sb.ToString();
        }
        static string WindowClass(IntPtr h)
        {
            var sb = new StringBuilder(256); Native.GetClassName(h, sb, sb.Capacity); return sb.ToString();
        }
        static string ProcessName(uint pid)
        {
            try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
        }
        static object Elevated(uint pid)
        {
            IntPtr p = Native.OpenProcess(0x1000, false, pid);
            if (p == IntPtr.Zero) return null;
            try
            {
                IntPtr tok;
                if (!Native.OpenProcessToken(p, 0x0008, out tok)) return null;
                try
                {
                    int elevated, len;
                    if (!Native.GetTokenInformation(tok, 20, out elevated, 4, out len)) return null;
                    return elevated != 0;
                }
                finally { Native.CloseHandle(tok); }
            }
            finally { Native.CloseHandle(p); }
        }

        static Dictionary<string, object> WindowInfo(IntPtr h)
        {
            uint pid; Native.GetWindowThreadProcessId(h, out pid);
            return new Dictionary<string, object> {
                { "hwnd", h.ToInt64().ToString() }, { "pid", (long)pid }, { "process", ProcessName(pid) },
                { "title", Clip(WindowText(h), 300) }, { "className", WindowClass(h) }, { "elevated", Elevated(pid) },
            };
        }

        static Dictionary<string, object> Foreground()
        {
            IntPtr h = Native.GetForegroundWindow();
            if (h == IntPtr.Zero) throw new HelperError("no_foreground", "No foreground window");
            return new Dictionary<string, object> { { "window", WindowInfo(h) } };
        }

        static Dictionary<string, object> Modifiers()
        {
            return new Dictionary<string, object> {
                { "ctrl", Down(VK_CONTROL) }, { "shift", Down(VK_SHIFT) }, { "alt", Down(VK_MENU) }, { "win", Down(VK_LWIN) || Down(VK_RWIN) },
            };
        }
        static bool Down(int vk) { return (Native.GetAsyncKeyState(vk) & 0x8000) != 0; }
        static bool AnyModifierDown() { return Down(VK_CONTROL) || Down(VK_SHIFT) || Down(VK_MENU) || Down(VK_LWIN) || Down(VK_RWIN); }
        static bool WaitModifiersUp(int ms)
        {
            var sw = Stopwatch.StartNew();
            while (AnyModifierDown()) { if (sw.ElapsedMilliseconds > ms) return false; Thread.Sleep(15); }
            return true;
        }

        static Dictionary<string, object> WindowAlive(IntPtr h, uint pid)
        {
            uint actual = 0;
            bool alive = Native.IsWindow(h);
            if (alive) Native.GetWindowThreadProcessId(h, out actual);
            return new Dictionary<string, object> { { "alive", alive && (pid == 0 || actual == pid) }, { "visible", alive && Native.IsWindowVisible(h) } };
        }

        // ---------- UI Automation ----------
        static string RuntimeId(AutomationElement e)
        {
            int[] id = e.GetRuntimeId();
            return id == null ? "" : string.Join(".", Array.ConvertAll(id, x => x.ToString()));
        }

        static Dictionary<string, object> Rect(System.Windows.Rect r)
        {
            if (r.IsEmpty || double.IsNaN(r.X) || double.IsInfinity(r.X) || double.IsInfinity(r.Y) || double.IsInfinity(r.Width) || double.IsInfinity(r.Height)) return null;
            return new Dictionary<string, object> { { "x", r.X }, { "y", r.Y }, { "width", r.Width }, { "height", r.Height } };
        }

        /// Facts about one element. The value text itself is not returned: only its length and hash.
        static Dictionary<string, object> ElementInfo(AutomationElement e, int maxChars)
        {
            var cur = e.Current;
            var info = new Dictionary<string, object> {
                { "runtimeId", RuntimeId(e) }, { "controlType", cur.ControlType.ProgrammaticName.Replace("ControlType.", "") },
                { "localizedControlType", Clip(cur.LocalizedControlType, 80) }, { "name", Clip(cur.Name, 200) },
                { "automationId", Clip(cur.AutomationId, 200) }, { "className", Clip(cur.ClassName, 200) },
                { "frameworkId", Clip(cur.FrameworkId, 60) }, { "pid", (long)cur.ProcessId }, { "isPassword", cur.IsPassword },
                { "isEnabled", cur.IsEnabled }, { "isKeyboardFocusable", cur.IsKeyboardFocusable }, { "hasKeyboardFocus", cur.HasKeyboardFocus },
                { "rect", Rect(cur.BoundingRectangle) },
            };
            object vp;
            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
            {
                var v = (ValuePattern)vp;
                info["hasValue"] = true;
                info["isReadOnly"] = v.Current.IsReadOnly;
                if (!cur.IsPassword)
                {
                    string value = v.Current.Value ?? "";
                    info["valueLength"] = (long)value.Length;
                    info["valueHash"] = Fnv(value);
                }
            }
            else info["hasValue"] = false;
            object tp;
            if (e.TryGetCurrentPattern(TextPattern.Pattern, out tp))
            {
                var t = (TextPattern)tp;
                info["hasText"] = true;
                if (!cur.IsPassword)
                {
                    try
                    {
                        string doc = t.DocumentRange.GetText(Math.Max(maxChars, 1) * 5);
                        if (!info.ContainsKey("valueHash")) { info["valueHash"] = Fnv(doc); info["valueLength"] = (long)doc.Length; }
                        info["textHash"] = Fnv(doc);
                    }
                    catch { }
                    try
                    {
                        var sel = t.GetSelection();
                        long len = 0;
                        foreach (var r in sel) len += r.GetText(maxChars + 1).Length;
                        info["selectionLength"] = len;
                    }
                    catch { info["selectionLength"] = null; }
                }
            }
            else info["hasText"] = false;
            return info;
        }

        static AutomationElement Focused()
        {
            try { return AutomationElement.FocusedElement; } catch { return null; }
        }

        /// The focused element and, on request, the selected text from it or from its closest text container.
        static Dictionary<string, object> Snapshot(bool withSelection, int maxChars)
        {
            IntPtr h = Native.GetForegroundWindow();
            if (h == IntPtr.Zero) throw new HelperError("no_foreground", "No foreground window");
            var result = new Dictionary<string, object> { { "window", WindowInfo(h) } };
            uint pid; Native.GetWindowThreadProcessId(h, out pid);
            string selStatus = "unsupported";
            string selText = null;
            // Browsers turn on their accessibility tree after the first UI Automation request, so try again briefly.
            for (int attempt = 0; attempt < 3; attempt++)
            {
                if (attempt > 0) Thread.Sleep(200);
                AutomationElement el = Focused();
                if (el == null) { result["element"] = null; continue; }
                Dictionary<string, object> info;
                try { info = ElementInfo(el, maxChars); } catch { result["element"] = null; continue; }
                bool samePid = Convert.ToInt64(info["pid"]) == pid;
                info["inForeground"] = samePid;
                result["element"] = info;
                if (!withSelection || !samePid) { selStatus = samePid ? "skipped" : "unsupported"; break; }
                if (el.Current.IsPassword) { selStatus = "password"; break; }
                string text;
                string st = SelectionFrom(el, maxChars, out text);
                selStatus = st; selText = text;
                if (st == "ok" || st == "empty") break;
            }
            result["selectionStatus"] = withSelection ? selStatus : "skipped";
            if (selText != null)
            {
                result["selection"] = Clip(selText, maxChars);
                result["selectionTruncated"] = selText.Length > maxChars;
            }
            return result;
        }

        static string SelectionFrom(AutomationElement el, int maxChars, out string text)
        {
            text = null;
            var walker = TreeWalker.ControlViewWalker;
            AutomationElement cur = el;
            for (int depth = 0; cur != null && depth < 12; depth++)
            {
                object tp;
                bool has = false;
                try { has = cur.TryGetCurrentPattern(TextPattern.Pattern, out tp); } catch { tp = null; }
                if (has)
                {
                    try
                    {
                        var ranges = ((TextPattern)tp).GetSelection();
                        var sb = new StringBuilder();
                        foreach (var r in ranges)
                        {
                            if (sb.Length > 0) sb.Append('\n');
                            sb.Append(r.GetText(maxChars + 1));
                            if (sb.Length > maxChars) break;
                        }
                        string s = sb.ToString();
                        if (s.Trim().Length == 0) return "empty";
                        text = s;
                        return "ok";
                    }
                    catch { return "error"; }
                }
                try { cur = walker.GetParent(cur); } catch { cur = null; }
                if (cur != null && cur == AutomationElement.RootElement) break;
            }
            return "unsupported";
        }

        // ---------- clipboard ----------
        /// The clipboard owner window lives on its own thread with a message loop. Windows sends messages such as
        /// WM_DESTROYCLIPBOARD to the owner when another program copies; an owner that does not answer would make that
        /// program wait.
        static void EnsureOwner()
        {
            if (clipOwner != IntPtr.Zero) return;
            var ready = new ManualResetEvent(false);
            IntPtr created = IntPtr.Zero;
            var t = new Thread(() =>
            {
                created = Native.CreateWindowEx(0, "STATIC", "FloatAIClipboard", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
                ready.Set();
                if (created == IntPtr.Zero) return;
                Native.MSG msg;
                while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                {
                    Native.TranslateMessage(ref msg);
                    Native.DispatchMessage(ref msg);
                }
            });
            t.IsBackground = true;
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            ready.WaitOne(5000);
            if (created == IntPtr.Zero) throw new HelperError("clipboard_busy", "Cannot create clipboard owner");
            clipOwner = created;
        }

        static void OpenClip()
        {
            EnsureOwner();
            for (int i = 0; i < 25; i++)
            {
                if (Native.OpenClipboard(clipOwner)) return;
                Thread.Sleep(20);
            }
            throw new HelperError("clipboard_busy", "Another program holds the clipboard");
        }

        static string FormatName(uint f)
        {
            switch (f)
            {
                case CF_TEXT: return "CF_TEXT";
                case CF_BITMAP: return "CF_BITMAP";
                case CF_METAFILEPICT: return "CF_METAFILEPICT";
                case CF_OEMTEXT: return "CF_OEMTEXT";
                case CF_DIB: return "CF_DIB";
                case CF_PALETTE: return "CF_PALETTE";
                case CF_UNICODETEXT: return "CF_UNICODETEXT";
                case CF_ENHMETAFILE: return "CF_ENHMETAFILE";
                case CF_LOCALE: return "CF_LOCALE";
                case CF_DIBV5: return "CF_DIBV5";
                case 15: return "CF_HDROP";
            }
            var sb = new StringBuilder(256);
            return Native.GetClipboardFormatName(f, sb, sb.Capacity) > 0 ? sb.ToString() : ("#" + f);
        }

        static bool IsGdiOrPrivate(uint f)
        {
            return f == CF_BITMAP || f == CF_METAFILEPICT || f == CF_PALETTE || f == CF_OWNERDISPLAY || f == CF_DSPBITMAP ||
                f == CF_DSPMETAFILEPICT || f == CF_DSPENHMETAFILE || (f >= 0x200 && f <= 0x3FF);
        }

        /// Saves every clipboard format that can be copied as memory. Must be called with the clipboard open.
        static ClipSnapshot SaveOpen()
        {
            var snap = new ClipSnapshot { Seq = Native.GetClipboardSequenceNumber() };
            var ids = new List<uint>();
            uint f = 0;
            while ((f = Native.EnumClipboardFormats(f)) != 0) ids.Add(f);
            bool hasDib = ids.Contains(CF_DIB) || ids.Contains(CF_DIBV5);
            bool hasEmf = ids.Contains(CF_ENHMETAFILE);
            foreach (uint id in ids)
            {
                string name = FormatName(id);
                if (id == CF_ENHMETAFILE)
                {
                    IntPtr src = Native.GetClipboardData(id);
                    IntPtr copy = src == IntPtr.Zero ? IntPtr.Zero : Native.CopyEnhMetaFile(src, IntPtr.Zero);
                    if (copy == IntPtr.Zero) snap.Skipped.Add(name); else snap.Formats.Add(new SavedFormat { Id = id, Name = name, Emf = copy });
                    continue;
                }
                if (IsGdiOrPrivate(id))
                {
                    // Windows makes CF_BITMAP from a DIB and CF_METAFILEPICT from an enhanced metafile again on request.
                    bool synthesized = (id == CF_BITMAP && hasDib) || (id == CF_METAFILEPICT && hasEmf) || id == CF_PALETTE && hasDib;
                    if (!synthesized) snap.Skipped.Add(name);
                    continue;
                }
                IntPtr h = Native.GetClipboardData(id);
                if (h == IntPtr.Zero) continue;
                long size = (long)Native.GlobalSize(h).ToUInt64();
                if (size <= 0) continue;
                snap.Bytes += size;
                if (snap.Bytes > CLIP_MAX_BYTES) throw new HelperError("clipboard_too_large", "Clipboard content is too large to keep safely");
                IntPtr p = Native.GlobalLock(h);
                if (p == IntPtr.Zero) { snap.Skipped.Add(name); continue; }
                try
                {
                    var data = new byte[size];
                    Marshal.Copy(p, data, 0, (int)size);
                    snap.Formats.Add(new SavedFormat { Id = id, Name = name, Data = data });
                }
                finally { Native.GlobalUnlock(h); }
            }
            return snap;
        }

        static void SetBytes(uint id, byte[] data)
        {
            IntPtr h = Native.GlobalAlloc(Native.GMEM_MOVEABLE, new UIntPtr((ulong)Math.Max(data.Length, 1)));
            if (h == IntPtr.Zero) throw new HelperError("clipboard_failed", "Out of memory");
            IntPtr p = Native.GlobalLock(h);
            Marshal.Copy(data, 0, p, data.Length);
            Native.GlobalUnlock(h);
            if (Native.SetClipboardData(id, h) == IntPtr.Zero) Native.GlobalFree(h);
        }

        static void SetPrivacyFlags()
        {
            // Keep FloatAI's own writes out of Windows clipboard history, cloud clipboard and clipboard monitors.
            SetBytes(Native.RegisterClipboardFormat("CanIncludeInClipboardHistory"), BitConverter.GetBytes(0));
            SetBytes(Native.RegisterClipboardFormat("CanUploadToCloudClipboard"), BitConverter.GetBytes(0));
        }

        /// Puts a snapshot back, with the clipboard open.
        static void RestoreOpen(ClipSnapshot snap)
        {
            Native.EmptyClipboard();
            foreach (var f in snap.Formats)
            {
                if (f.Emf != IntPtr.Zero)
                {
                    IntPtr copy = Native.CopyEnhMetaFile(f.Emf, IntPtr.Zero);
                    if (copy != IntPtr.Zero && Native.SetClipboardData(f.Id, copy) == IntPtr.Zero) Native.DeleteEnhMetaFile(copy);
                }
                else if (f.Data != null && f.Name != "CanIncludeInClipboardHistory" && f.Name != "CanUploadToCloudClipboard") SetBytes(f.Id, f.Data);
            }
            if (snap.Formats.Count > 0) SetPrivacyFlags();
        }

        static void Release(ClipSnapshot snap)
        {
            foreach (var f in snap.Formats) if (f.Emf != IntPtr.Zero) { Native.DeleteEnhMetaFile(f.Emf); f.Emf = IntPtr.Zero; }
        }

        static string ReadUnicodeOpen()
        {
            IntPtr h = Native.GetClipboardData(CF_UNICODETEXT);
            if (h == IntPtr.Zero) return null;
            IntPtr p = Native.GlobalLock(h);
            if (p == IntPtr.Zero) return null;
            try { return Marshal.PtrToStringUni(p); } finally { Native.GlobalUnlock(h); }
        }

        static void WriteTextOpen(string text)
        {
            Native.EmptyClipboard();
            SetBytes(CF_UNICODETEXT, Encoding.Unicode.GetBytes(text + "\0"));
            SetPrivacyFlags();
            SetBytes(Native.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"), new byte[] { 0 });
        }

        /// Waits until the clipboard changes from `from` and then stays the same for a short time.
        static uint WaitChange(uint from, int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            uint seq = Native.GetClipboardSequenceNumber();
            while (seq == from)
            {
                if (sw.ElapsedMilliseconds > timeoutMs) return from;
                Thread.Sleep(10);
                seq = Native.GetClipboardSequenceNumber();
            }
            var stable = Stopwatch.StartNew();
            while (stable.ElapsedMilliseconds < 120 && sw.ElapsedMilliseconds < timeoutMs + 1000)
            {
                Thread.Sleep(10);
                uint now = Native.GetClipboardSequenceNumber();
                if (now != seq) { seq = now; stable.Restart(); }
            }
            return seq;
        }

        // ---------- keyboard ----------
        static Native.INPUT Key(ushort vk, bool up)
        {
            var i = new Native.INPUT { type = Native.INPUT_KEYBOARD };
            i.U.ki = new Native.KEYBDINPUT { wVk = vk, wScan = (ushort)Native.MapVirtualKey(vk, 0), dwFlags = up ? Native.KEYEVENTF_KEYUP : 0 };
            return i;
        }

        static void SendCombo(ushort vk)
        {
            var inputs = new[] { Key(VK_CONTROL, false), Key(vk, false), Key(vk, true), Key(VK_CONTROL, true) };
            uint sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT)));
            if (sent != inputs.Length) throw new HelperError("input_blocked", "Windows blocked the key press (the window may run as administrator)");
        }

        static void TypeUnicode(string text)
        {
            foreach (char c in text) if (c == '\r' || c == '\n') throw new HelperError("bad_args", "Typing never sends Enter");
            const int chunk = 64;
            for (int start = 0; start < text.Length; start += chunk)
            {
                int n = Math.Min(chunk, text.Length - start);
                var inputs = new Native.INPUT[n * 2];
                for (int i = 0; i < n; i++)
                {
                    char c = text[start + i];
                    inputs[i * 2] = new Native.INPUT { type = Native.INPUT_KEYBOARD };
                    inputs[i * 2].U.ki = new Native.KEYBDINPUT { wVk = 0, wScan = c, dwFlags = Native.KEYEVENTF_UNICODE };
                    inputs[i * 2 + 1] = new Native.INPUT { type = Native.INPUT_KEYBOARD };
                    inputs[i * 2 + 1].U.ki = new Native.KEYBDINPUT { wVk = 0, wScan = c, dwFlags = Native.KEYEVENTF_UNICODE | Native.KEYEVENTF_KEYUP };
                }
                uint sent = Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT)));
                if (sent != inputs.Length) throw new HelperError("input_blocked", "Windows blocked typing (the window may run as administrator)");
                Thread.Sleep(5);
            }
        }

        static bool Activate(IntPtr h)
        {
            if (Native.GetForegroundWindow() == h) return true;
            if (Native.IsIconic(h)) Native.ShowWindow(h, Native.SW_RESTORE);
            uint dummy;
            uint fgThread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out dummy);
            uint me = Native.GetCurrentThreadId();
            bool attached = fgThread != 0 && fgThread != me && Native.AttachThreadInput(me, fgThread, true);
            try
            {
                Native.BringWindowToTop(h);
                Native.SetForegroundWindow(h);
            }
            finally { if (attached) Native.AttachThreadInput(me, fgThread, false); }
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 1000)
            {
                if (Native.GetForegroundWindow() == h) return true;
                Thread.Sleep(20);
            }
            return false;
        }

        // ---------- operations ----------
        /// Copy fallback: Ctrl+C in the window the user is in, read the new text, then put the earlier clipboard back.
        /// It never reads the clipboard when the copy did not change it, and never overwrites a later change.
        static Dictionary<string, object> CopySelection(IntPtr h, int timeoutMs, int maxChars, bool allowPartial)
        {
            if (Native.GetForegroundWindow() != h) throw new HelperError("window_changed", "The active window changed");
            if (!WaitModifiersUp(2500)) throw new HelperError("modifiers_held", "Release Ctrl, Alt, Shift and Win first");
            if (Native.GetForegroundWindow() != h) throw new HelperError("window_changed", "The active window changed");

            ClipSnapshot snap;
            OpenClip();
            try { snap = SaveOpen(); } finally { Native.CloseClipboard(); }
            if (snap.Skipped.Count > 0 && !allowPartial)
            {
                Release(snap);
                return new Dictionary<string, object> { { "status", "clipboard_unrestorable" }, { "restored", "untouched" }, { "skippedFormats", snap.Skipped.ToArray() } };
            }
            try
            {
                uint before = Native.GetClipboardSequenceNumber();
                SendCombo(0x43);
                uint after = WaitChange(before, timeoutMs);
                var result = new Dictionary<string, object> { { "skippedFormats", snap.Skipped.ToArray() } };
                if (after == before)
                {
                    result["status"] = "copy_failed";
                    result["restored"] = "untouched";
                    return result;
                }
                string text;
                OpenClip();
                try
                {
                    if (Native.GetClipboardSequenceNumber() != after) { result["status"] = "clipboard_changed"; result["restored"] = "not_ours"; return result; }
                    text = ReadUnicodeOpen();
                    if (snap.Skipped.Count == 0 || snap.Formats.Count > 0) { RestoreOpen(snap); result["restored"] = snap.Skipped.Count == 0 ? "full" : "partial"; }
                    else result["restored"] = "kept_copy";
                }
                finally { Native.CloseClipboard(); }
                if (text == null || text.Trim().Length == 0) { result["status"] = "no_text"; return result; }
                result["status"] = "ok";
                result["text"] = Clip(text, maxChars);
                result["truncated"] = text.Length > maxChars;
                return result;
            }
            finally { Release(snap); }
        }

        static Dictionary<string, object> Fail(string outcome)
        {
            return new Dictionary<string, object> { { "outcome", outcome } };
        }

        /// Puts text into the field the user chose earlier. Checks window, field, content and selection again first.
        static Dictionary<string, object> Insert(Dictionary<string, object> req)
        {
            IntPtr h = Hwnd(req);
            uint pid = (uint)Int(req, "pid", 0);
            string runtimeId = Str(req, "runtimeId");
            string valueHash = Str(req, "valueHash");
            string text = Str(req, "text");
            string mode = Str(req, "mode");
            bool allowSelection = Bool(req, "allowReplaceSelection");
            bool allowUnknown = Bool(req, "allowUnknownSelection");
            int settleMs = Int(req, "pasteSettleMs", 600);
            if (text.Length == 0) throw new HelperError("bad_args", "Nothing to insert");
            if (mode != "type" && mode != "paste") throw new HelperError("bad_args", "Unknown mode");

            uint actual = 0;
            if (!Native.IsWindow(h)) return Fail("window_gone");
            Native.GetWindowThreadProcessId(h, out actual);
            if (actual != pid) return Fail("window_gone");
            if (!WaitModifiersUp(1500)) return Fail("modifiers_held");
            if (!Activate(h)) return Fail("focus_failed");
            Thread.Sleep(120);
            AutomationElement el = Focused();
            if (el == null) return Fail("field_unknown");
            Dictionary<string, object> info;
            try { info = ElementInfo(el, 20000); } catch { return Fail("field_unknown"); }
            if (Convert.ToInt64(info["pid"]) != pid || (string)info["runtimeId"] != runtimeId)
            {
                var r = Fail("field_changed"); r["element"] = info; return r;
            }
            if ((bool)info["isPassword"]) return Fail("password");
            if (info.ContainsKey("isReadOnly") && (bool)info["isReadOnly"]) return Fail("read_only");
            if (valueHash.Length > 0 && info.ContainsKey("valueHash") && (string)info["valueHash"] != valueHash)
            {
                var r = Fail("content_changed"); r["element"] = info; return r;
            }
            object selLen;
            bool selKnown = info.TryGetValue("selectionLength", out selLen) && selLen != null;
            if (selKnown && Convert.ToInt64(selLen) > 0 && !allowSelection) return Fail("has_selection");
            if (!selKnown && !allowUnknown) return Fail("selection_unknown");
            if (Native.GetForegroundWindow() != h) return Fail("focus_failed");

            var result = new Dictionary<string, object>();
            if (mode == "type")
            {
                TypeUnicode(text);
                result["clipboard"] = "unused";
            }
            else
            {
                ClipSnapshot snap;
                uint ours;
                OpenClip();
                try
                {
                    snap = SaveOpen();
                    if (snap.Skipped.Count > 0 && !Bool(req, "allowPartialClipboard"))
                    {
                        Release(snap);
                        var r = Fail("clipboard_unrestorable"); r["skippedFormats"] = snap.Skipped.ToArray(); return r;
                    }
                    WriteTextOpen(text);
                }
                finally { Native.CloseClipboard(); }
                ours = Native.GetClipboardSequenceNumber();
                try
                {
                    if (Native.GetForegroundWindow() != h) { result["outcome"] = "focus_failed"; }
                    else
                    {
                        SendCombo(0x56);
                        Thread.Sleep(settleMs);
                    }
                    OpenClip();
                    try
                    {
                        if (Native.GetClipboardSequenceNumber() == ours) { RestoreOpen(snap); result["clipboard"] = snap.Skipped.Count == 0 ? "restored" : "partial"; }
                        else result["clipboard"] = "changed_by_other";
                    }
                    finally { Native.CloseClipboard(); }
                    if (result.ContainsKey("outcome")) return result;
                }
                finally { Release(snap); }
            }
            Thread.Sleep(80);
            result["outcome"] = "inserted";
            try
            {
                var after = ElementInfo(el, 20000);
                result["verified"] = after.ContainsKey("valueHash") && info.ContainsKey("valueHash") && (string)after["valueHash"] != (string)info["valueHash"];
                result["element"] = after;
            }
            catch { result["verified"] = false; }
            return result;
        }

        /// Accessibility tree of a window for research: control types, names, states and patterns. No values of password boxes.
        static Dictionary<string, object> DumpTree(IntPtr h, int maxDepth, int maxNodes)
        {
            AutomationElement root;
            try { root = AutomationElement.FromHandle(h); } catch { throw new HelperError("window_gone", "Window not found"); }
            int count = 0;
            var tree = Node(root, 0, maxDepth, maxNodes, ref count);
            return new Dictionary<string, object> { { "tree", tree }, { "nodes", (long)count } };
        }

        static Dictionary<string, object> Node(AutomationElement e, int depth, int maxDepth, int maxNodes, ref int count)
        {
            count++;
            var cur = e.Current;
            var n = new Dictionary<string, object> {
                { "type", cur.ControlType.ProgrammaticName.Replace("ControlType.", "") }, { "name", Clip(cur.Name, 4000) },
                { "aid", Clip(cur.AutomationId, 120) }, { "cls", Clip(cur.ClassName, 120) }, { "rid", RuntimeId(e) },
                { "rect", Rect(cur.BoundingRectangle) }, { "focusable", cur.IsKeyboardFocusable },
            };
            if (cur.Name.Length > 4000) n["truncated"] = true;
            // Chrome exposes MathML (native, or MathJax's hidden copy) as Custom with the localized type "math".
            if (cur.ControlType == ControlType.Custom) n["lct"] = Clip(cur.LocalizedControlType, 40);
            if (cur.HasKeyboardFocus) n["focused"] = true;
            if (cur.IsPassword) n["password"] = true;
            if (!cur.IsEnabled) n["disabled"] = true;
            if (cur.IsOffscreen) n["offscreen"] = true;
            var patterns = new List<string>();
            foreach (var p in e.GetSupportedPatterns()) patterns.Add(p.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "").Replace("Identifiers.Pattern", ""));
            n["patterns"] = patterns.ToArray();
            object v;
            if (e.TryGetCurrentPattern(TogglePattern.Pattern, out v)) n["toggle"] = ((TogglePattern)v).Current.ToggleState.ToString();
            if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out v)) n["selected"] = ((SelectionItemPattern)v).Current.IsSelected;
            if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out v)) n["expand"] = ((ExpandCollapsePattern)v).Current.ExpandCollapseState.ToString();
            if (!cur.IsPassword && e.TryGetCurrentPattern(ValuePattern.Pattern, out v))
            {
                string fullValue = ((ValuePattern)v).Current.Value;
                n["value"] = Clip(fullValue, 10000);
                if (fullValue.Length > 10000) n["truncated"] = true;
                n["readOnly"] = ((ValuePattern)v).Current.IsReadOnly;
            }
            if (IsRichEditor(e))
            {
                string frame = EditorFrame(e);
                string value = EditorText(e);
                n["rich"] = true; n["frameAid"] = frame; n["editorText"] = Clip(value, 10000);
                n["editable"] = RichEditable(e) && frame.Length > 0;
                n["editorHasContent"] = value.Trim().Length > 0 || e.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Image)).Count > 0;
                if (value.Length > 10000) n["truncated"] = true;
            }
            if (depth < maxDepth && count < maxNodes)
            {
                var kids = new List<object>();
                AutomationElement c = null;
                try { c = TreeWalker.ControlViewWalker.GetFirstChild(e); } catch { }
                while (c != null && count < maxNodes)
                {
                    try { kids.Add(Node(c, depth + 1, maxDepth, maxNodes, ref count)); } catch { n["truncated"] = true; }
                    try { c = TreeWalker.ControlViewWalker.GetNextSibling(c); } catch { c = null; }
                }
                if (kids.Count > 0) n["children"] = kids.ToArray();
            }
            if (count >= maxNodes) n["truncated"] = true;
            if (depth >= maxDepth && TreeWalker.ControlViewWalker.GetFirstChild(e) != null) n["truncated"] = true;
            return n;
        }

        static bool IsRichEditor(AutomationElement e)
        {
            return e.Current.AutomationId == "tinymce" && e.Current.ClassName.Split(' ').Contains("mce-content-body");
        }

        static string EditorFrame(AutomationElement e)
        {
            for (int i = 0; e != null && i < 7; i++, e = TreeWalker.ControlViewWalker.GetParent(e))
                if (System.Text.RegularExpressions.Regex.IsMatch(e.Current.AutomationId, @"^q\d+:\d+_answer_id_ifr$")) return e.Current.AutomationId;
            return "";
        }

        static string EditorText(AutomationElement e)
        {
            object p;
            if (!e.TryGetCurrentPattern(TextPattern.Pattern, out p)) throw new HelperError("unsupported", "Editor does not expose its text");
            return NormalizeEditorText(((TextPattern)p).DocumentRange.GetText(10001));
        }

        static string NormalizeEditorText(string text) { return text.Replace("\r\n", "\n").Replace('\r', '\n').TrimEnd('\n'); }

        static void PasteEditor(AutomationElement el, string text, IntPtr hwnd)
        {
            if (!RichEditable(el) || EditorText(el).Trim().Length > 0 || !WaitModifiersUp(1000)) throw new HelperError("changed", "Editor is no longer empty or modifiers are held");
            el.SetFocus();
            Thread.Sleep(100);
            if (Focused() == null || RuntimeId(Focused()) != RuntimeId(el) || Native.GetForegroundWindow() != hwnd) throw new HelperError("changed", "Editor lost focus");
            ClipSnapshot saved;
            uint ours;
            OpenClip();
            try
            {
                saved = SaveOpen();
                if (saved.Skipped.Count > 0) { Release(saved); throw new HelperError("clipboard_unrestorable", "Clipboard has unsupported formats"); }
                try { WriteTextOpen(text); } catch { Release(saved); throw; }
            }
            finally { Native.CloseClipboard(); }
            ours = Native.GetClipboardSequenceNumber();
            try
            {
                if (Native.GetClipboardSequenceNumber() != ours || Native.GetForegroundWindow() != hwnd || RuntimeId(Focused()) != RuntimeId(el) || EditorText(el).Trim().Length > 0)
                    throw new HelperError("changed", "Editor or clipboard changed before paste");
                SendCombo(0x56);
                Thread.Sleep(350);
                if (NormalizeEditorText(EditorText(el)) != NormalizeEditorText(text)) throw new HelperError("unverified", "Editor did not confirm the pasted text");
            }
            finally
            {
                try { OpenClip(); try { if (Native.GetClipboardSequenceNumber() == ours) RestoreOpen(saved); } finally { Native.CloseClipboard(); } }
                finally { Release(saved); }
            }
        }

        static bool RichEditable(AutomationElement e)
        {
            object p;
            if (!e.Current.IsEnabled || e.Current.IsPassword || !e.Current.IsKeyboardFocusable || !e.TryGetCurrentPattern(TextPattern.Pattern, out p)) return false;
            object readOnly = ((TextPattern)p).DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
            return readOnly is bool && !(bool)readOnly;
        }

        static AutomationElement FindRuntime(AutomationElement root, string rid)
        {
            int[] id;
            try { id = Array.ConvertAll(rid.Split('.'), int.Parse); } catch { throw new HelperError("bad_args", "Bad control identity"); }
            var matches = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.RuntimeIdProperty, id));
            if (matches.Count != 1) throw new HelperError("changed", "Control was replaced");
            return matches[0];
        }

        static AutomationElement ActionControl(AutomationElement form, Dictionary<string, object> a)
        {
            if (Str(a, "kind") == "drop" || Str(a, "kind") == "order" || Str(a, "kind") == "marker") return FindRuntime(form, Str(a, "rid"));
            if (Str(a, "kind") != "rich") return FindMoodleControl(form, Str(a, "aid"));
            var e = FindRuntime(form, Str(a, "rid"));
            if (!IsRichEditor(e) || !RichEditable(e) || EditorFrame(e) != Str(a, "scope")) throw new HelperError("changed", "Editor identity or editability changed");
            return e;
        }

        static Dictionary<string, object> MoodleImage(Dictionary<string, object> req)
        {
            var read = MoodleRead(req);
            if (Str(read, "token") != Str(req, "token")) throw new HelperError("changed", "Question changed before image capture");
            var form = MoodleForm(req);
            var e = FindRuntime(form, Str(req, "rid"));
            string kind = Str(req, "kind").Length == 0 ? "image" : Str(req, "kind");
            if (e.Current.IsPassword || !VisualKindMatches(e, kind)) throw new HelperError("unsupported", "Not a question image or formula");
            ScrollIntoViewAndSettle(e);
            var parent = TreeWalker.ControlViewWalker.GetParent(form);
            while (parent != null && parent.Current.ControlType != ControlType.Document) parent = TreeWalker.ControlViewWalker.GetParent(parent);
            // Only a scroll into view, never a restored scroll position: captures are cropped in exact physical pixels,
            // so an unchanged picture gives the same bytes at any scroll offset (checked on Moodle at 125%).
            var r = e.Current.BoundingRectangle;
            // Limits, radicals and tall fractions can draw a few pixels above or below MathJax's box: capture a vertical
            // margin. No side margin: the neighbouring text sits right next to an inline formula.
            int pad = kind == "formula" ? 4 : 0;
            var shot = r.IsEmpty ? r : new System.Windows.Rect(Math.Floor(r.Left), Math.Floor(r.Top) - pad, Math.Ceiling(r.Width), Math.Ceiling(r.Height) + 2 * pad);
            if (e.Current.IsOffscreen || r.IsEmpty || r.Width < 2 || r.Height < 2 || parent == null || !parent.Current.BoundingRectangle.Contains(shot))
                throw new HelperError("image_not_visible", "The whole image must fit in the browser viewport");
            if (Native.GetForegroundWindow() != Hwnd(req)) throw new HelperError("window_changed", "Browser lost focus to " + ForegroundOwner());
            AssertImageUnobscured(Hwnd(req), shot);
            // Hit testing also checks same-window page overlays, which z-order window checks cannot see. Each point waits
            // for Chrome's own hit test (see SettledHitTest): the earlier 5 x 5 grid of single calls mostly read Chrome's
            // cache, which refused inline formulas next to multi-line text and missed a small page element over a corner.
            // The corners (2 px inside) and the centre: fixed bars, drawers and dialogs cover one of them. Each point takes
            // about 80 ms, so more points would delay click mode noticeably (every picture is checked twice).
            var points = new [] { new System.Windows.Point(r.Left + 2, r.Top + 2), new System.Windows.Point(r.Right - 2, r.Top + 2),
                new System.Windows.Point(r.Left + r.Width / 2, r.Top + r.Height / 2), new System.Windows.Point(r.Left + 2, r.Bottom - 2), new System.Windows.Point(r.Right - 2, r.Bottom - 2) };
            foreach (var point in points)
            {
                var hit = SettledHitTest(point, 30, 10, 2);
                bool belongs = false;
                for (int depth = 0; hit != null && depth < 8; depth++, hit = TreeWalker.ControlViewWalker.GetParent(hit))
                    if (RuntimeId(hit) == RuntimeId(e) || HasClass(e.Current.ClassName, "dropbackground") && (HasClass(hit.Current.ClassName, "dropzone") || HasClass(hit.Current.ClassName, "marker"))) { belongs = true; break; }
                if (!belongs) throw new HelperError("image_occluded", "Image is covered by page content");
            }
            return new Dictionary<string, object> { { "rect", Rect(shot) }, { "rid", RuntimeId(e) } };
        }

        /// The process (and window class) that holds the foreground, for a clear "lost focus" message. No window titles.
        static string ForegroundOwner()
        {
            IntPtr f = Native.GetForegroundWindow(); uint pid; Native.GetWindowThreadProcessId(f, out pid);
            return f == IntPtr.Zero ? "none" : ProcessName(pid) + " (" + WindowClass(f) + ")";
        }

        /// Scrolls an element into view and waits until it stops moving: Moodle's Bootstrap theme sets smooth scrolling,
        /// so a fixed short pause could read a rectangle in the middle of the animation. At most about 1.5 s.
        static void ScrollIntoViewAndSettle(AutomationElement e)
        {
            object p;
            if (!e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out p)) return;
            ((ScrollItemPattern)p).ScrollIntoView();
            var last = e.Current.BoundingRectangle; int still = 0;
            for (int i = 0; i < 30 && still < 3; i++) { Thread.Sleep(50); var now = e.Current.BoundingRectangle; still = now == last ? still + 1 : 0; last = now; }
        }

        /// Chrome answers UIA FromPoint at once, from a cache: the element its previous hit test found, if the point lies
        /// inside that element's bounds as they were then, otherwise a bounding-box search of its own tree, which prefers
        /// the later of two overlapping siblings (so a two-line text run "covers" an inline formula beside it). Only after
        /// answering does it ask the page what is really under the point. On the Moodle stand that answer came back about
        /// 18 ms (one frame) later on an idle page, and later right after a marker drop. So the first call here only starts
        /// a fresh hit test at the point; the decision waits waitMs and then for `agree` equal answers in a row. Real page
        /// content over the point is what the page's own hit test returns, so it is still found.
        static AutomationElement SettledHitTest(System.Windows.Point point, int waitMs, int intervalMs, int agree)
        {
            AutomationElement.FromPoint(point);
            Thread.Sleep(waitMs);
            string last = null; int same = 0;
            for (int i = 0; i < 24; i++)
            {
                var hit = AutomationElement.FromPoint(point);
                string id = hit == null ? "" : RuntimeId(hit);
                same = id == last ? same + 1 : 1; last = id;
                if (same == agree) return hit;
                Thread.Sleep(intervalMs);
            }
            throw new HelperError("changed", "Page content under the point kept changing");
        }

        /// The helper checks the element itself, so a caller cannot capture arbitrary page areas through this command.
        static bool VisualKindMatches(AutomationElement e, string kind)
        {
            var c = e.Current;
            if (kind == "image") return c.ControlType == ControlType.Image;
            if (kind == "formula")
                return c.ControlType == ControlType.Group && (System.Text.RegularExpressions.Regex.IsMatch(c.AutomationId, @"^MathJax-Element-\d+-Frame$") || c.ClassName.Split(' ').Any(k => k == "MathJax" || k == "MathJax_CHTML" || k == "MathJax_SVG"))
                    || c.ControlType == ControlType.Custom && IsMathType(c.LocalizedControlType);
            if (kind == "area") return c.ControlType == ControlType.Group && System.Text.RegularExpressions.Regex.IsMatch(c.AutomationId, @"^q\d+:\d+_(?:sub\d+_)?(?:answer|choice)\d+_label$");
            return false;
        }
        static bool IsMathType(string lct) { var t = (lct ?? "").Trim().ToLowerInvariant(); return t == "math" || t == "математика" || t == "формула"; }

        // Production Moodle access is restricted to the active browser responseform. Generic research act/dumpTree
        // are never exposed to the renderer. The snapshot token includes text, identities and every answer state.
        static AutomationElement MoodleForm(Dictionary<string, object> req)
        {
            IntPtr h = Hwnd(req);
            uint pid; Native.GetWindowThreadProcessId(h, out pid);
            string process = ProcessName(pid).ToLowerInvariant();
            if (!Native.IsWindow(h) || pid != (uint)Int(req, "pid", 0) || (process != "chrome" && process != "msedge"))
                throw new HelperError("window_changed", "Browser window changed");
            if (Native.GetForegroundWindow() != h) throw new HelperError("window_changed", "Browser is not active; active: " + ForegroundOwner());
            object elevated = Elevated(pid);
            if (elevated is bool && (bool)elevated) throw new HelperError("elevated", "Elevated browser");
            var root = AutomationElement.FromHandle(h);
            var form = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "responseform"));
            for (int retry = 0; form == null && retry < 5; retry++)
            {
                Thread.Sleep(250);
                root = AutomationElement.FromHandle(h);
                form = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, "responseform"));
            }
            if (form == null) throw new HelperError("not_moodle", "No editable Moodle attempt");
            return form;
        }

        static AutomationElement FindMoodleControl(AutomationElement form, string aid)
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(aid, @"^(menu)?q\d+(:|_)\d+_")) throw new HelperError("bad_args", "Not an answer control");
            var all = form.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, aid));
            if (all.Count != 1) throw new HelperError("changed", "Answer control is missing or ambiguous");
            var el = all[0];
            if (!el.Current.IsEnabled || el.Current.IsPassword) throw new HelperError("changed", "Answer control is unavailable");
            return el;
        }

        static List<AutomationElement> ListOptions(AutomationElement el)
        {
            object p;
            if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) throw new HelperError("unsupported", "List has no accessibility pattern");
            ((ExpandCollapsePattern)p).Expand();
            Thread.Sleep(400);
            var result = new List<AutomationElement>();
            CollectOptions(el, result, 0);
            return result;
        }

        static void CollectOptions(AutomationElement parent, List<AutomationElement> result, int depth)
        {
            if (depth > 10 || result.Count > 200) throw new HelperError("unsupported", "List is too large");
            var child = TreeWalker.ControlViewWalker.GetFirstChild(parent);
            while (child != null)
            {
                if (child.Current.ControlType == ControlType.ListItem) result.Add(child);
                else if (child.Current.ControlType == ControlType.Text && !string.IsNullOrWhiteSpace(child.Current.Name)) throw new HelperError("unsupported", "List has an inaccessible item or group");
                else CollectOptions(child, result, depth + 1);
                child = TreeWalker.ControlViewWalker.GetNextSibling(child);
            }
        }

        static void CollapseList(AutomationElement el)
        {
            object p; if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) ((ExpandCollapsePattern)p).Collapse();
            Thread.Sleep(150);
        }

        static void AddListOptions(Dictionary<string, object> node, AutomationElement form, IntPtr h)
        {
            if (Str(node, "type") == "ComboBox")
            {
                if (Native.GetForegroundWindow() != h) throw new HelperError("window_changed", "Browser lost focus");
                var el = FindMoodleControl(form, Str(node, "aid"));
                try
                {
                    var labels = new List<string>();
                    foreach (var item in ListOptions(el))
                    {
                        string label = item.Current.Name;
                        if (string.IsNullOrWhiteSpace(label) || label == "Choose..." || label == "Select...") continue;
                        if (labels.Count >= 200 || label.Length > 4000 || !item.Current.IsEnabled) throw new HelperError("unsupported", "List is too large or disabled");
                        labels.Add(label);
                    }
                    node["options"] = labels.ToArray();
                }
                finally { CollapseList(el); }
            }
            object kids;
            if (node.TryGetValue("children", out kids)) foreach (Dictionary<string, object> child in (object[])kids) AddListOptions(child, form, h);
        }

        static void TokenParts(Dictionary<string, object> n, StringBuilder s, bool options = true, bool omitDrag = false)
        {
            if (Str(n, "aid").EndsWith("-announcement") && HasClass(Str(n, "cls"), "sr-only")) return;
            if (HasClass(Str(n, "cls"), "sortablelist"))
            {
                s.Append("order:").Append(Str(n, "rid")).Append(':');
                if (!omitDrag) foreach (var item in OrderNodes(n)) s.Append(Str(item, "rid")).Append(':').Append(Json.Serialize(Str(item, "name"))).Append('|');
                return;
            }
            if (HasClass(Str(n, "cls"), "marker"))
            {
                if (!omitDrag) s.Append("marker:").Append(Str(n, "rid")).Append(':').Append(DragSignature(n)).Append(':').Append(Json.Serialize(n.ContainsKey("markerXY") ? n["markerXY"] : null)).Append('|');
                return;
            }
            if (IsDropClass(Str(n, "cls")) || IsDragClass(Str(n, "cls")))
            {
                if (!omitDrag) s.Append("drag:").Append(Str(n, "rid")).Append(':').Append(DragSignature(n)).Append('|');
                return;
            }
            string type = Str(n, "type");
            bool control = type == "Edit" || type == "RadioButton" || type == "CheckBox" || type == "ComboBox" || Bool(n, "rich");
            bool form = Str(n, "aid") == "responseform";
            bool text = type == "Text" || type == "Image";
            // Chrome changes generic label wrappers' IDs when a choice gets focus. Compare meaningful content
            // and answer-control identities, not layout wrappers. Question order and text order are retained.
            if (control || form || text)
            {
                s.Append(type).Append(':').Append(Json.Serialize(Str(n, "name")));
                if (control || form)
                    foreach (string k in new [] { "aid", "rid", "value", "selected", "toggle", "disabled", "password", "readOnly", "truncated", "options", "editorText", "editorHasContent", "editable", "frameAid" })
                        if ((options || k != "options") && n.ContainsKey(k)) s.Append(k).Append(':').Append(Json.Serialize(n[k]));
                s.Append('|');
            }
            object kids;
            if (!control && n.TryGetValue("children", out kids)) foreach (Dictionary<string, object> child in (object[])kids) TokenParts(child, s, options, omitDrag);
        }

        static string StateToken(Dictionary<string, object> tree)
        {
            var s = new StringBuilder(); TokenParts(tree, s, false); return s.ToString();
        }

        static void NormalizeMoodleTree(Dictionary<string, object> node)
        {
            object raw;
            if (!node.TryGetValue("children", out raw)) return;
            var kids = (object[])raw;
            if (Str(node, "cls").Split(' ').Contains("tox-tinymce"))
            {
                var frames = new List<object>();
                CollectEditorFrames(node, frames);
                node["children"] = frames.ToArray();
                return;
            }
            var kept = new List<object>();
            for (int i = 0; i < kids.Length; i++)
            {
                var child = (Dictionary<string, object>)kids[i];
                NormalizeMoodleTree(child);
                kept.Add(child);
                if (Str(child, "cls") != "no") continue;
                // Moodle flattens its info box (status, marks, flag) before this hidden question-text marker.
                // Autosave may replace that box while answers are being applied. It is not question content.
                for (int j = i + 1; j < kids.Length; j++)
                {
                    var next = (Dictionary<string, object>)kids[j];
                    if (Str(next, "cls") == "no") break;
                    if (Str(next, "cls") == "accesshide") { i = j - 1; break; }
                }
            }
            node["children"] = kept.ToArray();
        }

        static void CollectEditorFrames(Dictionary<string, object> node, List<object> frames)
        {
            if (System.Text.RegularExpressions.Regex.IsMatch(Str(node, "aid"), @"^q\d+:\d+_answer_id_ifr$")) { frames.Add(node); return; }
            object raw;
            if (node.TryGetValue("children", out raw)) foreach (Dictionary<string, object> c in (object[])raw) CollectEditorFrames(c, frames);
        }

        static bool Incomplete(Dictionary<string, object> n)
        {
            if (Bool(n, "truncated")) return true;
            object raw; if (n.TryGetValue("children", out raw)) foreach (Dictionary<string, object> c in (object[])raw) if (Incomplete(c)) return true;
            return false;
        }
        static Dictionary<string, object> QuestionTree(AutomationElement form)
        {
            for (int retry = 0; retry < 4; retry++)
            {
                int count = 0; var tree = Node(form, 0, 35, 6000, ref count); NormalizeMoodleTree(tree);
                if (!Incomplete(tree)) { AddMarkerPositions(tree); return tree; }
                Thread.Sleep(150);
            }
            throw new HelperError("incomplete", "Browser accessibility snapshot is incomplete; retry when the page settles");
        }

        static void RecordApplied(Dictionary<string, object> node, string rid, string kind, string value)
        {
            if (Str(node, "rid") == rid)
            {
                if (kind == "rich") { node["editorText"] = NormalizeEditorText(value); node["editorHasContent"] = true; }
                else if (kind == "text" || kind == "essay" || kind == "list") node["value"] = value;
                else if (kind == "one") node["selected"] = true;
                else node["toggle"] = "On";
            }
            object kids;
            if (node.TryGetValue("children", out kids)) foreach (Dictionary<string, object> child in (object[])kids) RecordApplied(child, rid, kind, value);
        }

        static Dictionary<string, object> MoodleRead(Dictionary<string, object> req)
        {
            var form = MoodleForm(req);
            GuardClick(req);
            if (form.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox)).Count > 20)
                throw new HelperError("unsupported", "Too many lists; use fewer questions per page");
            var tree = QuestionTree(form);
            AddListOptions(tree, form, Hwnd(req));
            var parts = new StringBuilder(); TokenParts(tree, parts);
            string token;
            using (var sha = System.Security.Cryptography.SHA256.Create()) token = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(parts.ToString())));
            return new Dictionary<string, object> { { "tree", tree }, { "token", token }, { "hits", Bool(req, "identifyClick") ? ClickHits(req, form) : new string[0] } };
        }

        static Dictionary<string, object> MoodleApply(Dictionary<string, object> req)
        {
            BeginOperation(req);
            var before = MoodleRead(req);
            if (Str(before, "token") != Str(req, "token")) throw new HelperError("changed", "Question or answers changed; read the page again");
            var form = MoodleForm(req);
            var expectedTree = (Dictionary<string, object>)before["tree"];
            object raw;
            if (!req.TryGetValue("actions", out raw) || !(raw is ArrayList)) throw new HelperError("bad_args", "No actions");
            var actions = (ArrayList)raw;
            if (actions.Count > 150) throw new HelperError("bad_args", "Too many actions");
            // Validate the entire batch before its first write.
            foreach (Dictionary<string, object> a in actions)
            {
                var el = ActionControl(form, a);
                if (RuntimeId(el) != Str(a, "rid")) throw new HelperError("changed", "Control identity changed");
                string kind = Str(a, "kind"); object p;
                if (kind == "marker") ValidateMarker(form, a);
                else if (kind == "order") ValidateOrder(el, a);
                else if (kind == "drop") ValidateDrop(form, a);
                else if (kind == "rich")
                {
                    if (EditorText(el).Trim().Length > 0) throw new HelperError("changed", "Editor already contains a draft");
                }
                else if (kind == "text" || kind == "essay")
                {
                    if (el.Current.ControlType != ControlType.Edit || !el.TryGetCurrentPattern(ValuePattern.Pattern, out p) || ((ValuePattern)p).Current.IsReadOnly || ((ValuePattern)p).Current.Value.Length > 0)
                        throw new HelperError("changed", "Text field is not empty or editable");
                }
                else if (kind == "one")
                {
                    if (el.Current.ControlType != ControlType.RadioButton || !el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p) || ((SelectionItemPattern)p).Current.IsSelected) throw new HelperError("changed", "Radio unavailable");
                }
                else if (kind == "many")
                {
                    if (el.Current.ControlType != ControlType.CheckBox || !el.TryGetCurrentPattern(TogglePattern.Pattern, out p) || ((TogglePattern)p).Current.ToggleState != ToggleState.Off) throw new HelperError("changed", "Checkbox unavailable");
                }
                else if (kind != "list" || el.Current.ControlType != ControlType.ComboBox) throw new HelperError("bad_args", "Unsupported action");
            }
            int applied = 0;
            string lastField = "";
            try
            {
                foreach (Dictionary<string, object> a in actions)
                {
                    lastField = Str(a, "field");
                    GuardClick(req);
                    if (Native.GetForegroundWindow() != Hwnd(req) || RuntimeId(MoodleForm(req)) != RuntimeId(form)) throw new HelperError("changed", "Page changed during apply");
                    var currentTree = QuestionTree(form);
                    if (StateToken(currentTree) != StateToken(expectedTree)) throw new HelperError("changed", "Page changed during apply");
                    var el = ActionControl(form, a);
                    if (RuntimeId(el) != Str(a, "rid")) throw new HelperError("changed", "Control replaced during apply");
                    string kind = Str(a, "kind"), value = Str(a, "value"); object p;
                    if (kind == "marker") ApplyMarkers(form, a, req, expectedTree);
                    else if (kind == "order") ApplyOrder(form, el, a, req, expectedTree);
                    else if (kind == "drop")
                    {
                        ApplyDrop(form, a, req, expectedTree);
                    }
                    else if (kind == "rich")
                    {
                        PasteEditor(el, value, Hwnd(req));
                    }
                    else if (kind == "text" || kind == "essay")
                    {
                        p = el.GetCurrentPattern(ValuePattern.Pattern);
                        if (((ValuePattern)p).Current.Value.Length > 0 || ((ValuePattern)p).Current.IsReadOnly) throw new HelperError("changed", "User edited field");
                        ((ValuePattern)p).SetValue(value);
                        Thread.Sleep(150);
                        if (((ValuePattern)p).Current.Value != value) throw new HelperError("unverified", "Field did not accept the value");
                    }
                    else if (kind == "one")
                    {
                        p = el.GetCurrentPattern(SelectionItemPattern.Pattern); ((SelectionItemPattern)p).Select();
                        Thread.Sleep(150);
                        if (!((SelectionItemPattern)p).Current.IsSelected) throw new HelperError("unverified", "Radio not selected");
                    }
                    else if (kind == "many")
                    {
                        p = el.GetCurrentPattern(TogglePattern.Pattern);
                        if (((TogglePattern)p).Current.ToggleState != ToggleState.Off) throw new HelperError("changed", "User changed checkbox");
                        ((TogglePattern)p).Toggle();
                        Thread.Sleep(150);
                        if (((TogglePattern)p).Current.ToggleState != ToggleState.On) throw new HelperError("unverified", "Checkbox not selected");
                    }
                    else
                    {
                        try
                        {
                            var matches = ListOptions(el).FindAll(item => item.Current.Name == value);
                            if (matches.Count != 1) throw new HelperError("changed", "Ambiguous list option");
                            p = matches[0].GetCurrentPattern(SelectionItemPattern.Pattern); ((SelectionItemPattern)p).Select();
                            Thread.Sleep(150);
                            if (!((SelectionItemPattern)p).Current.IsSelected) throw new HelperError("unverified", "List option not selected");
                        }
                        finally { CollapseList(el); }
                    }
                    if (kind == "drop" || kind == "order" || kind == "marker") expectedTree = QuestionTree(form);
                    else RecordApplied(expectedTree, Str(a, "rid"), kind, value);
                    applied++;
                }
            }
            catch (Exception e) { return new Dictionary<string, object> { { "applied", applied }, { "complete", false }, { "error", lastField + ": " + (e is HelperError ? ((HelperError)e).Code + ": " + e.Message : e.GetType().Name) } }; }
            return new Dictionary<string, object> { { "applied", applied }, { "complete", true } };
        }

        /// One UI Automation action on one element of a window, found by its runtime id from dumpTree. Used to study
        /// whether answers can be applied without the DOM (Moodle research); not reachable from the chat window.
        static Dictionary<string, object> Act(IntPtr h, string runtimeId, string action, string value)
        {
            AutomationElement root;
            try { root = AutomationElement.FromHandle(h); } catch { throw new HelperError("window_gone", "Window not found"); }
            int[] id;
            try { id = Array.ConvertAll(runtimeId.Split('.'), int.Parse); } catch { throw new HelperError("bad_args", "Bad runtime id"); }
            var el = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.RuntimeIdProperty, id));
            if (el == null) throw new HelperError("not_found", "Element not found");
            if (el.Current.IsPassword) throw new HelperError("password", "Password field");
            object p;
            switch (action)
            {
                case "select":
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) throw new HelperError("no_pattern", "No SelectionItem");
                    ((SelectionItemPattern)p).Select(); break;
                case "addToSelection":
                    if (!el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) throw new HelperError("no_pattern", "No SelectionItem");
                    ((SelectionItemPattern)p).AddToSelection(); break;
                case "toggle":
                    if (!el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) throw new HelperError("no_pattern", "No Toggle");
                    ((TogglePattern)p).Toggle(); break;
                case "setValue":
                    if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) throw new HelperError("no_pattern", "No Value");
                    ((ValuePattern)p).SetValue(value); break;
                case "expand":
                    if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) throw new HelperError("no_pattern", "No ExpandCollapse");
                    ((ExpandCollapsePattern)p).Expand(); break;
                case "collapse":
                    if (!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) throw new HelperError("no_pattern", "No ExpandCollapse");
                    ((ExpandCollapsePattern)p).Collapse(); break;
                case "invoke":
                    if (!el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) throw new HelperError("no_pattern", "No Invoke");
                    ((InvokePattern)p).Invoke(); break;
                case "focus":
                    el.SetFocus(); break;
                default: throw new HelperError("bad_args", "Unknown action");
            }
            Thread.Sleep(80);
            int count = 0;
            return new Dictionary<string, object> { { "after", Node(el, 0, 2, 50, ref count) } };
        }

        /// Test support: write text, read text, or save and restore through the same code paths the operations use.
        static Dictionary<string, object> ClipTest(Dictionary<string, object> req)
        {
            string op = Str(req, "op");
            OpenClip();
            try
            {
                if (op == "formats")
                {
                    var snap = SaveOpen();
                    var names = new List<string>();
                    foreach (var f in snap.Formats) names.Add(f.Name);
                    Release(snap);
                    return new Dictionary<string, object> { { "formats", names.ToArray() }, { "skipped", snap.Skipped.ToArray() }, { "seq", (long)snap.Seq } };
                }
                if (op == "readText") return new Dictionary<string, object> { { "text", ReadUnicodeOpen() }, { "seq", (long)Native.GetClipboardSequenceNumber() } };
                if (op == "writeHtml")
                {
                    // A plain-text and an HTML format, like a browser copy, to check that every format comes back.
                    Native.EmptyClipboard();
                    string text = Str(req, "text");
                    SetBytes(CF_UNICODETEXT, Encoding.Unicode.GetBytes(text + "\0"));
                    SetBytes(Native.RegisterClipboardFormat("HTML Format"), Encoding.UTF8.GetBytes("Version:0.9\r\n<b>" + text + "</b>\0"));
                    return new Dictionary<string, object> { { "ok", true } };
                }
                throw new HelperError("bad_args", "Unknown op");
            }
            finally { Native.CloseClipboard(); }
        }
    }
}
