using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

namespace FloatAI
{
    internal static partial class Native
    {
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
    }
    internal static partial class Program
    {
        static void AddMarkerPositions(Dictionary<string, object> tree)
        {
            var flat = new List<Dictionary<string, object>>(); FlattenNodes(tree, flat);
            Dictionary<string, object> background = null;
            foreach (var n in flat)
            {
                if (Str(n, "cls") == "no") background = null;
                if (HasClass(Str(n, "cls"), "dropbackground")) background = n;
                if (!HasClass(Str(n, "cls"), "marker") || HasClass(Str(n, "cls"), "unneeded") || background == null) continue;
                object br, mr;
                if (!background.TryGetValue("rect", out br) || !n.TryGetValue("rect", out mr) || br == null || mr == null) { n["truncated"] = true; continue; }
                var b = (Dictionary<string, object>)br; var r = (Dictionary<string, object>)mr;
                double width = Convert.ToDouble(b["width"]), height = Convert.ToDouble(b["height"]);
                if (width <= 0 || height <= 0) { n["truncated"] = true; continue; }
                n["markerXY"] = new [] { Math.Round((Convert.ToDouble(r["x"]) - Convert.ToDouble(b["x"])) / width, 4), Math.Round((Convert.ToDouble(r["y"]) - Convert.ToDouble(b["y"])) / height, 4) };
            }
        }
        static Dictionary<string, object>[] MarkerPoints(Dictionary<string, object> a, AutomationElement marker)
        {
            var raw = Json.DeserializeObject(Str(a, "value")) as object[];
            int capacity = HasClass(marker.Current.ClassName, "infinite") ? 5 : int.Parse(NumberClass(marker.Current.ClassName, "dragno"));
            if (raw == null || raw.Length < 1 || raw.Length > Math.Min(capacity, 5)) throw new HelperError("bad_args", "Invalid marker count");
            var points = raw.Cast<Dictionary<string, object>>().ToArray();
            foreach (var point in points)
            {
                double x = Convert.ToDouble(point["x"]), y = Convert.ToDouble(point["y"]);
                if (double.IsNaN(x) || double.IsNaN(y) || x < 0.01 || x > 0.99 || y < 0.01 || y > 0.99) throw new HelperError("bad_args", "Invalid marker position");
            }
            return points;
        }
        static AutomationElement ValidateMarker(AutomationElement form, Dictionary<string, object> a)
        {
            var marker = FindRuntime(form, Str(a, "rid"));
            if (!HasClass(marker.Current.ClassName, "marker") || !HasClass(marker.Current.ClassName, "unneeded") || !marker.Current.IsEnabled) throw new HelperError("changed", "Marker was already placed");
            var segment = DropSegment(form, Str(a, "rid"));
            if (!segment.Any(n => Str(n, "rid") == Str(a, "scope") && HasClass(Str(n, "cls"), "dropbackground"))) throw new HelperError("changed", "Marker background is from another question");
            MarkerPoints(a, marker);
            return marker;
        }
        static System.Windows.Rect VisibleMarkerBackground(AutomationElement form, string rid, IntPtr hwnd)
        {
            var image = FindRuntime(form, rid);
            if (image.Current.ControlType != ControlType.Image || !HasClass(image.Current.ClassName, "dropbackground")) throw new HelperError("unsupported", "No marker background");
            ScrollIntoViewAndSettle(image);
            var r = image.Current.BoundingRectangle;
            var document = TreeWalker.ControlViewWalker.GetParent(form);
            while (document != null && document.Current.ControlType != ControlType.Document) document = TreeWalker.ControlViewWalker.GetParent(document);
            if (r.IsEmpty || image.Current.IsOffscreen || document == null || !document.Current.BoundingRectangle.Contains(r)) throw new HelperError("image_not_visible", "Marker background must fit in the viewport");
            AssertImageUnobscured(hwnd, r);
            // Reject native windows over the background. The exact destination gets a separate UIA check below.
            for (int y = 0; y < 5; y++) for (int x = 0; x < 5; x++)
            {
                var at = new System.Windows.Point(r.Left + 2 + (r.Width - 4) * x / 4, r.Top + 2 + (r.Height - 4) * y / 4);
                if (Native.GetAncestor(Native.WindowFromPoint(new Native.POINT { X = (int)at.X, Y = (int)at.Y }), 2) != hwnd) throw new HelperError("image_occluded", "Marker image is covered");
            }
            return r;
        }
        static void MouseButton(bool down)
        {
            var input = new Native.INPUT { type = 0, U = new Native.InputUnion { mi = new Native.MOUSEINPUT { dwFlags = down ? 0x0002u : 0x0004u, dwExtraInfo = new IntPtr((long)markerInputTag) } } };
            if (Native.SendInput(1, new [] { input }, Marshal.SizeOf(typeof(Native.INPUT))) != 1) throw new HelperError("input_blocked", "Windows blocked marker placement");
        }
        static void DragMarker(IntPtr hwnd, System.Windows.Rect source, System.Windows.Point target, Dictionary<string, object> req)
        {
            if (!WaitModifiersUp(1000)) throw new HelperError("modifiers_held", "Release modifiers");
            var start = new Native.POINT { X = (int)source.Left + 4, Y = (int)source.Top + 4 };
            if (Native.GetAncestor(Native.WindowFromPoint(start), 2) != hwnd) throw new HelperError("image_occluded", "Marker is covered by another window");
            Native.SetCursorPos(start.X, start.Y);
            bool down = false;
            try
            {
                GuardClick(req);
                if (Native.GetForegroundWindow() != hwnd) throw new HelperError("changed", "Browser lost focus");
                MouseButton(true); down = true;
                var expected = start;
                for (int step = 1; step <= 12; step++)
                {
                    GuardClick(req);
                    Native.POINT actual;
                    if (Native.GetForegroundWindow() != hwnd || !Native.GetCursorPos(out actual) || Math.Abs(actual.X - expected.X) > 2 || Math.Abs(actual.Y - expected.Y) > 2)
                        throw new HelperError("cancelled", "Pointer moved during marker placement");
                    expected = new Native.POINT { X = (int)Math.Round(start.X + (target.X - start.X) * step / 12), Y = (int)Math.Round(start.Y + (target.Y - start.Y) * step / 12) };
                    Native.SetCursorPos(expected.X, expected.Y); Thread.Sleep(20);
                }
                GuardClick(req);
                MouseButton(false); down = false; Thread.Sleep(300);
            }
            finally { if (down) MouseButton(false); }
        }
        static void ApplyMarkers(AutomationElement form, Dictionary<string, object> a, Dictionary<string, object> req, Dictionary<string, object> before)
        {
            var marker = ValidateMarker(form, a); var points = MarkerPoints(a, marker);
            string heading = Str(DropSegment(form, Str(a, "rid"))[0], "rid"), choice = NumberClass(marker.Current.ClassName, "choice");
            var reference = VisibleMarkerBackground(form, Str(a, "scope"), Hwnd(req));
            foreach (var point in points)
            {
                GuardClick(req);
                if (StaticDropState(QuestionTree(form)) != StaticDropState(before)) throw new HelperError("changed", "Question changed during marker placement");
                var rect = VisibleMarkerBackground(form, Str(a, "scope"), Hwnd(req));
                if (rect != reference) throw new HelperError("changed", "Marker image moved");
                var available = DropSegment(form, heading).Where(n => HasClass(Str(n, "cls"), "marker") && HasClass(Str(n, "cls"), "unneeded") && !HasClass(Str(n, "cls"), "dragplaceholder") && NumberClass(Str(n, "cls"), "choice") == choice).ToArray();
                if (available.Length != 1) throw new HelperError("changed", "No unambiguous unused marker");
                marker = FindRuntime(form, Str(available[0], "rid"));
                var source = marker.Current.BoundingRectangle;
                double left = reference.Left + Convert.ToDouble(point["x"]) * reference.Width, top = reference.Top + Convert.ToDouble(point["y"]) * reference.Height;
                // The page has just redrawn the previous marker, so Chrome's hit test answer comes back later than on an
                // idle page (see SettledHitTest): a longer wait and three equal answers.
                var targetHit = SettledHitTest(new System.Windows.Point(left + 4, top + 4), 300, 50, 3);
                bool onImage = false;
                for (int depth = 0; targetHit != null && depth < 8; depth++, targetHit = TreeWalker.ControlViewWalker.GetParent(targetHit))
                    if (RuntimeId(targetHit) == Str(a, "scope")) { onImage = true; break; }
                if (!onImage) throw new HelperError("image_occluded", "Marker destination is covered by page content or another marker");
                DragMarker(Hwnd(req), source, new System.Windows.Point(left + 4, top + 4), req);
                var placed = DropSegment(form, heading).Where(n => HasClass(Str(n, "cls"), "marker") && !HasClass(Str(n, "cls"), "unneeded") && !HasClass(Str(n, "cls"), "dragplaceholder") && NumberClass(Str(n, "cls"), "choice") == choice)
                    .Select(n => FindRuntime(form, Str(n, "rid"))).Any(e => Math.Abs(e.Current.BoundingRectangle.Left - left) <= 3 && Math.Abs(e.Current.BoundingRectangle.Top - top) <= 3);
                if (!placed) throw new HelperError("unverified", "Marker position was not confirmed");
            }
        }
    }
}
