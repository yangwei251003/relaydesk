using System;
using System.IO;

// An isolated test process and a dummy launcher. No actual shutdown or host.
internal static class RestartFixture {
  static void Expect(bool ok, string stage) {
    if(!ok)throw new InvalidOperationException(stage);
  }
  static int Main(string[] args) {
    try {
      var here=new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
      if(args.Length==1 && args[0]=="--no-open") {
        Expect(here.Name.StartsWith("relaydesk-restart-",StringComparison.Ordinal) &&
          Environment.CurrentDirectory==here.FullName.TrimEnd(Path.DirectorySeparatorChar),
          "isolated working directory");
        using(File.Open(Path.Combine(here.FullName,"resume-ok"),FileMode.CreateNew,FileAccess.Write)){}
        return 0;
      }
      Expect(here.Name=="runtime" && here.Parent.Name.StartsWith("relaydesk-restart-",StringComparison.Ordinal),
        "test directory required");
      string runtime=here.FullName;
      string root=here.Parent.FullName;
      Expect(UpdateRestart.Owner(root)==null,"wrong layout");
      Expect(UpdateRestart.Owner(runtime)==null,"missing files");
      foreach(string name in new[]{"runtime/node.exe","server/owner-session.mjs","scripts/launch.mjs"}){
        string path=Path.Combine(root,name);
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        using(File.Open(path,FileMode.CreateNew,FileAccess.Write)){}
      }
      File.Copy(System.Reflection.Assembly.GetExecutingAssembly().Location,Path.Combine(root,"主机工作台.exe"));
      var run=UpdateRestart.Owner(runtime);
      Expect(run!=null && run.FileName==Path.Combine(root,"主机工作台.exe") &&
        run.Arguments=="--no-open" && !run.UseShellExecute,"launcher");
      Expect(!UpdateRestart.Resume(new string[0]) &&
        !UpdateRestart.Resume(new[]{"--invalid"}) &&
        !UpdateRestart.Resume(new[]{UpdateRestart.Argument,"--extra"}),"fixed argument only");
      foreach(string name in new[]{"RELAYDESK_HOME","RELAYDESK_ORIGIN","RELAYDESK_CLOUDFLARED"}){
        Environment.SetEnvironmentVariable(name,"custom");
        Expect(!UpdateRestart.AvailableProfile() &&
          !UpdateRestart.Resume(new[]{UpdateRestart.Argument}),"custom profile");
        Environment.SetEnvironmentVariable(name,null);
      }
      Expect(UpdateRestart.AvailableProfile(),"default profile");
      Expect(UpdateRestart.Registered()==false,"default off");
      try {
        Expect(UpdateRestart.Change(true) && UpdateRestart.Registered()==true,"register and read back");
      } finally {
        if(UpdateRestart.Registered()==true)Expect(UpdateRestart.Change(false),"unregister");
      }
      Expect(UpdateRestart.Registered()==false,"off after explicit cancellation");
      Expect(!File.Exists(Path.Combine(root,"resume-ok")),"unintended launch");
      Expect(UpdateRestart.Resume(new[]{UpdateRestart.Argument}) &&
        File.Exists(Path.Combine(root,"resume-ok")),"one local launcher invocation");
      using(File.Open(Path.Combine(runtime,"client-only"),FileMode.CreateNew,FileAccess.Write)){}
      Expect(UpdateRestart.Owner(runtime)==null,"reject device marker");
      Console.WriteLine("PASS Windows update recovery, isolated command and registration readback");
      return 0;
    }catch(Exception e){
      Console.Error.WriteLine(e.Message);
      return 1;
    }
  }
}
