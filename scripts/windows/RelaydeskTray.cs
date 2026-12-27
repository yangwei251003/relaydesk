using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// The tray receives only a status code and three counts on its parent pipe.
// It cannot read credentials, file names, invitations or task contents.
public sealed class RelaydeskTray : ApplicationContext {
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr handle);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  readonly NotifyIcon icon = new NotifyIcon();
  readonly ContextMenuStrip menu = new ContextMenuStrip();
  readonly ToolStripMenuItem status = new ToolStripMenuItem();
  readonly ToolStripMenuItem line = new ToolStripMenuItem();
  readonly ToolStripMenuItem devices = new ToolStripMenuItem();
  readonly Control dispatcher = new Control();
  readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
  DateTime last = DateTime.UtcNow;
  DateTime clicked = DateTime.MinValue;
  string current;
  Icon picture;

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
  [STAThread] public static void Main() {
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    Application.Run(new RelaydeskTray());
  }
}
