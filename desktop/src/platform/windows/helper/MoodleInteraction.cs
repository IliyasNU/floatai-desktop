using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Linq;
using System.Text;
using System.Collections;
using System.IO;
using System.Windows.Automation;

namespace FloatAI
{
    internal static partial class Native
    {
        public delegate IntPtr MouseProc(int code, IntPtr message, IntPtr data);
        [StructLayout(LayoutKind.Sequential)] public struct MSHOOK { public POINT pt; public uint data; public uint flags; public uint time; public UIntPtr extra; }
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int id, MouseProc proc, IntPtr module, uint thread);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    }

    internal static partial class Program
    {
        static bool HasClass(string classes, string name) { return classes.Split(' ').Contains(name); }
        static bool IsDropClass(string classes) { return HasClass(classes, "drop") || HasClass(classes, "dropzone"); }
        static bool IsDragClass(string classes) { return HasClass(classes, "draghome"); }
        static string NumberClass(string classes, string prefix)
        {
            var m = System.Text.RegularExpressions.Regex.Match(classes, @"(?:^|\s)" + prefix + @"(\d+)(?:\s|$)");
            return m.Success ? m.Groups[1].Value : "";
        }
        static string NodeText(Dictionary<string, object> n)
        {
            var parts = new List<string>();
            if (Str(n, "type") == "Text") parts.Add(Str(n, "name"));
            object raw; if (n.TryGetValue("children", out raw)) foreach (Dictionary<string, object> c in (object[])raw) parts.Add(NodeText(c));
            return string.Join(" ", parts.Where(s => s.Length > 0)).Trim();
        }
        static string DragSignature(Dictionary<string, object> n)
        {
            string classes = Str(n, "cls");
            return string.Join(" ", classes.Split(' ').Where(c => System.Text.RegularExpressions.Regex.IsMatch(c, @"^(place|inplace|choice|group|dragno)\d+$") || c == "unplaced" || c == "unneeded" || c == "infinite" || c == "placed" || c == "dragplaceholder")) + ":" + NodeText(n);
        }
        static void FlattenNodes(Dictionary<string, object> n, List<Dictionary<string, object>> nodes)
        {
            nodes.Add(n); object raw;
            if (n.TryGetValue("children", out raw)) foreach (Dictionary<string, object> c in (object[])raw) FlattenNodes(c, nodes);
        }
        static List<Dictionary<string, object>> DropSegment(AutomationElement form, string rid)
        {
            var tree = QuestionTree(form);
            var nodes = new List<Dictionary<string, object>>(); FlattenNodes(tree, nodes);
            int index = nodes.FindIndex(n => Str(n, "rid") == rid);
            if (index < 0) throw new HelperError("changed", "Drop zone disappeared");
            int start = index, end = index + 1;
            while (start > 0 && Str(nodes[start], "cls") != "no") start--;
            while (end < nodes.Count && Str(nodes[end], "cls") != "no") end++;
            return nodes.GetRange(start, end - start);
        }
        static void ValidateDrop(AutomationElement form, Dictionary<string, object> a)
        {
            var drop = FindRuntime(form, Str(a, "rid")); var choice = FindRuntime(form, Str(a, "choiceRid"));
            if (!IsDropClass(drop.Current.ClassName) || !drop.Current.IsKeyboardFocusable || !IsDragClass(choice.Current.ClassName) || !choice.Current.IsEnabled ||
                NumberClass(drop.Current.ClassName, "group") != NumberClass(choice.Current.ClassName, "group")) throw new HelperError("unsupported", "Incompatible drop and choice");
            var segment = DropSegment(form, Str(a, "rid"));
            if (!segment.Any(n => Str(n, "rid") == Str(a, "choiceRid"))) throw new HelperError("changed", "Choice is from another question");
        }
        static string StaticDropState(Dictionary<string, object> tree)
        {
            var s = new StringBuilder(); TokenParts(tree, s, false, true); return s.ToString();
        }
        static void ApplyDrop(AutomationElement form, Dictionary<string, object> a, Dictionary<string, object> req, Dictionary<string, object> before)
        {
            ValidateDrop(form, a);
            var drop = FindRuntime(form, Str(a, "rid")); var choice = FindRuntime(form, Str(a, "choiceRid"));
            string place = NumberClass(drop.Current.ClassName, "place"), group = NumberClass(drop.Current.ClassName, "group"), number = NumberClass(choice.Current.ClassName, "choice");
            var original = DropSegment(form, Str(a, "rid"));
            string headingRid = Str(original[0], "rid");
            if (original.Any(n => NumberClass(Str(n, "cls"), "inplace") == place && NumberClass(Str(n, "cls"), "group") == group)) throw new HelperError("changed", "Drop zone is already filled");
            var protectedPlacements = original.Where(n => IsDragClass(Str(n, "cls")) && NumberClass(Str(n, "cls"), "inplace").Length > 0)
                .Select(n => DragSignature(n)).OrderBy(s => s).ToArray();
            if (!WaitModifiersUp(1000)) throw new HelperError("modifiers_held", "Release modifiers");
            drop.SetFocus(); Thread.Sleep(80);
            int limit = original.Count(n => IsDragClass(Str(n, "cls")) && NumberClass(Str(n, "cls"), "group") == group) + 2;
            for (int step = 0; step < Math.Min(limit, 152); step++)
            {
                GuardClick(req);
                var focus = Focused();
                if (Native.GetForegroundWindow() != Hwnd(req) || focus == null || !(RuntimeId(focus) == RuntimeId(drop) || NumberClass(focus.Current.ClassName, "inplace") == place && NumberClass(focus.Current.ClassName, "group") == group)) throw new HelperError("changed", "Drop zone lost focus");
                var now = QuestionTree(form);
                if (StaticDropState(now) != StaticDropState(before)) throw new HelperError("changed", "Question changed during placement");
                var segment = DropSegment(form, headingRid);
                var other = segment.Where(n => IsDragClass(Str(n, "cls")) && NumberClass(Str(n, "cls"), "inplace").Length > 0 && !(NumberClass(Str(n, "cls"), "inplace") == place && NumberClass(Str(n, "cls"), "group") == group))
                    .Select(n => DragSignature(n)).OrderBy(s => s).ToArray();
                if (!other.SequenceEqual(protectedPlacements)) throw new HelperError("changed", "Another placement changed");
                if (segment.Any(n => IsDragClass(Str(n, "cls")) && NumberClass(Str(n, "cls"), "group") == group && NumberClass(Str(n, "cls"), "inplace") == place && NumberClass(Str(n, "cls"), "choice") == number)) return;
                var keys = new [] { Key(0x27, false), Key(0x27, true) };
                if (Native.SendInput(2, keys, Marshal.SizeOf(typeof(Native.INPUT))) != 2) throw new HelperError("input_blocked", "Placement key blocked");
                Thread.Sleep(160);
            }
            throw new HelperError("unverified", "Placement was not confirmed");
        }

        static List<Dictionary<string, object>> OrderNodes(Dictionary<string, object> node)
        {
            object kids; var result = new List<Dictionary<string, object>>();
            if (node.TryGetValue("children", out kids)) foreach (Dictionary<string, object> n in (object[])kids) if (Str(n, "type") == "ListItem") result.Add(n);
            return result;
        }
        static string[] OrderIds(AutomationElement list)
        {
            int count = 0; return OrderNodes(Node(list, 0, 5, 400, ref count)).Select(n => Str(n, "rid")).ToArray();
        }
        static string[] ValidateOrder(AutomationElement list, Dictionary<string, object> a)
        {
            if (list.Current.ControlType != ControlType.List || !HasClass(list.Current.ClassName, "sortablelist") || !HasClass(list.Current.ClassName, "active")) throw new HelperError("unsupported", "Not an editable order list");
            var raw = Json.DeserializeObject(Str(a, "value")) as object[];
            if (raw == null) throw new HelperError("bad_args", "No order");
            var desired = raw.Select(x => x as string ?? "").ToArray(); var current = OrderIds(list);
            if (current.Length < 2 || current.Length > 20 || desired.Distinct().Count() != current.Length || !desired.OrderBy(x => x).SequenceEqual(current.OrderBy(x => x))) throw new HelperError("bad_args", "Order does not match the items");
            return desired;
        }
        static void ApplyOrder(AutomationElement form, AutomationElement list, Dictionary<string, object> a, Dictionary<string, object> req, Dictionary<string, object> before)
        {
            var desired = ValidateOrder(list, a); var expected = OrderIds(list); int moves = 0;
            for (int target = 0; target < desired.Length; target++)
            {
                int index = Array.IndexOf(expected, desired[target]);
                while (index > target)
                {
                    GuardClick(req);
                    if (++moves > 200 || Native.GetForegroundWindow() != Hwnd(req) || !OrderIds(list).SequenceEqual(expected)) throw new HelperError("changed", "Order changed during application");
                    var current = QuestionTree(form);
                    if (StaticDropState(current) != StaticDropState(before)) throw new HelperError("changed", "Question changed during sorting");
                    var item = FindRuntime(list, desired[target]);
                    var buttons = item.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                    var up = buttons.Cast<AutomationElement>().Where(b => b.Current.IsEnabled && (b.Current.Name == "Move up" || b.Current.Name == "Move left")).ToArray();
                    if (up.Length != 1) throw new HelperError("unsupported", "Ordering move button unavailable");
                    ((InvokePattern)up[0].GetCurrentPattern(InvokePattern.Pattern)).Invoke(); Thread.Sleep(150);
                    string swap = expected[index - 1]; expected[index - 1] = expected[index]; expected[index] = swap;
                    if (!OrderIds(list).SequenceEqual(expected)) throw new HelperError("unverified", "Move not confirmed");
                    index--;
                }
            }
        }
        sealed class WatchedClick
        {
            public long Sequence; public int X; public int Y; public IntPtr Window; public ulong At;
            public string[] Hits; public bool Ready;
            /// formSequence after this click was classified: the identity of the click for click mode.
            public long FormSequence;
        }
        static readonly object mouseLock = new object();
        static readonly AutoResetEvent hitSignal = new AutoResetEvent(false);
        static Native.MouseProc mouseProc = OnMouse;
        static IntPtr mouseHook;
        static volatile bool mouseEnabled;
        static long mouseSequence;
        // Clicks that landed inside a Moodle attempt form (classified off the hook thread). Only these cancel a pending
        // automatic answer: a click in another program, on the browser's scroll bar or outside the attempt form does not.
        static long formSequence;
        static WatchedClick pendingClick;
        static WatchedClick lastClick;
        static bool mouseStarted;

        static void EnsureMouseHook()
        {
            if (mouseStarted) return;
            using (var ready = new ManualResetEventSlim(false))
            {
                var thread = new Thread(() => {
                    mouseHook = Native.SetWindowsHookEx(14, mouseProc, Native.GetModuleHandle(null), 0);
                    ready.Set();
                    if (mouseHook == IntPtr.Zero) return;
                    Native.MSG msg;
                    while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { Native.TranslateMessage(ref msg); Native.DispatchMessage(ref msg); }
                });
                thread.IsBackground = true; thread.Name = "FloatAI click events"; thread.Start();
                if (!ready.Wait(2000) || mouseHook == IntPtr.Zero) throw new HelperError("watch_unavailable", "Windows did not enable click mode");
            }
            var hits = new Thread(HitWorker); hits.IsBackground = true; hits.Name = "FloatAI click hit test"; hits.Start();
            mouseStarted = true;
        }

        static readonly uint markerInputTag = unchecked((uint)System.Diagnostics.Process.GetCurrentProcess().Id) ^ 0x464C0000u;

        static IntPtr OnMouse(int code, IntPtr message, IntPtr data)
        {
            // This callback must never call UI Automation or wait for the browser.
            if (code >= 0 && mouseEnabled)
            {
                var eventData = (Native.MSHOOK)Marshal.PtrToStructure(data, typeof(Native.MSHOOK));
                // Our own marker drag must not cancel its initiating click; real user clicks still cancel.
                if ((eventData.flags & 1u) != 0 && eventData.extra.ToUInt64() == markerInputTag) return Native.CallNextHookEx(mouseHook, code, message, data);
                int m = message.ToInt32();
                if (m == 0x201 || m == 0x204 || m == 0x207) Interlocked.Increment(ref mouseSequence);
                if (m == 0x202)
                {
                    var e = (Native.MSHOOK)Marshal.PtrToStructure(data, typeof(Native.MSHOOK));
                    var click = new WatchedClick { X = e.pt.X, Y = e.pt.Y, Window = Native.GetAncestor(Native.WindowFromPoint(e.pt), 2), At = Native.GetTickCount64(), Sequence = Interlocked.Read(ref mouseSequence) };
                    lock (mouseLock) { pendingClick = click; lastClick = click; }
                    hitSignal.Set();
                }
            }
            return Native.CallNextHookEx(mouseHook, code, message, data);
        }

        static void HitWorker()
        {
            while (true)
            {
                hitSignal.WaitOne();
                WatchedClick click; lock (mouseLock) click = pendingClick;
                if (click == null || !mouseEnabled) continue;
                var hits = new List<string>();
                try
                {
                    uint pid; Native.GetWindowThreadProcessId(click.Window, out pid);
                    string process = ProcessName(pid).ToLowerInvariant();
                    if ((process == "chrome" || process == "msedge") && Native.GetForegroundWindow() == click.Window)
                    {
                        var e = AutomationElement.FromPoint(new System.Windows.Point(click.X, click.Y));
                        bool inForm = false;
                        for (int i = 0; e != null && i < 40; i++, e = TreeWalker.ControlViewWalker.GetParent(e))
                        {
                            hits.Add(RuntimeId(e));
                            if (e.Current.AutomationId == "responseform") { inForm = true; break; }
                        }
                        if (!inForm) hits.Clear();
                    }
                }
                catch { hits.Clear(); }
                long form = hits.Count > 0 ? Interlocked.Increment(ref formSequence) : Interlocked.Read(ref formSequence);
                lock (mouseLock) { click.Hits = hits.ToArray(); click.FormSequence = form; click.Ready = true; }
            }
        }

        static Dictionary<string, object> MouseWatch(bool enabled)
        {
            if (enabled) EnsureMouseHook();
            mouseEnabled = enabled;
            lock (mouseLock) { pendingClick = null; lastClick = null; }
            return new Dictionary<string, object> { { "enabled", mouseEnabled }, { "sequence", Interlocked.Read(ref formSequence) } };
        }

        static Dictionary<string, object> MousePoll()
        {
            WatchedClick click;
            lock (mouseLock)
            {
                click = pendingClick;
                if (click != null && !click.Ready && Native.GetTickCount64() - click.At < 2500) click = null;
                else pendingClick = null;
            }
            var reply = new Dictionary<string, object> { { "sequence", Interlocked.Read(ref formSequence) } };
            if (click != null)
            {
                if (!click.Ready) throw new HelperError("watch_timeout", "Browser accessibility hit test timed out");
                reply["click"] = new Dictionary<string, object> { { "sequence", click.FormSequence }, { "window", WindowInfo(click.Window) },
                    { "ageMs", (long)(Native.GetTickCount64() - click.At) }, { "hits", click.Hits } };
            }
            return reply;
        }

        static void GuardClick(Dictionary<string, object> req)
        {
            string cancel = Str(req, "cancelFile");
            if (cancel.Length > 0 && File.Exists(cancel)) throw new HelperError("cancelled", "Application cancelled this operation");
            if (req.ContainsKey("escapeVersion") && Str(req, "escapeVersion") != Interlocked.Read(ref escapeVersion).ToString()) throw new HelperError("cancelled", "Escape cancelled this operation");
            if (!req.ContainsKey("clickSequence")) return;
            long sequence;
            if (!long.TryParse(Str(req, "clickSequence"), out sequence) || !mouseEnabled || Interlocked.Read(ref formSequence) != sequence)
                throw new HelperError("cancelled", "Another click in the attempt cancelled this answer");
        }

        static long escapeVersion;
        static IntPtr keyHook;
        static Native.MouseProc keyProc = OnKey;
        static IntPtr OnKey(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0 && (message.ToInt32() == 0x100 || message.ToInt32() == 0x104) && Marshal.ReadInt32(data) == 27) Interlocked.Increment(ref escapeVersion);
            return Native.CallNextHookEx(keyHook, code, message, data);
        }
        static void BeginOperation(Dictionary<string, object> req)
        {
            if (keyHook == IntPtr.Zero)
            {
                using (var ready = new ManualResetEventSlim(false))
                {
                    var thread = new Thread(() => {
                        keyHook = Native.SetWindowsHookEx(13, keyProc, Native.GetModuleHandle(null), 0); ready.Set();
                        if (keyHook == IntPtr.Zero) return;
                        Native.MSG msg; while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { Native.TranslateMessage(ref msg); Native.DispatchMessage(ref msg); }
                    });
                    thread.IsBackground = true; thread.Name = "FloatAI operation cancellation"; thread.Start();
                    if (!ready.Wait(2000) || keyHook == IntPtr.Zero) throw new HelperError("cancel_unavailable", "Windows did not enable Escape cancellation");
                }
            }
            req["escapeVersion"] = Interlocked.Read(ref escapeVersion).ToString();
            GuardClick(req);
        }

        static string[] ClickHits(Dictionary<string, object> req, AutomationElement form)
        {
            if (!req.ContainsKey("clickSequence")) return new string[0];
            GuardClick(req);
            WatchedClick click; lock (mouseLock) click = lastClick;
            if (click == null || !click.Ready || click.FormSequence != Interlocked.Read(ref formSequence) || click.Hits == null || click.Hits.Length == 0 || Native.GetTickCount64() - click.At > 5000)
                throw new HelperError("cancelled", "Click is no longer current");
            var hit = FindRuntime(form, click.Hits[0]);
            if (!hit.Current.BoundingRectangle.Contains(new System.Windows.Point(click.X, click.Y))) throw new HelperError("changed", "Question moved after the click");
            return click.Hits;
        }

        static Dictionary<string, object> TestClick(Dictionary<string, object> req)
        {
            if (Environment.GetEnvironmentVariable("FLOATAI_TEST") != "1") throw new HelperError("bad_command", "Test-only command");
            int x = Int(req, "x", 0), y = Int(req, "y", 0);
            Native.SetCursorPos(x, y);
            if (Bool(req, "moveOnly")) return new Dictionary<string, object> { { "moved", true } };
            if (req.ContainsKey("wheel"))
            {
                var wheel = new Native.INPUT { type = 0, U = new Native.InputUnion { mi = new Native.MOUSEINPUT { dwFlags = 0x0800, mouseData = unchecked((uint)Int(req, "wheel", 0)) } } };
                if (Native.SendInput(1, new [] { wheel }, Marshal.SizeOf(typeof(Native.INPUT))) != 1) throw new HelperError("input_blocked", "Test scroll blocked");
                return new Dictionary<string, object> { { "sent", true } };
            }
            var input = new Native.INPUT { type = 0, U = new Native.InputUnion { mi = new Native.MOUSEINPUT { dwFlags = 0x0002 } } };
            Native.SendInput(1, new [] { input }, Marshal.SizeOf(typeof(Native.INPUT)));
            input.U.mi.dwFlags = 0x0004;
            Native.SendInput(1, new [] { input }, Marshal.SizeOf(typeof(Native.INPUT)));
            return new Dictionary<string, object> { { "clicked", true } };
        }
    }
}
