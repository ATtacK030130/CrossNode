import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { liveLabels } from './lib-chat-i18n.ts';
import { useState } from "react";
import { createPortal } from "react-dom";
import { Button, Dialog } from "./ui-kit.tsx";
import "./styles-permissions.css";
import type {NativeControls} from './lib-native-controls.ts';

export type MemberPermissionMapping={member_id:string;name?:string;provider:string;node_id?:string;native_controls:NativeControls|null;bridge_permission?:string;implementation?:string};

export type PermissionMode = "read_only" | "ask" | "auto" | "full_access";
export const permissionLabels: Record<PermissionMode, string> = liveLabels(() => ({
  read_only: tr("只读", "Read only"), ask: tr("项目访问", "Project access"), auto: tr("自动模式", "Automatic mode"), full_access: tr("完全访问", "Full access"),
}));
const descriptions: Record<PermissionMode, string> = liveLabels(() => ({
  read_only: tr("查看项目，不修改文件或执行命令。", "View the project without changing files or running commands."),
  ask: tr("工作区内直接修改文件和运行命令；文件工具修改工作区外文件前会先请求确认。", "Edit files and run commands inside the workspace; file tools ask before editing outside the workspace."),
  auto: tr("工作区内自动修改文件和运行命令；文件工具修改工作区外文件前会先请求确认。", "Auto-apply file edits and run commands inside the workspace; file tools ask before editing outside the workspace."),
  full_access: tr("可直接读写整个执行节点的非敏感文件，并执行任意命令；项目启用了命令沙箱时，命令仍受其限制。", "Read and edit non-sensitive files across the execution node and run any command; commands still follow any command sandbox enabled for the project."),
}));

/** Legacy custom grants stay labelled as such until the owner makes an explicit choice. */
export function permissionModeOf(value: {permission_mode?: string; modes?: string[]} | null | undefined): PermissionMode | null {
  if (value?.permission_mode && Object.hasOwn(permissionLabels, value.permission_mode)) return value.permission_mode as PermissionMode;
  if (value?.modes?.length && value.modes.every((mode) => mode === "read")) return "read_only";
  return null;
}

export function PermissionModePicker({value, onChange, disabled, compact = false, autoDescription,
  executionNode, pending, running, memberMappings, changeBehavior = 'conversation'}: {
  value: PermissionMode | null;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
  compact?: boolean;
  autoDescription?: string;
  executionNode?: string;
  pending?: boolean;
  running?: boolean;
  changeBehavior?: 'conversation' | 'team';
  memberMappings?:MemberPermissionMapping[];
}) {
  useChatLocale();
  const [open, setOpen] = useState(false);
  const choose = (mode: PermissionMode) => {
    if (disabled || mode === value) return;
    onChange(mode); setOpen(false);
  };
  const options = <>{running && <p className="muted text-sm">{changeBehavior === 'team'
    ? tr('提升权限对后续任务生效；收紧权限只停止受影响的成员任务。', 'Permission increases apply to subsequent jobs. Reductions stop only affected member jobs.')
    : tr("更改权限会停止当前回复，之后使用新权限继续。", "Changing permissions stops the current reply, then continues with the new permissions.")}</p>}<div className="permission-options" role="group" aria-label={tr("权限模式", "Permission mode")}>
    {(Object.keys(permissionLabels) as PermissionMode[]).map((mode) => <button key={mode} type="button"
      className="permission-option" aria-pressed={value === mode} disabled={disabled} onClick={() => choose(mode)}>
      <span className="permission-option-label">{permissionLabels[mode]}<span aria-hidden="true">{value === mode ? "✓" : ""}</span></span>
      <span>{mode === "auto" ? autoDescription ?? descriptions.auto : descriptions[mode]}</span>
    </button>)}
  </div>{!!memberMappings?.length && <details className="permission-member-mappings"><summary>{tr('成员原生设置','Member native settings')}</summary>
    <div className="table-scroll"><table><thead><tr><th>{tr('成员','Member')}</th><th>{tr('运行位置','Agent node')}</th><th>{tr('原生配置','Native configuration')}</th></tr></thead>
      <tbody>{memberMappings.map(member=><tr key={member.member_id}><td>{member.name ?? member.member_id}<small>{member.provider}</small></td><td>{member.node_id ?? '—'}</td>
        <td>{[member.native_controls?.permission_mode,member.native_controls?.sandbox_mode!==member.native_controls?.permission_mode?member.native_controls?.sandbox_mode:undefined].filter(Boolean).join(' · ') || tr('原有配置','Existing configuration')}</td></tr>)}</tbody></table></div>
  </details>}</>;
  return <>
    {compact ? <Button small variant="quiet" disabled={disabled} onClick={() => setOpen(true)}>{value ? permissionLabels[value] : tr("原有权限", "Existing permissions")}{pending ? tr(" · 待生效", " · Pending") : ""}</Button> : options}
    {compact && open && createPortal(<div onSubmit={(event) => event.stopPropagation()}><Dialog open title={tr("权限", "Permissions")} onClose={() => setOpen(false)}>{options}{value === null && <p className="muted text-sm">{tr("当前继续使用原有权限；选择后才会更改。", "Existing permissions remain in effect until you select a new mode.")}</p>}</Dialog></div>, document.body)}
  </>;
}
