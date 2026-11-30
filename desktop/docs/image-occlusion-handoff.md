# Image occlusion check: handoff

Date: 2026-11-30. Branch `desktop-reliability`. New file only:
`src/platform/windows/helper/ImageOcclusion.cs` (SHA-256 `091f46edb00774a39d407af7b5755f959c135a6837fa625a3490d2662d87934f`).
No existing file was changed. Not wired in yet: Codex decides where to call it.

Integration note (desktop 0.3.0): the historical handoff above describes the isolated contribution. The method is now
called by the image and marker workflows, alongside the existing before/after geometry check and destination hit
tests. A real desktop regression covers a small foreign window over an image corner. Unknown cloak status is evaluated
only after the window bounds intersect the image, to avoid refusing unrelated windows. Multi-monitor and virtual-desktop
cases listed below still need a separate manual pass.

## API

```csharp
// namespace FloatAI, internal static partial class Program
static void AssertImageUnobscured(IntPtr browserWindow, System.Windows.Rect imageRect)
```

- `browserWindow`: the browser's top-level window (the same `hwnd` that `MoodleForm` checks).
- `imageRect`: UI Automation `BoundingRectangle`, in physical screen pixels. Negative values (monitors left of or above
  the primary one) are fine. The rectangle is rounded outwards to whole pixels.
- Returns normally when the check passes. Otherwise it throws `HelperError` with one of these codes:

| Code | Meaning |
| --- | --- |
| `image_check_unavailable` | The calling thread is not per-monitor DPI aware, or Windows lacks the DPI API. Rectangles would not be comparable. |
| `image_window_unavailable` | The browser window is missing, hidden, minimized, DWM-cloaked, or closed during the check. |
| `image_outside_window` | The image is not fully inside the browser window rectangle. |
| `image_not_on_one_monitor` | The image is not fully on one monitor (`MonitorFromRect` + `rcMonitor`). |
| `image_occluded` | A window above the browser may draw over the image. |
| `image_check_uncertain` | Invalid rectangle, or more than 4096 windows walked (the z-order kept changing). |

Messages are fixed English text. No window title, class name, process name or pixel data is read for the result or
put into messages.

Suggested call: in `MoodleImage`, after the viewport and foreground checks, replace the three `WindowFromPoint` points
with `AssertImageUnobscured(Hwnd(req), r);`. Keep the existing before/after rectangle comparison, which also re-runs
this check.

## How it decides

1. Starting at the browser window, it walks `GetWindow(GW_HWNDPREV)`: every top-level window above it in z-order,
   including topmost windows (taskbar, overlays) and the browser's own popups (select lists, autofill, bubbles).
2. A window is **skipped** only when Windows can say for certain that it draws nothing there:
   - it no longer exists, or it is not `IsWindowVisible`, or it is minimized (`IsIconic`);
   - DWM reports it cloaked (`DWMWA_CLOAKED`: other virtual desktop, suspended app);
   - its bounds do not intersect the image;
   - it has an empty window region (`GetWindowRgnBox` = `NULLREGION`), or its region box does not intersect;
   - it is a layered window with constant alpha 0 (`GetLayeredWindowAttributes`: `LWA_ALPHA`, no `LWA_COLORKEY`,
     alpha 0).
3. **Anything else that intersects is a cover.** This includes:
   - a DWM cloak query that fails;
   - a layered window with per-pixel alpha (`UpdateLayeredWindow`), whose transparency cannot be read;
   - `WS_EX_TRANSPARENT`, which only affects mouse hits, not drawing;
   - a window whose bounds cannot be read.
4. Bounds are the **union** of `GetWindowRect` and `DWMWA_EXTENDED_FRAME_BOUNDS`. The window rectangle includes the
   invisible resize borders where Windows draws the drop shadow, so a window that ends a few pixels next to the image
   also counts. This errs towards refusing.

## What it does not detect

- **Anything drawn inside the browser window itself**: Moodle's fixed navigation bar, cookie banners, page pop-ups,
  sticky headers, a focused element's outline, Chrome UI drawn inside the main window (find bar, download bar,
  permission prompts in the window frame). These are part of the same HWND, so no window API can see them. They need a
  check in the page's accessibility tree, for example that no element with a higher stacking position covers the image.
  That is not done here.
- **The mouse cursor and system overlays not backed by a top-level window** (some game or GPU overlays, screen
  magnifier effects). `desktopCapturer` usually leaves out the cursor; this was not verified here.
- **Time of check versus time of capture.** A window can appear between this check and the screen capture. The caller
  already checks twice (before and after the capture). That narrows the window but does not close it.
- **Shadows larger than the invisible border** of a nearby window may still tint the image edges by a few pixels.

## Expected false refusals

- Always-on-top layered windows with per-pixel alpha that cover the image, even when they look invisible. Examples
  could be a GPU overlay, the sharing border of a video-call app, or a screen recorder. They are refused, because their
  transparency cannot be read.
- The taskbar when the image is behind it, and the browser's own open popups. This is correct: those pixels would be
  captured.

## What was checked

- Compiled together with Codex's current `FloatAIHelper.cs` (SHA-256 `03cf367d…4959`) and `MoodleInteraction.cs`
  (`2a8b6d51…72bf8`). The compiler was the .NET Framework 4.8 `csc.exe`, with the same references and `/warnaserror+`
  as `scripts/build-helper.mjs`, in a temporary folder. It compiled with no warnings and no name clashes. The test
  build was deleted without being run.
- **Not run**: the method has not been executed against real windows. No GUI, browser, helper, Docker or Playwright
  was started. Before relying on it, test:
  1. a small topmost window over each corner and each edge of the image;
  2. a minimized window and a window on another virtual desktop placed over the image;
  3. a maximized browser and a monitor with negative coordinates at 125 % and 150 % scale;
  4. the taskbar overlapping the image;
  5. an open `<select>` popup over the image.
