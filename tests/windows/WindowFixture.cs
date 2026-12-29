using System;
using System.Windows.Forms;
using System.Drawing;
internal sealed class WindowFixture : Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams { get {
    CreateParams cp=base.CreateParams;
    cp.ExStyle |= 0x08000000 | 0x80 | 0x20;
    return cp;
  }}
  public WindowFixture(string tag) {
    this.Text = tag;
    Shown += (sender,args)=>System.IO.File.WriteAllText(System.IO.Path.Combine(Application.StartupPath,"fixture-ready"),"ready");
    ShowInTaskbar=false; StartPosition=FormStartPosition.Manual;
    var desk=Screen.PrimaryScreen.WorkingArea;
    Location=new Point(desk.X+50,desk.Y+55);
    Size=new Size(385,250); FormBorderStyle=FormBorderStyle.FixedToolWindow; Opacity=0;
    var label=new Label {Name="Result",Text="Ready for test",Location=new Point(20,18),AutoSize=true};
    var next=new Button {Name="TestButton",AccessibleName="Add 17 and 25",Text="Run",Location=new Point(20,45),Width=160};
    var item=new TextBox {Name="TestField",AccessibleName="Test field",Location=new Point(20,80),Width=260};
    var sensitive=new TextBox {Name="HiddenValue",AccessibleName="Protected edit",UseSystemPasswordChar=true,Text="never emit fixture value", Location=new Point(20,116),Width=220};
    var flag=new CheckBox {Name="TestOption",AccessibleName="Show details",Text="Details",Location=new Point(20,154),Width=180};
    next.Click += (sender,args)=>label.Text="Result = "+(17+25).ToString();
    flag.CheckedChanged += (sender,args)=>{label.Text=flag.Checked?"Checked option":"Unchecked option"; if(flag.Checked){Controls.Remove(sensitive);sensitive.Dispose();}};
    item.TextChanged += (sender,args)=>{label.Text=item.Text=="Local QA 42"?"Input accepted":"Different input";};
    Controls.AddRange(new Control[]{ label, next, item, sensitive, flag });
    var t=new Timer {Interval=180000}; t.Tick+=(sender,args)=>Close();t.Start();
  }
  [STAThread]
  public static void Main(string[] args){
    if(args.Length!=1||!args[0].StartsWith("Relaydesk QA "))return;
    Application.EnableVisualStyles();
    Application.Run(new WindowFixture(args[0]));
  }
}
