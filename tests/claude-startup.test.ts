import {test} from 'node:test';
import assert from 'node:assert/strict';
import {claudeStartupFailure} from '../packages/agent-host/src/claude-startup.ts';
import {runtimeFailure} from '../packages/agent-host/src/runtime-failure.ts';

test('Claude startup refusals expose only fixed actionable diagnostics',()=>{
  const refused=(reason: string)=>({type:'result',subtype:'error_during_execution',is_error:true,
    startup_failure_reason:reason,errors:['PRIVATE_TOKEN=secret; private/user/path']});
  for(const [reason,code] of [
    ['resume_target_not_found','NATIVE_SESSION_NOT_FOUND'],
    ['proxy_invalid','CLAUDE_STARTUP_CONFIGURATION'],
    ['org_config_required_unavailable','CLAUDE_STARTUP_POLICY_UNAVAILABLE'],
    ['gateway_access_denied','CLAUDE_STARTUP_POLICY'],
    ['cwd_unavailable','CLAUDE_STARTUP_ENVIRONMENT'],
    ['worktree_unverified','CLAUDE_STARTUP_WORKTREE'],
    ['cli_version_too_old','CLAUDE_STARTUP_VERSION'],
    ['bypass_root','CLAUDE_STARTUP_ROOT_BYPASS'],
    ['sandbox_required_unavailable','CLAUDE_STARTUP_SANDBOX_UNAVAILABLE'],
    ['toString','CLAUDE_STARTUP_FAILED'],
    ['FUTURE_REASON_PRIVATE_TOKEN=secret','CLAUDE_STARTUP_FAILED'],
  ]) {
    const error=claudeStartupFailure(refused(reason));
    assert.equal(error?.code,code);
    const publicError=runtimeFailure(error,{code:'PERSISTENT_RUNTIME_FAILED',provider:'claude',phase:'initializing_agent'});
    assert.equal(publicError.underlying_code,code);
    assert.doesNotMatch(JSON.stringify(publicError),/PRIVATE_TOKEN|private\/user\/path|FUTURE_REASON/);
  }
});

test('normal failures and partial/malformed startup metadata are not startup receipts',()=>{
  const base={type:'result',subtype:'error_during_execution',is_error:true,startup_failure_reason:'proxy_invalid'};
  for(const invalid of [{...base,type:'assistant'},{...base,subtype:'success'},
    {...base,is_error:false},{...base,startup_failure_reason:null},{...base,startup_failure_reason:''},
    {type:'result',subtype:'error_during_execution',is_error:true,errors:['proxy_invalid']}])
    assert.equal(claudeStartupFailure(invalid),undefined);
});
