// UI Automation client. All input is data delivered over this helper's stdin.
export const automationScript = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
function Return-Result([object[]]$Rows) {
  $reply=@{ok=$true;rows=@($Rows)}
  [Console]::WriteLine(($reply|ConvertTo-Json -Compress -Depth 6))
  exit 0
}
function Stop-Request([string]$Code) {
  [Console]::WriteLine((@{ok=$false;code=$Code}|ConvertTo-Json -Compress))
  exit 0
}
function Short-Label([string]$Label, [int]$Max) {
  $text=($Label -replace '[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]',' ').Trim()
  if ($text.Length -gt $Max) {return $text.Substring(0,$Max)}
  return $text
}
function Protect-Id([string]$Text) {
  $hash=[Security.Cryptography.SHA256]::Create()
  try {return [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))}
  finally {$hash.Dispose()}
}
function Control-State($ops) {
  if ($ops.expand) {return $ops.expand.Current.ExpandCollapseState.ToString()}
  if ($ops.collapse) {return $ops.collapse.Current.ExpandCollapseState.ToString()}
  if ($ops.toggle) {return $ops.toggle.Current.ToggleState.ToString()}
  if ($ops.select) {if ($ops.select.Current.IsSelected) {return 'Selected'} else {return 'Unselected'}}
  return ''
}
try {
  $q=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
  # Initialize the automation client before registering Microsoft's Win32
  # providers. Otherwise classic controls may appear as anonymous panes.
  $null=[Windows.Automation.AutomationElement]::RootElement
  try {
    Add-Type -AssemblyName UIAutomationClientsideProviders
    [Windows.Automation.ClientSettings]::RegisterClientSideProviders([UIAutomationClientsideProviders.UIAutomationClientSideProviders]::ClientSideProviderDescriptionTable)
  } catch {}
  $here=[Diagnostics.Process]::GetCurrentProcess().SessionId
  $windows=[Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)
  $rows=[Collections.Generic.List[object]]::new()
  $win=$null
  foreach ($element in $windows) {
    try {
      $c=$element.Current
      if ($c.NativeWindowHandle -eq 0 -or $c.IsOffscreen -or -not $c.IsEnabled -or $c.IsPassword) {continue}
      $p=[Diagnostics.Process]::GetProcessById($c.ProcessId)
      $app=$p.ProcessName.ToLowerInvariant()
      if ($p.SessionId -ne $here) {continue}
      if ($q.op -eq 'list') {
        if ($q.broad -ne $true -and $q.apps -cnotcontains $app) {continue}
        if ($q.broad -and $app -match '^(cmd|pwsh|powershell|consent|mmc|taskmgr|explorer|conhost|regedit|windowsterminal|credentialuibroker)$') {continue}
      } elseif ($app -cne $q.app) {continue}
      $title=Short-Label $c.Name 140
      if (-not $title) {continue}
      $id=Protect-Id (@($c.ProcessId,$p.StartTime.ToFileTimeUtc(),$c.NativeWindowHandle,($element.GetRuntimeId()-join '.'),$app,$c.Name) -join '|')
      if ($q.op -eq 'list') {
        $rows.Add(@{app=$app;title=$title;identity=$id})
        if ($rows.Count -ge 32) {break}
      } elseif ($id -ceq $q.identity -and $title -ceq $q.title) {
        $win=$element
        $appId=$c.ProcessId
        $fullTitle=$c.Name
        break
      }
    }catch{continue}
  }
  if ($q.op -eq 'list') {Return-Result $rows.ToArray()}
  if ($null -eq $win -or $q.op -notin @('inspect','act','preview','view','click')) {Stop-Request 'changed'}

  if ($q.op -in @('preview','view','click')) {
    # Only the selected client area, never the desktop DC.
    try {
      $lock=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::IsPasswordProperty,$true)
      if ($null -ne $win.FindFirst([Windows.Automation.TreeScope]::Descendants,$lock)) {Stop-Request 'private'}
      Add-Type -AssemblyName System.Drawing
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WindowView {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetWindowDpiAwarenessContext(IntPtr target);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr target,out Rect rect);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Input {
    public uint type; public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] public struct Mouse {
    public int dx,dy; public uint data,flags,time; public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] public struct LastInput { public uint size,time; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput data);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr w, ref Point point);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint flags);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] data, int size);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  public static uint InputStamp() {
    var info=new LastInput {size=8};
    if(!GetLastInputInfo(ref info)) throw new InvalidOperationException();
    return info.time;
  }
  public static bool Idle() {
    uint elapsed=unchecked(GetTickCount()-InputStamp());
    if(elapsed<700 || elapsed>Int32.MaxValue) return false;
    foreach(int k in new int[]{1,2,4,16,17,18,91,92}) if(GetAsyncKeyState(k)<0) return false;
    return true;
  }
  public static bool SameWindow(IntPtr w,Point pt,uint pid) {
    uint owner;
    IntPtr child=WindowFromPoint(pt);
    return w==GetForegroundWindow() && GetAncestor(child,2)==w && GetWindowThreadProcessId(child,out owner)!=0 && owner==pid;
  }
  public static bool Click(IntPtr w,int x,int y,uint pid,int width,int height) {
    Rect r; Point actual;
    var pt=new Point{X=x,Y=y};
    if(!Idle() || x<0 || y<0 || x>=width || y>=height || !GetClientRect(w,out r) || r.Right!=width || r.Bottom!=height ||
       !ClientToScreen(w,ref pt) || !SameWindow(w,pt,pid) || !SetCursorPos(pt.X,pt.Y)) return false;
    if(!GetCursorPos(out actual) || actual.X!=pt.X || actual.Y!=pt.Y || !SameWindow(w,actual,pid))return false;
    Input[] clicks={new Input{mouse=new Mouse{flags=2}},new Input{mouse=new Mouse{flags=4}}};
    return SendInput(2,clicks,Marshal.SizeOf(typeof(Input)))==2;
  }
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr target,IntPtr dc,uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr target,out uint pid);
}
"@
      $handle=[IntPtr]$win.Current.NativeWindowHandle
      if ($q.op -eq 'click' -and [WindowView]::GetForegroundWindow() -ne $handle) {
        $front=[Windows.Automation.AutomationElement]::FromHandle([WindowView]::GetForegroundWindow())
        if (-not [WindowView]::Idle() -or $front.Current.Name -notmatch 'Relaydesk' -or -not [WindowView]::SetForegroundWindow($handle)) {Stop-Request 'focus'}
        Start-Sleep -Milliseconds 260
      }
      # Match the application's DPI mode before measuring and painting it.
      try {$null=[WindowView]::SetThreadDpiAwarenessContext([WindowView]::GetWindowDpiAwarenessContext($handle))} catch {}
      $rect=New-Object WindowView+Rect
      $ownerId=[uint32]0
      $null=[WindowView]::GetWindowThreadProcessId($handle,[ref]$ownerId)
      if ($ownerId -ne $appId -or -not [WindowView]::GetClientRect($handle,[ref]$rect)) {Stop-Request 'changed'}
      $w=$rect.Right; $h=$rect.Bottom
      if ($w -lt 8 -or $h -lt 8 -or $w -gt 8192 -or $h -gt 8192 -or $w*$h -gt 24000000) {Stop-Request 'preview'}
      $frame=[Drawing.Bitmap]::new($w,$h)
      $g=[Drawing.Graphics]::FromImage($frame)
      try {
        $dc=$g.GetHdc()
        try {$ok=[WindowView]::PrintWindow($handle,$dc,3)} finally {$g.ReleaseHdc($dc)}
      } finally {$g.Dispose()}
      $null=[WindowView]::GetWindowThreadProcessId($handle,[ref]$ownerId)
      if (-not $ok) {Stop-Request 'preview'}
      if ($ownerId -ne $appId -or $win.Current.Name -cne $fullTitle -or $win.Current.IsOffscreen -or $null -ne $win.FindFirst([Windows.Automation.TreeScope]::Descendants,$lock)) {Stop-Request 'changed'}
      $scale=[Math]::Min(1.0,1600.0/[Math]::Max($w,$h))
      $view=[Drawing.Bitmap]::new($frame,[int]($w*$scale),[int]($h*$scale))
      $frame.Dispose()
      $stream=[IO.MemoryStream]::new()
      $vw=$view.Width; $vh=$view.Height
      $view.Save($stream,[Drawing.Imaging.ImageFormat]::Jpeg)
      $view.Dispose()
      if ($stream.Length -gt 1800000) {Stop-Request 'preview'}
      $encoded=[Convert]::ToBase64String($stream.ToArray())
      $stream.Dispose()
      if($q.op -eq 'preview'){Return-Result @($encoded)}
      # Invalidate the frame when the user intervenes, even if the pixels
      # subsequently match again and the short idle check has elapsed.
      $stamp=Protect-Id ($encoded+'|'+[WindowView]::InputStamp())
      if($q.op -eq 'view'){Return-Result @(@{image=$encoded;w=$vw;h=$vh;width=$w;height=$h;stamp=$stamp})}
      if($q.stamp -cne $stamp -or $q.width -ne $w -or $q.height -ne $h){Stop-Request 'stale'}
      $cx=[int][Math]::Floor(($q.x+0.5)*$w/$vw)
      $cy=[int][Math]::Floor(($q.y+0.5)*$h/$vh)
      if($cx -lt 0 -or $cx -ge $w -or $cy -lt 0 -or $cy -ge $h -or [WindowView]::GetForegroundWindow() -ne $handle){Stop-Request 'focus'}
      $pt=[WindowView+Point]::new()
      $pt.X=$cx; $pt.Y=$cy
      $root=[Windows.Automation.AutomationElement]::FromHandle($handle)
      if($root.Current.Name -cne $fullTitle -or -not $root.Current.IsEnabled -or $root.Current.IsOffscreen){Stop-Request 'changed'}
      if(-not [WindowView]::ClientToScreen($handle,[ref]$pt)){Stop-Request 'focus'}
      $hit=[Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($pt.X,$pt.Y))
      if(-not $hit -or $hit.Current.ProcessId -ne $appId -or $hit.Current.IsPassword -or -not $hit.Current.IsEnabled -or $hit.Current.Name -match 'password|credential|verify|sign in|sign out|delete|transfer|checkout|purchase|submit|send|allow|permission|登录|验证码|密码|口令|删除|购买|付款|支付|提交|转账|发送|允许|授权|管理员|执行下载|烧录|下载到设备|运行CPU'){Stop-Request 'private'}
      if(-not [WindowView]::Click($handle,$cx,$cy,$appId,$w,$h)){Stop-Request 'focus'}
      Return-Result @(@{clicked=$true;method='Windows SendInput'})
    } catch {Stop-Request 'preview'}
  }
  $walker=[Windows.Automation.TreeWalker]::ControlViewWalker
  $queue=[Collections.Queue]::new()
  $queue.Enqueue($win)
  $steps=0
  while ($queue.Count -gt 0 -and $steps -lt 350 -and $rows.Count -lt 96) {
    $parent=$queue.Dequeue()
    try {$child=$walker.GetFirstChild($parent)} catch {continue}
    while ($null -ne $child -and $steps -lt 350 -and $rows.Count -lt 96) {
      $steps++
      $el=$child
      try {$child=$walker.GetNextSibling($el)} catch {$child=$null}
      try {
        $c=$el.Current
        if ($c.ProcessId -ne $appId -or $c.IsPassword -or $c.IsOffscreen -or $c.ControlType -eq [Windows.Automation.ControlType]::Window) {continue}
        $kind=$c.ControlType.ProgrammaticName -replace '^ControlType\.',''
        if ($kind -notin @('Edit','Document','Password','TitleBar')) {$queue.Enqueue($el)}
        if ($kind -notin @('Button','CheckBox','RadioButton','ComboBox','TabItem','ListItem','Text','Edit','Document','Hyperlink','MenuItem','SplitButton','TreeItem')) {continue}
        $label=Short-Label $c.Name 130
        if ($label -match 'password|passcode|credential|verification code|secret|token|密码|验证码|登录|口令|密钥|转账|付款|支付|购买|删除|关闭|退出') {continue}
        if (-not $label -and $c.AutomationId -match '^[a-zA-Z0-9_-]{1,54}$') {$label=$c.AutomationId}
        $ops=@{}
        $pat=$null
        if ($c.IsEnabled -and $kind -in @('Button','CheckBox','RadioButton','TabItem','ListItem','SplitButton','MenuItem','TreeItem') -and $label) {
          if ($el.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pat)) {$ops.invoke=$pat}
          if ($el.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$pat)) {$ops.toggle=$pat}
          if ($el.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pat)) {$ops.select=$pat}
        }
        if ($c.IsEnabled -and $label -and $kind -in @('ComboBox','MenuItem','TreeItem','SplitButton') -and $el.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$pat)) {
          if ($pat.Current.ExpandCollapseState.ToString() -eq 'Collapsed') {$ops.expand=$pat}
          if ($pat.Current.ExpandCollapseState.ToString() -in @('Expanded','PartiallyExpanded')) {$ops.collapse=$pat}
        }
        if ($c.IsEnabled -and $kind -in @('Edit','Document') -and $el.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pat)) {
          if (-not $pat.Current.IsReadOnly -and [string]::IsNullOrEmpty($pat.Current.Value)) {$ops.setValue=$pat}
        }
        if (-not $label -and $ops.Count -eq 0) {continue}
        $state=Control-State $ops
        $key=Protect-Id (@($id,($el.GetRuntimeId()-join '.'),$c.AutomationId,$kind,$c.Name,$c.IsEnabled,$state) -join '|')
        if ($q.op -eq 'inspect') {
          $rows.Add(@{identity=$key;role=$kind;label=$label;state=$state;actions=@($ops.Keys);password=$false;visible=$true})
          continue
        }
        if ($key -cne $q.control -or -not $ops.ContainsKey($q.action)) {continue}
      } catch {continue}
      # Resolve once more immediately before acting. Never send global input,
      # use the clipboard or activate another application to complete a request.
      $verify=$el.Current
      $again=Protect-Id (@($id,($el.GetRuntimeId()-join '.'),$verify.AutomationId,($verify.ControlType.ProgrammaticName -replace '^ControlType\.',''),$verify.Name,$verify.IsEnabled,(Control-State $ops)) -join '|')
      if ($again -cne $key -or $win.Current.Name -cne $fullTitle -or $win.Current.IsOffscreen -or -not $win.Current.IsEnabled -or $verify.IsOffscreen -or $verify.IsPassword -or -not $verify.IsEnabled -or $verify.ProcessId -ne $appId) {Stop-Request 'changed'}
      try {
        # Never retry an action. Only poll a property that the action changed.
        switch -CaseSensitive ($q.action) {
          'invoke' {$ops.invoke.Invoke(); Return-Result @()}
          'toggle' {$before=$ops.toggle.Current.ToggleState; $ops.toggle.Toggle()}
          'select' {$ops.select.Select()}
          'expand' {$ops.expand.Expand()}
          'collapse' {$ops.collapse.Collapse()}
          'setValue' {
            if ($ops.setValue.Current.IsReadOnly -or -not [string]::IsNullOrEmpty($ops.setValue.Current.Value)) {Stop-Request 'changed'}
            $ops.setValue.SetValue([string]$q.value)
          }
          default {Stop-Request 'changed'}
        }
        $stable=0
        for ($i=0;$i -lt 19;$i++) {
          [Threading.Thread]::Sleep(65)
          $confirmed=$false
          if ($q.action -ceq 'toggle') {$confirmed=($ops.toggle.Current.ToggleState -ne $before)}
          if ($q.action -ceq 'expand') {$confirmed=($ops.expand.Current.ExpandCollapseState.ToString() -in @('Expanded','PartiallyExpanded'))}
          if ($q.action -ceq 'collapse') {$confirmed=($ops.collapse.Current.ExpandCollapseState.ToString() -eq 'Collapsed')}
          if ($q.action -ceq 'select') {$confirmed=$ops.select.Current.IsSelected}
          if ($q.action -ceq 'setValue') {$confirmed=[string]::Equals([string]$ops.setValue.Current.Value,[string]$q.value,[StringComparison]::Ordinal)}
          if ($confirmed) {$stable++} else {$stable=0}
          if ($stable -ge 3) {Return-Result @()}
        }
      } catch {Stop-Request 'unverified'}
      Stop-Request 'unverified'
    }
  }
  if ($q.op -eq 'inspect') {Return-Result $rows.ToArray()}
  Stop-Request 'changed'
} catch {Stop-Request 'unavailable'}
`
