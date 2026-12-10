import { frameworkError } from '../shared/framework-error.js';

export type DelegationAccess = 'inspect' | 'configure' | 'organize';
export type DelegationScope = { access: 'inspect' | 'organize'; resourceId?: string } | { access: 'configure'; resourceId: string };
export interface DelegationActionOptions { allowExecution?: boolean; allowCreate?: boolean; allowAdminister?: boolean }

const RESOURCE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
export const delegationResourceSchema = { type: 'string', pattern: RESOURCE_ID.source };
export function isDelegationResourceId(value: unknown): value is string {
  return typeof value === 'string' && RESOURCE_ID.test(value);
}

export function readDelegationScope(input: unknown): DelegationScope {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const access = value.access === undefined ? 'inspect' : value.access;
  const resourceId = value.resourceId;
  if ((access === 'inspect' || access === 'organize') && resourceId === undefined) return { access };
  if ((access === 'inspect' || access === 'configure' || access === 'organize') && isDelegationResourceId(resourceId)) {
    return { access, resourceId };
  }
  throw frameworkError({ code: 'DELEGATION_TOOL_INPUT_INVALID', kind: 'validation', source: 'collaboration.delegation-tools',
    message: '委托范围无效，配置委托必须指定有效的资源标识', retryable: false });
}

export function readDelegationOptions(input: unknown, scope: DelegationScope): DelegationActionOptions {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const allowExecution = readFlag(value.allowExecution, 'allowExecution');
  const allowCreate = readFlag(value.allowCreate, 'allowCreate');
  const allowAdminister = readFlag(value.allowAdminister, 'allowAdminister');
  if ((allowExecution || allowAdminister) && scope.access === 'inspect') {
    throw frameworkError({ code: 'DELEGATION_TOOL_INPUT_INVALID', kind: 'validation', source: 'collaboration.delegation-tools',
      message: '只有配置和组织委托可申请执行或管理权限', retryable: false });
  }
  if (allowCreate && (scope.access !== 'organize' || scope.resourceId)) {
    throw frameworkError({ code: 'DELEGATION_TOOL_INPUT_INVALID', kind: 'validation', source: 'collaboration.delegation-tools',
      message: '只有未绑定资源的组织委托才可申请新建，其他委托不能新建资源', retryable: false });
  }
  return { allowExecution, allowCreate, allowAdminister };
}

export function readFlag(value: unknown, key: keyof DelegationActionOptions): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value;
  // Some model tool calls quote boolean arguments. Accept only their exact JSON spellings.
  if (value === 'true' || value === 'false') return value === 'true';
  throw frameworkError({ code: 'DELEGATION_TOOL_INPUT_INVALID', kind: 'validation', source: 'collaboration.delegation-tools',
    message: `${key} 必须为 true 或 false`, retryable: false });
}
