import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dshPlanAdmission} from '../packages/coordinator/src/dsh-plan-admission.ts';

test('legacy DSH plan admission constrains both effective settings and forwarded intent despite newer runtime capability',()=>{
  const controls={provider:'dsh' as const,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
  const input={provider:'dsh',work_mode:'plan' as const,native_controls:controls,dsh_control_requested:{mode:'plan' as const,native_controls:controls}};
  const effective={...input,...dshPlanAdmission(input)};
  assert.equal(effective.native_controls.permission_mode,'read-only');
  assert.equal(effective.native_controls.sandbox_mode,'read-only');
  assert.equal(effective.native_controls.approval_policy,'never');
  assert.equal(effective.dsh_control_requested.native_controls?.sandbox_mode,'read-only');
  assert.equal(input.native_controls.sandbox_mode,'danger-full-access','saved UI intent remains untouched');
  assert.deepEqual(dshPlanAdmission({...input,work_mode:'default'}),{},'next ordinary turn restores explicit UI settings');
});

test('confirmed native plan retains independent permissions and compatibility does not enable native tools',()=>{
  const controls={provider:'dsh' as const,permission_mode:'danger-full-access',sandbox_mode:'danger-full-access',approval_policy:'never'};
  assert.deepEqual(dshPlanAdmission({provider:'dsh',work_mode:'plan',dsh_native_plan:true,native_controls:controls}),{});
  assert.deepEqual(dshPlanAdmission({provider:'dsh',work_mode:'plan'}),{});
  assert.deepEqual(dshPlanAdmission({provider:'claude',work_mode:'plan',native_controls:controls}),{});
});
