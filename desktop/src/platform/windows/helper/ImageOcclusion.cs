// Checks that no other top-level window covers a question image before FloatAI captures it from the screen.
// C# 5, .NET Framework 4.8, no extra references. Declarations live in their own class so they cannot clash with Native.
using System;
using System.Runtime.InteropServices;

namespace FloatAI
{
    internal static class OcclusionApi
    {
        public const uint GW_HWNDPREV = 3;
        public const int GWL_EXSTYLE = -20;
        public const long WS_EX_LAYERED = 0x00080000;
        public const uint LWA_COLORKEY = 0x1, LWA_ALPHA = 0x2;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
        public const int NULLREGION = 1, ERROR = 0;
        public const uint MONITOR_DEFAULTTONULL = 0;
        public const int DPI_AWARENESS_PER_MONITOR_AWARE = 2;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int index);
        [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
        [DllImport("user32.dll")] public static extern int GetWindowRgnBox(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern IntPtr MonitorFromRect(ref RECT r, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
        [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
        [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out RECT value, int size);
    }

    internal static partial class Program
    {
        /// Most top-level windows the check walks above the browser. More than this means the z-order kept changing.
        const int OcclusionMaxWindows = 4096;

        /// <summary>
        /// Throws a HelperError unless <paramref name="imageRect"/> (physical screen pixels, may be negative) lies on one
        /// monitor, inside the visible browser window, and no visible top-level window above the browser in z-order
        /// intersects it. When a window's visibility or transparency cannot be determined, it counts as covering.
        /// Elements inside the browser window itself (page overlays, fixed headers, browser bubbles drawn in the same
        /// window) are not detected. Never logs titles, classes or pixels.
        /// Error codes: image_check_unavailable, image_window_unavailable, image_outside_window, image_not_on_one_monitor,
        /// image_occluded, image_check_uncertain.
        /// </summary>
        static void AssertImageUnobscured(IntPtr browserWindow, System.Windows.Rect imageRect)
        {
            if (imageRect.IsEmpty || double.IsNaN(imageRect.X) || double.IsNaN(imageRect.Y) || double.IsInfinity(imageRect.Width) || double.IsInfinity(imageRect.Height) || imageRect.Width < 1 || imageRect.Height < 1)
                throw new HelperError("image_check_uncertain", "Image rectangle is empty or invalid");

            // Window rectangles are compared with UI Automation rectangles; both must be physical pixels. That holds only for
            // a per-monitor DPI aware thread; otherwise Windows scales window rectangles and the comparison is meaningless.
            try
            {
                if (OcclusionApi.GetAwarenessFromDpiAwarenessContext(OcclusionApi.GetThreadDpiAwarenessContext()) != OcclusionApi.DPI_AWARENESS_PER_MONITOR_AWARE)
                    throw new HelperError("image_check_unavailable", "Helper is not per-monitor DPI aware");
            }
            catch (EntryPointNotFoundException) { throw new HelperError("image_check_unavailable", "Windows version lacks DPI awareness APIs"); }

            if (browserWindow == IntPtr.Zero || !OcclusionApi.IsWindow(browserWindow) || !OcclusionApi.IsWindowVisible(browserWindow) || OcclusionApi.IsIconic(browserWindow) || IsCloaked(browserWindow) != 0)
                throw new HelperError("image_window_unavailable", "Browser window is missing, hidden, minimized or cloaked");

            // Whole pixels that the capture can touch: round outwards.
            var image = new OcclusionApi.RECT
            {
                Left = (int)Math.Floor(imageRect.Left), Top = (int)Math.Floor(imageRect.Top),
                Right = (int)Math.Ceiling(imageRect.Right), Bottom = (int)Math.Ceiling(imageRect.Bottom),
            };

            OcclusionApi.RECT browser;
            if (!VisibleBounds(browserWindow, out browser) || !Contains(browser, image))
                throw new HelperError("image_outside_window", "Image is not fully inside the browser window");

            IntPtr monitor = OcclusionApi.MonitorFromRect(ref image, OcclusionApi.MONITOR_DEFAULTTONULL);
            var info = new OcclusionApi.MONITORINFO { cbSize = Marshal.SizeOf(typeof(OcclusionApi.MONITORINFO)) };
            if (monitor == IntPtr.Zero || !OcclusionApi.GetMonitorInfo(monitor, ref info) || !Contains(info.rcMonitor, image))
                throw new HelperError("image_not_on_one_monitor", "Image must lie fully on one monitor");

            // Windows above the browser, nearest first. GetWindow(GW_HWNDPREV) walks the z-order upwards among top-level
            // windows, including topmost ones (taskbar, overlays) and the browser's own popups.
            IntPtr h = browserWindow;
            for (int i = 0; ; i++)
            {
                if (i >= OcclusionMaxWindows) throw new HelperError("image_check_uncertain", "Window order changed during the check");
                h = OcclusionApi.GetWindow(h, OcclusionApi.GW_HWNDPREV);
                if (h == IntPtr.Zero)
                {
                    // End of the list, or the window we stood on disappeared. The browser must still exist for the result to count.
                    if (!OcclusionApi.IsWindow(browserWindow)) throw new HelperError("image_window_unavailable", "Browser window closed during the check");
                    return;
                }
                if (Covers(h, image)) throw new HelperError("image_occluded", "Image is covered by another window");
            }
        }

        /// True when the window may draw over the image rectangle. Unknown states count as covering.
        static bool Covers(IntPtr h, OcclusionApi.RECT image)
        {
            if (!OcclusionApi.IsWindow(h)) return false;            // gone: it no longer draws
            if (!OcclusionApi.IsWindowVisible(h)) return false;     // WS_VISIBLE off: not drawn
            if (OcclusionApi.IsIconic(h)) return false;             // minimized top-level windows are not drawn on the desktop
            int cloaked = IsCloaked(h);
            if (cloaked > 0) return false;                          // DWM does not compose it (other virtual desktop, suspended app)
            OcclusionApi.RECT r;
            if (!VisibleBounds(h, out r)) return true;
            if (!Intersects(r, image)) return false;
            if (cloaked < 0) return true;                           // Unknown cloak matters only when bounds intersect.

            // A region can restrict what the window draws. An empty region draws nothing; otherwise use its bounding box.
            OcclusionApi.RECT box;
            int kind = OcclusionApi.GetWindowRgnBox(h, out box);
            if (kind == OcclusionApi.NULLREGION) return false;
            if (kind != OcclusionApi.ERROR)
            {
                OcclusionApi.RECT wr;
                if (!OcclusionApi.GetWindowRect(h, out wr)) return true;
                var drawn = new OcclusionApi.RECT { Left = wr.Left + box.Left, Top = wr.Top + box.Top, Right = wr.Left + box.Right, Bottom = wr.Top + box.Bottom };
                if (!Intersects(drawn, image)) return false;
            }

            // Fully transparent only when a layered window uses a constant alpha of 0 (SetLayeredWindowAttributes).
            // Per-pixel alpha (UpdateLayeredWindow) cannot be read: such a window counts as covering.
            long ex = OcclusionApi.GetWindowLongPtr(h, OcclusionApi.GWL_EXSTYLE).ToInt64();
            if ((ex & OcclusionApi.WS_EX_LAYERED) != 0)
            {
                uint key, flags; byte alpha;
                if (OcclusionApi.GetLayeredWindowAttributes(h, out key, out alpha, out flags) && (flags & OcclusionApi.LWA_ALPHA) != 0 && (flags & OcclusionApi.LWA_COLORKEY) == 0 && alpha == 0)
                    return false;
            }
            return true;
        }

        /// 1 cloaked, 0 not cloaked, -1 unknown.
        static int IsCloaked(IntPtr h)
        {
            int value;
            try
            {
                if (OcclusionApi.DwmGetWindowAttribute(h, OcclusionApi.DWMWA_CLOAKED, out value, 4) != 0) return -1;
            }
            catch (DllNotFoundException) { return -1; }
            return value != 0 ? 1 : 0;
        }

        /// The union of the window rectangle and the DWM frame bounds, in physical pixels. The window rectangle includes the
        /// invisible resize borders where Windows draws the drop shadow; using the larger box errs towards refusing.
        static bool VisibleBounds(IntPtr h, out OcclusionApi.RECT r)
        {
            OcclusionApi.RECT wr, fr;
            bool haveWindow = OcclusionApi.GetWindowRect(h, out wr);
            bool haveFrame = false;
            try { haveFrame = OcclusionApi.DwmGetWindowAttribute(h, OcclusionApi.DWMWA_EXTENDED_FRAME_BOUNDS, out fr, Marshal.SizeOf(typeof(OcclusionApi.RECT))) == 0; }
            catch (DllNotFoundException) { fr = new OcclusionApi.RECT(); }
            if (!haveWindow && !haveFrame) { r = new OcclusionApi.RECT(); return false; }
            if (!haveFrame) { r = wr; return true; }
            if (!haveWindow) { r = fr; return true; }
            r = new OcclusionApi.RECT { Left = Math.Min(wr.Left, fr.Left), Top = Math.Min(wr.Top, fr.Top), Right = Math.Max(wr.Right, fr.Right), Bottom = Math.Max(wr.Bottom, fr.Bottom) };
            return true;
        }

        static bool Intersects(OcclusionApi.RECT a, OcclusionApi.RECT b)
        {
            return a.Left < b.Right && b.Left < a.Right && a.Top < b.Bottom && b.Top < a.Bottom && a.Right > a.Left && a.Bottom > a.Top;
        }

        static bool Contains(OcclusionApi.RECT outer, OcclusionApi.RECT inner)
        {
            return inner.Left >= outer.Left && inner.Top >= outer.Top && inner.Right <= outer.Right && inner.Bottom <= outer.Bottom;
        }
    }
}
