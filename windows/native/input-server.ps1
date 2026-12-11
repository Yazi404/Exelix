# Exelix input helper: reads one command per line from stdin, answers one line per command.
# Commands: click X Y | type <base64 text> | key <SendKeys code> | pos | activate <title part>
$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  public struct POINT { public int X; public int Y; }
  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  public static IntPtr Find(string part) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (IsWindowVisible(h)) { var t = Title(h); if (t.IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0 && t.IndexOf("Exelix", StringComparison.OrdinalIgnoreCase) < 0) { found = h; return false; } } return true; }, IntPtr.Zero);
    return found;
  }
}
"@
[void][W]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $parts = $line.Split(' ', 2); $out = 'ok'
  try {
    switch ($parts[0]) {
      'click' {
        $a = $parts[1].Split(' ')
        [void][W]::SetCursorPos([int]$a[0], [int]$a[1]); Start-Sleep -Milliseconds 60
        [W]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
        [W]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      }
      'type' {
        $t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
        [System.Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 60
        [System.Windows.Forms.SendKeys]::SendWait('{BACKSPACE}'); Start-Sleep -Milliseconds 40
        $safe = [regex]::Replace($t, '([+^%~(){}\[\]])', '{$1}')
        [System.Windows.Forms.SendKeys]::SendWait($safe)
      }
      'key' { [System.Windows.Forms.SendKeys]::SendWait($parts[1]) }
      'pos' { $p = New-Object W+POINT; [void][W]::GetCursorPos([ref]$p); $out = "$($p.X) $($p.Y)" }
      'activate' {
        $h = [W]::Find($parts[1])
        if ($h -eq [IntPtr]::Zero) { $out = 'none' }
        else {
          if ([W]::IsIconic($h)) { [void][W]::ShowWindow($h, 9) }
          [W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)  # ALT tap lets us take focus
          [void][W]::SetForegroundWindow($h); Start-Sleep -Milliseconds 250
          $out = if ([W]::GetForegroundWindow() -eq $h) { 'ok' } else { 'nofocus' }
        }
      }
      default { $out = 'err unknown command' }
    }
  } catch { $out = 'err ' + $_.Exception.Message.Replace("`n", ' ') }
  [Console]::Out.WriteLine($out); [Console]::Out.Flush()
}
