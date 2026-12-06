import type { NativeControls } from '../../agent-host/src/native-controls.ts';
import type { DshControlIntent } from '../../agent-host/src/dsh-control-state.ts';

/** A legacy plan was admitted with a read-only grant. The actual SDK may be
 * newer than discovery; it must still receive only that admission's authority. */
export function dshPlanAdmission(input: {
  provider:string; work_mode?:'default'|'plan'; dsh_native_plan?:boolean;
  native_controls?:NativeControls; dsh_control_requested?:DshControlIntent;
}): {native_controls?:NativeControls;dsh_control_requested?:DshControlIntent} {
  if(input.provider!=='dsh'||input.work_mode!=='plan'||input.dsh_native_plan||!input.native_controls)return {};
  const controls:NativeControls={provider:'dsh',permission_mode:'read-only',sandbox_mode:'read-only',approval_policy:'never'};
  return {native_controls:controls,dsh_control_requested:{mode:'plan',native_controls:controls}};
}
