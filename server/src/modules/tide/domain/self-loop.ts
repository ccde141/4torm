/**
 * 潮汐 — Self-Loop（自循环）支持
 *
 * 通过文本标记 [NEXT: ...] 传递下轮交接指令，由 runner 在后处理阶段提取：
 * - 无需额外工具定义或工具拦截
 * - runner 从 answer/rawContent 正则提取 [NEXT: ...] 标记
 * - 提取后从最终展示文本中剥离
 */

/** 自循环提示词追加段。 */
export const SELF_LOOP_INSTRUCTION = `

# 自循环值班模式

系统会按固定节奏唤醒你，每次收到的消息就是本轮具体任务。

## 工作流与夜班交接标记
1. 正常完成本轮巡检或执行，并输出面向人类的分级简报（有变化首行亮结论，无变化一两句收工）。
2. 在最终回答的**最后一行独占一行**，像夜班交接本一样写给下一班自己：
   \`[NEXT: 下一轮要复查的具体对象/线索与判定标准]\`

## 规则与防漂移底线
- \`[NEXT: ...]\` 必须具体可执行（写清查什么、以什么为异常标准），不能写“继续”等空话，且**必须始终服务于最初设定的最高目标**——不要经过几轮自循环就把任务改偏或自行加戏。
- 若本轮发现值得深挖的新线索，写进下一轮；若连续无新变化，回归轻量例行复查即可。
- 你不会因为“无事发生”而自行停止，任务停启由人类控制。`;

/**
 * 从 answer 文本中提取 [NEXT: ...] 标记。
 * 返回 { next, cleaned }：
 *   next: 提取到的下一轮 prompt（null 表示未找到）
 *   cleaned: 剥离标记后的 answer（展示给用户）
 */
export function extractNextPrompt(answer: string): {
  next: string | null;
  cleaned: string;
} {
  const lines = answer.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && !lines[last]!.trim()) last--;
  if (last < 0) return { next: null, cleaned: answer };
  // A marker inside an example/code block is data, not the next task.
  let fence: { char: string; length: number } | undefined;
  for (const line of lines.slice(0, last)) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const run = match[1]!;
    if (!fence) fence = { char: run[0]!, length: run.length };
    else if (run[0] === fence.char && run.length >= fence.length && !match[2]!.trim()) fence = undefined;
  }
  const match = /^[ \t]*\[NEXT:[ \t]*([^\r\n]+)\][ \t]*$/i.exec(lines[last]!);
  const next = match?.[1]?.trim();
  if (fence || !next) return { next: null, cleaned: answer };
  return { next, cleaned: answer.slice(0, answer.trimEnd().length - lines[last]!.trimEnd().length).trimEnd() };
}
