using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Per-process Windows Restart Manager support, enabled from the owner's
// tray menu only. The fixed command line contains no grants or launch URLs.
internal static class UpdateRestart {
  internal const string Argument = "--resume-owner-after-update";
  const uint NoCrash = 1, NoHang = 2;
  const int NotRegistered = unchecked((int)0x80070490);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern int RegisterApplicationRestart(string command, uint flags);
  [DllImport("kernel32.dll", ExactSpelling=true)]
  static extern int UnregisterApplicationRestart();
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  static extern int GetApplicationRestartSettings(IntPtr handle, StringBuilder cmd, ref uint size, out uint flags);

  internal static bool AvailableProfile() {
    // A custom data root or tunnel may exist only in the original shell.
    foreach(string name in new[]{"RELAYDESK_HOME","RELAYDESK_ORIGIN","RELAYDESK_CLOUDFLARED"})
      if(!String.IsNullOrEmpty(Environment.GetEnvironmentVariable(name)))return false;
    return true;
  }
  internal static ProcessStartInfo Owner(string runtime) {
    var dir=new DirectoryInfo(runtime);
    if(!String.Equals(dir.Name,"runtime",StringComparison.OrdinalIgnoreCase)||dir.Parent==null||
       File.Exists(Path.Combine(dir.FullName,"client-only"))) return null;
    string root=dir.Parent.FullName;
    string exe=Path.Combine(root,"主机工作台.exe");
    if(!File.Exists(exe)||!File.Exists(Path.Combine(root,"server","owner-session.mjs"))||
       !File.Exists(Path.Combine(root,"scripts","launch.mjs"))||
       !File.Exists(Path.Combine(dir.FullName,"node.exe"))) return null;
    return new ProcessStartInfo(exe,"--no-open"){
      UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=root
    };
  }
  // Return null if the OS cannot confirm the requested setting.
  internal static bool? Registered() {
    uint size=1024, flags;
    var args=new StringBuilder((int)size);
    using(var process=Process.GetCurrentProcess()){
      int result=GetApplicationRestartSettings(process.Handle,args,ref size,out flags);
      if(result==NotRegistered)return false;
      if(result==0 && args.ToString()==Argument && flags==(NoCrash|NoHang))return true;
      return null;
    }
  }
  internal static bool Change(bool enabled) {
    if(enabled) {
      if(RegisterApplicationRestart(Argument,NoCrash|NoHang)!=0)return false;
      if(Registered()==true)return true;
      UnregisterApplicationRestart();
      return false;
    }
    return UnregisterApplicationRestart()==0 && Registered()==false;
  }
  internal static bool Resume(string[] args) {
    if(args.Length!=1 || args[0]!=Argument || !AvailableProfile())return false;
    var start=Owner(AppDomain.CurrentDomain.BaseDirectory);
    if(start==null)return false;
    using(var p=Process.Start(start))return p!=null && p.WaitForExit(78000) && p.ExitCode==0;
  }
}

// The parent pipe carries status, three counts and local lifecycle signals.
// It receives no credentials, project paths, invitations or task contents.
public sealed class RelaydeskTray : ApplicationContext {
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  readonly NotifyIcon icon = new NotifyIcon();
  readonly ContextMenuStrip menu = new ContextMenuStrip();
  readonly ToolStripMenuItem status = new ToolStripMenuItem();
  readonly ToolStripMenuItem line = new ToolStripMenuItem();
  readonly ToolStripMenuItem devices = new ToolStripMenuItem();
  readonly ToolStripMenuItem restart = new ToolStripMenuItem();
  readonly Control dispatcher = new Control();
  readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
  DateTime last = DateTime.UtcNow;
  DateTime clicked = DateTime.MinValue;
  string current;
  Icon picture;
  bool supported;
  const string RestartLabel="更新重启后恢复主机";

  void SetRecovery(bool enable) {
    try {
      if(UpdateRestart.Change(enable)){
        restart.Checked=enable;
        restart.Text=RestartLabel+(enable?" · 已开启一次":"");
        return;
      }
    }catch{}
    MessageBox.Show("Windows 未能确认恢复设置。请退出并重新启动主机工作台，检查托盘状态。",
      "Relaydesk 主机工作台",MessageBoxButtons.OK,MessageBoxIcon.Warning);
  }
  void ToggleRecovery() {
    if(restart.Checked){SetRecovery(false);return;}
    if(!supported || !restart.Enabled)return;
    if(MessageBox.Show("仅本次运行有效。若系统更新程序支持恢复应用，重新登录 Windows 后将尝试启动主机服务。已授权设备可重新连接。\n\n不会重放任务或生成新邀请。普通开关机或强制断电后，请手动启动主机工作台。\n\n允许本次恢复吗？",
      "Relaydesk · "+RestartLabel,MessageBoxButtons.YesNo,MessageBoxIcon.Question,
      MessageBoxDefaultButton.Button2)==DialogResult.Yes && restart.Enabled)SetRecovery(true);
  }

  public static Icon Draw(Color badge) {
    using (Bitmap bmp = new Bitmap(48,48))
    using (Graphics g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.Clear(Color.Transparent);
      using (var dark = new SolidBrush(Color.FromArgb(28,36,54)))
      using (var marker = new SolidBrush(badge))
      using (var blue = new SolidBrush(Color.FromArgb(129,184,255))) {
        g.FillEllipse(dark,0,0,46,46);
        g.FillPolygon(Brushes.White, new Point[]{new Point(5,16),new Point(23,6),new Point(41,16),new Point(34,20),new Point(23,14),new Point(12,20)});
        g.FillPolygon(Brushes.White, new Point[]{new Point(6,21),new Point(23,30),new Point(40,21),new Point(40,29),new Point(23,39),new Point(6,29)});
        g.FillPolygon(blue, new Point[]{new Point(15,22),new Point(23,17),new Point(31,22),new Point(23,26)});
        g.FillEllipse(dark,26,26,22,22);
        g.FillEllipse(marker,29,29,17,17);
      }
      IntPtr h = bmp.GetHicon();
      try { using(Icon image=Icon.FromHandle(h)) return (Icon)image.Clone(); }
      finally {DestroyIcon(h);}
    }
  }
  void Command(string action) {
    if(action=="open"){
      if ((DateTime.UtcNow - clicked).TotalMilliseconds < 800) return;
      clicked=DateTime.UtcNow;
    }
    Console.WriteLine(action);
    Console.Out.Flush();
  }
  void ShowState(string raw) {
    last=DateTime.UtcNow;
    if(raw==current)return;
    string[] values=raw.Split(' ');
    int online,running,pending;
    if(values.Length!=4 || !int.TryParse(values[1],out online) || !int.TryParse(values[2],out running) || !int.TryParse(values[3],out pending))return;
    string state=values[0], title, path;
    Color color;
    switch (state) {
      case "ready": title="Codex 已连接";path="远程入口在线";color=Color.FromArgb(33,215,135);break;
      case "idle": title="Codex 待机";path="远程入口在线 · 连接时唤醒";color=Color.FromArgb(86,170,255);break;
      case "local": title="Codex 已连接";path="远程入口未连接";color=Color.Orange;break;
      case "offline": title="Codex 未就绪";path="请检查主机登录或网络";color=Color.Tomato;break;
      case "stale": title="主机无响应";path="正在等待后台服务";color=Color.Tomato;break;
      default: title="正在检查连接";path="正在连接主机服务";color=Color.Silver;break;
    }
    status.Text="Relaydesk  ·  "+title;
    restart.Enabled=supported && (restart.Checked||state=="ready"||state=="idle");
    line.Text=path;
    devices.Text=online+" 台在线  ·  "+running+" 项运行"+(pending>0?"  ·  "+pending+" 待确认":"");
    Icon previous=picture;
    picture=Draw(color);
    icon.Icon=picture;
    icon.Text=("Relaydesk · "+title+"\n"+path+"\n"+devices.Text).Substring(0,Math.Min(62,("Relaydesk · "+title+"\n"+path+"\n"+devices.Text).Length));
    icon.Visible=true;
    if(previous!=null)previous.Dispose();
    current=raw;
    Command("visible "+raw);
  }
  void ReadPipe() {
    try {
      string next;
      while((next=Console.ReadLine())!=null) {
        if(next=="quit")break;
        if(next=="cancel-recovery"){
          dispatcher.BeginInvoke(new Action(()=>{if(restart.Checked)SetRecovery(false);}));
          continue;
        }
        string state=next;
        dispatcher.BeginInvoke(new Action(()=>ShowState(state)));
      }
    } catch {}
    try{dispatcher.BeginInvoke(new Action(()=>ExitThread()));}catch{}
  }
  RelaydeskTray() {
    IntPtr handle=dispatcher.Handle;
    menu.ShowImageMargin=false;
    status.Font=new Font(menu.Font,FontStyle.Bold);
    status.Enabled=false; line.Enabled=false; devices.Enabled=false;
    menu.Items.Add(status);menu.Items.Add(line);menu.Items.Add(devices);
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add("打开主机管理台",null,(s,e)=>Command("open"));
    menu.Items.Add("重新检查连接",null,(s,e)=>Command("refresh"));
    supported=UpdateRestart.AvailableProfile() && UpdateRestart.Owner(AppDomain.CurrentDomain.BaseDirectory)!=null;
    if(supported) {
      restart.Text=RestartLabel;
      restart.ToolTipText="仅本次主机服务有效。需要 Windows 更新程序支持重新启动应用。";
      restart.Click+=(s,e)=>ToggleRecovery();
      menu.Items.Add(restart);
    }
    icon.ContextMenuStrip=menu;
    icon.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)Command("open");};
    ShowState("connecting 0 0 0");
    timer.Interval=4000;
    timer.Tick+=(s,e)=>{if((DateTime.UtcNow-last).TotalSeconds>22)ShowState("stale 0 0 0");};
    timer.Start();
    new Thread(ReadPipe){IsBackground=true}.Start();
  }
  protected override void ExitThreadCore() {
    timer.Stop();
    icon.Visible=false;icon.Dispose();menu.Dispose();
    if(picture!=null)picture.Dispose();
    dispatcher.Dispose();
    base.ExitThreadCore();
  }
  [STAThread] public static void Main(string[] args) {
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    if(args.Length!=0){
      if(args.Length==1 && args[0]==UpdateRestart.Argument) {
        try{if(UpdateRestart.Resume(args))return;}catch{}
        MessageBox.Show("更新后没有恢复主机。请用桌面快捷方式重新启动主机工作台。", "Relaydesk",MessageBoxButtons.OK,MessageBoxIcon.Warning);
      }
      return;
    }
    Application.Run(new RelaydeskTray());
  }
}
