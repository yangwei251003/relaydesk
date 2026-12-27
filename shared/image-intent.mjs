// Only route a clear drawing request. Users can opt out on the draft or
// explicitly choose ImageGen for ambiguous prompts.
export function imageIntent(value) {
  const s = String(value || '').trim()
  if (/^\/(?:image|imagegen|生图)(?:\s|$)/i.test(s)) return true
  if (
    /(?:不用|不要|禁止|别用|无需|别|不需要)\s*(?:再|使用|调用|用)?\s*(?:生成|绘制|画|生图|image[_ -]?gen)|(?:为什么|为啥|怎么|如何|能否|能不能|支持吗|教程|写个?脚本|代码|接入|接口|集成|说明|原理|网页|提示词|生成器|svg|html|canvas|api\b|do not|don't|how to|example code|prompt for)/i.test(
      s,
    )
  )
    return false
  return (
    /^(?:请|帮我|请你|麻烦|能|给我|帮忙|随便|直接|现在|重新|再|\s)*(?:用|调用|使用)?\s*(?:image[_ -]?gen(?:eration)?|生图|文生图|图生图)(?:\b|[\s，。:：]|画|做|出|创|生|给|帮|$)/i.test(
      s,
    ) ||
    /(?:生成|创作|画|绘制|设计|做|来|出|制作)(?:出|个|一|张|幅|份|一张|一幅|一个|个|新的|新的图|新的图片|一组|一份|\s){0,5}(?:[^。？！\n]{0,24}的)?(?:图片|图像|图\b|图$|图给|图[，。、]|海报|插图|插画|封面|壁纸|头像|照片|绘本|风景画|概念图|宣传图|效果图|水彩画|油画|漫画|贺卡|宣传画|背景图)/i.test(
      s,
    ) ||
    /(?:^|请|给我|帮我)(?:再|随便|快速|重新|尽快|直接|帮我|请你|现在|马上|快点|随机|\s)*(?:画|绘制|生成)(?:一张图|一幅|张图|一张|张|幅)(?!表格|数据表|清单|报表|图表|表单|发票|工作表|Excel)/.test(
      s,
    ) ||
    /\b(?:create|generate|draw|paint|illustrate|make|render)\b.{0,30}\b(?:image|photo|picture|illustration|painting|poster|wallpaper|artwork|portrait)\b/i.test(
      s,
    )
  )
}
