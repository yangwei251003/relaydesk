// Only parse the current user message in the paired local tab. No chat
// history, skill output, attachments, page content or relay requests.
const groups = [
  [['calculatorapp', 'calc', 'calculator'], /计算器|\bcalculator\b/i],
  [['notepad++'], /notepad\+\+/i],
  [['notepad'], /记事本|\bnotepad\b(?!\+)/i],
  [['mspaint'], /画图(?:工具|程序|软件|窗口)?|\b(?:mspaint|paint)\b/i],
  [['winword'], /\b(?:winword|word)\b/i],
  [['excel'], /\bexcel\b/i],
  [['powerpnt'], /\b(?:powerpoint|ppt)\b/i],
  [['wordpad'], /写字板|\bwordpad\b/i],
  [['soffice.bin'], /\b(?:libreoffice|openoffice)\b/i],
  [['wps', 'et', 'wpp'], /\bwps\b/i],
  [['code', 'code - insiders'], /\b(?:vs\s*code|visual studio code)\b/i],
  [['devenv'], /\bvisual studio\b(?! code)/i],
  [['qtcreator'], /\bqt\s*creator\b/i],
  [['uv4'], /keil|μvision|uvision/i],
  [['stm32cubeide'], /stm32cubeide/i],
  [['eclipse'], /\beclipse\b/i],
  [['clion64'], /\bclion\b/i],
  [['pycharm64'], /\bpycharm\b/i],
  [['idea64'], /\bintellij(?: idea)?\b/i],
  [['arduino ide'], /\barduino ide\b/i],
  [['sublime_text'], /\bsublime text\b/i],
  [['blender'], /\bblender\b/i],
  [['acad'], /\bautocad\b/i],
  [['freecad'], /\bfreecad\b/i],
  [['kicad'], /\bkicad\b/i],
  [['inkscape'], /\binkscape\b/i],
  [['gimp-3.0'], /\bgimp\b/i],
  [['photoshop'], /\bphotoshop\b/i],
  [['draw.io'], /\bdraw\.io\b/i],
  [['foxitpdfreader'], /福昕|\bfoxit\b/i],
  [['acrord32'], /\bacrobat reader\b/i],
  [['siemens.automation.portal'], /博途|\btia\s*portal\b/i],
]
export const windowPrograms = new Set(groups.flatMap(([apps]) => apps))
const avoid =
  /不要|不用|禁止|无需|不许|别(?:去|再|动|点|看|操作|打开)|如何|教程|怎么|举例|示例|翻译|转述|以下内容|参考资料|网页|浏览器|搜索|编写|写一个|生成|不允许|不操作|不能|不需要|假设|例如|写一段|代码|这段话|安装|下载|密码|登录|密钥|转账|付款|管理员|(?:https?|file):|[A-Za-z]:\\|```|\b(?:do not|don't|never|how to|translate|example|instead|without)\b/i
const action =
  /观察|查看|看一下|看下|看看|读(?:取|出|回)|检查|核对|确认|识别|截图|点击|单击|点开|点一下|选择|选中|操作|切换|填写|输入|展开|折叠|按下|告诉我|显示了什么|\b(?:inspect|check|click|read|select|press|type|fill|capture|screenshot)\b/i
const surface =
  /窗口|画面|界面|控件|按钮|菜单|屏幕|工具栏|对话框|面板|显示值|当前显示|选项卡|\b(?:window|screen|button|display|menu|dialog)\b/i
const direct =
  /点击|单击|点开|点一下|操作|按下|截图|填写|输入|展开|折叠|\b(?:click|press|fill|screenshot)\b/i
const normalize = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
export function windowRequest(prompt, previous) {
  if (typeof prompt !== 'string' || prompt.length > 600 || /[\r\n]/.test(prompt)) return
  const text = normalize(prompt)
  if (avoid.test(text)) return
  const plain = text.replace(/[“"「《]([^”"」》]+)[”"」》]/g, ' ')
  if (
    !action.test(plain) &&
    !(
      /计算器|\bcalculator\b/i.test(plain) &&
      /算一下|算出|算一算|算算|算\s*\d|\bcalculate\b/i.test(plain)
    )
  )
    return
  const apps = groups.filter(([, pattern]) => pattern.test(plain))
  if (apps.length > 1) return { reason: '任务涉及多个应用' }
  const title =
    text.match(/[“"「《]([^”"」》]{1,140})[”"」》]\s*(?:的)?(?:窗口|界面|画面|window)/i)?.[1] ??
    text.match(/(?:窗口标题为|标题是|窗口名为|window titled)\s*[“"「《]([^”"」》]{1,140})[”"」》]/i)?.[1]
  if (title) return { apps: apps[0]?.[0], title: normalize(title) }
  if (!apps.length) {
    if (
      previous &&
      /^(?:请|帮我|再|然后|接着|继续|在|对|用|操作|读取|查看|检查|点击|看看|点一下|\s)*(?:刚才|刚刚|上一个|同一个|这个|该)(?:的)?(?:应用|窗口|界面|画面)|^(?:请)?(?:继续|接着|再)(?:点击|单击|按下|读取画面|查看画面|读回|展开|折叠)|\b(?:same|previous) window\b/i.test(
        plain,
      )
    )
      return { apps: [previous.app], previous: previous.identity }
    return
  }
  if (!surface.test(plain) && !direct.test(plain) && !/计算器|\bcalculator\b/i.test(plain)) return
  const document = text.match(/[“"「《]([^”"」》]{1,128}\.[a-z0-9]{1,8})[”"」》]/i)?.[1]
  return { apps: apps[0][0], title: document }
}

export function matchesWindow(item, request) {
  if (request.previous) return item.identity === request.previous
  if (!request.title) return true
  const title = normalize(item.title)
  return title === request.title || title.split(/\s+[-–—|·]\s+/).some((part) => part === request.title)
}
