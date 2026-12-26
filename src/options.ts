import { ListChecks, MessagesSquare, ScanSearch, SquareTerminal } from 'lucide-react'
import type { Mode, Extension } from './types'
export const modes = [
  { id: 'agent', name: '执行', icon: SquareTerminal, desc: '处理任务，按权限修改项目' },
  { id: 'plan', name: '规划', icon: ListChecks, desc: '分析项目，先列步骤和验收标准' },
  { id: 'ask', name: '问答', icon: MessagesSquare, desc: '只读解答，不修改文件' },
  { id: 'review', name: '审查', icon: ScanSearch, desc: '检查代码、风险和测试覆盖' },
] as const satisfies { id: Mode; name: string; icon: typeof SquareTerminal; desc: string }[]
export const efforts: Record<string, string> = {
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: '极高',
  none: '关闭',
}
export const builtins: Extension[] = [
  {
    id: 'tour',
    name: '项目导览',
    kind: 'skill' as const,
    description: '梳理入口、模块、依赖和启动方式，给出一条阅读路线。',
    instruction:
      '请先读项目目录和关键配置，按实际文件说明入口、数据流、依赖、启动步骤及未核实点。每个重要结论附文件路径。',
    enabled: true,
  },
  {
    id: 'audit',
    name: '代码评审',
    kind: 'skill' as const,
    description: '结合变更和边界条件，按优先级报告可复现的问题。',
    instruction:
      '请对本次任务涉及的代码做客观评审。结论给出文件路径、触发条件、后果、最小修复和回归测试，不要编造执行结果。',
    enabled: true,
  },
  {
    id: 'tests',
    name: '测试设计',
    kind: 'skill' as const,
    description: '从真实输入出发，补齐主流程、异常分支与回归用例。',
    instruction:
      '请先理解仓库已有测试风格，覆盖正常输入、边界、失败恢复和数据保护。只在当前环境确实能执行时运行测试，区分实际和预计结果。',
    enabled: true,
  },
  {
    id: 'docs',
    name: '文档助手',
    kind: 'skill' as const,
    description: '基于项目内容编写安装、使用和排错文档。',
    instruction:
      '用简洁中文面向首次使用者写作。核对项目配置、命令和文件，给出最小可运行示例并标明前置条件。',
    enabled: true,
  },
]
export const repo = 'https://github.com/yangwei251003/relaydesk'
export const clientLink = repo + '/releases/latest/download/Relaydesk-Windows-x64.zip'
export const unixLink = repo + '/releases/latest/download/Relaydesk-macOS-Linux.zip'
