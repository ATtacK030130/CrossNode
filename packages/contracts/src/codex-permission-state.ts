import type { NativeControls } from '../../agent-host/src/native-controls.ts';

/** A native receipt confirms selection, not the complete effective filesystem policy. */
export interface CodexPermissionReceipt {
  native_session_id: string;
  selection: NativeControls;
  active_permission_profile: {id: string; extends?: string | null} | null;
  sandbox_mode: string;
  approval_policy: string | {granular: {sandbox_approval:boolean;rules:boolean;mcp_elicitations:boolean;request_permissions?:boolean;skill_approval?:boolean}};
  mode: 'default' | 'plan';
  observed_at: string;
}
export interface CodexPermissionState {
  status: 'confirmed' | 'pending';
  receipt?: CodexPermissionReceipt;
}
