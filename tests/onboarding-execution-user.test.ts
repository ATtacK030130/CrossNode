import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onboardingExecutionUser,executionUserScript,parseExecutionUsers,executionUsersScript} from '../packages/coordinator/src/onboarding-execution-user.ts';

test('only new root registrations default to crossnode; explicit and existing identities remain stable',()=>{
  assert.equal(onboardingExecutionUser('root'),'crossnode');
  assert.equal(onboardingExecutionUser('dev'),undefined);
  assert.equal(onboardingExecutionUser('root',undefined,'dev'),'dev');
  assert.equal(onboardingExecutionUser('root',undefined,'root'),undefined);
  assert.equal(onboardingExecutionUser('root','builder'),'builder');
  assert.equal(onboardingExecutionUser('root',undefined,undefined,true),undefined);
  assert.throws(()=>onboardingExecutionUser('root','root'),{code:'EXECUTION_USER_ROOT'});
  assert.throws(()=>executionUserScript('root',true),{code:'EXECUTION_USER_ROOT'});
  assert.throws(()=>executionUserScript('bad;name',true));
});

test('account discovery returns all public account metadata without treating UID or login-shell labels as switching authority',()=>{
  const output='uid_min\t1000\nuser\troot\t0\t/root\t/bin/bash\nuser\tlegacy\t501\t/srv/legacy\t/bin/bash\nuser\tdaemon\t1\t/usr/sbin\t/usr/sbin/nologin\nuser\tdev\t1000\t/home/dev\t/bin/bash\n';
  const root=parseExecutionUsers(output,'root');assert.equal(root.length,4);assert.equal(root[1].kind,'system');assert.equal(root[1].selectable,true);
  assert.equal(root[2].selectable,true,'root can run an explicit shell under a system identity without SSH login');
  assert.equal(root[0].selectable,true,'explicit root choice is a native-provider capability decision');
  const dev=parseExecutionUsers(output,'dev');assert.equal(dev[3].selectable,true);assert.equal(dev[0].reason,'SSH_USER_SWITCH_UNAVAILABLE');
  assert.match(executionUsersScript,/\$1,\$3,\$6,\$7/);assert.doesNotMatch(executionUsersScript,/shadow/);
  assert.throws(()=>parseExecutionUsers(output+'user\tdev\t1000\t/home/dev\t/bin/sh\n','root'),{code:'INVALID_REMOTE_INSPECTION'});
});
