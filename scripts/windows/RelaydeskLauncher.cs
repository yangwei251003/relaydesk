using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;

internal static class RelaydeskLauncher {
  [DllImport("kernel32.dll")]
  static extern uint SetThreadExecutionState(uint flags);
  // Request continued system operation on AC power only. Do not change
  // the power plan, keep the display on, or block an explicit sleep request.
  static int WhileWorking() {
    const uint Continuous=0x80000000, SystemRequired=1;
    bool held=false;
    long last=0;
    using(var stop=new ManualResetEvent(false)) {
      new Thread(()=>{
        try {
          while(Console.ReadLine()=="working") Interlocked.Exchange(ref last, DateTime.UtcNow.Ticks);
        } catch {}
        finally {try{stop.Set();}catch{}}
      }){IsBackground=true}.Start();
      try {
        bool first=true;
        while(!stop.WaitOne(first?250:3000)) {
          long tick=Interlocked.Read(ref last);
          if(tick==0 && first){first=false;continue;}
          if(tick==0 || Math.Abs(DateTime.UtcNow.Ticks-tick)>TimeSpan.FromSeconds(25).Ticks)break;
          bool ac=SystemInformation.PowerStatus.PowerLineStatus==PowerLineStatus.Online;
          if(first||ac!=held) {
            uint result=SetThreadExecutionState(Continuous | (ac?SystemRequired:0));
            held=ac&&result!=0;
            Console.WriteLine(held?"working-ac":ac?"unavailable":"battery");
            Console.Out.Flush();
          }
          first=false;
        }
      } finally {
        if(held)SetThreadExecutionState(Continuous);
      }
    }
    return 0;
  }
#if OWNER
  const string Role="owner";
  const string Title="Relaydesk 主机工作台";
#else
  const string Role="client";
  const string Title="Relaydesk 副机工作台";
#endif
  [STAThread] static int Main(string[] args) {
    if(args.Length==1&&args[0]=="--task-power") {
      try { return WhileWorking(); } catch { return 1; }
    }
    bool checkOnly=args.Length==1&&args[0]=="--no-open";
    try {
      Application.EnableVisualStyles();
      string folder=AppDomain.CurrentDomain.BaseDirectory;
      string runtime=Path.Combine(folder,"runtime","node.exe");
      if(!File.Exists(runtime)||!File.Exists(Path.Combine(folder,"scripts","launch.mjs"))||
         !File.Exists(Path.Combine(folder,"dist","index.html")))
        throw new InvalidOperationException("请完整解压 ZIP 后再启动，请不要单独移动 EXE。");
      var start=new ProcessStartInfo(runtime,@"--use-env-proxy scripts\launch.mjs "+Role+(checkOnly?" --no-open":""));
      start.WorkingDirectory=folder;
      start.UseShellExecute=false;
      start.CreateNoWindow=true;
      start.WindowStyle=ProcessWindowStyle.Hidden;
      start.RedirectStandardError=true;
      start.RedirectStandardOutput=true;
      start.StandardErrorEncoding=Encoding.UTF8;
      start.EnvironmentVariables.Remove("NODE_OPTIONS");
      start.EnvironmentVariables.Remove("NODE_PATH");
      using(var p=Process.Start(start)) {
        var errors=p.StandardError.ReadToEndAsync();
        var output=p.StandardOutput.ReadToEndAsync();
        if(!p.WaitForExit(36000))throw new InvalidOperationException("启动超时，请确认本机端口及应用权限。");
        if(p.ExitCode!=0){
          string text=errors.Result.Trim();
          if(!checkOnly)MessageBox.Show(text.Length>0&&text.Length<260?text:"启动未完成，请检查端口、权限与解压目录。",Title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }
        return p.ExitCode;
      }
    } catch(InvalidOperationException ex){
      if(!checkOnly)MessageBox.Show(ex.Message,Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
    } catch {
      if(!checkOnly)MessageBox.Show("程序启动失败，请检查压缩包是否已完整解压。",Title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
    }
    return 1;
  }
}
