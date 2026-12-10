import { recallToolDefs } from '../../shared/memory-recall/read-tools.js';
import type { ToolArguments } from '../../shared/tool-arguments.js';

// Match the shared recall search query budget for long node inputs.
const CURRENT_INPUT_QUERY_LIMIT = 1_200;

export function nodeRecallToolDefs() {
  return recallToolDefs({ readOnly: true }).map(tool => tool.name !== 'recall_search' ? tool : {
    ...tool,
    parameters: { ...tool.parameters, properties: { ...tool.parameters?.properties,
      useCurrentInput: { type: 'boolean', description: '按本轮对话或上游信封正文搜索记忆。启用时省略 query。' },
    } },
  });
}

export function nodeRecallSearchArgs(args: ToolArguments, currentInput: string): ToolArguments {
  const { useCurrentInput, ...search } = args;
  if (useCurrentInput === undefined || useCurrentInput === false || useCurrentInput === 'false') return search;
  if ((useCurrentInput !== true && useCurrentInput !== 'true') || search.query !== undefined) {
    throw new Error('useCurrentInput 必须为布尔值，启用时请省略 query。');
  }
  const query = currentInput.trim().slice(0, CURRENT_INPUT_QUERY_LIMIT);
  if (!query) throw new Error('本轮没有可用于查阅记忆的输入，请填写 query。');
  return { ...search, query };
}
